/**
 * @fileoverview What the rows of Install devcontainer CLI share (card #3828, F-1201): the dialog as the editor draws it,
 * read whole, and the command run without waiting for its dialog.
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {startInWindow, waitFor} from '../windows/harness.ts';
import {evaluateAt} from '../windows/page-protocol.ts';
import {
  centreFacts,
  dialogDetailLines,
  dialogKindOf,
  dialogOf,
  pageOf,
  primaryButtonOf,
  waitForDialog,
} from '../windows/renderer.ts';

/** The detail of a success: the command's name is the launcher's, which an Insiders editor names `devcontainer-insiders`. */
export function secondLine(command: string): string[] {
  return [
    `Try running '${command} --help'`,
    'Note: you may need to restart your shell for PATH changes to take effect',
  ];
}

/** What a dialog shows, as a row compares it. */
export interface Shown {
  message: string;
  details: string[];
  buttons: string[];
  primary: string | undefined;
  kind: string | undefined;
}

/** Waits for the dialog of window `name` whose message, or its one line of text, is `text`, and reads it; a timeout names the dialog it saw last. */
export async function dialogShown(name: string, text: string): Promise<Shown> {
  let seen = 'no dialog';
  try {
    await waitFor(
      `the dialog "${text}" in ${name}`,
      async () => {
        const dialog = await dialogOf(name);
        seen = dialog === undefined ? 'no dialog' : JSON.stringify(dialog);
        const shownText =
          dialog?.message === '' ? dialog.details : dialog?.message;
        return shownText === text;
      },
      60_000,
    );
  } catch (caught) {
    throw new Error(`${String(caught)}; the last dialog seen: ${seen}`, {
      cause: caught,
    });
  }
  const dialog = await waitForDialog(name);
  return {
    message: dialog.message,
    details: await dialogDetailLines(name),
    buttons: [...dialog.buttons],
    primary: await primaryButtonOf(name),
    kind: await dialogKindOf(name),
  };
}

/**
 * Runs the command in `name` without waiting for its dialog: the window takes it at once, so that a second run can be
 * taken while the dialog of the first is open, as two quick invocations by the user are.
 */
export function runCommand(name: string): Promise<void> {
  return startInWindow(name, 'remote-containers.installUserCLI');
}

/** What `expression` gives in the page of window `name`. */
export async function inPage<Value>(
  name: string,
  expression: string,
): Promise<Value> {
  return evaluateAt<Value>(await pageOf(name), name, expression);
}

/** How many dialog boxes the page of window `name` holds. */
export function dialogBoxCount(name: string): Promise<number> {
  return inPage<number>(
    name,
    "document.querySelectorAll('.monaco-dialog-box').length",
  );
}

/** Whether the page of window `name` shows a progress bar or a spinner (a visible modifier-spin or loading codicon), in a notification or anywhere else. */
export function progressShown(name: string): Promise<boolean> {
  return inPage<boolean>(
    name,
    `[...document.querySelectorAll('.monaco-progress-container')].some(bar => bar.classList.contains('active') && !bar.classList.contains('done') && bar.getClientRects().length > 0) || [...document.querySelectorAll('.codicon-modifier-spin, .codicon-loading')].some(icon => icon.getClientRects().length > 0)`,
  );
}

/**
 * The source a notification of the extension carries: VS Code prints the display name of the extension that raised it,
 * which core's own notices (the shell environment's among them) and the other extensions' do not.
 */
const EXTENSION_SOURCE = (
  JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'packages',
        'remote-containers',
        'package.json',
      ),
      'utf8',
    ),
  ) as {displayName: string}
).displayName;

/**
 * The notifications the extension raised in window `name` so far, by their source, read from the notification centre,
 * which keeps a notification after its toast went (the containers extension keeps no record of what it shows, unlike
 * Remote - SSH's). Core's own notices, the shell environment's among them, carry no extension's source.
 */
export async function extensionNoticesOf(
  windowName: string,
): Promise<string[]> {
  return (await centreFacts(windowName))
    .filter(each => each.source.includes(EXTENSION_SOURCE))
    .map(each => each.message);
}
