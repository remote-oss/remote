import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  allowListTarget,
  withoutCoreEditor,
} from '../../src/personalization/gitconfig-text.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

describe('the main file on its way into the container (card containers-181, F-1001)', () => {
  it('F-1001 BR-12 (c181-copy-part): the core.editor key goes, and a core section that held only it goes with its header', () => {
    deepStrictEqual(
      withoutCoreEditor(
        '[user]\n\tname = A\n[core]\n\teditor = vim\n[alias]\n\tco = checkout\n',
      ),
      '[user]\n\tname = A\n[alias]\n\tco = checkout\n',
    );
  });

  it('F-1001 AC-31 (c181-copy-part): a core section with other keys keeps them, and the host-path keys stay verbatim', () => {
    const keys = [
      'sequence.editor',
      'gpg.program',
      'core.pager',
      'core.excludesFile',
      'core.hooksPath',
      'commit.template',
      'safe.directory',
      'http.sslCAInfo',
    ];
    const text = `[core]\n\tpager = less\n\teditor = vim\n\texcludesFile = ~/.ignore\n\thooksPath = /h\n[sequence]\n\teditor = ed\n[gpg]\n\tprogram = /usr/bin/gpg\n[commit]\n\ttemplate = /t\n[safe]\n\tdirectory = /d\n[http]\n\tsslCAInfo = /ca\n`;
    deepStrictEqual(
      [withoutCoreEditor(text), keys.length],
      [text.replace('\teditor = vim\n', ''), 8],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): comments, blank lines, odd indentation and CRLF line ends stay byte for byte, and only the editor line goes', () => {
    const text =
      '# top\r\n[core]\r\n  ; note\r\n    editor=vim\r\n\r\n\tpager = less\r\n\r\n[user]\r\n\tname = A\r\n';
    deepStrictEqual(
      withoutCoreEditor(text),
      '# top\r\n[core]\r\n  ; note\r\n\r\n\tpager = less\r\n\r\n[user]\r\n\tname = A\r\n',
    );
  });

  it('F-1001 BR-12 (c181-copy-part): a key in any letter case, a section header in any letter case, several core sections, and a value that goes on over lines, are each handled', () => {
    deepStrictEqual(
      withoutCoreEditor(
        '[CORE]\n\tEditor = vim \\\n\t  -u NONE\n[core]\n\tautocrlf = false\n\teditor = ed\n[core]\n\teditor = nano\n',
      ),
      '[core]\n\tautocrlf = false\n',
    );
  });

  it('F-1001 BR-12 (c181-copy-part): an editor key in another section, a subsection named core, a key that only starts with editor, and a file without a last line end are kept', () => {
    const text =
      '[sequence]\n\teditor = ed\n[core "x"]\n\teditor = vim\n[core]\n\teditorial = yes';
    deepStrictEqual(withoutCoreEditor(text), text);
  });

  it('F-1001 BR-12, AC-44 (c181-copy-part): a core section left with a comment keeps its header and its comments in their order, with the other keys too, and a file with no core editor is returned as it is', () => {
    deepStrictEqual(
      [
        withoutCoreEditor('[core]\n\t# why\n\teditor = vim\n'),
        withoutCoreEditor('[core]\n\t# before\n\teditor = vim\n\t; after\n'),
        withoutCoreEditor(
          '[core]\n\t# before\n\teditor = vim\n\t; after\n\tpager = less\n',
        ),
        withoutCoreEditor('[user]\n\tname = A\n'),
        withoutCoreEditor(''),
      ],
      [
        '[core]\n\t# why\n',
        '[core]\n\t# before\n\t; after\n',
        '[core]\n\t# before\n\t; after\n\tpager = less\n',
        '[user]\n\tname = A\n',
        '',
      ],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): a core section left with only blank lines loses its header and keeps them', () => {
    deepStrictEqual(withoutCoreEditor('[core]\n\n\teditor = vim\n'), '\n');
  });

  it('F-1001 BR-12 (c181-copy-part): a key on the header line is recognized: the line becomes the bare header, and the section goes when no key is left', () => {
    deepStrictEqual(
      [
        withoutCoreEditor('[core] editor = vim\n[user]\n\tname = A\n'),
        withoutCoreEditor('[Core]\teditor = vim\r\n\tpager = less\r\n'),
        withoutCoreEditor('[core] editor = vi\\\n m\n[user]\n\tname = A\n'),
        withoutCoreEditor('[core] pager = less\n\teditor = vim\n'),
        withoutCoreEditor('[core] # note\n\teditor = vim\n'),
        withoutCoreEditor('[core] editor = vim'),
      ],
      [
        '[user]\n\tname = A\n',
        '[Core]\r\n\tpager = less\r\n',
        '[user]\n\tname = A\n',
        '[core] pager = less\n',
        '[core] # note\n',
        '',
      ],
    );
  });

  it('F-1001 BR-12 (c181-copy-part): an editor key in the last line without a line end goes, and the section with it', () => {
    deepStrictEqual(
      withoutCoreEditor('[user]\n\tname = A\n[core]\n\teditor = vim'),
      '[user]\n\tname = A\n',
    );
  });
});

