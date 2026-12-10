/**
 * @fileoverview What the rows about a configuration file at a location that is not well known share: the folder made
 * for a row, and the location pick of the wizard that a command starts.
 */

import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from './harness.ts';
import {quickPickFacts} from './renderer.ts';
import {closeScreen, rowsOf} from './authoring-support.ts';

/** The folder `name` of the run's `group`, made empty, with the file `relative` holding a configuration on the run's image. */
export function folderWith(
  group: string,
  name: string,
  relative: string,
): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), group, name);
  const file = path.join(folder, relative);
  mkdirSync(path.dirname(file), {recursive: true});
  writeFileSync(
    file,
    JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
    }),
  );
  return folder;
}

/** What the wizard's location pick shows in `window` once it has opened, and the pick closed. */
export async function wizardPickShown(
  window: string,
): Promise<{title: string | undefined; rows: string[]}> {
  await waitFor(
    'the wizard’s location pick',
    async () =>
      (await quickPickFacts(window))?.placeholder ===
      'Where would you like to create your container configuration?',
    120_000,
  );
  const facts = await quickPickFacts(window);
  const rows = (await rowsOf(window)).map(entry => entry[0]);
  await closeScreen(window);
  return {title: facts?.title, rows};
}

/** What the wizard's location pick shows once `command` has run in `window`, and the pick closed. */
export async function wizardPickAfter(
  window: string,
  command: string,
): Promise<{title: string | undefined; rows: string[]}> {
  await startInWindow(window, command);
  return wizardPickShown(window);
}
