import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

const SOURCE = path.join(import.meta.dirname, '..', '..', 'src');

/** The text of the editor's wiring of the Install devcontainer CLI command: from the folder it works in to the end of the call that makes it. */
function wiringText(): string {
  const text = readFileSync(path.join(SOURCE, 'extension.ts'), 'utf8');
  const start = text.indexOf('const cliBinFolder = cliBinFolderOf(');
  return text.slice(start, text.indexOf('\n      });', start));
}

/** The first name in `text` that tells a window's form, as a list of at most one. */
function formNamesIn(text: string): string[] {
  return (text.match(/remoteAuthority|remoteName/gu) ?? []).slice(0, 1);
}

describe('the install command does not depend on the window’s form', () => {
  it('F-1201 AC-16 (c5186-converge-guard): the command is ui-kind and the same in every remote form (WSL and tunnel by convergence, manifest row F-0101.BR-3): no source of cli-bin and not the command’s wiring names the window’s form, and the reading finds that wiring, so an empty one cannot pass', () => {
    const folder = path.join(SOURCE, 'cli-bin');
    deepStrictEqual(
      [
        [
          ...readdirSync(folder).map(file =>
            formNamesIn(readFileSync(path.join(folder, file), 'utf8')),
          ),
          formNamesIn(wiringText()),
        ].filter(names => names.length > 0),
        wiringText().includes('pathText: process.env.PATH'),
      ],
      [[], true],
    );
  });
});