describeHostScriptRuns(
  'the main file as Git itself reads it (card containers-181, F-1001)',
  () => {
    let folder = '';

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'gitconfig-text-'));
    });

    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    /** What `git config --list` says of `text` as a file, one entry to a line; the text of Git's refusal when it has none. */
    function listOf(text: string): string[] {
      const file = path.join(folder, 'config');
      writeFileSync(file, text);
      const result = spawnSync(
        'sh',
        ['-c', 'git config --file "$0" --list', file],
        {
          encoding: 'utf8',
        },
      );
      return result.status === 0
        ? result.stdout.split('\n')
        : [`git: ${result.stderr}`];
    }

    /** The entries Git reads from `text` but for `core.editor`, and those it reads from what the copy makes of it. */
    function sameButEditor(text: string): [string[], string[]] {
      return [
        listOf(text).filter(entry => !entry.startsWith('core.editor=')),
        listOf(withoutCoreEditor(text)),
      ];
    }

    for (const [name, text] of [
      [
        'a comment that ends in a backslash does not go on: the next line is a key of its own',
        '[core]\n\teditor = vim # note \\\n\tpager = less\n[user]\n\tname = A\n',
      ],
      [
        'a value that goes on over a line that reads like the editor key keeps both lines',
        '[core]\n\tpager = less \\\n\teditor = vim\n\tautocrlf = false\n',
      ],
      [
        'a quote that is open at the end of a line goes on, and a # inside it is no comment',
        '[core]\n\tpager = "less # \\\n\teditor = x"\n\teditor = vim\n\tautocrlf = false\n',
      ],
      [
        'a quote opened on one line and closed on the next ends before a comment whose backslash is no continuation',
        '[core]\n\tpager = "a \\\n b" ; note \\\n\teditor = vim\n\tautocrlf = false\n',
      ],
      [
        'two backslashes at the end of the line are one backslash and no continuation',
        '[core]\n\teditor = vim \\\\\n\tpager = less\n',
      ],
      [
        'an editor value that goes on over a quote, on the header line or after it, goes with all its lines',
        '[core] editor = "vim \\\n -u NONE"\n\tpager = less\n[core]\n\teditor = "a \\\n b"\n',
      ],
      [
        'a key on a header line of another section that goes on keeps its next line out of the core rules',
        '[user] name = A \\\n[core]\n\teditor = vim\n[core]\n\tpager = less\n',
      ],
    ] as const) {
      it(`F-1001 BR-12 (c181-copy-part): ${name}, as git config --list reads the file`, () => {
        const [expected, actual] = sameButEditor(text);
        deepStrictEqual(actual, expected);
      });
    }
  },
);

describe('where the allow-list file goes in the container (card containers-181, F-1001 6.12)', () => {
  const POSIX = {
    hostHome: '/home/me',
    remoteHome: '/home/vscode',
    windows: false,
  };

  it('F-1001 AC-22 (c181-copy-part): a file under the host home goes to the same place under the remote home', () => {
    deepStrictEqual(
      [
        allowListTarget({...POSIX, hostFile: '/home/me/.ssh/allowed_signers'}),
        allowListTarget({...POSIX, hostFile: '/home/me/r5/allowed_signers'}),
      ],
      ['/home/vscode/.ssh/allowed_signers', '/home/vscode/r5/allowed_signers'],
    );
  });

  it('F-1001 6.12 (c181-copy-part): a file outside the host home climbs out of the remote home, and the steps above / stop there', () => {
    deepStrictEqual(
      [
        allowListTarget({
          ...POSIX,
          hostFile: '/workspaces/F-1001/signers/allowed_signers',
        }),
        allowListTarget({
          hostHome: '/a/b/c/d',
          remoteHome: '/home/vscode',
          windows: false,
          hostFile: '/x/allowed_signers',
        }),
        allowListTarget({
          hostHome: '/a/b/c/d/e/f/g',
          remoteHome: '/home/vscode',
          windows: false,
          hostFile: '/allowed_signers',
        }),
      ],
      [
        '/workspaces/F-1001/signers/allowed_signers',
        '/x/allowed_signers',
        '/allowed_signers',
      ],
    );
  });

  it('F-1001 AC-25 (c181-copy-part): a Windows host path under the profile maps with its separators turned, and one on another drive has no target', () => {
    const windows = {
      hostHome: 'C:\\Users\\me',
      remoteHome: '/home/vscode',
      windows: true,
    };
    deepStrictEqual(
      [
        allowListTarget({
          ...windows,
          hostFile: 'C:\\Users\\me\\.ssh\\allowed_signers',
        }),
        allowListTarget({...windows, hostFile: 'D:\\keys\\allowed_signers'}),
      ],
      ['/home/vscode/.ssh/allowed_signers', undefined],
    );
  });
});
