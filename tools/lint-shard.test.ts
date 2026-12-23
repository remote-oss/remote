/**
 * @fileoverview lint-shard: one shard of `eslint .` (#4706), and every shard of CI's lint job in turn (#5513).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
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
  ownersFromFile,
  ownersInProcess,
  ownersOfText,
  shardFiles,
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

/**
 * The fixture's linted files by a program of three: a.js with the configuration, the dot file with the dot folder's, and
 * sub/b.mjs alone; so of two shards the first holds the first and third programs (a.js's error with them), the second
 * the dot files.
 */
const FIXTURE_OWNERS: Readonly<Record<string, string>> = {
  'a.js': 'one/tsconfig.json',
  'eslint.config.mjs': 'one/tsconfig.json',
  '.dotted.mjs': 'two/tsconfig.json',
  '.folder/g.js': 'two/tsconfig.json',
  'sub/b.mjs': 'three/tsconfig.json',
};

/** The lookup that gives FIXTURE_OWNERS, whatever it is asked. */
function fixtureOwners(): Map<string, string> {
  return new Map(Object.entries(FIXTURE_OWNERS));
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

  it("#5517: a shard lints whole programs, as the lookup gives each file's, and prints eslint's report; it gives 1 when a file has an error and 0 otherwise", async () => {
    deepStrictEqual(
      await withFixture(async folder => {
        const printed: string[] = [];
        /** Keeps a printed text. */
        function keep(text: string): void {
          printed.push(text);
        }
        const codes = [
          await lintShard(folder, {index: 1, count: 2}, keep, fixtureOwners),
          await lintShard(folder, {index: 2, count: 2}, keep, fixtureOwners),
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

  it("#4706, #5517: the program lints its shard of a folder, with the lookup's programs or those of the file --owners names; a wrong argument list prints the usage and exits 2, run as a program too, which never lints the repository's own files in a row", async () => {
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
        [
          [],
          ['--shard', '3/2'],
          ['--shard', '1/2', 'more'],
          ['--shard', '1/2', '--owners'],
          ['--shard', '1/2', '--owners', 'owners.json', 'more'],
        ].map(outcomeOf),
        await withFixture(async folder => {
          const printed: string[] = [];
          /** Keeps the first line of a printed text. */
          function keep(text: string): void {
            printed.push(text.split('\n')[0] ?? '');
          }
          const ownersFile = path.join(folder, 'owners.json');
          // One program for every file: the second shard is empty, and lints nothing rather than the whole folder.
          writeFileSync(
            ownersFile,
            JSON.stringify(
              Object.fromEntries(
                Object.keys(FIXTURE_OWNERS).map(file => [
                  file,
                  'one/tsconfig.json',
                ]),
              ),
            ),
          );
          /** Fails the row: the program should not ask the lookup. */
          function unasked(): Map<string, string> {
            throw new Error('the lookup was asked');
          }
          return [
            await lintShardProgram(
              ['--shard', '2/2'],
              folder,
              keep,
              keep,
              undefined,
              fixtureOwners,
            ),
            await lintShardProgram(
              ['--shard', '2/2', '--owners', ownersFile],
              folder,
              keep,
              keep,
              undefined,
              unasked,
            ),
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
          [2, LINT_SHARD_USAGE],
          [2, LINT_SHARD_USAGE],
        ],
        [
          0,
          0,
          2,
          2,
          [
            'lint-shard: 2 files of shard 2/2',
            'lint-shard: 0 files of shard 2/2',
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

  it("#5513, #5517: every shard runs in turn, each with the one programs' file, whatever the one before it gave, with a line each; the exit code is the first failed shard's, 0 when none failed", () => {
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
          (shard, ownersFile) => {
            started.push(
              `${String(shard.index)}/${String(shard.count)} ${ownersFile}`,
            );
            return codes[shard.index - 1] ?? 0;
          },
          line => printed.push(line),
          'owners.json',
        );
        return [code, started, printed.at(1)];
      }),
      [
        [
          0,
          ['1/3 owners.json', '2/3 owners.json', '3/3 owners.json'],
          'lint-shard: shard 2/3 exited 0',
        ],
        [
          1,
          ['1/3 owners.json', '2/3 owners.json', '3/3 owners.json'],
          'lint-shard: shard 2/3 exited 1',
        ],
        [
          134,
          ['1/3 owners.json', '2/3 owners.json', '3/3 owners.json'],
          'lint-shard: shard 2/3 exited 134',
        ],
      ],
    );
  });

  it("#5513, #5517: the program with --every asks the lookup once for the folder's linted files and runs the shards of its ci.yml, each with a file of those programs, removed after; --every with more is the usage, exit 2", async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-every-'));
    try {
      mkdirSync(path.join(folder, '.github', 'workflows'), {recursive: true});
      writeFileSync(
        path.join(folder, '.github', 'workflows', 'ci.yml'),
        lintWorkflow('[1, 2]', 'pnpm lint:shard --shard ${{ matrix.shard }}/2'),
      );
      writeFileSync(
        path.join(folder, 'eslint.config.mjs'),
        "export default [{files: ['**/*.js']}];\n",
      );
      writeFileSync(path.join(folder, 'a.js'), 'export const red = 1;\n');
      const started: string[] = [];
      const printed: string[] = [];
      const asked: string[][] = [];
      const ownersFiles = new Set<string>();
      /** Records the shard and its programs, and fails the second. */
      function runShard(
        shard: {index: number; count: number},
        ownersFile: string,
      ): number {
        ownersFiles.add(ownersFile);
        started.push(
          `${String(shard.index)}/${String(shard.count)} ${readFileSync(ownersFile, 'utf8')}`,
        );
        return shard.index === 2 ? 1 : 0;
      }
      /** Records what it was asked, and gives one program. */
      function ownersOf(
        root: string,
        files: readonly string[],
      ): Map<string, string> {
        asked.push([root === folder ? 'the folder' : root, ...files]);
        return new Map(files.map(file => [file, 'tsconfig.json']));
      }
      deepStrictEqual(
        [
          await lintShardProgram(
            ['--every'],
            folder,
            line => printed.push(line),
            line => printed.push(line),
            runShard,
            ownersOf,
          ),
          await lintShardProgram(
            ['--every', 'more'],
            folder,
            line => printed.push(line),
            line => printed.push(line),
            runShard,
            ownersOf,
          ),
          started,
          asked,
          ownersFiles.size,
          [...ownersFiles].some(file => existsSync(file)),
          printed,
        ],
        [
          1,
          2,
          [
            '1/2 {"a.js":"tsconfig.json","eslint.config.mjs":"tsconfig.json"}',
            '2/2 {"a.js":"tsconfig.json","eslint.config.mjs":"tsconfig.json"}',
          ],
          [['the folder', 'a.js', 'eslint.config.mjs']],
          1,
          false,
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

  it("#5513, #5517: a shard runs in a node process of its own with this process's node options, its --shard and --owners, and gives that process's exit code, 1 when a signal ends it", () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-spawn-'));
    try {
      const script = path.join(folder, 'shard.mjs');
      const record = path.join(folder, 'record.json');
      writeFileSync(
        script,
        `import {writeFileSync} from 'node:fs';\nconst shard = process.argv.slice(2);\nwriteFileSync(${JSON.stringify(record)}, JSON.stringify({options: process.execArgv, shard}));\nif (shard[1] === '3/3') process.kill(process.pid, 'SIGKILL');\nprocess.exitCode = Number(shard[1]?.split('/')[0]);\n`,
      );
      const runShard = shardSpawner(script);
      const second = runShard({index: 2, count: 3}, 'owners.json');
      const recorded: unknown = JSON.parse(readFileSync(record, 'utf8'));
      deepStrictEqual(
        [second, recorded, runShard({index: 3, count: 3}, 'owners.json')],
        [
          2,
          {
            options: process.execArgv,
            shard: ['--shard', '2/3', '--owners', 'owners.json'],
          },
          1,
        ],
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

describe("lint-shard's programs (#5517)", () => {
  it('#5517: a shard is refused when the programs do not name exactly the linted files, one missing or one more', () => {
    /** The refusal's message for `owners`, or the files of shard 1/1. */
    function filesOrRefusal(owners: Record<string, string>): string[] | string {
      try {
        return shardFiles(['a.ts', 'b.ts'], new Map(Object.entries(owners)), {
          index: 1,
          count: 1,
        });
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    }
    deepStrictEqual(
      [
        {'a.ts': 'one', 'b.ts': ''},
        {'a.ts': 'one'},
        {'a.ts': 'one', 'b.ts': 'one', 'c.ts': 'one'},
        {'a.ts': 'one', 'c.ts': 'one'},
      ].map(filesOrRefusal),
      [
        ['a.ts', 'b.ts'],
        "lint-shard: the programs don't name b.ts",
        "lint-shard: the programs name c.ts, which isn't linted",
        "lint-shard: the programs don't name b.ts",
      ],
    );
  });

  it("#5517: the programs' text is a JSON object of strings, read from a file as from the lookup's output; any other text is refused", () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-owners-'));
    try {
      const file = path.join(folder, 'owners.json');
      writeFileSync(file, '{"a.ts":"tsconfig.json","b.mjs":""}');
      /** The refusal's message for `text`. */
      function refusalOf(text: string): string {
        try {
          ownersOfText(text);
          return 'read';
        } catch (caught) {
          return caught instanceof Error ? caught.message : String(caught);
        }
      }
      const refusal = 'lint-shard: the programs are not an object of strings';
      deepStrictEqual(
        [
          [...ownersFromFile(file)('elsewhere', [])],
          ['[]', 'null', '"a"', '{"a.ts":1}'].map(refusalOf),
        ],
        [
          [
            ['a.ts', 'tsconfig.json'],
            ['b.mjs', ''],
          ],
          [refusal, refusal, refusal, refusal],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('#5517: the lookup runs lint-programs.ts in a node process of its own, handed the files on its input, and reads its output; a lookup process that fails is refused with its exit code and its error output', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-lookup-'));
    try {
      mkdirSync(path.join(folder, 'src'));
      writeFileSync(
        path.join(folder, 'tsconfig.json'),
        '{"include": ["src"]}\n',
      );
      writeFileSync(
        path.join(folder, 'src', 'a.ts'),
        'export const red = 1;\n',
      );
      writeFileSync(path.join(folder, 'b.ts'), 'export const green = 1;\n');
      const failing = path.join(folder, 'failing.mjs');
      writeFileSync(
        failing,
        "process.stderr.write('no programs');\nprocess.exitCode = 3;\n",
      );
      let refusal = '';
      try {
        ownersInProcess(failing)(folder, []);
      } catch (caught) {
        refusal = caught instanceof Error ? caught.message : String(caught);
      }
      deepStrictEqual(
        [[...ownersInProcess()(folder, ['src/a.ts', 'b.ts'])], refusal],
        [
          [
            ['src/a.ts', 'tsconfig.json'],
            ['b.ts', ''],
          ],
          "lint-shard: the programs' lookup exited 3: no programs",
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
