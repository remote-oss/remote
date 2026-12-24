import {deepStrictEqual} from 'node:assert';
import type {LabelFormatterHost, ResourceLabelFormatter} from 'lib-authority';
import type {DistroRow, DistroVersion} from 'lib-wsl';
import {
  distroLabelsOf,
  suffixNameOf,
  tooltipNameOf,
} from '../../src/connect/distro-labels.ts';

/** A listed distro, stopped, not the default. */
function listedRow(name: string, version: DistroVersion = 2): DistroRow {
  return {name, isDefault: false, state: 'stopped', version};
}

/** What the editor was given: each formatter, and the authorities whose registration was disposed, in order. */
interface Editor {
  host: LabelFormatterHost;
  formatters: ResourceLabelFormatter[];
  events: string[];
}

function editorOf(): Editor {
  const editor: Editor = {
    formatters: [],
    events: [],
    host: undefined as unknown as LabelFormatterHost,
  };
  editor.host = {
    registerResourceLabelFormatter: formatter => {
      editor.formatters.push(formatter);
      editor.events.push(`register ${formatter.authority}`);
      return {
        dispose: () => {
          editor.events.push(`dispose ${formatter.authority}`);
        },
      };
    },
  };
  return editor;
}

/** A translation that fills the placeholders into the English text. */
function english(text: string, ...values: string[]): string {
  return values.reduce(
    (filled, value, index) => filled.replace(`{${String(index)}}`, value),
    text,
  );
}

describe('wsl.window-surfaces the distro label formatters (brief-wsl-commands §4)', () => {
  it('F-6205 AC-13, AC-19, BR-7, BR-10: every listed distro, Docker Desktop’s included, gets a formatter with its suffix and its tooltip by version', () => {
    const editor = editorOf();
    distroLabelsOf(
      editor.host,
      english,
    )([
      listedRow('Ubuntu'),
      listedRow('Debian', 1),
      listedRow('Odd', 'unknown'),
      listedRow('docker-desktop'),
    ]);
    deepStrictEqual(editor.formatters, [
      {
        scheme: 'vscode-remote',
        authority: 'wsl+Ubuntu',
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          normalizeDriveLetter: true,
          workspaceSuffix: 'WSL: Ubuntu',
          workspaceTooltip: 'Running in Ubuntu (WSL 2)',
        },
      },
      {
        scheme: 'vscode-remote',
        authority: 'wsl+Debian',
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          normalizeDriveLetter: true,
          workspaceSuffix: 'WSL: Debian',
          workspaceTooltip: 'Running in Debian (WSL 1)',
        },
      },
      {
        scheme: 'vscode-remote',
        authority: 'wsl+Odd',
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          normalizeDriveLetter: true,
          workspaceSuffix: 'WSL: Odd',
          workspaceTooltip: 'Running in Odd',
        },
      },
      {
        scheme: 'vscode-remote',
        authority: 'wsl+docker-desktop',
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          normalizeDriveLetter: true,
          workspaceSuffix: 'WSL: docker-desktop',
          workspaceTooltip: 'Running in docker-desktop (WSL 2)',
        },
      },
    ]);
  });

  it('F-6205 BR-4: a later connect registers every listed distro again, each replacing its own, and a distro no longer listed keeps its formatter', () => {
    const editor = editorOf();
    const register = distroLabelsOf(editor.host, english);
    register([listedRow('Ubuntu'), listedRow('Gone')]);
    register([listedRow('Ubuntu'), listedRow('New')]);
    deepStrictEqual(editor.events, [
      'register wsl+Ubuntu',
      'register wsl+Gone',
      'register wsl+Ubuntu',
      'dispose wsl+Ubuntu',
      'register wsl+New',
    ]);
  });

  it('F-6205 AC-2: the suffix keeps the name’s case and translates through the bundle', () => {
    const editor = editorOf();
    distroLabelsOf(editor.host, (text, ...values) =>
      english(`«${text}»`, ...values),
    )([listedRow('Ubuntu-22.04')]);
    deepStrictEqual(
      [
        editor.formatters[0]?.formatting.workspaceSuffix,
        editor.formatters[0]?.formatting.workspaceTooltip,
      ],
      ['«WSL: Ubuntu-22.04»', '«Running in Ubuntu-22.04 (WSL 2)»'],
    );
  });

  it('F-6205 AC-21, BR-11: a name with underscores registers a tooltip whose underscores carry a backslash each, and with the backslashes removed it reads as the reference’s', () => {
    const editor = editorOf();
    distroLabelsOf(
      editor.host,
      english,
    )([listedRow('ubuntu_test_with_a_long_name_123')]);
    const tooltip = editor.formatters[0]?.formatting.workspaceTooltip;
    deepStrictEqual(
      [tooltip, tooltip?.replaceAll('\\', '')],
      [
        'Running in ubuntu\\_test\\_with\\_a\\_long\\_name\\_123 (WSL 2)',
        'Running in ubuntu_test_with_a_long_name_123 (WSL 2)',
      ],
    );
  });

  it('F-6205 AC-21, BR-2: the tooltip escapes every Markdown syntax character, underscores wherever they sit, and drops control characters', () => {
    deepStrictEqual(
      [
        tooltipNameOf('a\\b_c*d[e]f(g)h`i#j<k>l!m|n~o'),
        tooltipNameOf('ubuntu_test_with_a_long_name_123'),
        tooltipNameOf('tab\there\u0085'),
        tooltipNameOf('plain-name.2'),
      ],
      [
        'a\\\\b\\_c\\*d\\[e\\]f\\(g\\)h\\`i\\#j\\<k\\>l\\!m\\|n\\~o',
        'ubuntu\\_test\\_with\\_a\\_long\\_name\\_123',
        'tabhere',
        'plain-name.2',
      ],
    );
  });

  it('F-6205 AC-21, BR-1, BR-2: icon syntax is escaped in both values, and a stray `$(` or one whose modifier is not letters changes the suffix in nothing', () => {
    deepStrictEqual(
      [
        suffixNameOf('x$(gear)y'),
        tooltipNameOf('x$(gear)y'),
        suffixNameOf('$(sync~spin)'),
        suffixNameOf('$(gear~1)'),
        suffixNameOf('a$(b'),
        tooltipNameOf('a$(b'),
        suffixNameOf('ubuntu_test[1]'),
      ],
      [
        'x\\$(gear)y',
        'x\\$\\(gear\\)y',
        '\\$(sync~spin)',
        '$(gear~1)',
        'a$(b',
        'a$\\(b',
        'ubuntu_test[1]',
      ],
    );
  });
});
