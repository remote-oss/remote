/**
 * @fileoverview platform.yml's Windows step that disables Mozilla's scheduled tasks before the launches (#5039, #5140),
 * run as the workflow runs it, in pwsh with $ErrorActionPreference 'stop', over stand-ins for the task scheduler's and
 * the process table's commands.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {REPOSITORY_ROOT} from './repository.ts';

/** The step's name in platform.yml. */
const STEP_NAME = "Mozilla's scheduled tasks are disabled for the launches";

/** A task under \Mozilla\ as the stand-ins hold it. */
interface FakeTask {
  /** The task's name. */
  Name: string;
  /** Its State: Ready, Running or Disabled. */
  State: string;
  /** Its Settings.Enabled. */
  Enabled: boolean;
  /** Whether Stop-ScheduledTask leaves a running instance running. */
  Stuck?: boolean;
  /** Whether Disable-ScheduledTask leaves the task enabled. */
  Holds?: boolean;
}

/** How the step ended, what it printed, and the scheduler and process calls it made, in order. */
interface StepEnd {
  status: number | null;
  lines: string[];
  calls: string[];
}

/**
 * Stand-ins for the commands the step calls, as the scheduler behaves: disabling a task doesn't end a running
 * instance, so its State stays Running, and stopping one leaves it Ready, or Disabled when it is disabled.
 */
const STAND_INS = [
  "$ErrorActionPreference = 'stop'",
  '$global:Scheduled = @(ConvertFrom-Json $env:PROBE_TASKS)',
  'function Write-Call([string]$Text) { Add-Content -LiteralPath $env:PROBE_CALLS -Value $Text }',
  'function Find-Entry([string]$Name) { $global:Scheduled | Where-Object { $_.Name -eq $Name } }',
  'function Show-Entry($Entry) {',
  "  [pscustomobject]@{TaskPath = '\\Mozilla\\'; TaskName = $Entry.Name; State = $Entry.State;",
  '    Settings = [pscustomobject]@{Enabled = $Entry.Enabled}}',
  '}',
  'function Get-ScheduledTask {',
  '  [CmdletBinding()] param([string]$TaskPath, [string]$TaskName)',
  '  $global:Scheduled | Where-Object { -not $TaskName -or $_.Name -eq $TaskName } | ForEach-Object { Show-Entry $_ }',
  '}',
  'function Disable-ScheduledTask {',
  '  [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject)',
  '  process {',
  '    $entry = Find-Entry $InputObject.TaskName',
  '    Write-Call "disable $($entry.Name)"',
  '    if (-not $entry.Holds) {',
  '      $entry.Enabled = $false',
  "      if ($entry.State -ne 'Running') { $entry.State = 'Disabled' }",
  '    }',
  '    Show-Entry $entry',
  '  }',
  '}',
  'function Stop-ScheduledTask {',
  '  [CmdletBinding()] param([Parameter(ValueFromPipeline)]$InputObject)',
  '  process {',
  '    $entry = Find-Entry $InputObject.TaskName',
  '    Write-Call "stop $($entry.Name)"',
  "    if (-not $entry.Stuck) { $entry.State = if ($entry.Enabled) { 'Ready' } else { 'Disabled' } }",
  '  }',
  '}',
  'function Get-Process {',
  '  [CmdletBinding()] param([string]$Name)',
  "  @($env:PROBE_AGENTS -split ',' | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{Id = [int]$_} })",
  '}',
  'function Stop-Process {',
  '  [CmdletBinding()] param([int]$Id, [switch]$Force)',
  '  Write-Call "kill $Id"',
  '}',
].join('\n');

/** The step's own script, read from platform.yml. */
function stepScript(): string {
  const workflow = parseYaml(
    readFileSync(
      path.join(REPOSITORY_ROOT, '.github', 'workflows', 'platform.yml'),
      'utf8',
    ),
  ) as {jobs: Record<string, {steps?: Array<{name?: string; run?: string}>}>};
  return Object.values(workflow.jobs)
    .flatMap(job => job.steps ?? [])
    .filter(step => step.name === STEP_NAME)
    .map(step => String(step.run))
    .join('\n');
}

