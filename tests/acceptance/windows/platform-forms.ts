/**
 * @fileoverview The forms a value takes on the platform of the run, for the rows that compare what a window shows
 * (card #2828): core lays the buttons of a dialog out by the platform, and the product names an engine that is not the
 * CLI's default endpoint after the window's name, as the run's engine is on the Windows job (the stand-in at a named
 * TCP address, reading-2511-desktop-stand-in). A row writes the Linux form and these give the form of the platform, so
 * a row still fails on the wrong form.
 */

import path from 'node:path';

import {distroPathOf, longPath} from '../../../tools/engine-stand-in.ts';
import {editorFolderOf} from './editor-folder.ts';

/**
 * `relative`, a path under a folder as the platform writes it, in the one form the rows write: segments joined by `/`,
 * whatever the platform's separator is (`separator`).
 */
export function posixPath(
  relative: string,
  separator: string = path.sep,
): string {
  return relative.split(separator).join('/');
}

/**
 * The buttons of a core dialog in the order the platform lays them out. `linuxOrder` is the order observed on Linux, which
 * puts the primary button last; Windows puts it first and leaves the others as they are (observed on the Windows job).
 * macOS is not observed (its job never reached these rows), so it is taken as Linux.
 */
export function coreButtons(
  linuxOrder: readonly string[],
  platform: string = process.platform,
): string[] {
  const primary = linuxOrder.at(-1);
  return platform === 'win32' && primary !== undefined
    ? [primary, ...linuxOrder.slice(0, -1)]
    : [...linuxOrder];
}

/**
 * The platform's Back keybinding of the quick input, as the pinned bundle registers `workbench.action.quickInputBack`
 * (card #3484's decode against its KeyMod and KeyCode tables): Alt+LeftArrow on win32, Ctrl+- on macOS, and
 * Ctrl+Alt+- on Linux. The label the title bar writes, and the chord's stroke in the protocol's terms.
 */
export function backKeybinding(platform: string = process.platform): {
  label: string;
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  modifiers: 'ALT' | 'ALT_AND_CONTROL' | 'CONTROL';
} {
  if (platform === 'win32') {
    return {
      label: 'Back (Alt+LeftArrow)',
      key: 'ArrowLeft',
      code: 'ArrowLeft',
      windowsVirtualKeyCode: 37,
      modifiers: 'ALT',
    };
  }
  if (platform === 'darwin') {
    return {
      label: 'Back (⌃-)',
      key: '-',
      code: 'Minus',
      windowsVirtualKeyCode: 189,
      modifiers: 'CONTROL',
    };
  }
  return {
    label: 'Back (Ctrl+Alt+-)',
    key: '-',
    code: 'Minus',
    windowsVirtualKeyCode: 189,
    modifiers: 'ALT_AND_CONTROL',
  };
}

/** The label core writes on the quick input's Back button in the title bar: the platform's form of the keybinding. */
export function backLabel(platform: string = process.platform): string {
  return backKeybinding(platform).label;
}

/**
 * Whether `toast` is the notice of the checks before a reload (S283) as the product shows it: a Cancel and an endless
 * bar. The product shows it after half a second of those checks, which the engine of the Windows job takes and the
 * Linux one does not (gate.test.ts has the row that makes them slow on any platform); on every other platform, and for
 * any other toast, a row that expects no notice still sees it as extra.
 */
export function isPreReloadNotice(
  toast: {message: string; buttons: readonly string[]; progress?: string},
  platform: string = process.platform,
): boolean {
  return (
    platform === 'win32' &&
    toast.message === 'Reading Dev Container Configuration (show log)' &&
    toast.buttons.length === 1 &&
    toast.buttons[0] === 'Cancel' &&
    toast.progress === 'infinite'
  );
}

/**
 * The part the product adds to a window's name for the run's engine: ` @ <address>` when the run's engine is a named
 * endpoint, which `address` (the run's `DOCKER_HOST`) is on the Windows job, and none on a run that uses the default.
 */
