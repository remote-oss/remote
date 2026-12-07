/**
 * @fileoverview What the rows of the Issue Reporter share: the core reporter's auxiliary window, found on the editor's
 * debugging port and read through it, the same way the extension-pack rows reach it. The rows of card #2488 in the
 * ssh-core and trust suites read the same reporter, so the reading lives here.
 */

import path from 'node:path';
import {evaluateAt, LONG_READ_MILLISECONDS} from './page-protocol.ts';
import type {DebugTarget} from './page-list.ts';
import {listedTargets, portIn} from './page-list.ts';
import {variable} from './harness.ts';

/** A select of the reporter's form, as the reporter's page reads it. */
interface ReporterSelect {
  id: string;
  value: string;
  selected: string | null;
  options: string[];
}

/** A field of the reporter's form, as the reporter's page reads it. */
interface ReporterField {
  id: string;
  type: string;
  placeholder: string | null;
  value: string;
  checked: boolean | null;
}

/** The reporter's own page as its form reads it. */
export interface ReporterForm {
  title: string;
  text: string;
  selects: ReporterSelect[];
  fields: ReporterField[];
  buttons: string[];
}

/** The targets the editor's debugging port lists now, read from the port file the launch's editor writes. */
export async function editorTargets(): Promise<DebugTarget[]> {
  const port = portIn(
    path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort'),
  );
  if (port === undefined) {
    return [];
  }
  return listedTargets(port);
}

/** The listed targets that are the core reporter's auxiliary window. */
export function reporterTargets(
  targets: readonly DebugTarget[],
): DebugTarget[] {
  return targets.filter(
    target => target.type === 'page' && target.title === 'Issue Reporter',
  );
}

/** The first Issue Reporter target, waiting for it up to `milliseconds`, or undefined when none opens. */
export async function reporterAppears(
  milliseconds: number,
): Promise<DebugTarget | undefined> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const targets = await editorTargets().catch(() => []);
    const reporters = reporterTargets(targets);
    if (reporters.length > 0) {
      return reporters[0];
    }
    if (Date.now() > deadline) {
      return undefined;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

/** The reporter's own page as its form reads it: the selects, the fields and the whole visible text. */
const FORM_READ = `(() => {
  const selects = [...document.querySelectorAll('select')].map(select => ({
    id: select.id,
    value: select.value,
    selected: select.options[select.selectedIndex]?.text ?? null,
    options: [...select.options].map(option => option.text),
  }));
  const fields = [...document.querySelectorAll('input, textarea')].map(field => ({
    id: field.id,
    type: field.type,
    placeholder: field.placeholder || null,
    value: field.value,
    checked: field.type === 'checkbox' ? field.checked : null,
  }));
  const buttons = [...document.querySelectorAll('button')].map(button => button.textContent ?? '');
  return {
    title: document.title,
    text: document.body.innerText,
    selects,
    fields,
    buttons,
  };
})()`;

/** Reads the reporter's form at protocol address `address`, or undefined when there is no reporter. */
export async function reporterForm(
  address: string | undefined,
): Promise<ReporterForm | undefined> {
  if (address === undefined) {
    return undefined;
  }
  return evaluateAt<ReporterForm>(
    address,
    'the Issue Reporter window',
    FORM_READ,
    LONG_READ_MILLISECONDS,
  );
}

/** Closes the reporter at protocol address `address`, where the window's own close control does; the failure's text when closing failed. */
async function closeReporter(address: string): Promise<string | undefined> {
  try {
    await evaluateAt(
      address,
      'the Issue Reporter window',
      'window.close(); true',
    );
    return undefined;
  } catch (caught: unknown) {
    return String(caught);
  }
}

/** Closes the reporter the row measured, when it opened one, printing the failure's text when closing failed. */
export async function closeReported(
  address: string | undefined,
): Promise<void> {
  if (address === undefined) {
    return;
  }
  const failure = await closeReporter(address);
  if (failure !== undefined) {
    console.log(`c2488 close the reporter: ${failure}`);
  }
}
