import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(import.meta.dirname, '..', '..', '..');

/** The source files of Remote - SSH and of the libraries it is built from, under `packages/<folder>/src`. */
function sourceFiles(): string[] {
  return readdirSync(PACKAGES)
    .filter(folder => folder === 'remote-ssh' || folder.startsWith('lib-'))
    .flatMap(folder =>
      readdirSync(path.join(PACKAGES, folder, 'src'), {
        recursive: true,
        encoding: 'utf8',
      })
        .filter(file => file.endsWith('.ts'))
        .map(file => path.join(PACKAGES, folder, 'src', file)),
    );
}

describe('the URI handlers of Remote - SSH (F-2001 AC-29, card #3869)', () => {
  it('F-2001 AC-29: no source Remote - SSH is built from registers a URI handler, so an extension that stands down registers none either', () => {
    deepStrictEqual(
      sourceFiles()
        .filter(file =>
          readFileSync(file, 'utf8').includes('registerUriHandler'),
        )
        .map(file => path.relative(PACKAGES, file)),
      [],
    );
  });
});
