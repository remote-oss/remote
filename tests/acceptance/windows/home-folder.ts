/**
 * @fileoverview The folders of a run that sit under the home folder of the process (card #3623, H5): a path written
 * `~/…`, `${userHome}/…` or `${env:HOME}/…` names a folder of the run only when the folder is under the home, and the
 * run's own folder is in the machine's temporary folder. The folders are removed with the run's.
 */

import {mkdirSync, rmdirSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {variable} from './harness.ts';

/** The name of the folder under the home that holds the folders of the runs. */
const HOME_RUNS = '.remote-oss-acceptance';

/** The folder of the run `runId` under `home`: where the run's folders under the home are made. */
export function homeRunFolderOf(home: string, runId: string): string {
  return path.join(home, HOME_RUNS, runId);
}

/** The folder `label` of this run under the home folder, made empty; its path relative to the home never leaves it. */
export function freshHomeFolder(label: string): string {
  const folder = path.join(
    homeRunFolderOf(os.homedir(), variable('HARNESS_RUN_ID')),
    label,
  );
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** Removes the folders of this run under the home folder. */
export function removeHomeRunFolder(): void {
  const folder = homeRunFolderOf(os.homedir(), variable('HARNESS_RUN_ID'));
  rmSync(folder, {recursive: true, force: true});
  try {
    // The folder that holds the runs' folders goes too once no other run has one.
    rmdirSync(path.dirname(folder));
  } catch {
    // Another run's folder is in it, or it is already gone.
  }
}