export function engineSuffix(
  address: string | undefined = process.env.DOCKER_HOST,
  platform: string = process.platform,
): string {
  return platform === 'win32' && address?.startsWith('tcp://') === true
    ? ` @ ${address}`
    : '';
}

/**
 * The `Source` of a bind mount of `folder` as the run's engine reports it: on Windows the distro's `/mnt/<drive>/…`
 * path of the folder's long form (what the engine stand-in rewrites it to), elsewhere the folder as written.
 */
export function engineMountSourceOf(
  folder: string,
  platform: string = process.platform,
  longPathOf: (source: string) => string = longPath,
): string {
  return platform === 'win32'
    ? (distroPathOf(folder, longPathOf) ?? folder)
    : folder;
}

/**
 * How many characters of a remote label the status bar shows before it cuts the label with an ellipsis. Observed, not
 * documented: 40 characters, read off the indicators of the Windows job (`Dev Container: c43-stop @ tcp://127.0.0.…` and
 * `Dev Container: c43-restart @ tcp://127.0…`), so a row that compares a label says the label before the cut on a mismatch
 * ({@link labelNote}), and a different cut shows itself.
 */
const SHOWN_LABEL_LENGTH = 40;

/** A remote label as the status bar shows it: cut to its first characters and an ellipsis when it is longer. */
export function shownLabel(label: string): string {
  return label.length > SHOWN_LABEL_LENGTH
    ? `${label.slice(0, SHOWN_LABEL_LENGTH)}…`
    : label;
}

/** The label of a dev container window named `name` as the status bar shows it on this run: the name, the engine's suffix and the cut. */
export function containerLabel(
  name: string,
  address?: string,
  platform: string = process.platform,
): string {
  return shownLabel(
    `Dev Container: ${name}${engineSuffix(address ?? process.env.DOCKER_HOST, platform)}`,
  );
}

/** What a row adds to the message of a label that did not match: the label as the product writes it, before the status bar's cut. */
export function labelNote(
  name: string,
  address?: string,
  platform: string = process.platform,
): string {
  return `the label of ${name} before the status bar's cut is "Dev Container: ${name}${engineSuffix(address ?? process.env.DOCKER_HOST, platform)}", which is shown cut to its first ${String(SHOWN_LABEL_LENGTH)} characters and an ellipsis`;
}

/**
 * A local folder's `file:` URI as the editor gives it: on Windows a third slash, the drive letter in lower case and
 * forward slashes (observed on the Windows job, `file:///c:/Users/…`), and on Linux and macOS the path after `file://`.
 */
export function folderUriOf(
  folder: string,
  platform: string = process.platform,
): string {
  return platform === 'win32'
    ? `file:///${editorFolderOf(folder).replaceAll('\\', '/')}`
    : `file://${folder}`;
}

/** The rows the Details view adds under a bind mount on `platform`: the I/O performance hint where the Windows-side CLI runs the engine (F-0708), none elsewhere. */
export function ioPerformanceRows(
  platform: string = process.platform,
): string[] {
  return platform === 'win32'
    ? ['3 I/O performance: reduced by bridging OSes']
    : [];
}

/**
 * The placeholder of core's Open Recent picker, as the platform's core writes it [oss]
 * (src/vs/workbench/browser/actions/windowActions.ts, the openRecent pick): macOS names the Cmd-key and the
 * Option-key, the other platforms the Ctrl-key and the Alt-key (card #3487).
 */
export function recentPlaceholder(platform: string = process.platform): string {
  return platform === 'darwin'
    ? 'Select to open (hold Cmd-key to force new window or Option-key for same window)'
    : 'Select to open (hold Ctrl-key to force new window or Alt-key for same window)';
}

/**
 * Whether the dev container CLI syncs the container account to the host's user and group ids on `platform`: it does on
 * Linux only (CLI 0.89.0 returns no sync on any other platform but macOS with its option, which the suites do not set),
 * so elsewhere the account keeps the ids the image gave it and no `-uid` image is made.
 */
export function userIdSyncs(platform: string = process.platform): boolean {
  return platform === 'linux';
}
