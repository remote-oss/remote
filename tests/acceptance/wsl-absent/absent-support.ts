/**
 * @fileoverview What the rows of a Windows machine with no WSL share: the guard that the machine is in that state, the
 * error the commands show (F-6101 S063) and the reads of what a command that only shows it must leave as it was.
 */

import {strictEqual} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {runCommand} from '../../../tools/command-runner.ts';
import {wslText} from '../../../tools/acceptance-wsl.ts';
import {
  inWindow,
  readUserSettings,
  waitFor,
  windowEvents,
  windowNames,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  quickInputsSince,
  toastFacts,
  watchQuickInput,
} from '../windows/renderer.ts';

/** The error of S063. */
export const NOT_DETECTED =
  'Windows Subsystem for Linux not detected. The WSL extension requires Windows 10 with the Windows Subsystem for Linux feature installed.';

/** The page the Documentation button opens. */
export const INSTALL_PAGE =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-wsl/installing-wsl.md';

/** What `wsl.exe --status` prints when the feature is not installed. */
export const NOT_INSTALLED = 'Windows Subsystem for Linux is not installed';

/** How long a read waits after the error has shown, for a late notification, dialog, window or reload to appear. */
const SETTLE_MILLISECONDS = 3000;

/** An error notification as the window shows it: its words, its source and severity, and its buttons in order. */
export interface ErrorFacts {
  message: string;
  source: string;
  severity: string;
  buttons: Array<{label: string; primary: boolean}>;
}

/** The one notification a command shows: an error from "WSL" with "Install Now" as the primary button, then "Documentation". */
export const ERROR: readonly ErrorFacts[] = [
  {
    message: NOT_DETECTED,
    source: 'Source: WSL',
    severity: 'error',
    buttons: [
      {label: 'Install Now', primary: true},
      {label: 'Documentation', primary: false},
    ],
  },
];

/** What a command that only shows the error leaves unchanged. */
export interface Quiet {
  /** The quick inputs that became visible since the read began, whichever has closed again. */
  quickInputs: string[];
  /** Whether a dialog is open. */
  dialog: boolean;
  /** Whether the set of windows differs from the one the read began with. */
  windowsChanged: boolean;
  /** Whether the user settings differ from those the read began with. */
  settingsChanged: boolean;
  /** The `activated` and `deactivated` events of the window since the read began, which a reload or a new window gives. */
  lifecycle: string[];
}

/** The reads of a command that left everything as it was. */
export const QUIET: Quiet = {
  quickInputs: [],
  dialog: false,
  windowsChanged: false,
  settingsChanged: false,
  lifecycle: [],
};

/**
 * Fails unless this machine has no WSL: `wsl.exe --status` must end non-zero with the not-installed sentence, decoded
 * from UTF-16LE. A row that starts here fails here and not in a later assertion about the product.
 */
export function guardAbsent(): void {
  const result = runCommand('wsl.exe', ['--status']);
  const text = wslText(`${result.stdout}${result.stderr}`);
  strictEqual(
    result.status !== 0 && text.includes(NOT_INSTALLED),
    true,
    `this machine has WSL: wsl.exe --status ended ${String(result.status)} with ${JSON.stringify(text)}`,
  );
}

/** The notifications of window `name` that show the error, with their source, severity and buttons. */
async function errorsOf(name: string): Promise<ErrorFacts[]> {
  return (await toastFacts(name))
    .filter(each => each.message === NOT_DETECTED)
    .map(({message, source, severity, buttons}) => ({
      message,
      source,
      severity,
      buttons,
    }));
}

/** Starts watching window `name`: the function it returns reads what changed since, once the caller has acted and waited. */
export async function watching(name: string): Promise<() => Promise<Quiet>> {
  const mark = await watchQuickInput(name);
  const eventsBefore = windowEvents(name).length;
  const windowsBefore = windowNames().join(',');
  const settingsBefore = readUserSettings();
  return async () => ({
    quickInputs: await quickInputsSince(name, mark),
    dialog: (await dialogOf(name)) !== undefined,
    windowsChanged: windowNames().join(',') !== windowsBefore,
    settingsChanged: readUserSettings() !== settingsBefore,
    lifecycle: windowEvents(name)
      .slice(eventsBefore)
      .map(each => each.event)
      .filter(event => event === 'activated' || event === 'deactivated'),
  });
}

/** What running a command showed and left. */
export interface Observed extends Quiet {
  errors: ErrorFacts[];
  /** The text of each notification in the centre. */
  centre: string[];
}

/**
 * Runs `action` in window `name` with its notifications cleared and its changes watched, waits for the error and a while
 * after it, and gives what the window shows and what changed.
 */
export async function observe(
  name: string,
  action: () => Promise<void>,
): Promise<Observed> {
  await inWindow(name, 'notifications.clearAll');
  const read = await watching(name);
  await action();
  await waitFor(
    `the not-detected error in window ${name}`,
    async () => (await errorsOf(name)).length > 0,
    30_000,
  );
  await delay(SETTLE_MILLISECONDS);
  return {
    errors: await errorsOf(name),
    ...(await read()),
    centre: await notificationCentre(name),
  };
}
