/**
 * @fileoverview lint-shard: one shard of `eslint .`, for the CI jobs that lint side by side (#4706); or every shard of
 * CI's lint job, one after another, for `pnpm lint` (#5513).
 *
 *     node tools/lint-shard.ts --shard <index>/<count>
 *     node tools/lint-shard.ts --every     each shard ci.yml's lint job runs, in turn, each in a process of its own
 *                                          with this one's node options (package.json's heap)
 *
 * One eslint process over the whole repository no longer fits the 4 GiB heap that a shard fits (#5513), so `pnpm lint`
 * lints the shards CI lints, read from ci.yml's lint job, and never a list of its own.
 *
 * The files are the ones `eslint .` lints: each JavaScript and TypeScript file under the repository that the
 * configuration does not ignore, written with `/` on every platform, sorted, and every count-th of them from the
 * index-th (coverage.ts's shardOf), so the shards together lint each file once, with the same configuration and its
 * typed rules, and a shard holds the same files on Windows as on Linux (#4778). It prints eslint's report and
 * exits as eslint does: 1 when a file has an error.
 */

import {spawnSync} from 'node:child_process';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ESLint} from 'eslint';
import {shardCountOf} from './check-ci-gate.ts';
import {type Shard, shardArgument, shardOf} from './coverage.ts';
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

/** Lints the shard `shard` of `root`'s files, prints eslint's report, and gives the exit code. */
export async function lintShard(
  root: string,
  shard: Shard,
  print: (text: string) => void,
): Promise<number> {
  const eslint = new ESLint({cwd: root});
  const files = shardOf(await lintedFiles(root, eslint), shard);
  const results = await eslint.lintFiles(files);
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
  'usage: node tools/lint-shard.ts --shard <index>/<count> | --every';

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

/** Lints `shard` in a process of its own and gives its exit code. */
export type ShardRunner = (shard: Shard) => number;

/**
 * The runner that lints a shard with `script` in a node process of its own, with this process's node options (the heap of
 * package.json's lint:shard), and gives the exit code: 1 when a signal ends the process.
 */
export function shardSpawner(script: string): ShardRunner {
  return shard =>
    spawnSync(
      process.execPath,
      [
        ...process.execArgv,
        script,
        '--shard',
        `${String(shard.index)}/${String(shard.count)}`,
      ],
      {stdio: 'inherit'},
    ).status ?? 1;
}

/**
 * Lints every shard of the lint job of ci.yml's text, one after another, each the one before it failed or not, and
 * prints a line for each; gives the first failed shard's exit code, or 0 when none failed.
 */
export function lintEveryShard(
  workflowText: string,
  runShard: ShardRunner,
  print: (text: string) => void,
): number {
  const codes = ciLintShards(workflowText).map(shard => {
    const code = runShard(shard);
    print(
      `lint-shard: shard ${String(shard.index)}/${String(shard.count)} exited ${String(code)}`,
    );
    return code;
  });
  return codes.find(code => code !== 0) ?? 0;
}

/**
 * The program with `commandArguments` in `root`: the shard's exit code, every shard's with `--every`, or 2 when the
 * arguments are not the usage's, whose line goes to `report`.
 */
export async function lintShardProgram(
  commandArguments: readonly string[],
  root: string,
  print: (text: string) => void,
  report: (text: string) => void,
  runShard: ShardRunner = shardSpawner(fileURLToPath(import.meta.url)),
): Promise<number> {
  if (commandArguments.length === 1 && commandArguments[0] === '--every') {
    return lintEveryShard(
      readFileSync(path.join(root, '.github', 'workflows', 'ci.yml'), 'utf8'),
      runShard,
      print,
    );
  }
  let shard: Shard | undefined;
  try {
    shard =
      commandArguments.length === 2
        ? shardArgument(commandArguments)
        : undefined;
  } catch {
    shard = undefined;
  }
  if (shard === undefined) {
    report(LINT_SHARD_USAGE);
    return 2;
  }
  return lintShard(root, shard, print);
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await lintShardProgram(
    process.argv.slice(2),
    REPOSITORY_ROOT,
    console.log,
    console.error,
  );
}
