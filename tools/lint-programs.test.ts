/**
 * @fileoverview lint-programs: each linted file's TypeScript program, and lint shards made of whole programs (#5517).
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PROGRAM,
  FILE_COST_MIB,
  LINT_PROGRAMS_USAGE,
  type Program,
  PROGRAM_COST_MIB,
  programCost,
  programOwners,
  programShards,
  programsOf,
  withBatchOpen,
} from './lint-programs.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A program of `config` that owns `count` files, `<folder>/<n>.ts` with the config's folder. */
function programOf(config: string, count: number): Program {
  const folder = config === '' ? 'loose' : path.posix.dirname(config);
  return {
    config,
    files: [...Array(count).keys()].map(
      position => `${folder}/${String(position)}.ts`,
    ),
  };
}

/** The configs whose files each shard holds, sorted, and each shard's file count. */
function configsOf(
  programs: readonly Program[],
  shards: readonly string[][],
): Array<[string[], number]> {
  return shards.map(files => [
    programs
      .filter(program => program.files.some(file => files.includes(file)))
      .map(program => program.config)
      .sort(),
    files.length,
  ]);
}

/** Five programs: costs 18.5, 14.9, 14.9, 26.5 and 15.3 MiB. */
const FIVE: readonly Program[] = [
  programOf('a/tsconfig.json', 10),
  programOf('b/tsconfig.json', 1),
  programOf('c/tsconfig.json', 1),
  programOf('d/tsconfig.json', 30),
  programOf(DEFAULT_PROGRAM, 2),
];

/** Forty programs of 1 to 23 files. */
const FORTY: readonly Program[] = [...Array(40).keys()].map(position =>
  programOf(`p${String(position)}/tsconfig.json`, ((position * 7) % 23) + 1),
);