/** Runs the step over the stand-ins, with `tasks` under \Mozilla\ and default-browser-agent processes `agents`. */
function runStep(tasks: FakeTask[], agents: number[] = []): StepEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'mozilla-tasks-'));
  const callsFile = path.join(folder, 'calls.txt');
  try {
    const ended = spawnSync(
      'pwsh',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${STAND_INS}\n${stepScript()}`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROBE_TASKS: JSON.stringify(tasks),
          PROBE_AGENTS: agents.join(','),
          PROBE_CALLS: callsFile,
        },
      },
    );
    return {
      status: ended.status,
      lines: ended.stdout.split(/\r?\n/u).filter(line => line !== ''),
      calls: existsSync(callsFile)
        ? readFileSync(callsFile, 'utf8')
            .split(/\r?\n/u)
            .filter(line => line !== '')
        : [],
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The Default Browser Agent's task, as the Windows image names it. */
const AGENT_TASK = 'Firefox Default Browser Agent 308046B0AF4A39CB';

describe("platform.yml's step that disables Mozilla's scheduled tasks (#5039, #5140)", function () {
  this.timeout(60_000);

  it('#5140: a task running when it is disabled is ended, then judged disabled, and the step passes', () => {
    deepStrictEqual(
      runStep([{Name: AGENT_TASK, State: 'Running', Enabled: true}], [8880]),
      {
        status: 0,
        lines: [
          `\\Mozilla\\${AGENT_TASK}: Disabled, enabled False`,
          'stopped default-browser-agent 8880',
        ],
        calls: [`disable ${AGENT_TASK}`, `stop ${AGENT_TASK}`, 'kill 8880'],
      },
    );
  });

  it('#5140: a disabled task whose instance still runs after the stop is judged by Enabled, not State, and passes', () => {
    deepStrictEqual(
      runStep([
        {Name: AGENT_TASK, State: 'Running', Enabled: true, Stuck: true},
      ]),
      {
        status: 0,
        lines: [`\\Mozilla\\${AGENT_TASK}: Running, enabled False`],
        calls: [`disable ${AGENT_TASK}`, `stop ${AGENT_TASK}`],
      },
    );
  });

  it('#5039: tasks that are not running are disabled and never stopped', () => {
    deepStrictEqual(
      runStep([
        {Name: AGENT_TASK, State: 'Ready', Enabled: true},
        {Name: 'Firefox Background Update', State: 'Disabled', Enabled: false},
      ]),
      {
        status: 0,
        lines: [
          `\\Mozilla\\${AGENT_TASK}: Disabled, enabled False`,
          '\\Mozilla\\Firefox Background Update: Disabled, enabled False',
        ],
        calls: [`disable ${AGENT_TASK}`, 'disable Firefox Background Update'],
      },
    );
  });

  it('#5039: a task that stays enabled fails the step, after every task is printed and the agent stopped', () => {
    deepStrictEqual(
      runStep(
        [
          {Name: AGENT_TASK, State: 'Ready', Enabled: true, Holds: true},
          {Name: 'Firefox Background Update', State: 'Ready', Enabled: true},
        ],
        [8880],
      ),
      {
        status: 1,
        lines: [
          `\\Mozilla\\${AGENT_TASK}: Ready, enabled True`,
          '\\Mozilla\\Firefox Background Update: Disabled, enabled False',
          'stopped default-browser-agent 8880',
          `still enabled: ${AGENT_TASK}`,
        ],
        calls: [
          `disable ${AGENT_TASK}`,
          'disable Firefox Background Update',
          'kill 8880',
        ],
      },
    );
  });

  it('#5039: an image with no task under \\Mozilla\\ says so and passes', () => {
    deepStrictEqual(runStep([]), {
      status: 0,
      lines: ['no scheduled task under \\Mozilla\\'],
      calls: [],
    });
  });
});
