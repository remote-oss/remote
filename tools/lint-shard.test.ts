/**
 * @fileoverview lint-shard: one shard of `eslint .` (#4706), and every shard of CI's lint job in turn (#5513).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ESLint} from 'eslint';
import {
  ciLintShards,
  LINT_SHARD_USAGE,
  lintedFiles,
  lintEveryShard,
  lintShard,
  lintShardProgram,
  shardSpawner,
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

/** A workflow whose lint job runs `run` in each shard of `matrix`. */
function lintWorkflow(matrix: string, run: string): string {
  return `jobs:\n  lint:\n    name: lint\n    strategy:\n      matrix:\n        shard: ${matrix}\n    steps:\n      - run: ${run}\n`;
}

/** The text of the repository's ci.yml. */
function ciWorkflow(): string {
  return readFileSync(
    path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
    'utf8',
  );
}

describe('lint-shard --every (#5513)', () => {
  it("#5513: the shards are the ones ci.yml's lint job runs, 1 to the count its step names, never a list of their own; a lint job that names no single count is refused", () => {
    /** The shards of the workflow text as `index/count`, or the refusal's message. */
    function shardsOrRefusal(text: string): string[] | string {
      try {
        return ciLintShards(text).map(
          shard => `${String(shard.index)}/${String(shard.count)}`,
        );
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    }
    const refusal = "lint-shard: ci.yml's lint job names no single shard count";
    deepStrictEqual(
      [
        ciWorkflow(),
        lintWorkflow('[1, 2]', 'pnpm lint:shard --shard ${{ matrix.shard }}/2'),
        lintWorkflow('[1]', 'pnpm lint'),
        lintWorkflow(
          '[1, 2]',
          'pnpm lint:shard --shard ${{ matrix.shard }}/2 && pnpm x --shard ${{ matrix.shard }}/3',
        ),
        'jobs:\n  other:\n    steps:\n      - run: pnpm lint:shard --shard ${{ matrix.shard }}/3\n',
      ].map(shardsOrRefusal),
      [['1/3', '2/3', '3/3'], ['1/2', '2/2'], refusal, refusal, refusal],
    );
  });

  it("#5513: every shard runs in turn, whatever the one before it gave, with a line each; the exit code is the first failed shard's, 0 when none failed", () => {
    const text = lintWorkflow(
      '[1, 2, 3]',
      'pnpm lint:shard --shard ${{ matrix.shard }}/3',
    );
    deepStrictEqual(
      [
        [0, 0, 0],
        [0, 1, 0],
        [0, 134, 1],
      ].map(codes => {
        const started: string[] = [];
        const printed: string[] = [];
        const code = lintEveryShard(
          text,
          shard => {
            started.push(`${String(shard.index)}/${String(shard.count)}`);
            return codes[shard.index - 1] ?? 0;
          },
          line => printed.push(line),
        );
        return [code, started, printed.at(1)];
      }),
      [
        [0, ['1/3', '2/3', '3/3'], 'lint-shard: shard 2/3 exited 0'],
        [1, ['1/3', '2/3', '3/3'], 'lint-shard: shard 2/3 exited 1'],
        [134, ['1/3', '2/3', '3/3'], 'lint-shard: shard 2/3 exited 134'],
      ],
    );
  });

  it("#5513: the program with --every runs the shards of the folder's ci.yml; --every with more is the usage, exit 2", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-every-'));
    try {
      mkdirSync(path.join(folder, '.github', 'workflows'), {recursive: true});
      writeFileSync(
        path.join(folder, '.github', 'workflows', 'ci.yml'),
        lintWorkflow('[1, 2]', 'pnpm lint:shard --shard ${{ matrix.shard }}/2'),
      );
      const started: string[] = [];
      const printed: string[] = [];
      /** Records the shard and fails the second. */
      function runShard(shard: {index: number; count: number}): number {
        started.push(`${String(shard.index)}/${String(shard.count)}`);
        return shard.index === 2 ? 1 : 0;
      }
      deepStrictEqual(
        [
          await lintShardProgram(
            ['--every'],
            folder,
            line => printed.push(line),
            line => printed.push(line),
            runShard,
          ),
          await lintShardProgram(
            ['--every', 'more'],
            folder,
            line => printed.push(line),
            line => printed.push(line),
            runShard,
          ),
          started,
          printed,
        ],
        [
          1,
          2,
          ['1/2', '2/2'],
          [
            'lint-shard: shard 1/2 exited 0',
            'lint-shard: shard 2/2 exited 1',
            LINT_SHARD_USAGE,
          ],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it("#5513: a shard runs in a node process of its own with this process's node options and its --shard, and gives that process's exit code, 1 when a signal ends it", () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-spawn-'));
    try {
      const script = path.join(folder, 'shard.mjs');
      const record = path.join(folder, 'record.json');
      writeFileSync(
        script,
        `import {writeFileSync} from 'node:fs';\nconst shard = process.argv.slice(2);\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify({options: process.execArgv, shard}));\nif (shard[1] === '3/3') process.kill(process.pid, 'SIGKILL');\nprocess.exitCode = Number(shard[1]?.split('/')[0]);\n`,
      );
      const runShard = shardSpawner(script);
      const second = runShard({index: 2, count: 3});
      const recorded: unknown = JSON.parse(readFileSync(record, 'utf8'));
      deepStrictEqual(
        [second, recorded, runShard({index: 3, count: 3})],
        [2, {options: process.execArgv, shard: ['--shard', '2/3']}, 1],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it("#5513: pnpm lint lints through lint:shard --every, so with lint:shard's node options, and no longer runs eslint over the whole repository in one process", () => {
    const scripts = (
      JSON.parse(
        readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8'),
      ) as {scripts: Record<string, string>}
    ).scripts;
    deepStrictEqual(
      [
        scripts.lint,
        scripts['lint:shard']?.startsWith('node --max-old-space-size='),
      ],
      ['pnpm -s typecheck && pnpm -s lint:shard --every', true],
    );
  });
});
