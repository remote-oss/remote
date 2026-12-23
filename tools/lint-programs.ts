/**
 * @fileoverview lint-programs: the TypeScript program each linted file is typed in, and lint shards made of whole
 * programs, so that no program opens in two shards (#5517).
 *
 *     node tools/lint-programs.ts <folder>     reads a JSON list of the folder's files on stdin, as lint-shard lints
 *                                               them, and prints a JSON object of each file's program
 *
 * A file's program is the tsconfig of the program the typed-lint project service opens for it, as typescript-eslint's
 * parser asks the service, written relative to the folder with `/` on every platform (#4778); '' is the default
 * program, for a file that no tsconfig's program owns.
 *
 * A shard's memory is the programs it opens, not its files (#5517): a shard of every count-th file opened 114 to 120 of
 * the repository's 151 programs and peaked at 3.2 to 3.4 GiB of its 4 GiB heap. So the shards are made of whole
 * programs, balanced by a declared cost, largest first, each into the shard that costs least so far.
 *
 * The lookup loads every program, about 2 GiB and half a minute for the repository, so lint-shard runs it in a node
 * process of its own, which has ended before a shard lints.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createProjectService} from '@typescript-eslint/project-service';
import typescript from 'typescript';
import {isMainModule} from './repository.ts';

/** The program of a file no tsconfig's program owns: the project service's default program. */
export const DEFAULT_PROGRAM = '';

/**
 * What a program costs a shard, in MiB, beyond its files: proteus's measurement on #5517 (comment 7972893262, main
 * 0a90914c2, shard 1/3 linted a file at a time with the heap read after a forced collection every 25 files). Its 64 new
 * acceptance-suite programs took the live heap from 1333 to 2263 MiB, about 14.5 MiB a program.
 */
export const PROGRAM_COST_MIB = 14.5;

/**
 * What a linted file costs a shard, in MiB, within a program already open: the same measurement, in which 100 more files
 * of remote-containers' product program took the live heap from 612 to 654 MiB, about 0.4 MiB a file.
 */
export const FILE_COST_MIB = 0.4;

/** A program and the linted files it owns, sorted. */
export interface Program {
  config: string;
  files: string[];
}

/** The declared cost of a program that owns `fileCount` linted files, in MiB. */
export function programCost(fileCount: number): number {
  return PROGRAM_COST_MIB + FILE_COST_MIB * fileCount;
}

/** The programs of `owners`, each file's program by the file, each with its files sorted, sorted by tsconfig. */
export function programsOf(owners: ReadonlyMap<string, string>): Program[] {
  const filesOf = new Map<string, string[]>();
  for (const [file, config] of owners) {
    filesOf.set(config, [...(filesOf.get(config) ?? []), file]);
  }
  return [...filesOf]
    .map(([config, files]) => ({config, files: files.sort()}))
    .sort((first, second) => (first.config < second.config ? -1 : 1));
}

/**
 * The files of each of `count` shards made of whole programs: the programs by their cost, largest first and ties by
 * tsconfig, each into the shard that costs least so far, ties to the lowest shard; each shard's files sorted.
 */
export function programShards(
  programs: readonly Program[],
  count: number,
): string[][] {
  const shards = [...Array(count).keys()].map(() => ({
    cost: 0,
    files: [] as string[],
  }));
  const largestFirst = [...programs].sort(
    (first, second) =>
      programCost(second.files.length) - programCost(first.files.length) ||
      (first.config < second.config ? -1 : 1),
  );
  for (const program of largestFirst) {
    const cheapest = shards.reduce((least, shard) =>
      shard.cost < least.cost ? shard : least,
    );
    cheapest.cost += programCost(program.files.length);
    cheapest.files.push(...program.files);
  }
  return shards.map(shard => shard.files.sort());
}

/** A file the project service opens, as tsserver's updateOpen command hands it. */
interface OpenFile {
  fileName: string;
  content: string;
  projectRootPath: string;
}

/**
 * The project service's batch open, applyChangesInOpenFiles: the method behind tsserver's updateOpen command, which
 * TypeScript doesn't declare. It gives each file its program and cleans up once, where openClientFile cleans up after
 * every file: half a minute for the repository's files, not over two.
 */
interface BatchOpen {
  applyChangesInOpenFiles(openFiles: Iterable<OpenFile>): void;
}

/** `service` with its batch open; throws when the TypeScript in use has none. */
export function withBatchOpen(service: object): BatchOpen {
  if (
    typeof (service as Partial<BatchOpen>).applyChangesInOpenFiles !==
    'function'
  ) {
    throw new Error(
      "lint-programs: this TypeScript's project service has no applyChangesInOpenFiles",
    );
  }
  return service as BatchOpen;
}

/**
 * Each of `files` of `root` (relative to it, written with `/`) by its program, from a project service of typescript-eslint
 * made as its parser makes it for `projectService: true`, with every file open at once; the tsconfig relative to `root`
 * with `/`, or DEFAULT_PROGRAM.
 */
export function programOwners(
  root: string,
  files: readonly string[],
): Map<string, string> {
  const {service} = createProjectService({options: {}, tsconfigRootDir: root});
  const absolute = files.map(file => path.join(root, file));
  withBatchOpen(service).applyChangesInOpenFiles(
    absolute.map(fileName => ({
      fileName,
      content: readFileSync(fileName, 'utf8'),
      projectRootPath: root,
    })),
  );
  return new Map(
    files.map((file, position) => {
      const project = service
        .getScriptInfo(absolute[position] ?? '')
        ?.getDefaultProject();
      const config =
        project instanceof typescript.server.ConfiguredProject
          ? path
              .relative(root, project.getConfigFilePath())
              .split(path.sep)
              .join('/')
          : DEFAULT_PROGRAM;
      return [file, config];
    }),
  );
}

/** The usage line. */
export const LINT_PROGRAMS_USAGE =
  'usage: node tools/lint-programs.ts <folder> < files.json';

if (isMainModule(import.meta.url)) {
  const [root, ...more] = process.argv.slice(2);
  if (root === undefined || more.length > 0) {
    console.error(LINT_PROGRAMS_USAGE);
    process.exitCode = 2;
  } else {
    const files = JSON.parse(readFileSync(0, 'utf8')) as string[];
    console.log(
      JSON.stringify(
        Object.fromEntries(programOwners(path.resolve(root), files)),
      ),
    );
  }
}
