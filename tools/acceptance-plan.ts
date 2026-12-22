/**
 * @fileoverview acceptance-plan: the VSCodium parts a dispatch of ci.yml asks for with its `parts` input, and the job
 * summary that names a run's parts.
 *
 * `parts` is `selected`, the parts acceptance-select plans for the head's change since its merge base with main, as a
 * pull request's run plans them; or part names joined by commas, as the head's own table names them
 * (`node tools/acceptance-parts.ts --matrix`), run in the table's order. A name the table doesn't have is refused,
 * naming it and listing the names the table has. `parts` excludes a `launches` other than `all`. A part's name holds its
 * place in its group (`containers 8/31`), which moves as the table changes, so the summary prints each part's launches
 * beside its name: a part of another run is found again by its launches.
 *
 *     node tools/acceptance-plan.ts --parts <selected | names> --launches <launches input>
 *     node tools/acceptance-plan.ts --summary < parts.json
 */

import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {launchesOf} from './acceptance-launches.ts';
import {
  PARTS_TABLE,
  type Part,
  partsOfTable,
  type PartsTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import {repositoryPlan} from './acceptance-select.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The `parts` value that asks for the parts of the head's change. */
export const SELECTED = 'selected';

/** The branch a `selected` plan measures the head's change from, at their merge base. */
export const MAIN_BRANCH = 'origin/main';

/** What a dispatch's `parts` input asks for: nothing (the `launches` input decides), the selected parts, or named ones. */
export type PartsRequest =
  {kind: 'none'} | {kind: 'selected'} | {kind: 'named'; names: string[]};

/** Why a dispatch's inputs make no plan. */
export interface Refusal {
  refusal: string;
}

/**
 * What the dispatch's `parts` and `launches` inputs ask for: none when `parts` is blank; otherwise `selected` or the
 * names between its commas, blanks dropped, each once. A `launches` other than empty or `all` beside a `parts` is
 * refused, and so is a `parts` of commas alone.
 */
export function partsRequestOf(
  parts: string,
  launches: string,
): PartsRequest | Refusal {
  const asked = parts.trim();
  if (asked === '') {
    return {kind: 'none'};
  }
  const otherLaunches = launches.trim();
  if (otherLaunches !== '' && otherLaunches !== 'all') {
    return {
      refusal: `parts and launches exclude each other: with parts '${asked}', leave launches at all, not '${otherLaunches}'`,
    };
  }
  if (asked === SELECTED) {
    return {kind: 'selected'};
  }
  const names = [
    ...new Set(
      asked
        .split(',')
        .map(name => name.trim())
        .filter(name => name !== ''),
    ),
  ];
  return names.length === 0
    ? {refusal: `parts '${asked}' names no part`}
    : {kind: 'named', names};
}

/**
 * The parts of `plan` that `names` names, in the plan's order; a name the plan doesn't have is refused, with every
 * such name and the names the plan has.
 */
export function namedParts(
  names: readonly string[],
  plan: readonly Part[],
): Part[] | Refusal {
  const known = new Set(plan.map(part => part.name));
  const unknown = names.filter(name => !known.has(name));
  if (unknown.length > 0) {
    return {
      refusal: `parts: this head's plan has no part named ${unknown.map(name => `'${name}'`).join(', ')}; its parts are ${plan.map(part => `'${part.name}'`).join(', ')}`,
    };
  }
  return plan.filter(part => names.includes(part.name));
}

/**
 * The parts a dispatch runs for its `parts` and `launches` inputs, or undefined when `parts` asks for none (the
 * `launches` input decides). `tablePlan` gives every part of the head's table; `selectedPlan`, the parts of the head's
 * change.
 */
export async function dispatchParts(
  parts: string,
  launches: string,
  tablePlan: () => Part[],
  selectedPlan: () => Promise<Part[]>,
): Promise<Part[] | Refusal | undefined> {
  const request = partsRequestOf(parts, launches);
  if ('refusal' in request) {
    return request;
  }
  if (request.kind === 'none') {
    return undefined;
  }
  return request.kind === 'selected'
    ? selectedPlan()
    : namedParts(request.names, tablePlan());
}

/** The job summary of a run's parts: how many, and per part its name and its launches. */
export function partsSummary(parts: readonly Part[]): string {
  if (parts.length === 0) {
    return '**VSCodium parts:** none\n';
  }
  return [
    `**VSCodium parts** (${String(parts.length)}), each with its launches:`,
    '',
    '| part | launches |',
    '| --- | --- |',
    ...parts.map(part => `| ${part.name} | \`${part.launches}\` |`),
    '',
  ].join('\n');
}

/** Every part of the head's table, as `acceptance-parts.ts --matrix` prints them. */
function headTable(): Part[] {
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  return partsOfTable(
    launchesOf(REPOSITORY_ROOT),
    table,
    suiteFilesIn(REPOSITORY_ROOT),
  );
}

/**
 * The parts acceptance-select plans for the head's change since its merge base with `mainBranch`, each line of the
 * selection's reasons to `report`.
 */
export async function headSelection(
  mainBranch: string,
  report: (line: string) => void,
): Promise<Part[]> {
  const base = execFileSync('git', ['merge-base', mainBranch, 'HEAD'], {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
  }).trim();
  report(`selected since ${base}, the merge base with ${mainBranch}`);
  const plan = await repositoryPlan(base, 'HEAD', false, report);
  return plan.parts;
}

/** Prints a line of the selection's reasons to stderr, beside the plan on stdout. */
function reportLine(line: string): void {
  console.error(line);
}

const USAGE =
  'usage: node tools/acceptance-plan.ts --parts <selected | names> --launches <launches> | --summary < parts.json';

if (isMainModule(import.meta.url)) {
  const commandArguments = process.argv.slice(2);
  if (commandArguments.length === 1 && commandArguments[0] === '--summary') {
    process.stdout.write(
      partsSummary(JSON.parse(readFileSync(0, 'utf8')) as Part[]),
    );
  } else if (
    commandArguments.length === 4 &&
    commandArguments[0] === '--parts' &&
    commandArguments[2] === '--launches'
  ) {
    const parts = await dispatchParts(
      String(commandArguments[1]),
      String(commandArguments[3]),
      headTable,
      async () => headSelection(MAIN_BRANCH, reportLine),
    );
    if (parts === undefined) {
      console.error(
        'acceptance-plan: parts is blank, so the launches input decides',
      );
      process.exitCode = 2;
    } else if ('refusal' in parts) {
      console.error(`acceptance-plan: ${parts.refusal}`);
      process.exitCode = 2;
    } else {
      console.log(JSON.stringify(parts));
    }
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
}
