/**
 * @fileoverview lint-shard: one shard of `eslint .`, for the CI jobs that lint side by side (#4706); or every shard of
 * CI's lint job, one after another, for `pnpm lint` (#5513).
 *
 *     node tools/lint-shard.ts --shard <index>/<count> [--owners <file>]
 *     node tools/lint-shard.ts --every     each shard ci.yml's lint job runs, in turn, each in a process of its own
 *                                          with this one's node options (package.json's heap)
 *
 * One eslint process over the whole repository no longer fits the 4 GiB heap that a shard fits (#5513), so `pnpm lint`
 * lints the shards CI lints, read from ci.yml's lint job, and never a list of its own.
 *
 * The files are the ones `eslint .` lints: each JavaScript and TypeScript file under the repository that the
 * configuration does not ignore, written with `/` on every platform and sorted. A shard is made of whole TypeScript
 * programs, each file's program as the typed-lint project service gives it (lint-programs.ts, #5517), so no program
 * opens in two shards, the shards together lint each file once with the same configuration and its typed rules, and a
 * shard holds the same files on Windows as on Linux (#4778). The programs come from a node process of its own, which
 * has ended before the shard lints; --owners reads them from a file that process wrote (as --every hands each shard),
 * a JSON object of each file's program. It prints eslint's report and exits as eslint does: 1 when a file has an error.
 */

import {spawnSync} from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ESLint} from 'eslint';
import {shardCountOf} from './check-ci-gate.ts';
import {type Shard, shardArgument} from './coverage.ts';
import {programShards, programsOf} from './lint-programs.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The files eslint lints by their extension: JavaScript and TypeScript in each of their forms. */
const LINTED = /\.(?:[cm]?[jt]s|tsx)$/;

/** The folders the walk skips: what the configuration ignores anyway, or git's own. */
const SKIPPED = new Set(['node_modules', '.git', '.vscode-test', '.tsc']);

/**
 * The JavaScript and TypeScript files in `folder` of `root` and below it, dot files included, but for SKIPPED, each
 * relative to `root` and written with `/`.
 */
function candidatesIn(root: string, folder: string): string[] {
  return readdirSync(path.join(root, folder), {withFileTypes: true}).flatMap(
    entry => {
      const relative = path.posix.join(folder, entry.name);
      if (entry.isDirectory()) {
        return SKIPPED.has(entry.name) ? [] : candidatesIn(root, relative);
      }
      return entry.isFile() && LINTED.test(entry.name) ? [relative] : [];
    },
  );
}

/** The files under `root` that `eslint` would lint, relative to `root` and written with `/`, sorted. */
export async function lintedFiles(
  root: string,
  eslint: ESLint,
): Promise<string[]> {
  const candidates = candidatesIn(root, '');
  const ignored = await Promise.all(
    candidates.map(file => eslint.isPathIgnored(path.join(root, file))),
  );
  return candidates.filter((file, position) => !ignored[position]).sort();
}

/** Each of `files` of `root` (relative to it, written with `/`) by its program's tsconfig, '' for the default program. */
export type OwnersLookup = (
  root: string,
  files: readonly string[],
) => Map<string, string>;

/** The programs of a JSON object of each file's program, as lint-programs.ts prints it; throws on any other text. */
export function ownersOfText(text: string): Map<string, string> {
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    !Object.values(parsed).every(config => typeof config === 'string')
  ) {
    throw new Error('lint-shard: the programs are not an object of strings');
  }
  return new Map(Object.entries(parsed as Record<string, string>));
}

/** The script that prints each file's program, in a node process of its own. */
const LINT_PROGRAMS_SCRIPT = fileURLToPath(
  new URL('lint-programs.ts', import.meta.url),
);

/**
 * The lookup that asks `script` (lint-programs.ts) in a node process of its own, with this process's node options, so
 * the programs the lookup loads are gone before a shard lints; throws when that process fails.
 */
export function ownersInProcess(script = LINT_PROGRAMS_SCRIPT): OwnersLookup {
  return (root, files) => {
    const result = spawnSync(
      process.execPath,
      [...process.execArgv, script, root],
      {
        input: JSON.stringify(files),
        encoding: 'utf8',
        maxBuffer: 256 * 2 ** 20,
      },
    );
    if (result.status !== 0) {
      throw new Error(
        `lint-shard: the programs' lookup exited ${String(result.status)}: ${result.stderr}`,
      );
    }
    return ownersOfText(result.stdout);
  };
}

/** The lookup that reads the programs from `file`, as an earlier lookup wrote them. */
export function ownersFromFile(file: string): OwnersLookup {
  return () => ownersOfText(readFileSync(file, 'utf8'));
}

/**
 * The files of shard `shard` of `files`, made of whole programs by `owners`; throws when `owners` does not give a
 * program for exactly `files`.
 */
export function shardFiles(
  files: readonly string[],
  owners: ReadonlyMap<string, string>,
  shard: Shard,
): string[] {
  const missing = files.find(file => !owners.has(file));
  if (missing !== undefined) {
    throw new Error(`lint-shard: the programs don't name ${missing}`);
  }
  const linted = new Set(files);
  const unlinted = [...owners.keys()].find(file => !linted.has(file));
  if (unlinted !== undefined) {
    throw new Error(
      `lint-shard: the programs name ${unlinted}, which isn't linted`,
    );
  }
  return programShards(programsOf(owners), shard.count)[shard.index - 1] ?? [];
}

