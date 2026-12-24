/**
 * @fileoverview The start of Clone Repository in Container Volume in an open window, which the clone rows of every
 * launch share: the warning, the source typed into the pick, and the accept.
 */

import {startInWindow, waitFor} from './harness.ts';
import {
  acceptQuickPick,
  answerDialog,
  dialogOf,
  quickPickOf,
  typeInQuickPick,
  watchQuickInput,
} from './renderer.ts';

/** The text of the clone warning, which shows once in the profile. */
export const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The window a clone was started in, and how many quick inputs it had shown when the pick was accepted. */
export interface StartedClone {
  /** The name of the window the command ran in. */
  window: string;
  /** The mark to give `quickInputsSince` for the quick inputs the accepted pick leads to. */
  quickInputsMark: number;
  /** The placeholder of the pick that was accepted, which stays on screen for a moment after the accept. */
  pickPlaceholder: string;
  /** Whether the clone warning showed, and was given its Got It. */
  warned: boolean;
}

/**
 * Runs the command in the open window `local` with `source` typed into its pick, giving the warning its Got It when it
 * shows. It gives the window, and the mark of its quick inputs taken with the pick open.
 */
export async function startCloneIn(
  local: string,
  source: string,
): Promise<StartedClone> {
  await startInWindow(local, 'remote-containers.openRepositoryInUniqueVolume');
  return sourceTypedIn(local, source);
}

/**
 * Settles the clone warning when it shows, types `source` into the source pick a clone command opened in window `local`
 * and accepts it, whichever way the command was started.
 */
export async function sourceTypedIn(
  local: string,
  source: string,
): Promise<StartedClone> {
  await waitFor(
    'the clone warning or the source pick',
    async () =>
      (await dialogOf(local)) !== undefined ||
      (await quickPickOf(local)) !== undefined,
    60_000,
  );
  const warned = (await dialogOf(local))?.message === CLONE_WARNING;
  if (warned) {
    await answerDialog(local, 'Got It');
  }
  await watchQuickInput(local);
  await typeInQuickPick(local, source);
  const quickInputsMark = await watchQuickInput(local);
  const pickPlaceholder = (await quickPickOf(local))?.placeholder ?? '';
  await acceptQuickPick(local);
  return {window: local, quickInputsMark, pickPlaceholder, warned};
}
