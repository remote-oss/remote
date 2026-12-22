/**
 * @fileoverview mocha-shard: one shard of a mocha run's test files (#4706).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  configurationOptions,
  MOCHA_SHARD_USAGE,
  mochaArguments,
  mochaRequestOf,
  testFiles,
} from './mocha-shard.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A folder holding `files` (path to text), removed after `body`. */
function withFiles<Result>(
  files: Readonly<Record<string, string>>,
  body: (folder: string) => Result,
): Result {
  const folder = mkdtempSync(path.join(tmpdir(), 'mocha-shard-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(folder, name)), {recursive: true});
      writeFileSync(path.join(folder, name), text);
    }
    return body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

describe('mocha-shard (#4706)', () => {
  it('#4706: the request is the shard, the --files globs after it and the arguments after --; any other list is none', () => {
    deepStrictEqual(
      [
        ['--shard', '1/2'],
        [
          '--shard',
          '2/3',
          '--files',
          'a/*.ts',
          '--files',
          'b/*.ts',
          '--',
          '--parallel',
          '--jobs',
          '4',
        ],
        ['--shard', '3/2'],
        ['--shard'],
        [],
        ['--files', 'a/*.ts'],
        ['--shard', '1/2', '--files'],
        ['--shard', '1/2', '--bail'],
        ['x', '--shard', '1/2'],
      ].map(mochaRequestOf),
      [
        {shard: {index: 1, count: 2}, globs: [], passed: []},
        {
          shard: {index: 2, count: 3},
          globs: ['a/*.ts', 'b/*.ts'],
          passed: ['--parallel', '--jobs', '4'],
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it("#4706: a configuration's entries other than its list of test files become mocha's options: a list per value, a flag per boolean, a value", () => {
    deepStrictEqual(
      configurationOptions({
        spec: ['tools/**/*.test.ts'],
        extension: ['ts'],
        timeout: 10000,
        require: ['one.ts', 'two.ts'],
        bail: true,
        color: false,
      }),
      [
        '--extension',
        'ts',
        '--timeout=10000',
        '--require',
        'one.ts',
        '--require',
        'two.ts',
        '--bail',
        '--no-color',
      ],
    );
  });

  it("#4706: the files are the globs' matches, each once and sorted; a shard takes every count-th, with the configuration's options only for its own list", () => {
    const files = {
      '.mocharc.json': JSON.stringify({
        spec: ['suite/*.test.ts'],
        extension: ['ts'],
        timeout: 5,
      }),
      'suite/c.test.ts': '',
      'suite/a.test.ts': '',
      'suite/b.test.ts': '',
      'other/d.test.ts': '',
    };
    deepStrictEqual(
      withFiles(files, folder => [
        testFiles(folder, ['suite/*.test.ts', '**/a.test.ts']),
        mochaArguments(folder, {
          shard: {index: 2, count: 2},
          globs: [],
          passed: ['--bail'],
        }),
        mochaArguments(folder, {
          shard: {index: 1, count: 2},
          globs: ['other/*.test.ts', 'suite/c.test.ts'],
          passed: [],
        }),
      ]),
      [
        ['suite/a.test.ts', 'suite/b.test.ts', 'suite/c.test.ts'],
        [
          '--no-config',
          '--extension',
          'ts',
          '--timeout=5',
          '--bail',
          'suite/b.test.ts',
        ],
        ['--no-config', 'other/d.test.ts'],
      ],
    );
  });

  it('#4706: a configuration without a list of test files runs no file', () => {
    deepStrictEqual(
      withFiles({'.mocharc.json': '{"timeout": 5}'}, folder =>
        mochaArguments(folder, {
          shard: {index: 1, count: 1},
          globs: [],
          passed: [],
        }),
      ),
      ['--no-config', '--timeout=5'],
    );
  });

  it('#4706: the program runs its shard and exits 0 when it passes and 1 when it fails; a wrong argument list prints the usage and exits 2', () => {
    /** The exit status of the program with `commandArguments`, and the first line of its stderr. */
    function outcomeOf(commandArguments: readonly string[]) {
      const result = spawnSync(
        'node',
        ['tools/mocha-shard.ts', ...commandArguments],
        {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
      );
      return [result.status, result.stderr.split('\n')[0]];
    }
    deepStrictEqual(
      withFiles(
        {
          'passes.test.ts': "it('passes', () => {});\n",
          'fails.test.ts': "it('fails', () => { throw new Error('red'); });\n",
        },
        folder =>
          [
            ['--shard', '1/1', '--files', path.join(folder, 'passes.test.ts')],
            ['--shard', '1/1', '--files', path.join(folder, 'fails.test.ts')],
            ['--shard', '0/1'],
          ].map(commandArguments =>
            outcomeOf([...commandArguments, '--', '--extension', 'ts']),
          ),
      ),
      [
        [0, ''],
        [1, ''],
        [2, MOCHA_SHARD_USAGE],
      ],
    );
  });
});
