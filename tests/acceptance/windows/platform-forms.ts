/**
 * @fileoverview The forms a value takes on the platform of the run, for the rows that compare what a window shows
 * (card #2828): core lays the buttons of a dialog out by the platform, and the product names an engine that is not the
 * CLI's default endpoint after the window's name, as the run's engine is on the Windows job (the stand-in at a named
 * TCP address, reading-2511-desktop-stand-in). A row writes the Linux form and these give the form of the platform, so
 * a row still fails on the wrong form.
 */

import path from 'node:path';

import {distroPathOf, longPath} from '../../../tools/engine-paths.ts';
import {editorFolderOf} from './editor-folder.ts';
import {usesLocalServer} from './client-skips.ts';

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
 * The buttons of a dialog as the harness recorded them: a `failureDialog` or `notice` record line keeps the order in
 * which the extension passed its buttons, the same on every client, because nothing on that path sees how core lays
 * the dialog out. A record line's buttons are written through this helper, to say so where the choice is made; the
 * buttons of a dialog read from the window take `coreButtons`.
 */
export function recordedButtons(order: readonly string[]): string[] {
  return [...order];
}

/**
 * The buttons of a core dialog read from the window, in the order the platform lays them out; a record line's buttons
 * are `recordedButtons`. `linuxOrder` is the order observed on Linux, which puts the primary button last; Windows puts
 * it first and leaves the others as they are (observed on the Windows job). macOS is not observed (its job never
 * reached these rows), so it is taken as Linux.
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

/** After how long of the checks before a reload the product shows its notice (S283, F-0408): half a second. */
const PRE_RELOAD_NOTICE_MILLISECONDS = 500;

/** How much earlier than the product's half second the checks end and still have no notice for a row to expect. */
const PRE_RELOAD_NOTICE_SLACK_MILLISECONDS = 100;

/** How long the notice must have been up for a row that samples every 100 ms plus a reading of the page to be sure to have seen it. */
const PRE_RELOAD_NOTICE_SAMPLED_MILLISECONDS = 1000;

/** What checks before a reload of a given length say of the pre-reload notice (S283). */
export type PreReloadNotice = 'forbidden' | 'allowed' | 'expected';

/**
 * What checks that took `checksMilliseconds` (the product's own `the checks before the reload took <n> ms`, from the
 * start of the checks' progress to its first close) say of the notice of them: shown after half a second of them on
 * any platform, so checks of half a second or more expect it, ones that ended well before have no notice to show and
 * a notice then is early, and in between either is no fault.
 */
export function preReloadNoticeFor(
  checksMilliseconds: number,
): PreReloadNotice {
  if (
    checksMilliseconds <
    PRE_RELOAD_NOTICE_MILLISECONDS - PRE_RELOAD_NOTICE_SLACK_MILLISECONDS
  ) {
    return 'forbidden';
  }
  return checksMilliseconds >= PRE_RELOAD_NOTICE_MILLISECONDS
    ? 'expected'
    : 'allowed';
}

/**
 * Whether a row that samples the notice must have seen it: the notice, shown after half a second of the checks, has been
 * up for longer than the sampler's largest gap between two readings, and for at least a second, which is the floor of
 * that gap: a pause of 100 ms plus a read of the page, which a loaded runner lengthens.
 */
export function preReloadNoticeSampled(
  checksMilliseconds: number,
  largestGapMilliseconds = 0,
): boolean {
  return (
    checksMilliseconds - PRE_RELOAD_NOTICE_MILLISECONDS >=
    Math.max(PRE_RELOAD_NOTICE_SAMPLED_MILLISECONDS, largestGapMilliseconds)
  );
}

/** The largest gap between two consecutive times of `takenAt`, in milliseconds; none of a run with fewer than two. */
export function largestGapOf(takenAt: readonly number[]): number {
  return takenAt.reduce(
    (largest, time, index) =>
      index === 0
        ? largest
        : Math.max(largest, time - (takenAt[index - 1] ?? time)),
    0,
  );
}

