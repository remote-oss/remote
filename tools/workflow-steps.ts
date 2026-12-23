/**
 * @fileoverview A workflow file's text, a step's script read by the step's name from it, and a run of such a script over
 * stand-ins, for the rows that run or read a step as its workflow has it.
 */

import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {REPOSITORY_ROOT} from './repository.ts';

/** A step as a workflow file gives it: its name, its condition, its environment and its script. */
export interface WorkflowStep {
  name?: string;
  if?: string;
  env?: Record<string, string>;
  run?: string;
}

/** The parts of a workflow file the steps are read from. */
interface Workflow {
  jobs?: Record<string, {steps?: WorkflowStep[]}>;
}

/** How a step's script ended: its exit status, the lines it printed, and the calls its stand-ins recorded, in order. */
export interface StepEnd {
  status: number | null;
  lines: string[];
  calls: string[];
}

/** The text of the workflow file `fileName` under .github/workflows. */
export function workflowText(fileName: string): string {
  return readFileSync(
    path.join(REPOSITORY_ROOT, '.github', 'workflows', fileName),
    'utf8',
  );
}

/** The first step named `stepName` in `workflowText`, in job order; an empty step when none has that name. */
export function stepNamed(
  workflowText: string,
  stepName: string,
): WorkflowStep {
  const workflow = parseYaml(workflowText) as Workflow;
  return (
    Object.values(workflow.jobs ?? {})
      .flatMap(definition => definition.steps ?? [])
      .find(step => step.name === stepName) ?? {}
  );
}

/** The script of the first step named `stepName` in `workflowText`, in job order; empty when no step with a script has it. */
export function stepScript(workflowText: string, stepName: string): string {
  return stepNamed(workflowText, stepName).run ?? '';
}

/** The non-empty lines of `text`. */
function nonEmptyLines(text: string): string[] {
  return text.split('\n').filter(line => line !== '');
}

/**
 * Runs `scriptText`, the last of `programArguments`, with `program`, recording the calls its stand-ins append to the
 * file $PROBE_CALLS. `environment` is added to this process's, for the stand-ins to read.
 */
function runOverStandIns(
  program: string,
  programArguments: string[],
  environment: Record<string, string>,
): StepEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'workflow-step-'));
  const callsFile = path.join(folder, 'calls.txt');
  try {
    const ended = spawnSync(program, programArguments, {
      encoding: 'utf8',
      env: {...process.env, ...environment, PROBE_CALLS: callsFile},
    });
    return {
      status: ended.status,
      lines: nonEmptyLines(ended.stdout),
      calls: existsSync(callsFile)
        ? nonEmptyLines(readFileSync(callsFile, 'utf8'))
        : [],
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/**
 * Runs `script` in bash -e, as a workflow runs a step's script, after `standIns`: shell functions in place of the
 * programs it calls, which append each call's arguments to the file $PROBE_CALLS. `environment` is added to this
 * process's, for the stand-ins to read.
 */
export function runStepScript(
  standIns: string,
  script: string,
  environment: Record<string, string>,
): StepEnd {
  return runOverStandIns(
    'bash',
    ['-e', '-c', `${standIns}\n${script}`],
    environment,
  );
}

/**
 * Runs `script` in pwsh with $ErrorActionPreference 'stop', as a workflow runs a `shell: pwsh` step's script, after
 * `standIns`: PowerShell functions in place of the commands it calls, which append each call to the file $PROBE_CALLS.
 * `environment` is added to this process's, for the stand-ins to read.
 */
export function runPowerShellStepScript(
  standIns: string,
  script: string,
  environment: Record<string, string>,
): StepEnd {
  return runOverStandIns(
    'pwsh',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `$ErrorActionPreference = 'stop'\n${standIns}\n${script}`,
    ],
    environment,
  );
}
