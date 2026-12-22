/**
 * @fileoverview mocha-shard: one shard of a mocha run's test files, for the CI jobs that run them side by side (#4706).
 *
 * MOCHA_SHARD_USAGE names its arguments. The test files are those the command's globs match, or those of
 * `.mocharc.json`'s own list when the command names none, written with `/` on every platform as the globs are, sorted,
 * and every count-th of them from the index-th (coverage.ts's shardOf), so the shards together run each file once and
 * a shard holds the same files on Windows as on Linux (#4778). Mocha runs with `--no-config`: with the other
 * options of `.mocharc.json` when the files are the configuration's, as `pnpm test:unit` runs, and with none when they
 * are the command's own, as a `mocha --no-config` script with its own globs runs; the arguments after `--` follow.
 */

import {spawnSync} from 'node:child_process';
import {globSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {type Shard, shardArgument, shardOf} from './coverage.ts';
import {isMainModule, REPOSITORY_ROOT, resolveBinary} from './repository.ts';

/** What the command asks for: its shard, its own test-file globs (none for the configuration's), and mocha's arguments. */
export interface MochaRequest {
  shard: Shard;
  globs: string[];
  passed: string[];
}

/** The usage line. */
export const MOCHA_SHARD_USAGE =
  'usage: node tools/mocha-shard.ts --shard <index>/<count> [--files <glob>]... [-- <mocha argument>...]';

/** The request of `commandArguments`, or nothing when they are not the usage's. */
export function mochaRequestOf(
  commandArguments: readonly string[],
): MochaRequest | undefined {
  const separator = commandArguments.indexOf('--');
  const own =
    separator === -1 ? commandArguments : commandArguments.slice(0, separator);
  let shard: Shard | undefined;
  try {
    shard = shardArgument(own);
  } catch {
    return undefined;
  }
  const globs: string[] = [];
  for (let position = 2; position < own.length; position += 2) {
    const glob = own[position + 1];
    if (own[position] !== '--files' || glob === undefined) {
      return undefined;
    }
    globs.push(glob);
  }
  return shard === undefined
    ? undefined
    : {
        shard,
        globs,
        passed: separator === -1 ? [] : commandArguments.slice(separator + 1),
      };
}

/** Mocha's command-line options for the entries of a configuration other than its list of test files. */
export function configurationOptions(
  configuration: Readonly<Record<string, unknown>>,
): string[] {
  return Object.entries(configuration)
    .filter(([name]) => name !== 'spec')
    .flatMap(([name, value]) => {
      if (Array.isArray(value)) {
        return value.flatMap(each => [`--${name}`, String(each)]);
      }
      if (typeof value === 'boolean') {
        return [value ? `--${name}` : `--no-${name}`];
      }
      return [`--${name}=${String(value)}`];
    });
}

/** The test files the `globs` match under `root`, relative to it and written with `/`, each once, sorted. */
export function testFiles(root: string, globs: readonly string[]): string[] {
  return [
    ...new Set(
      globs.flatMap(glob =>
        globSync(glob, {cwd: root}).map(file => file.split(path.sep).join('/')),
      ),
    ),
  ].sort();
}

/** Mocha's arguments for `request` in `root`, after the shard's files are chosen. */
export function mochaArguments(root: string, request: MochaRequest): string[] {
  const configuration = JSON.parse(
    readFileSync(path.join(root, '.mocharc.json'), 'utf8'),
  ) as {spec?: string[]} & Record<string, unknown>;
  const own = request.globs.length > 0;
  return [
    '--no-config',
    ...(own ? [] : configurationOptions(configuration)),
    ...request.passed,
    ...shardOf(
      testFiles(root, own ? request.globs : (configuration.spec ?? [])),
      request.shard,
    ),
  ];
}

if (isMainModule(import.meta.url)) {
  const request = mochaRequestOf(process.argv.slice(2));
  if (request === undefined) {
    console.error(MOCHA_SHARD_USAGE);
    process.exitCode = 2;
  } else {
    const run = spawnSync(
      process.execPath,
      [
        resolveBinary('mocha/bin/mocha.js'),
        ...mochaArguments(REPOSITORY_ROOT, request),
      ],
      {cwd: REPOSITORY_ROOT, stdio: 'inherit'},
    );
    process.exitCode = run.status === 0 ? 0 : 1;
  }
}
