/**
 * @fileoverview lint-shard: one shard of `eslint .`, for the CI jobs that lint side by side (#4706).
 *
 *     node tools/lint-shard.ts --shard <index>/<count>
 *
 * The files are the ones `eslint .` lints: each JavaScript and TypeScript file under the repository that the
 * configuration does not ignore, written with `/` on every platform, sorted, and every count-th of them from the
 * index-th (coverage.ts's shardOf), so the shards together lint each file once, with the same configuration and its
 * typed rules, and a shard holds the same files on Windows as on Linux (#4778). It prints eslint's report and
 * exits as eslint does: 1 when a file has an error.
 */

import {readdirSync} from 'node:fs';
import path from 'node:path';
import {ESLint} from 'eslint';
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
  'usage: node tools/lint-shard.ts --shard <index>/<count>';

/**
 * The program with `commandArguments` in `root`: the shard's exit code, or 2 when the arguments are not the usage's,
 * whose line goes to `report`.
 */
export async function lintShardProgram(
  commandArguments: readonly string[],
  root: string,
  print: (text: string) => void,
  report: (text: string) => void,
): Promise<number> {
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
