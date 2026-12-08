import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

const PACKAGES = path.join(import.meta.dirname, '..', '..', '..');

/** The source folders of the session hints and their store, and the file of the terminal's editor adapter: nothing in them may reach a network. */
const FOLDERS = [
  path.join(PACKAGES, 'lib-ssh', 'src', 'diagnostics'),
  path.join(PACKAGES, 'remote-ssh', 'src', 'diagnostics'),
];
const FILES = [
  path.join(PACKAGES, 'remote-ssh', 'src', 'troubleshooting-editor.ts'),
];

/** A way to reach a network: an import of a Node network module, or a call of `fetch`. */
const NETWORK = /from 'node:(?:http2?|https|net|tls|dgram|dns)'|\bfetch\(/u;

/**
 * A way to write a file or run a program: an import of Node's file system or child process, or of the libraries that
 * reach the SSH target (a type import reaches nothing).
 */
const WRITES =
  /^import (?!type\b)[^;]*from '(?:node:(?:fs|fs\/promises|child_process)|lib-server|lib-helper)'/mu;

/** The files of `folder` whose text reaches a network. */
function networkUsers(folder: string): string[] {
  return readdirSync(folder)
    .filter(file => file.endsWith('.ts'))
    .filter(file => NETWORK.test(readFileSync(path.join(folder, file), 'utf8')))
    .map(file => path.join(path.basename(path.dirname(folder)), file));
}

describe('the session hints send nothing online (F-2605)', () => {
  it('F-2605.AC-27: no source of the hints, their store or their terminal and its editor adapter imports a network module or calls fetch', () => {
    deepStrictEqual(
      [
        ...FOLDERS.flatMap(networkUsers),
        ...FILES.filter(file => NETWORK.test(readFileSync(file, 'utf8'))),
      ],
      [],
    );
  });

  it('F-2605.AC-27: the scan finds a network import and a fetch call, so it cannot pass by matching nothing', () => {
    deepStrictEqual(
      [
        "import {request} from 'node:https';",
        'await fetch(address);',
        "import {readFileSync} from 'node:fs';",
      ].map(text => NETWORK.test(text)),
      [true, true, false],
    );
  });

  it('F-2605.AC-27: no source of the hints, their store or their terminal and its editor adapter imports the file system, a child process or a library that reaches the SSH target', () => {
    const sources = [
      ...FOLDERS.flatMap(folder =>
        readdirSync(folder)
          .filter(file => file.endsWith('.ts'))
          .map(file => path.join(folder, file)),
      ),
      ...FILES,
    ];
    deepStrictEqual(
      sources
        .filter(file => WRITES.test(readFileSync(file, 'utf8')))
        .map(file => path.relative(PACKAGES, file)),
      [],
    );
  });

  it('F-2605.AC-27: the scan finds an import of the file system, of a child process and of a library that reaches the target, and not a type import', () => {
    deepStrictEqual(
      [
        "import {writeFileSync} from 'node:fs';",
        "import {spawn} from 'node:child_process';",
        "import {probe} from 'lib-server';",
        "import type {ProbedHost} from 'lib-server';",
        "import path from 'node:path';",
      ].map(text => WRITES.test(text)),
      [true, true, true, false, false],
    );
  });
});