/** Lints the shard `shard` of `root`'s files, prints eslint's report, and gives the exit code. */
export async function lintShard(
  root: string,
  shard: Shard,
  print: (text: string) => void,
  ownersOf: OwnersLookup = ownersInProcess(),
): Promise<number> {
  const eslint = new ESLint({cwd: root});
  const linted = await lintedFiles(root, eslint);
  const files = shardFiles(linted, ownersOf(root, linted), shard);
  // An empty list would have eslint lint the whole folder.
  const results = files.length === 0 ? [] : await eslint.lintFiles(files);
  const formatter = await eslint.loadFormatter('stylish');
  print(
    `lint-shard: ${String(files.length)} files of shard ${String(shard.index)}/${String(shard.count)}\n${await formatter.format(results)}`,
  );
  return results.some(
    result => result.errorCount > 0 || result.fatalErrorCount > 0,
  )
    ? 1
    : 0;
}

/** The usage line. */
export const LINT_SHARD_USAGE =
  'usage: node tools/lint-shard.ts --shard <index>/<count> [--owners <file>] | --every';

/** The shards of the lint job of ci.yml's text: 1 to the count its step names. Throws when it names no single count. */
export function ciLintShards(workflowText: string): Shard[] {
  const count = shardCountOf(workflowText, 'lint');
  if (count === undefined) {
    throw new Error(
      "lint-shard: ci.yml's lint job names no single shard count",
    );
  }
  return [...Array(count).keys()].map(index => ({index: index + 1, count}));
}

/** Lints `shard` in a process of its own, with the programs read from `ownersFile`, and gives its exit code. */
export type ShardRunner = (shard: Shard, ownersFile: string) => number;

/**
 * The runner that lints a shard with `script` in a node process of its own, with this process's node options (the heap of
 * package.json's lint:shard) and the programs read from the file it is given, and gives the exit code: 1 when a signal
 * ends the process.
 */
export function shardSpawner(script: string): ShardRunner {
  return (shard, ownersFile) =>
    spawnSync(
      process.execPath,
      [
        ...process.execArgv,
        script,
        '--shard',
        `${String(shard.index)}/${String(shard.count)}`,
        '--owners',
        ownersFile,
      ],
      {stdio: 'inherit'},
    ).status ?? 1;
}

/**
 * Lints every shard of the lint job of ci.yml's text, one after another, each the one before it failed or not, each with
 * the programs of `ownersFile`, and prints a line for each; gives the first failed shard's exit code, or 0 when none
 * failed.
 */
export function lintEveryShard(
  workflowText: string,
  runShard: ShardRunner,
  print: (text: string) => void,
  ownersFile: string,
): number {
  const codes = ciLintShards(workflowText).map(shard => {
    const code = runShard(shard, ownersFile);
    print(
      `lint-shard: shard ${String(shard.index)}/${String(shard.count)} exited ${String(code)}`,
    );
    return code;
  });
  return codes.find(code => code !== 0) ?? 0;
}

/**
 * Lints every shard of ci.yml's lint job in `root` with `runShard`, the programs' lookup asked once for all of them and
 * written to a file of its own, which each shard reads and which is removed after the last one.
 */
async function lintEveryShardOf(
  root: string,
  print: (text: string) => void,
  ownersOf: OwnersLookup,
  runShard: ShardRunner,
): Promise<number> {
  const workflowText = readFileSync(
    path.join(root, '.github', 'workflows', 'ci.yml'),
    'utf8',
  );
  const linted = await lintedFiles(root, new ESLint({cwd: root}));
  const folder = mkdtempSync(path.join(tmpdir(), 'lint-shard-owners-'));
  try {
    const ownersFile = path.join(folder, 'owners.json');
    writeFileSync(
      ownersFile,
      JSON.stringify(Object.fromEntries(ownersOf(root, linted))),
    );
    return lintEveryShard(workflowText, runShard, print, ownersFile);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The shard and the programs' file of `--shard <index>/<count> [--owners <file>]`; undefined for any other list. */
function shardArguments(
  commandArguments: readonly string[],
): {shard: Shard; ownersFile: string | undefined} | undefined {
  const [flag, spec, ownersFlag, ownersFile, ...more] = commandArguments;
  const withOwners = ownersFlag === '--owners' && ownersFile !== undefined;
  if (
    flag !== '--shard' ||
    spec === undefined ||
    more.length > 0 ||
    (ownersFlag !== undefined && !withOwners)
  ) {
    return undefined;
  }
  try {
    const shard = shardArgument([flag, spec]);
    return shard === undefined ? undefined : {shard, ownersFile};
  } catch {
    return undefined;
  }
}

/**
 * The program with `commandArguments` in `root`: the shard's exit code, every shard's with `--every`, or 2 when the
 * arguments are not the usage's, whose line goes to `report`. Each file's program comes from `ownersOf`, or from the
 * file `--owners` names.
 */
export async function lintShardProgram(
  commandArguments: readonly string[],
  root: string,
  print: (text: string) => void,
  report: (text: string) => void,
  runShard: ShardRunner = shardSpawner(fileURLToPath(import.meta.url)),
  ownersOf: OwnersLookup = ownersInProcess(),
): Promise<number> {
  if (commandArguments.length === 1 && commandArguments[0] === '--every') {
    return lintEveryShardOf(root, print, ownersOf, runShard);
  }
  const parsed = shardArguments(commandArguments);
  if (parsed === undefined) {
    report(LINT_SHARD_USAGE);
    return 2;
  }
  return lintShard(
    root,
    parsed.shard,
    print,
    parsed.ownersFile === undefined
      ? ownersOf
      : ownersFromFile(parsed.ownersFile),
  );
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await lintShardProgram(
    process.argv.slice(2),
    REPOSITORY_ROOT,
    console.log,
    console.error,
  );
}
