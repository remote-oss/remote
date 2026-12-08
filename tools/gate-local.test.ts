import {deepStrictEqual, ok} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  addedRows,
  checksScripts,
  digestOf,
  type GatePorts,
  type GateStep,
  gateSteps,
  launchesFrom,
  localPorts,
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
  "+  // it('a commented row', () => {",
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
  it('takes the checks job’s pnpm steps in order, leaving the install, other kinds of step and other jobs, and none from a workflow without them', () => {
    deepStrictEqual(
      [WORKFLOW, 'jobs: {}', 'jobs:\n  checks: {}'].map(checksScripts),
      [['identifiers', 'check-layout'], [], []],
    );
  });

  it('#4706: reads the real ci.yml: build and package are among its steps, and the install is not; the gate runs lint and the unit suite once each, whole, as their jobs run them in shards', () => {
    const scripts = checksScripts(
      readFileSync(
        path.join(REPOSITORY_ROOT, '.github/workflows/ci.yml'),
        'utf8',
      ),
    );
    const labels = gateSteps(scripts, '').map(step => step.label);
    ok(
      ['build', 'package'].every(script => scripts.includes(script)) &&
        !scripts.includes('install') &&
        ['pnpm lint', 'pnpm test:unit'].every(
          whole => labels.filter(label => label === whole).length === 1,
        ),
      JSON.stringify(labels),
    );
  });

  it('lists the rows the diff adds, not the ones it keeps or removes, nor a comment', () => {
    deepStrictEqual(addedRows(DIFF), [
      'F-1 AC-2 (one): a row',
      'a second row with a \\"quote\\"',
    ]);
  });

  it('runs the checks steps, lint, the unit suite and coverage, then the launches only when the change reaches some', () => {
    deepStrictEqual(
      [
        gateSteps(['build'], '').map(step => step.label),
        gateSteps([], 'a,b').at(-1)?.arguments,
      ],
      [
        ['pnpm build', 'pnpm lint', 'pnpm test:unit', 'node tools/coverage.ts'],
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
          'pnpm lint',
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
        5,
        [
          '**pnpm gate:local: 1 of 5 steps failed** (a local run, not evidence for a merge)',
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

  it('reads the checkout itself: its ci.yml, a step’s exit status, a clock, and for a change from HEAD no launch and no diff', () => {
    const local = localPorts(REPOSITORY_ROOT, 'HEAD');
    const before = local.clock();
    deepStrictEqual(
      [
        local.workflow().includes('\n  checks:'),
        local.runStep({
          label: 'exit 3',
          program: 'node',
          arguments: ['-e', 'process.exit(3)'],
        }),
        local.clock() >= before,
        local.launches(),
        local.diff(),
      ],
      [true, 3, true, '', ''],
    );
  });

  it('names a main branch git cannot find, for the launches and the diff alike', () => {
    const local = localPorts(REPOSITORY_ROOT, 'no-such-ref-3877');
    const messages = [() => local.launches(), () => local.diff()].map(read => {
      try {
        read();
        return 'read';
      } catch (caught) {
        return (
          caught instanceof Error &&
          caught.message.startsWith('git merge-base no-such-ref-3877')
        );
      }
    });
    deepStrictEqual(messages, [true, true]);
  });

  it('takes acceptance-select’s none as no launch, and its other answers as they are', () => {
    deepStrictEqual(['none\n', 'all\n', 'remote,windows\n'].map(launchesFrom), [
      '',
      'all',
      'remote,windows',
    ]);
  });

  it('fails a launch read where acceptance-select cannot run, and counts a step killed by a signal as failed', () => {
    const bare = mkdtempSync(path.join(tmpdir(), 'gate-local-'));
    for (const gitArguments of [
      ['init', '-q'],
      [
        '-c',
        'user.name=gate',
        '-c',
        'user.email=gate@example.invalid',
        'commit',
        '-q',
        '--allow-empty',
        '--no-gpg-sign',
        '-m',
        'empty',
      ],
    ]) {
      execFileSync('git', gitArguments, {cwd: bare});
    }
    const local = localPorts(bare, 'HEAD');
    let message = '';
    try {
      local.launches();
    } catch (caught) {
      message = caught instanceof Error ? caught.message : '';
    }
    deepStrictEqual(
      [
        message.startsWith('acceptance-select: '),
        local.runStep({
          label: 'killed',
          program: 'node',
          arguments: ['-e', "process.kill(process.pid, 'SIGKILL')"],
        }),
      ],
      [true, 1],
    );
  });
});
