/**
 * @fileoverview A workflow step's script, read by the step's name from the workflow file's text, for the rows that run
 * or read a step as its workflow has it.
 */

import {parse as parseYaml} from 'yaml';

/** The parts of a workflow file the steps are read from. */
interface Workflow {
  jobs?: Record<string, {steps?: Array<{name?: string; run?: string}>}>;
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
