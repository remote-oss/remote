/**
 * @fileoverview What C2 knows of Docker Desktop on each host: where it is installed, how it is started and its process
 * listed, which error texts of the CLI mean that the daemon is not up yet, and how long a failed check waits for it.
 * The start's program, arguments and paths come from this table alone, never from a setting, and are spawned with an
 * argument list and no shell.
 */

import type {EngineProvider} from './providers.ts';

/** How many times, or for how long, a failed check is repeated. */
export type RecheckBound =
  {kind: 'count'; limit: number} | {kind: 'time'; limit: number};

/** How an installed Docker Desktop is told: a file that exists, or a program whose output names it. */
export type Installation =
  | {kind: 'file'; path: string}
  | {
      kind: 'listing';
      program: string;
      parameters: readonly string[];
      text: string;
    };

/** What one host's Docker Desktop is started, found and waited for with. */
export interface DesktopData {
  /** How the installed application is told. */
  installation: Installation;
  /** The program that starts it in the background, and its arguments. */
  start: {program: string; parameters: readonly string[]};
  /** The program that lists its process, its arguments, and the name the listing holds when it runs. */
  listing: {
    program: string;
    parameters: readonly string[];
    processName: string;
  };
  /** How often a failed check is repeated, in milliseconds. */
  recheckIntervalMilliseconds: number;
  /** The bound of the re-checks when the application was already running, and when this check started it. */
  rechecks: {running: RecheckBound; started: RecheckBound};
}

/** The words of the CLI's errors that mean the daemon is not up, in lower case. */
const DAEMON_DOWN_TEXTS: readonly string[] = [
  'failed to connect to the docker api',
  'cannot connect to the docker daemon',
];

const INTERVAL = 5000;
const SIX_CHECKS: RecheckBound = {kind: 'count', limit: 6};
const FIVE_MINUTES: RecheckBound = {kind: 'time', limit: 5 * 60 * 1000};

/**
 * The bounds of a Podman machine: six re-checks when it already runs, five minutes when this check started it, since a
 * machine's start boots a virtual machine on macOS and on Windows alike.
 */
export const PODMAN_MACHINE_RECHECKS: DesktopData['rechecks'] = {
  running: SIX_CHECKS,
  started: FIVE_MINUTES,
};

/** The program of Docker Desktop for Linux's start, found on the editor's PATH; it is only ever given `--user`. */
const SYSTEMCTL = 'systemctl';

/** The unit of Docker Desktop for Linux's user service. */
const LINUX_UNIT = 'docker-desktop';

/**
 * The table: macOS starts the application in the background, Windows runs the installed program, Linux starts the
 * user service of Docker Desktop for Linux, which needs no privilege (6.4 steps 2 and 5); every Linux program is
 * `systemctl --user ...`.
 */
const DESKTOP_DATA: Readonly<Record<string, DesktopData>> = {
  darwin: {
    installation: {kind: 'file', path: '/Applications/Docker.app'},
    start: {
      program: '/usr/bin/open',
      parameters: ['--background', '-a', 'Docker'],
    },
    listing: {
      program: '/usr/bin/pgrep',
      parameters: ['-lx', 'Docker Desktop'],
      processName: 'Docker Desktop',
    },
    recheckIntervalMilliseconds: INTERVAL,
    rechecks: {running: SIX_CHECKS, started: SIX_CHECKS},
  },
  win32: {
    installation: {
      kind: 'file',
      path: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
    },
    start: {
      program: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
      parameters: [],
    },
    listing: {
      program: 'C:\\Windows\\System32\\tasklist.exe',
      parameters: [
        '/FI',
        'IMAGENAME eq Docker Desktop.exe',
        '/FO',
        'CSV',
        '/NH',
      ],
      processName: 'Docker Desktop.exe',
    },
    recheckIntervalMilliseconds: INTERVAL,
    rechecks: {running: SIX_CHECKS, started: FIVE_MINUTES},
  },
  linux: {
    installation: {
      kind: 'listing',
      program: SYSTEMCTL,
      parameters: ['--user', 'list-unit-files', `${LINUX_UNIT}.service`],
      text: `${LINUX_UNIT}.service`,
    },
    start: {program: SYSTEMCTL, parameters: ['--user', 'start', LINUX_UNIT]},
    listing: {
      program: SYSTEMCTL,
      parameters: ['--user', 'is-active', LINUX_UNIT],
      processName: 'active',
    },
    recheckIntervalMilliseconds: INTERVAL,
    rechecks: {running: SIX_CHECKS, started: FIVE_MINUTES},
  },
};

/** The data of the host `platform` (a value of `process.platform`); none for a host with no automatic start. */
export function desktopDataOf(platform: string): DesktopData | undefined {
  return Object.hasOwn(DESKTOP_DATA, platform)
    ? DESKTOP_DATA[platform]
    : undefined;
}

/** Whether the error text of a failed check says that the daemon is not up. */
export function daemonDownText(errorText: string): boolean {
  const lower = errorText.toLowerCase();
  return DAEMON_DOWN_TEXTS.some(words => lower.includes(words));
}

/**
 * Whether a failed check starts Docker Desktop: the host has start data, Docker Desktop (for Linux, when its context is
 * current) is the provider in use, and the error says the daemon is not up.
 */
export function shouldStartDesktop(
  data: DesktopData | undefined,
  provider: EngineProvider,
  errorText: string,
): boolean {
  return (
    data !== undefined &&
    (provider === 'dockerDesktop' || provider === 'dockerDesktopLinux') &&
    daemonDownText(errorText)
  );
}

/** The bound of the re-checks: the one for an application already running, or the one for an application this check started. */
export function recheckBoundOf(
  data: Pick<DesktopData, 'rechecks'>,
  startedByThisCheck: boolean,
): RecheckBound {
  return startedByThisCheck ? data.rechecks.started : data.rechecks.running;
}

/**
 * Whether one more re-check may run, after `done` re-checks and `elapsedMilliseconds` since the start. A count allows
 * `limit` re-checks; a time allows a re-check while the time since the start is within the limit.
 */
export function mayRecheck(
  bound: RecheckBound,
  done: number,
  elapsedMilliseconds: number,
): boolean {
  return bound.kind === 'count'
    ? done < bound.limit
    : elapsedMilliseconds <= bound.limit;
}
