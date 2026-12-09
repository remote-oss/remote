import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

const SOURCE = path.join(import.meta.dirname, '..', '..', 'src');

/** The text of the editor's wiring of the Install devcontainer CLI command: from the call that makes it to its end. */
function wiringText(): string {
  const text = readFileSync(path.join(SOURCE, 'extension.ts'), 'utf8');
  const start = text.indexOf('installUserCliCommandOf({');
  return text.slice(start, text.indexOf('\n      });', start));
}

/** The first name in `text` that tells a window's form, as a list of at most one. */
function formNamesIn(text: string): string[] {
  return (text.match(/remoteAuthority|remoteName/gu) ?? []).slice(0, 1);
}

describe('the install command does not depend on the window’s form', () => {
  it('F-1201 AC-16, AC-1 (c5186-converge): the command is the same in every remote form, dev container, SSH, WSL and tunnel; the tunnel and WSL forms are covered by convergence: the extension is ui-kind (the manifest row F-0101 BR-3), and neither the command’s folder nor its wiring reads the remote authority or the remote name', () => {
    const folder = path.join(SOURCE, 'cli-bin');
    deepStrictEqual(
      [
        ...readdirSync(folder).map(file =>
          formNamesIn(readFileSync(path.join(folder, file), 'utf8')),
        ),
        formNamesIn(wiringText()),
      ].filter(names => names.length > 0),
      [],
    );
  });

  it('F-1201 AC-16 (c5186-converge): the reading finds the wiring of the command, so an empty wiring cannot pass it', () => {
    deepStrictEqual(wiringText().includes('pathText: process.env.PATH'), true);
  });
});
