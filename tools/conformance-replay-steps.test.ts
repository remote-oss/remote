/**
 * @fileoverview conformance.yml's replay steps for the remote-ssh-edit cases (#5707): the include file of the system
 * SSH configuration that one case opens, and the shard's results folder with its failing cases' transcripts, each run
 * as the workflow runs it, in bash -e, over stand-ins; and the artifacts the transcripts go to.
 */

import {deepStrictEqual} from 'node:assert';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {
  runStepScript,
  stepScript,
  workflowText,
  type StepEnd,
} from './workflow-steps.ts';

/** conformance.yml's text. */
const CONFORMANCE_WORKFLOW = workflowText('conformance.yml');

/** The include file step's name. */
const INCLUDE_STEP =
  'The include file of the system SSH configuration that a remote-ssh-edit case opens';

/** The results step's name. */
const RESULTS_STEP =
  "The shard's results folder, and its failing cases' transcripts";

/** The variable the replay job gives its steps the shard's case names in. */
const SHARD_CASES = 'IDS';

/** The parts of a workflow step these rows read. */
interface Step {
  name?: string;
  if?: string;
  with?: Record<string, string>;
}

/** The parts of conformance.yml these rows read. */
interface Workflow {
  jobs: Record<string, {steps: Step[]}>;
}

/** The steps of the job `jobName` in conformance.yml. */
function stepsOf(jobName: string): Step[] {
  return (
    (parseYaml(CONFORMANCE_WORKFLOW) as Workflow).jobs[jobName]?.steps ?? []
  );
}

/**
 * Stand-ins that record each call: `sudo` makes the empty file its last argument names, with its parent folder, as
 * `install -D` does; and `node` does nothing else.
 */
const STAND_INS = [
  'record() { printf \'%s\\n\' "$*" >>"$PROBE_CALLS"; }',
  'sudo() { record sudo "$@"; mkdir -p "$(dirname "${!#}")"; : >"${!#}"; }',
  'node() { record node "$@"; }',
].join('\n');

/** The result of `body` on a scratch folder, removed afterwards. */
function inFolder<Result>(body: (folder: string) => Result): Result {
  const folder = mkdtempSync(path.join(tmpdir(), 'conformance-replay-'));
  try {
    return body(folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** How the include file step ended for an include file at `include`, and the calls its stand-ins recorded. */
function includeStepRun(include: string): Omit<StepEnd, 'lines'> {
  const {status, calls} = runStepScript(
    STAND_INS,
    stepScript(CONFORMANCE_WORKFLOW, INCLUDE_STEP),
    {INCLUDE: include},
  );
  return {status, calls};
}

describe('the replay steps of the remote-ssh-edit cases', () => {
  it('#5707: a system with no such include file gets an empty one, root:root and 0644', () => {
    const ended = inFolder(folder =>
      includeStepRun(path.join(folder, 'ssh_config.d', '50-redhat.conf')),
    );
    deepStrictEqual(
      {
        status: ended.status,
        calls: ended.calls.map(call =>
          call.replace(/\S*ssh_config\.d/u, '<d>'),
        ),
      },
      {
        status: 0,
        calls: [
          'sudo install -D -m 0644 -o root -g root /dev/null <d>/50-redhat.conf',
        ],
      },
    );
  });

  it('#5707: a system that has the include file keeps it as it is', () => {
    const ended = inFolder(folder => {
      const include = path.join(folder, '50-redhat.conf');
      writeFileSync(include, 'Include something\n');
      return {
        ...includeStepRun(include),
        text: readFileSync(include, 'utf8'),
      };
    });
    deepStrictEqual(ended, {status: 0, calls: [], text: 'Include something\n'});
  });

  it('#5707: the include file step runs for remote-ssh-edit on hosted runners only, before the replay', () => {
    const steps = stepsOf('replay');
    const include = steps.findIndex(step => step.name === INCLUDE_STEP);
    const replay = steps.findIndex(
      step => step.name === "Replay this shard's cases",
    );
    deepStrictEqual(
      {
        when: steps[include]?.if,
        before: include >= 0 && include < replay,
      },
      {
        when: "runner.environment == 'github-hosted' && inputs.package == 'remote-ssh-edit'",
        before: true,
      },
    );
  });

  it("#5707: the results step names the shard's artifacts by its first case and copies the failing cases' transcripts", () => {
    const ended = inFolder(folder => {
      const work = path.join(folder, 'work');
      mkdirSync(path.join(work, 'results', '20261223-091418-suite'), {
        recursive: true,
      });
      const output = path.join(folder, 'output');
      writeFileSync(output, '');
      const {status, calls} = runStepScript(
        STAND_INS,
        stepScript(CONFORMANCE_WORKFLOW, RESULTS_STEP),
        {
          CONFORMANCE_WORK: work,
          GITHUB_OUTPUT: output,
          [SHARD_CASES]: 'F-4001-AC1-3 F-4001-AC12-1',
          RUNNER_TEMP: '/runner/temp',
        },
      );
      return {
        status,
        calls: calls.map(call => call.replaceAll(work, '<work>')),
        output: readFileSync(output, 'utf8')
          .replaceAll(work, '<work>')
          .split('\n'),
      };
    });
    deepStrictEqual(ended, {
      status: 0,
      calls: [
        'node tools/conformance-shards.ts transcripts <work>/results/20261223-091418-suite <work> /runner/temp/transcripts',
      ],
      output: [
        'dir=<work>/results/20261223-091418-suite',
        'name=results-F-4001-AC1-3',
        'transcripts=transcripts-F-4001-AC1-3',
        '',
      ],
    });
  });

  it("#5707: the transcripts go to an artifact of their own, which the summary's results-* pattern leaves out", () => {
    const upload = stepsOf('replay').find(
      step => step.with?.name === '${{ steps.results.outputs.transcripts }}',
    );
    const download = stepsOf('summary').find(
      step => step.with?.pattern !== undefined,
    );
    deepStrictEqual(
      {
        path: upload?.with?.path,
        missing: upload?.with?.['if-no-files-found'],
        pattern: download?.with?.pattern,
      },
      {
        path: '${{ runner.temp }}/transcripts/*.json',
        missing: 'ignore',
        pattern: 'results-*',
      },
    );
  });
});
