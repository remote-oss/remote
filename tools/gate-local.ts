/**
 * @fileoverview gate-local: the step before review (athena on #3874). It runs the `checks` job's pnpm steps as ci.yml
 * lists them, lint and the unit suite whole where their jobs run them in shards (#4706), coverage, and the acceptance
 * launches the change reaches, then prints a digest an author quotes in the pull request, with the rows the change adds,
 * each to be given its mutation. A local machine is not the hosted runner, so the digest is never evidence for a merge:
 * the release train is.
 *
 *     pnpm gate:local                   every step, and the launches the change reaches
 *     pnpm gate:local --no-acceptance   every step but the launches
 */

import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {isMainModule, messageOf, REPOSITORY_ROOT} from './repository.ts';

/** One step of the gate: what it runs, as a program and its arguments. */
export interface GateStep {
  label: string;
  program: string;
  arguments: readonly string[];
}

/** What a step gave: its exit status and how long it took. */
export interface StepResult {
  label: string;
  status: number;
  seconds: number;
}

/** What the gate needs of the world; the program passes the real ones and the rows fake ones. */
export interface GatePorts {
  /** The text of the workflow whose `checks` job lists the steps. */
  workflow(): string;
  /** Runs a step from the repository's root and gives its exit status. */
  runStep(step: GateStep): number;
  /** The seconds since some fixed moment. */
  clock(): number;
  /** The launches the change reaches, as acceptance.ts's `--launches` takes them; empty when it reaches none. */
  launches(): string;
  /** The unified diff of the change against the main branch it started from. */
  diff(): string;
}

/**
 * The pnpm scripts of the workflow's `checks` job, in its order: the steps that run one script with no arguments, which
 * leaves out the job's own install (`pnpm install --frozen-lockfile`).
 */
export function checksScripts(workflowText: string): string[] {
  const workflow = parseYaml(workflowText) as {
    jobs?: Record<string, {steps?: Array<{run?: unknown}>}>;
  };
  return (workflow.jobs?.checks?.steps ?? []).flatMap(step => {
    const match =
      typeof step.run === 'string'
        ? /^pnpm ([a-z][a-z:-]*)\s*$/u.exec(step.run.trim())
        : null;
    return match?.[1] === undefined ? [] : [match[1]];
  });
}

/** The names of the rows the diff adds, in its order: an added `it(` whose name opens with a quote. */
export function addedRows(diffText: string): string[] {
  return diffText.split('\n').flatMap(line => {
    const match = /^\+\s*it\(\s*(['"`])((?:\\.|(?!\1).)*)\1/u.exec(line);
    return match?.[2] === undefined ? [] : [match[2]];
  });
}

/**
 * The steps of the gate: the checks job's scripts, lint and the unit suite whole, as their jobs' shards run them
 * together (#4706), coverage, then the launches when there are any.
 */
export function gateSteps(
  scripts: readonly string[],
  launches: string,
): GateStep[] {
  return [
    ...[...scripts, 'lint', 'test:unit'].map(script => ({
      label: `pnpm ${script}`,
      program: 'pnpm',
      arguments: ['-s', script],
    })),
    {
      label: 'node tools/coverage.ts',
      program: 'node',
      arguments: ['tools/coverage.ts'],
    },
    ...(launches === ''
      ? []
      : [
          {
            label: `acceptance ${launches}`,
            program: 'node',
            arguments: [
              'tools/acceptance.ts',
              '--editor',
              'vscodium',
              '--launches',
              launches,
            ],
          },
        ]),
  ];
}

/** The digest an author quotes: each step's status and time, the launches, and the rows to give a mutation. */
export function digestOf(
  results: readonly StepResult[],
  launches: string | undefined,
  rows: readonly string[],
): string {
  const failed = results.filter(result => result.status !== 0);
  return [
    `**pnpm gate:local: ${failed.length === 0 ? 'every step passed' : `${String(failed.length)} of ${String(results.length)} steps failed`}** (a local run, not evidence for a merge)`,
    '',
    ...results.map(
      result =>
        `- ${result.status === 0 ? 'pass' : `FAIL (exit ${String(result.status)})`} \`${result.label}\` (${String(Math.round(result.seconds))} s)`,
    ),
    '',
    launches === undefined
      ? 'Acceptance: not run (--no-acceptance).'
      : launches === ''
        ? 'Acceptance: the change reaches no launch.'
        : `Acceptance: the launches the change reaches, \`${launches}\`.`,
    '',
    rows.length === 0
      ? 'Rows added: none.'
      : 'Rows added: name each one’s mutation in the pull request (#3874):',
    ...rows.map(name => `- ${name}: mutation …`),
  ].join('\n');
}

/** Runs every step, even after one fails, so the digest is whole; gives the digest and whether every step passed. */
export function runGate(
  ports: GatePorts,
  withAcceptance: boolean,
): {passed: boolean; digest: string} {
  const launches = withAcceptance ? ports.launches() : undefined;
  const results = gateSteps(
    checksScripts(ports.workflow()),
    launches ?? '',
  ).map(step => {
    const began = ports.clock();
    const status = ports.runStep(step);
    return {label: step.label, status, seconds: ports.clock() - began};
  });
  return {
    passed: results.every(result => result.status === 0),
    digest: digestOf(results, launches, addedRows(ports.diff())),
  };
}

/** The launches as acceptance.ts takes them, from what acceptance-select printed: empty when it named none. */
export function launchesFrom(selectOutput: string): string {
  const launches = selectOutput.trim();
  return launches === 'none' ? '' : launches;
}

/** The output of a git command run from `root`. */
function gitOutput(root: string, gitArguments: readonly string[]): string {
  const result = spawnSync('git', gitArguments, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`git ${gitArguments.join(' ')}: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

/**
 * The ports over the checkout at `root`, whose change is measured from where it leaves `mainRef`: the workflow file, a
 * process per step, the clock, acceptance-select's launches (none when it names none), and git's diff.
 */
export function localPorts(root: string, mainRef: string): GatePorts {
  /** The commit the change started from. */
  function changeBase(): string {
    return gitOutput(root, ['merge-base', mainRef, 'HEAD']).trim();
  }
  return {
    workflow: () =>
      readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'),
    runStep: step =>
      spawnSync(step.program, step.arguments, {cwd: root, stdio: 'inherit'})
        .status ?? 1,
    clock: () => performance.now() / 1000,
    launches: () => {
      const result = spawnSync(
        'node',
        [
          'tools/acceptance-select.ts',
          '--base',
          changeBase(),
          '--head',
          'HEAD',
        ],
        {cwd: root, encoding: 'utf8'},
      );
      if (result.status !== 0) {
        throw new Error(`acceptance-select: ${result.stderr.trim()}`);
      }
      return launchesFrom(result.stdout);
    },
    diff: () => gitOutput(root, ['diff', `${changeBase()}...HEAD`]),
  };
}

if (isMainModule(import.meta.url)) {
  try {
    const {passed, digest} = runGate(
      localPorts(REPOSITORY_ROOT, 'origin/main'),
      !process.argv.includes('--no-acceptance'),
    );
    console.log(`\n${digest}`);
    process.exitCode = passed ? 0 : 1;
  } catch (caught) {
    console.error(`gate-local: ${messageOf(caught)}`);
    process.exitCode = 2;
  }
}
