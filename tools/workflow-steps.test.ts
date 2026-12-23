import {deepStrictEqual} from 'node:assert';
import {
  runPowerShellStepScript,
  runStepScript,
  stepNamed,
  stepScript,
  workflowText,
} from './workflow-steps.ts';

/** A workflow of two jobs, one without steps, whose named steps are a script, a second of that name, and an action. */
const WORKFLOW = [
  'jobs:',
  '  empty:',
  '    runs-on: ubuntu-24.04',
  '  build:',
  '    steps:',
  '      - uses: actions/checkout@v6',
  '        name: The checkout',
  '      - name: The build',
  '        run: make',
  '      - name: The build',
  '        run: make again',
].join('\n');

describe("a workflow step's script, read by its name", () => {
  it("gives the first step's script of that name, past a job without steps", () => {
    deepStrictEqual(stepScript(WORKFLOW, 'The build'), 'make');
  });

  it('gives an empty script for a name no step has, or a step that runs an action', () => {
    deepStrictEqual(
      [stepScript(WORKFLOW, 'The test'), stepScript(WORKFLOW, 'The checkout')],
      ['', ''],
    );
  });

  it('gives an empty script for a workflow without jobs', () => {
    deepStrictEqual(stepScript('on: push\n', 'The build'), '');
  });

  it('gives the first step of that name with its condition and environment, and an empty step for a name no step has', () => {
    const guarded = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - name: The build',
      "        if: contains(env.LAUNCHES, 'ssh-core')",
      '        env:',
      '          PINNED: abc',
      '        run: make',
    ].join('\n');
    deepStrictEqual(
      [stepNamed(guarded, 'The build'), stepNamed(guarded, 'The test')],
      [
        {
          name: 'The build',
          if: "contains(env.LAUNCHES, 'ssh-core')",
          env: {PINNED: 'abc'},
          run: 'make',
        },
        {},
      ],
    );
  });

  it('reads a workflow file under .github/workflows by its name', () => {
    deepStrictEqual(workflowText('platform.yml').split('\n', 1), [
      "# The acceptance suite with a Windows and a macOS client, on GitHub's hosted runners. On a schedule and by dispatch only,",
    ]);
  });
});

describe("a step's script, run over stand-ins", () => {
  it('runs in bash -e after its stand-ins, which record their calls, with the environment given', () => {
    deepStrictEqual(
      runStepScript(
        'tool() { printf \'%s\\n\' "$*" >>"$PROBE_CALLS"; echo "$GREETING"; }',
        'tool one two\nfalse\necho never',
        {GREETING: 'hello'},
      ),
      {status: 1, lines: ['hello'], calls: ['one two']},
    );
  });

  it('gives no calls when the script calls no stand-in', () => {
    deepStrictEqual(runStepScript('', 'echo alone', {}), {
      status: 0,
      lines: ['alone'],
      calls: [],
    });
  });
});

describe("a pwsh step's script, run over stand-ins", function () {
  this.timeout(30_000);

  it("runs in pwsh with $ErrorActionPreference 'stop' after its stand-ins, which record their calls, with the environment given", () => {
    deepStrictEqual(
      runPowerShellStepScript(
        "function tool { Add-Content -LiteralPath $env:PROBE_CALLS -Value ($args -join ' '); $env:GREETING }",
        "tool one two\nGet-Item -LiteralPath (Join-Path $env:PROBE_CALLS 'nowhere')\n'never'",
        {GREETING: 'hello'},
      ),
      {status: 1, lines: ['hello'], calls: ['one two']},
    );
  });

  it('gives no calls when the script calls no stand-in', () => {
    deepStrictEqual(runPowerShellStepScript('', "'alone'", {}), {
      status: 0,
      lines: ['alone'],
      calls: [],
    });
  });
});
