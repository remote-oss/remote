/**
 * @fileoverview The forms a value takes on the platform of the run, for the rows that compare what a window shows
 * (card #2828): core lays the buttons of a dialog out by the platform, and the product names an engine that is not the
 * CLI's default endpoint after the window's name, as the run's engine is on the Windows job (the stand-in at a named
 * TCP address, reading-2511-desktop-stand-in). A row writes the Linux form and these give the form of the platform, so
 * a row still fails on the wrong form.
 */

import {existsSync, rmSync, writeFileSync} from 'node:fs';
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

/** What the case probe does on a file system: make a file, ask whether a name exists, remove a file. */
export interface ProbeFiles {
  make(file: string): void;
  exists(file: string): boolean;
  remove(file: string): void;
}

const REAL_FILES: ProbeFiles = {
  make: file => {
    writeFileSync(file, '');
  },
  exists: existsSync,
  remove: file => {
    rmSync(file, {force: true});
  },
};

/**
 * Whether the file system of `folder` tells two names that differ only in case apart: it makes `probe-a` there and asks
 * for `PROBE-A`, and removes what it made. A fact of the file system, read from the folder, not from the platform's name.
 */
export function caseSensitive(
  folder: string,
  files: ProbeFiles = REAL_FILES,
): boolean {
  const probe = path.join(folder, 'probe-case-a');
  files.make(probe);
  try {
    return !files.exists(path.join(folder, 'PROBE-CASE-A'));
  } finally {
    files.remove(probe);
  }
}

/**
 * The label of the title button that takes a quick input back, with the keybinding core gives the command on the
 * platform: Ctrl+Alt+- on Linux, Alt+LeftArrow on Windows (observed on the Windows job). macOS is not observed, so it
 * is taken as Linux, as `coreButtons` takes it.
 */
export function backLabel(platform: string = process.platform): string {
  return platform === 'win32' ? 'Back (Alt+LeftArrow)' : 'Back (Ctrl+Alt+-)';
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
 * The `settings` of a container window's payload that the product writes for the run's engine: `{host: <address>}`
 * when the engine's suffix would be non-empty, a named endpoint on Windows, and `{}` on every run without one.
 */
export function engineSettingsOf(
  platform: string = process.platform,
  address: string = process.env.DOCKER_HOST ?? '',
): {settings?: {host: string}} {
  return platform === 'win32' && address.startsWith('tcp://')
    ? {settings: {host: address}}
    : {};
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

/** The label of a dev container window with no name as the status bar shows it on this run: the engine's suffix and the cut. */
export function bareContainerLabel(
  address?: string,
  platform: string = process.platform,
): string {
  return shownLabel(
    `Dev Container${engineSuffix(address ?? process.env.DOCKER_HOST, platform)}`,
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
 * The URI object core stores as the configuration file in the authority of a container window's folder, in the
 * platform's form: on Windows the editor names the drive path's letter in lower case and the URI encodes it as `c%3A`
 * (observed on the Windows job), while on Linux and macOS the path is as the harness wrote it.
 */
export function configFileUriOf(
  configuration: string,
  platform: string = process.platform,
): {$mid: 1; fsPath: string; external: string; path: string; scheme: 'file'} {
  if (platform !== 'win32') {
    return {
      $mid: 1,
      fsPath: configuration,
      external: `file://${configuration}`,
      path: configuration,
      scheme: 'file',
    };
  }
  const fsPath = editorFolderOf(configuration);
  const slashes = fsPath.replaceAll('\\', '/');
  return {
    $mid: 1,
    fsPath,
    external: `file:///${slashes.charAt(0)}%3A${slashes.slice(2)}`,
    path: `/${slashes}`,
    scheme: 'file',
  };
}

/**
 * What a Windows or macOS host adds to the Reopen in Container notification of a Git repository with a cloneable remote
 * (F-0708 AC-19, remote-containers#117): the sentence at the end of the message and the link of its last words, to the
 * page that explains the volumes; on Linux nothing.
 */
export function cloneInVolumeNotice(platform: string = process.platform): {
  sentence: string;
  links: Array<{text: string; href: string}>;
} {
  return platform === 'linux'
    ? {sentence: '', links: []}
    : {
        sentence:
          ' Or: Clone repository in Docker volume for better I/O performance.',
        links: [
          {
            text: 'better I/O performance',
            href: 'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md#mount-performance-and-container-volumes',
          },
        ],
      };
}

/**
 * How long a reload that reuses the running server may take to resolve its remote: two seconds on Linux and macOS, and
 * eight on Windows, where a reuse took 5.7 to 6.5 s and a fresh connect 9.5 to 11.2 s on the measurement host
 * (#2828), so the bound is above every reuse and below every fresh connect and still says that the reload reuses.
 */
export function reuseMilliseconds(platform: string = process.platform): number {
  return platform === 'win32' ? 8000 : 2000;
}

/**
 * Whether the dev container CLI syncs the container account to the host's user and group ids on `platform`: it does on
 * Linux only (CLI 0.89.0 returns no sync on any other platform but macOS with its option, which the suites do not set),
 * so elsewhere the account keeps the ids the image gave it and no `-uid` image is made.
 */
export function userIdSyncs(platform: string = process.platform): boolean {
  return platform === 'linux';
}

/** The rows the Details view adds under a bind mount on `platform`: the I/O performance hint where the Windows-side CLI runs the engine (F-0708), none elsewhere. */
export function ioPerformanceRows(
  platform: string = process.platform,
): string[] {
  return platform === 'win32'
    ? ['3 I/O performance: reduced by bridging OSes']
    : [];
}
