import {deepStrictEqual, ok} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  addedRows,
  checksScripts,
  digestOf,
  type GatePorts,
  type GateStep,
  gateSteps,
  runGate,
} from './gate-local.ts';
import {REPOSITORY_ROOT} from './repository.ts';

/** A workflow whose checks job holds the install, two pnpm steps, a comment-free run and a step of another kind. */
const WORKFLOW = [
  'jobs:',
  '  checks:',
  '    steps:',
  '      - uses: ./.github/actions/setup-pnpm',
  '      - run: pnpm install --frozen-lockfile',
  '      - run: pnpm identifiers # the tables',
  '      - run: pnpm check-layout',
  '      - run: node tools/release-tag.ts --release-branch x',
  '      - run: |',
  '          echo one',
  '          echo two',
  '  other:',
  '    steps:',
  '      - run: pnpm dupes',
  '',
].join('\n');

/** A diff that adds two rows, keeps one, and adds a line that only mentions it(. */
const DIFF = [
  'diff --git a/tools/x.test.ts b/tools/x.test.ts',
  '+++ b/tools/x.test.ts',
  "+  it('F-1 AC-2 (one): a row', async () => {",
  " it('an old row', () => {",
  '+    it("a second row with a \\"quote\\"", () => {',
  '+  // it( in a comment',
  "-  it('a removed row', () => {",
].join('\n');

/** Ports over the fake workflow and diff, whose `run` fails the steps `failing` names, and the steps it saw. */
function ports(
  failing: readonly string[],
  launches = '',
): {ports: GatePorts; started: string[]} {
  const started: string[] = [];
  let now = 0;
  return {
    started,
    ports: {
      workflow: () => WORKFLOW,
      runStep: (step: GateStep) => {
        started.push(step.label);
        now += 2;
        return failing.includes(step.label) ? 1 : 0;
      },
      clock: () => now,
      launches: () => launches,
      diff: () => DIFF,
    },
  };
}

describe('gate-local', () => {
  it('takes the checks job’s pnpm steps in order, leaving the install, other kinds of step and other jobs', () => {
    deepStrictEqual(checksScripts(WORKFLOW), ['identifiers', 'check-layout']);
  });

  it('reads the real ci.yml: lint, build and package are among its steps, and the install is not', () => {
    const scripts = checksScripts(
      readFileSync(
        path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'),
        'utf8',
      ),
    );
    ok(
      ['lint', 'build', 'package'].every(script => scripts.includes(script)) &&
        !scripts.includes('install'),
      JSON.stringify(scripts),
    );
  });

  it('lists the rows the diff adds, not the ones it keeps or removes, nor a comment', () => {
    deepStrictEqual(addedRows(DIFF), [
      'F-1 AC-2 (one): a row',
      'a second row with a \\"quote\\"',
    ]);
  });

  it('runs the checks steps, the unit suite and coverage, then the launches only when the change reaches some', () => {
    deepStrictEqual(
      [
        gateSteps(['lint'], '').map(step => step.label),
        gateSteps([], 'a,b').at(-1)?.arguments,
      ],
      [
        ['pnpm lint', 'pnpm test:unit', 'node tools/coverage.ts'],
        ['tools/acceptance.ts', '--editor', 'vscodium', '--launches', 'a,b'],
      ],
    );
  });

  it('passes a tree whose every step passes, and its digest says so with the rows to give a mutation', () => {
    const {ports: given, started} = ports([], 'remote');
    const outcome = runGate(given, true);
    deepStrictEqual(
      [
        outcome.passed,
        started,
        outcome.digest.split('\n')[0],
        outcome.digest.includes('- F-1 AC-2 (one): a row: mutation …'),
      ],
      [
        true,
        [
          'pnpm identifiers',
          'pnpm check-layout',
          'pnpm test:unit',
          'node tools/coverage.ts',
          'acceptance remote',
        ],
        '**pnpm gate:local: every step passed** (a local run, not evidence for a merge)',
        true,
      ],
    );
  });

  it('fails a broken tree: a failing step fails the gate, the later steps still run, and the digest names it', () => {
    const {ports: given, started} = ports(['pnpm check-layout']);
    const outcome = runGate(given, true);
    deepStrictEqual(
      [
        outcome.passed,
        started.length,
        outcome.digest
          .split('\n')
          .filter(line => line.includes('FAIL') || line.startsWith('**')),
      ],
      [
        false,
        4,
        [
          '**pnpm gate:local: 1 of 4 steps failed** (a local run, not evidence for a merge)',
          '- FAIL (exit 1) `pnpm check-layout` (2 s)',
        ],
      ],
    );
  });

  it('runs no launch with --no-acceptance and says so, and says when the change reaches none', () => {
    deepStrictEqual(
      [
        runGate(ports([], 'remote').ports, false).digest.includes(
          'Acceptance: not run (--no-acceptance).',
        ),
        runGate(ports([]).ports, true).digest.includes(
          'Acceptance: the change reaches no launch.',
        ),
        digestOf([], undefined, []).includes('Rows added: none.'),
      ],
      [true, true, true],
    );
  });
});