/** The length of the last checks before a reload the log lines say (`the checks before the reload took <n> ms`), or none. */
export function checksMillisecondsOf(
  lines: readonly string[],
): number | undefined {
  const checks = lines.flatMap(line => {
    const matched = /^the checks before the reload took (\d+) ms$/u.exec(line);
    return matched?.[1] === undefined ? [] : [Number(matched[1])];
  });
  return checks.at(-1);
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
 * The chord of core's Close Window keybinding on `platform`, as the pinned bundle registers
 * `workbench.action.closeWindow` (card #4442's decode against its KeyMod and KeyCode tables, as #3484's for Back):
 * the keybinding is `{mac: {primary: 3125}, linux: {primary: 574, secondary: [3125]}, win: {primary: 574,
 * secondary: [3125]}}`, where 3125 is CtrlCmd | Shift | KeyW and 574 is Alt | F4. CtrlCmd is the Meta key on macOS
 * and the Control key elsewhere, so the chord to send is Command+Shift+W on darwin and Control+Shift+W (the
 * secondary binding) on win32 and linux: `modifiers` in the protocol's terms, 12 being 4 Meta + 8 Shift and 10
 * being 2 Control + 8 Shift.
 */
export function closeWindowStroke(platform: string = process.platform): {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  nativeVirtualKeyCode: number;
  modifiers: number;
} {
  return {
    key: 'W',
    code: 'KeyW',
    windowsVirtualKeyCode: 87,
    nativeVirtualKeyCode: 87,
    modifiers: platform === 'darwin' ? 12 : 10,
  };
}

/**
 * Whether `toast` is the notice of the checks before a reload (S283) as the product shows it: a Cancel and an endless
 * bar. Whether the notice is a fault is what {@link preReloadNoticeFor} says of the checks.
 */
export function isPreReloadNotice(toast: {
  message: string;
  buttons: readonly string[];
  progress?: string;
}): boolean {
  return (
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
 * The `-v` argument that mounts `folder` into a second engine's container at the path the engine reads it by (card
 * #4509): the engine's form of the folder on both sides. The fixtures' docker goes through the engine stand-in, which
 * rewrites a `C:\\…` source to its `/mnt/c/…` path but not the target, so the daemon refused the target
 * (`invalid mode: \\Users\\…`); with the form on both sides the stand-in has nothing left to rewrite.
 */
export function sharedBindOf(
  folder: string,
  platform: string = process.platform,
  longPathOf: (source: string) => string = longPath,
): string {
  const path = engineMountSourceOf(folder, platform, longPathOf);
  return `${path}:${path}`;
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

/**
 * A local path's `file:` URI as the editor's `Uri.toString()` writes it, which is the form the window agent reports a
 * window's folders in and the label `devcontainer.config_file` of a container records its file in: on Windows a third
 * slash, the drive letter in lower case and its colon written `%3A` (observed on the Windows job,
 * `file:///c%3A/Users/…`), and on Linux and macOS the path after `file://`.
 */
export function editorUriOf(
  file: string,
  platform: string = process.platform,
): string {
  return platform === 'win32'
    ? `file:///${editorFolderOf(file)
        .replaceAll('\\', '/')
        .replace(/^([a-z]):/u, '$1%3A')}`
    : `file://${file}`;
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

/**
 * Whether node can spawn a program that is a script with no extension and a `#!/bin/sh` first line, as a row's
 * `dev.containers.dockerPath` names: on win32 `spawn` and `execFile` answer ENOENT for it, so a row that needs one
 * skips there (a `.cmd` would fail with EINVAL in current node, so only an executable would do).
 */
export function extensionlessScriptSpawns(
  platform: string = process.platform,
): boolean {
  return platform !== 'win32';
}

/** Whether the rows that fake how the engine answers with a program at `dockerPath` skip on `platform`. */
export function engineFakesSkipped(
  platform: string = process.platform,
): boolean {
  return platform === 'win32';
}

/**
 * Skips the row on every client but a Windows one, saying why: the criterion it asserts is given a Windows local folder
 * window, which no other client has. `context` is the row's or the hook's `this`.
 */
export function skipOffWindowsClient(
  context: {skip(): never},
  platform: string = process.platform,
): void {
  if (platform !== 'win32') {
    console.log(
      'skipped: the criterion is given a Windows local folder window, which this client has not',
    );
    context.skip();
  }
}

/**
 * Skips the row on Windows, naming card #3421: the row fakes how the engine answers with a program at
 * `dev.containers.dockerPath`, which the engine address of `tools/engine-stand-in.ts` takes over on every client
 * (reading-2828-engine-fakes). `context` is the row's or the hook's `this`.
 */
export function skipUntilEngineFakes(
  context: {skip(): never},
  platform: string = process.platform,
): void {
  if (engineFakesSkipped(platform)) {
    console.log(
      'skipped on Windows until card #3421 gives the row an engine address in place of a program at dockerPath; the Linux and macOS runs cover the row',
    );
    context.skip();
  }
}

/**
 * Whether the dev container CLI reads an image's details from the registry without pulling it: it looks for the
 * manifest of the host's own platform, which a Linux image's index holds only on a Linux host. On a darwin or
 * win32 host the lookup finds no manifest of the host's platform, so the CLI pulls the image during the
 * configuration read (F-0206 AC-37 / F-0408 AC-15 platform notes).
 */
export function cliReadsImageWithoutPull(
  platform: string = process.platform,
): boolean {
  return platform === 'linux';
}

/**
 * The terminals a window connected in the default mode lists before it opens one: none where the extension uses the
 * local connection server, and the login terminal of the terminal mode, `install` (connect-ports.ts), on a Windows
 * client, which never uses that server (#3943).
 */
export function connectTerminals(
  platform: string = process.platform,
): string[] {
  return usesLocalServer(platform) ? [] : ['install'];
}

/**
 * The `LocalCommand` that prints `output` on its standard output and `error` on its standard error and exits with
 * status 3, in the shell ssh runs it with on `platform`: cmd on Windows, whose `echo` keeps the blank before an `&` or a
 * redirection, so each `echo` stands in parentheses there; sh elsewhere.
 */
export function markersCommand(
  output: string,
  error: string,
  platform: string = process.platform,
): string {
  return platform === 'win32'
    ? `(echo ${output}) & (echo ${error}) 1>&2 & exit /b 3`
    : `echo ${output}; echo ${error} >&2; exit 3`;
}

/**
 * The `LocalCommand` that appends the alias ssh expands `%n` to as a line of `file` and exits with status 3, in the
 * shell ssh runs it with on `platform`: cmd on Windows, whose `echo` prints quotes and keeps the blank before a
 * redirection, so the alias is bare and the `echo` stands in parentheses there; sh elsewhere.
 */
export function aliasLineCommand(
  file: string,
  platform: string = process.platform,
): string {
  return platform === 'win32'
    ? `(echo %n)>> "${file}" & exit /b 3`
    : `echo "%n" >> ${file}; exit 3`;
}

/**
 * Whether `address` is a URI by its scheme, which has two characters or more: a Windows drive path such as `C:\x` also
 * holds a colon, and names a local folder (card #5332).
 */
export function isUriAddress(address: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]+:/.test(address);
}

/**
 * The program of a ProxyCommand that joins the client's stdin and stdout to `%h:%p`: the relay a row writes where the
 * client has no `nc`, as a Windows client has none.
 */
export const PROXY_RELAY_SOURCE = `const net = require('node:net');
const socket = net.connect(Number(process.argv[3]), process.argv[2]);
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('error', () => process.exit(1));
socket.on('close', () => process.exit(0));
`;

/**
 * The ProxyCommand line of a row that wants `nc %h %p`: that on Linux and macOS, and on Windows, which has no `nc`, the
 * run's own node with the relay script `relay` (`PROXY_RELAY_SOURCE` in a file), each path in quotes and with `/`.
 */
export function proxyCommandOf(
  relay: string,
  platform: string = process.platform,
  node: string = process.execPath,
): string {
  return platform === 'win32'
    ? `ProxyCommand ${quotedWithSlashes(node)} ${quotedWithSlashes(relay)} %h %p`
    : 'ProxyCommand nc %h %p';
}

/** A file path in double quotes with `/` between its segments, as a ProxyCommand line of a Windows client takes it. */
function quotedWithSlashes(file: string): string {
  return `"${file.split('\\').join('/')}"`;
}

/** Whether the client has an `nc` of its own on its PATH: a Windows client has none. */
export function clientHasNc(platform: string = process.platform): boolean {
  return platform !== 'win32';
}