describe('lint-programs (#5517)', () => {
  it('#5517: a program costs its declared base and a declared cost a file, the measured 14.5 and 0.4 MiB', () => {
    deepStrictEqual(
      [PROGRAM_COST_MIB, FILE_COST_MIB, programCost(0), programCost(10)],
      [14.5, 0.4, 14.5, 18.5],
    );
  });

  it("#5517: the programs are the owners' configs, each with its files sorted, sorted by config, the default program first", () => {
    deepStrictEqual(
      programsOf(
        new Map([
          ['tools/b.ts', 'tools/tsconfig.json'],
          ['loose.mjs', DEFAULT_PROGRAM],
          ['packages/x/src/a.ts', 'packages/x/tsconfig.json'],
          ['tools/a.ts', 'tools/tsconfig.json'],
        ]),
      ),
      [
        {config: DEFAULT_PROGRAM, files: ['loose.mjs']},
        {config: 'packages/x/tsconfig.json', files: ['packages/x/src/a.ts']},
        {config: 'tools/tsconfig.json', files: ['tools/a.ts', 'tools/b.ts']},
      ],
    );
  });

  it('#5517: the greedy split on a fixed input: largest first, ties by config, each program into the cheapest shard so far, ties to the lowest shard', () => {
    // Two shards: d (26.5) to the first, a (18.5) to the second, the default (15.3) to the second (18.5 < 26.5),
    // b (14.9, before c) to the first (33.8 > 26.5), c to the second (41.4 > 33.8).
    // Three shards: d, a and the default open one each; b goes to the cheapest, the third (15.3); c to the second (18.5).
    deepStrictEqual(
      [
        configsOf(FIVE, programShards(FIVE, 2)),
        configsOf(FIVE, programShards(FIVE, 3)),
      ],
      [
        [
          [['b/tsconfig.json', 'd/tsconfig.json'], 31],
          [[DEFAULT_PROGRAM, 'a/tsconfig.json', 'c/tsconfig.json'], 13],
        ],
        [
          [['d/tsconfig.json'], 30],
          [['a/tsconfig.json', 'c/tsconfig.json'], 11],
          [[DEFAULT_PROGRAM, 'b/tsconfig.json'], 3],
        ],
      ],
    );
  });

  it('#5517: the split is deterministic: the same programs in any order, or the same owners in any order, give the same shards, each sorted', () => {
    const owners = FORTY.flatMap(program =>
      program.files.map(file => [file, program.config] as const),
    );
    const split = programShards(programsOf(new Map(owners)), 3);
    deepStrictEqual(
      [
        programShards([...FORTY].reverse(), 3),
        programShards(
          [...FORTY].sort((first, second) =>
            first.files.length % 5 < second.files.length % 5 ? -1 : 1,
          ),
          3,
        ),
        programShards(programsOf(new Map([...owners].reverse())), 3),
        split.map(files => [...files].sort()),
      ],
      [split, split, split, split],
    );
  });

  it('#5517: no program is in two shards and every file is in exactly one shard, of 1 to 5 shards, an empty shard when there are more shards than programs', () => {
    deepStrictEqual(
      [
        [1, 2, 3, 4, 5].map(count => {
          const shards = programShards(FORTY, count);
          const placed = shards.flat();
          return [
            shards.length,
            placed.length === new Set(placed).size,
            [...placed].sort(),
            FORTY.every(
              program =>
                shards.filter(files =>
                  program.files.some(file => files.includes(file)),
                ).length === 1,
            ),
          ];
        }),
        programShards([programOf('a/tsconfig.json', 2)], 2),
      ],
      [
        [1, 2, 3, 4, 5].map(count => [
          count,
          true,
          FORTY.flatMap(program => program.files).sort(),
          true,
        ]),
        [['a/0.ts', 'a/1.ts'], []],
      ],
    );
  });

  it("#5517: each file's program is the one the typed-lint project service opens for it, relative to the folder with /: a package's, its tests', or the default program for a file no tsconfig owns", () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-programs-'));
    try {
      for (const [name, text] of Object.entries({
        'tsconfig.json': '{"include": ["src"]}\n',
        'src/a.ts': 'export const red = 1;\n',
        'test/tsconfig.json': '{"include": ["."]}\n',
        'test/a.test.ts': 'export const green = 1;\n',
        'loose.ts': 'export const blue = 1;\n',
      })) {
        mkdirSync(path.dirname(path.join(folder, name)), {recursive: true});
        writeFileSync(path.join(folder, name), text);
      }
      deepStrictEqual(
        [...programOwners(folder, ['loose.ts', 'src/a.ts', 'test/a.test.ts'])],
        [
          ['loose.ts', DEFAULT_PROGRAM],
          ['src/a.ts', 'tsconfig.json'],
          ['test/a.test.ts', 'test/tsconfig.json'],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });

  it('#5517: a project service without applyChangesInOpenFiles is refused by name, and one with it is used as it is', () => {
    const batch = {applyChangesInOpenFiles: () => undefined};
    /** The refusal's message for `service`, or whether it came back as it is. */
    function usedOrRefusal(service: object): boolean | string {
      try {
        return withBatchOpen(service) === service;
      } catch (caught) {
        return caught instanceof Error ? caught.message : String(caught);
      }
    }
    deepStrictEqual(
      [{}, {applyChangesInOpenFiles: 'not a function'}, batch].map(
        usedOrRefusal,
      ),
      [
        "lint-programs: this TypeScript's project service has no applyChangesInOpenFiles",
        "lint-programs: this TypeScript's project service has no applyChangesInOpenFiles",
        true,
      ],
    );
  });

  it('#5517: as a program it reads the files on its input and prints their programs as a JSON object; no folder or more than one is the usage, exit 2', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'lint-programs-'));
    try {
      writeFileSync(path.join(folder, 'tsconfig.json'), '{}\n');
      writeFileSync(path.join(folder, 'a.ts'), 'export const red = 1;\n');
      /** The exit status and output of the program with `commandArguments` and `input`. */
      function outcomeOf(commandArguments: readonly string[], input: string) {
        const result = spawnSync(
          'node',
          ['tools/lint-programs.ts', ...commandArguments],
          {cwd: REPOSITORY_ROOT, encoding: 'utf8', input},
        );
        return [result.status, `${result.stderr}${result.stdout}`.trim()];
      }
      deepStrictEqual(
        [
          outcomeOf([folder], '["a.ts"]'),
          outcomeOf([], '[]'),
          outcomeOf([folder, 'more'], '[]'),
        ],
        [
          [0, '{"a.ts":"tsconfig.json"}'],
          [2, LINT_PROGRAMS_USAGE],
          [2, LINT_PROGRAMS_USAGE],
        ],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
