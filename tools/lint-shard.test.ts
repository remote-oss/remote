/**
 * @fileoverview lint-shard: one shard of `eslint .` (#4706).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ESLint} from 'eslint';
import {
  LINT_SHARD_USAGE,
  lintedFiles,
  lintShard,
  lintShardProgram,
} from './lint-shard.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A folder of its own with a configuration that lints JavaScript, ignores `ignored/` and bans `var`. */
const FILES: Readonly<Record<string, string>> = {
  'eslint.config.mjs':
    "export default [{ignores: ['ignored/']}, {files: ['**/*.js', '**/*.mjs'], rules: {'no-var': 'error'}}];\n",
  'a.js': 'var red = 1;\nexport {red};\n',
  'sub/b.mjs': 'export const green = 1;\n',
  'c.ts': 'var unconfigured = 1;\n',
  'ignored/d.js': 'var ignored = 1;\n',
  'node_modules/e.js': 'var dependency = 1;\n',
  '.git/f.js': 'var internal = 1;\n',
  'notes.md': 'text\n',
  '.dotted.mjs': 'export const dotted = 1;\n',
  '.folder/g.js': 'export const inside = 1;\n',
};

/** The fixture's folder, removed after `body`. */
async function withFixture<Result>(
  body: (folder: string) => Promise<Result>,
): Promise<Result> {
  const folder = mkdtempSync(path.join(tmpdir(), 'lint-shard-'));
  try {
    for (const [name, text] of Object.entries(FILES)) {
      mkdirSync(path.dirname(path.join(folder, name)), {recursive: true});
      writeFileSync(path.join(folder, name), text);
    }
    return await body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

describe('lint-shard (#4706)', () => {
  it("#4706: the files are the ones the configuration lints, sorted, a dot file and a dot folder's included: not an ignored, an unconfigured, a dependency's or git's own file, nor another kind", async () => {
    deepStrictEqual(
      await withFixture(folder =>
        lintedFiles(folder, new ESLint({cwd: folder})),
      ),
      ['.dotted.mjs', '.folder/g.js', 'a.js', 'eslint.config.mjs', 'sub/b.mjs'],
    );
  });

  it("#4706: a shard lints every count-th file and prints eslint's report; it gives 1 when a file has an error and 0 otherwise", async () => {
    deepStrictEqual(
      await withFixture(async folder => {
        const printed: string[] = [];
        /** Keeps a printed text. */
        function keep(text: string): void {
          printed.push(text);
        }
        const codes = [
          await lintShard(folder, {index: 1, count: 2}, keep),
          await lintShard(folder, {index: 2, count: 2}, keep),
        ];
        return [
          codes,
          printed.map(text => text.split('\n')[0]),
          printed[0]?.includes('no-var'),
        ];
      }),
      [
        [1, 0],
        [
          'lint-shard: 3 files of shard 1/2',
          'lint-shard: 2 files of shard 2/2',
        ],
        true,
      ],
    );
  });

  it("#4706: the program lints its shard of a folder; a wrong argument list prints the usage and exits 2, run as a program too, which never lints the repository's own files in a row", async () => {
    /** The exit status of the program with `commandArguments`, and the first line of its output. */
    function outcomeOf(commandArguments: readonly string[]) {
      const result = spawnSync(
        'node',
        ['tools/lint-shard.ts', ...commandArguments],
        {cwd: REPOSITORY_ROOT, encoding: 'utf8'},
      );
      return [result.status, `${result.stderr}${result.stdout}`.split('\n')[0]];
    }
    deepStrictEqual(
      [
        [[], ['--shard', '3/2'], ['--shard', '1/2', 'more']].map(outcomeOf),
        await withFixture(async folder => {
          const printed: string[] = [];
          /** Keeps the first line of a printed text. */
          function keep(text: string): void {
            printed.push(text.split('\n')[0] ?? '');
          }
          return [
            await lintShardProgram(['--shard', '2/2'], folder, keep, keep),
            await lintShardProgram(['--shard'], folder, keep, keep),
            await lintShardProgram(['--shard', '3/2'], folder, keep, keep),
            printed,
          ];
        }),
      ],
      [
        [
          [2, LINT_SHARD_USAGE],
          [2, LINT_SHARD_USAGE],
          [2, LINT_SHARD_USAGE],
        ],
        [
          0,
          2,
          2,
          [
            'lint-shard: 2 files of shard 2/2',
            LINT_SHARD_USAGE,
            LINT_SHARD_USAGE,
          ],
        ],
      ],
    );
  });
});
