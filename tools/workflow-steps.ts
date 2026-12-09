/**
 * @fileoverview A workflow file's text, and a step's script read by the step's name from it, for the rows that run or
 * read a step as its workflow has it.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {REPOSITORY_ROOT} from './repository.ts';

/** The parts of a workflow file the steps are read from. */
interface Workflow {
  jobs?: Record<string, {steps?: Array<{name?: string; run?: string}>}>;
}

/** The text of the workflow file `fileName` under .github/workflows. */
export function workflowText(fileName: string): string {
  return readFileSync(
    path.join(REPOSITORY_ROOT, '.github', 'workflows', fileName),
    'utf8',
  );
}

/** The script of the first step named `stepName` in `workflowText`, in job order; empty when no step with a script has it. */
export function stepScript(workflowText: string, stepName: string): string {
  const workflow = parseYaml(workflowText) as Workflow;
  return (
    Object.values(workflow.jobs ?? {})
      .flatMap(definition => definition.steps ?? [])
      .find(step => step.name === stepName)?.run ?? ''
  );
}
