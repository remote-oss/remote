/**
 * @fileoverview What the rows of Clone Repository in Named Container Volume share: the steps of the command up to its
 * folder box and the reads of the window that reloads once the folder is accepted.
 */

import {strictEqual} from 'node:assert';
import {
  connectedToContainer,
  startInWindow,
  waitFor,
} from '../windows/harness.ts';
import {
  acceptQuickPick,
  answerDialog,
  answerInputBox,
  detailedQuickPickRows,
  hasStatusItem,
  inputBoxOf,
  quickPickOf,
  toastDetails,
  typeInQuickPick,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {type Sampled, sampledWindow} from '../windows/sampled-window.ts';

/** The repository a new volume is cloned with: public, with a `.devcontainer/devcontainer.json`. */
export const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';
/** The trust confirmation's message, owned by F-0106 and shared with F-0701. */
const TRUST =
  'Cloning a repository in a Dev Container may execute arbitrary code.';
/** The standard hint VS Code core appends to an input box's message. */
const HINT = "(Press 'Enter' to confirm or 'Escape' to cancel)";
/** The prompt of the volume-name box, S167. */
export const VOLUME_NAME_PROMPT = 'Enter the volume name.';
/** The prompt of the folder-name box, S166. */
export const FOLDER_NAME_PROMPT = 'Enter the target folder name.';

/** What the window of `name` showed beside its connecting toast while it reloaded: the toast's toolbars, and whether the Restricted Mode item was ever there. */
interface SampledChrome {
  toolbars: string[];
  restricted: boolean;
}

/** Samples window `name` every 80 ms for the toolbar of the connecting toast and the Restricted Mode item, until the returned function is called. */
function sampledChrome(name: string): () => Promise<SampledChrome> {
  const toolbars = new Set<string>();
  const watch = {done: false, restricted: false};
  const sampling = (async () => {
    while (!watch.done) {
      for (const toast of await toastDetails(name).catch(() => [])) {
        if (toast.message.startsWith('Connecting to Dev Container')) {
          toolbars.add(JSON.stringify(toast.toolbar));
        }
      }
      watch.restricted =
        watch.restricted ||
        (await hasStatusItem(name, 'status.workspaceTrust').catch(() => false));
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  return async () => {
    watch.done = true;
    await sampling;
    return {toolbars: [...toolbars].sort(), restricted: watch.restricted};
  };
}

/** What the command showed from its volume pick until the container was reached, and the folder it was given. */
export interface ClonedThrough {
  /** The placeholder of the volume pick. */
  placeholder: string;
  /** The folder box's prefilled value, which Enter accepted. */
  folder: string;
  /** Whether the Restricted Mode item showed in the window with the folder box open. */
  restrictedBefore: boolean;
  sampled: Sampled;
  chrome: SampledChrome;
}

/**
 * Runs the command in `window` to the folder box with a new volume `volume` for REPOSITORY, presses Enter there, and
 * samples the window that takes its folder's name as its title, until it is connected to the container.
 */
export async function cloneThroughFolderBox(
  window: string,
  volume: string,
): Promise<ClonedThrough> {
  await start(window);
  await pickSource(window, REPOSITORY);
  const pick = await volumePick(window);
  await acceptQuickPick(window);
  await boxOf(window, VOLUME_NAME_PROMPT);
  await typeInBox(window, volume);
  await acceptQuickPick(window);
  const folderBox = await boxOf(window, FOLDER_NAME_PROMPT);
  const restrictedBefore = await hasStatusItem(window, 'status.workspaceTrust');
  await answerInputBox(window, folderBox.value);
  // The window takes its folder's name as its title as Enter is pressed (AC-11), so the samplers, which ask the page
  // of that name, start only now: before it they would poll the pages for a window that is not there.
  const stopSampling = sampledWindow('vscode-remote-try-node');
  const stopChrome = sampledChrome('vscode-remote-try-node');
  await connectedToContainer('vscode-remote-try-node', 900_000);
  return {
    placeholder: pick.placeholder,
    folder: folderBox.value,
    restrictedBefore,
    sampled: await stopSampling(),
    chrome: await stopChrome(),
  };
}

/** Has `win` start the named-volume command, settling the trust confirmation the first time. */
let trustSettled = false;
/** Runs the command in `window`; the first window settles the trust confirmation, which the run remembers. */
export async function start(window: string): Promise<void> {
  await startInWindow(window, 'remote-containers.openRepositoryInVolume');
  if (trustSettled) {
    return;
  }
  try {
    const dialog = await waitForDialog(window);
    strictEqual(dialog.message, TRUST);
    await answerDialog(window, 'Got It');
  } catch (caught) {
    if (!(caught instanceof Error && caught.message.includes('timed out'))) {
      throw caught;
    }
  }
  trustSettled = true;
}

/** Types `url` into the repository-source pick, whose exact match accepts the typed source. */
export async function pickSource(window: string, url: string): Promise<void> {
  await waitFor(
    `the source pick of window ${window}`,
    async () =>
      (await quickPickOf(window))?.placeholder ===
      'Provide repository URL or pick a repository source.',
    60_000,
  );
  await typeInQuickPick(window, url);
  await acceptQuickPick(window);
}

/** Waits for the volume pick of `win`, by its own S318 placeholder, so that a closing source pick is never read; gives it. */
export async function volumePick(window: string): Promise<{
  placeholder: string;
  rows: Awaited<ReturnType<typeof detailedQuickPickRows>>;
}> {
  await waitFor(
    `the volume pick of window ${window}`,
    async () =>
      (await quickPickOf(window))?.placeholder ===
      'Select the volume for the cloned repository',
    60_000,
  );
  const shown = await waitForQuickPick(window, 10_000);
  return {
    placeholder: shown.placeholder,
    rows: await detailedQuickPickRows(window),
  };
}

/** The message of the input box open in `win`, without the standard hint core appends. */
export async function liveMessageOf(window: string): Promise<string> {
  const shown = await inputBoxOf(window);
  return shown === undefined ? '' : shown.message.replace(HINT, '').trim();
}

/** The value the input box open in `win` holds, or undefined when no box is open. */
export async function boxValueOf(window: string): Promise<string | undefined> {
  const shown = await inputBoxOf(window);
  return shown === undefined ? undefined : shown.value;
}

/** Waits for the input box of `window` to open and gives its value and message, without the hint; with `prompt`, waits for the box that shows it, so a closing box is never read. */
export async function boxOf(
  window: string,
  prompt?: string,
): Promise<{value: string; message: string}> {
  if (prompt !== undefined) {
    await waitFor(
      `the ${prompt} box of window ${window}`,
      async () => (await liveMessageOf(window)) === prompt,
      60_000,
    );
  }
  await waitFor(
    `the input box of window ${window} to open`,
    async () => {
      const value = await boxValueOf(window);
      return value !== undefined && value !== '';
    },
    60_000,
  );
  const shown = await inputBoxOf(window);
  if (shown === undefined) {
    throw new Error(`the input box of window ${window} closed`);
  }
  return {value: shown.value, message: shown.message.replace(HINT, '').trim()};
}

/** Types `text` into the input box open in `window`, replacing its value, and leaves the box open. */
export async function typeInBox(window: string, text: string): Promise<void> {
  await typeInQuickPick(window, text);
}
