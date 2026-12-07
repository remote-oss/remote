/**
 * @fileoverview identifiers: writes each package's generated identifier table and runs the CI check
 * `identifiers` (ADR draft "Identifier tables", decisions 2 and 5).
 *
 *     node tools/identifiers.ts                    write packages/<x>/src/identifiers.generated.ts
 *     node tools/identifiers.ts --check             check the sources of every package
 *     node tools/identifiers.ts --consumed          check what production source consumes
 *     node tools/identifiers.ts --consumed --release <package>   the tag run of <package>: its allowlist entries
 *                                                    and its workspace libraries' must be wired
 *     node tools/identifiers.ts --consumed --release   the same over every package (manual use)
 *
 * An extension package with a src/ folder must have identifiers.json and gets a table; one whose kinds are all
 * empty gets none. Libraries have neither. The check applies the rules of tools/identifier-rules.ts to every package
 * with identifiers.json. The manifest is held to the identifier lists of tools/identifier-reference.ts: the
 * surfaces the catalogue records for the package, the published inventory the package ships when one exists, and
 * the invented ledger of its identifiers.json.
 */

import {readFileSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {format, resolveConfig} from 'prettier';
import {referenceIdentifiers} from './identifier-reference.ts';
import {
  checkPackageRules,
  manifestReferenceProblems,
} from './identifier-rules.ts';
import {
  DECLARED_FILE,
  needsIdentifiers,
  readPackageSources,
  type PackageSources,
} from './identifier-sources.ts';
import {TABLE_FILE, tableSource} from './identifier-table.ts';
import {
  isMainModule,
  messageOf,
  packageFolders,
  REPOSITORY_ROOT,
} from './repository.ts';
import {
  checkConsumption,
  parseAllowlist,
  type AllowlistEntry,
  type ReleaseScope,
} from './identifier-consumption.ts';

/** The check's result over the repository. */
export interface IdentifierReport {
  problems: string[];
  notes: string[];
}

const REFERENCE_NOTE =
  "every manifest identifier is the reference's (the catalogue, joined by the package's published inventory test/fixtures/identity-inventory.json where one ships) or in the invented ledger";

const MISSING_DECLARED = `${DECLARED_FILE} is missing; an extension with src/ needs one`;

/** The sources of a package with code; throws when its identifiers.json is missing. */
function sourcesWithDeclared(root: string, folder: string): PackageSources {
  const {manifest, declared} = readPackageSources(root, folder);
  if (declared === undefined) {
    throw new Error(MISSING_DECLARED);
  }
  return {folder, manifest, declared};
}

async function formattedTable(file: string, source: string): Promise<string> {
  const settings = await resolveConfig(file, {
    config: path.join(REPOSITORY_ROOT, 'prettier.config.ts'),
  });
  return format(source, {...settings, filepath: file});
}

/**
 * Writes the table of every extension package with src/ under `<root>/packages`, removes a table whose kinds are now all
 * empty, and returns one line per such package. Throws on the first package whose sources cannot be read.
 */
export async function generateTables(root: string): Promise<string[]> {
  const outcomes: string[] = [];
  for (const folder of packageFolders(root)) {
    const directory = path.join(root, 'packages', folder);
    if (!needsIdentifiers(directory)) {
      continue;
    }
    let source: string | undefined;
    try {
      source = tableSource(sourcesWithDeclared(root, folder));
    } catch (error) {
      throw new Error(`packages/${folder}: ${messageOf(error)}`, {
        cause: error,
      });
    }
    const file = path.join(directory, TABLE_FILE);
    if (source === undefined) {
      rmSync(file, {force: true});
      outcomes.push(`${folder}: no identifiers, no table`);
    } else {
      writeFileSync(file, await formattedTable(file, source));
      outcomes.push(`${folder}: ${TABLE_FILE}`);
    }
  }
  return outcomes;
}

/** Checks the identifier sources of every package under `<root>/packages`. */
export function checkIdentifiers(root: string): IdentifierReport {
  const problems: string[] = [];
  const notes: string[] = [REFERENCE_NOTE];
  for (const folder of packageFolders(root)) {
    try {
      const {manifest, declared} = readPackageSources(root, folder);
      if (declared === undefined) {
        if (needsIdentifiers(path.join(root, 'packages', folder))) {
          problems.push(`packages/${folder}: ${MISSING_DECLARED}`);
        }
        continue;
      }
      const outcome = checkPackageRules({folder, manifest, declared});
      problems.push(
        ...outcome.problems.map(text => `packages/${folder}: ${text}`),
      );
      notes.push(...outcome.notes.map(text => `packages/${folder}: ${text}`));
      problems.push(
        ...manifestReferenceProblems(
          {folder, manifest, declared},
          referenceIdentifiers(root, folder),
        ).map(text => `packages/${folder}: ${text}`),
      );
    } catch (error) {
      problems.push(`packages/${folder}: ${messageOf(error)}`);
    }
  }
  return {problems, notes};
}

const ALLOWLIST_FILE = 'tools/unconsumed-allowlist.json';

/**
 * The tag run's scope from the command line: none without `--release`; the package named by the argument after it;
 * every package when no package follows.
 */
export function releaseScopeOf(
  argv: readonly string[],
): ReleaseScope | undefined {
  const flagIndex = argv.indexOf('--release');
  if (flagIndex < 0) {
    return undefined;
  }
  const named = argv[flagIndex + 1];
  return named === undefined || named.startsWith('--')
    ? 'repository'
    : {package: named};
}

/**
 * The --consumed mode: reads the allowlist of `root`, runs the check, prints the report, and sets the exit code: 2
 * when the allowlist can't be read or a program can't be built, 1 with problem lines, 0 otherwise.
 */
export async function runConsumptionCheck(
  release: ReleaseScope | undefined,
  root: string = REPOSITORY_ROOT,
  runKnip?: (packageRoot: string) => Promise<string>,
): Promise<void> {
  let allowlist: readonly AllowlistEntry[];
  try {
    const text = readFileSync(path.join(root, ALLOWLIST_FILE), 'utf8');
    allowlist = parseAllowlist(text);
  } catch (error) {
    console.error(`identifiers: ${messageOf(error)}`);
    process.exitCode = 2;
    return;
  }
  try {
    const report = await checkConsumption(root, allowlist, {release, runKnip});
    if (report.fatal !== undefined) {
      console.error(`identifiers: ${report.fatal}`);
      process.exitCode = 2;
      return;
    }
    for (const problem of report.problems) {
      console.error(`identifiers: ${problem}`);
    }
    for (const note of report.notes) {
      console.log(`identifiers: note: ${note}`);
    }
    if (report.problems.length === 0) {
      console.log('identifiers: consumed: ok');
    }
    process.exitCode = report.problems.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(`identifiers: ${messageOf(error)}`);
    process.exitCode = 2;
  }
}

if (isMainModule(import.meta.url)) {
  try {
    if (process.argv.includes('--consumed')) {
      await runConsumptionCheck(releaseScopeOf(process.argv));
    } else if (process.argv.includes('--check')) {
      const report = checkIdentifiers(REPOSITORY_ROOT);
      for (const note of report.notes) {
        console.log(`identifiers: ${note}`);
      }
      for (const problem of report.problems) {
        console.error(`identifiers: ${problem}`);
      }
      if (report.problems.length === 0) {
        console.log('identifiers: ok');
      }
      process.exitCode = report.problems.length === 0 ? 0 : 1;
    } else {
      for (const outcome of await generateTables(REPOSITORY_ROOT)) {
        console.log(`identifiers: ${outcome}`);
      }
    }
  } catch (error) {
    console.error(`identifiers: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
