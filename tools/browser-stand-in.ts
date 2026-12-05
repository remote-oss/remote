/**
 * @fileoverview The browser no launch may leave to the runner. A link the editor opens goes to the
 * `xdg-open` (or, on macOS, `open`) found first on its PATH; the run puts a recording one first on every launch's PATH,
 * so a row's link never reaches the runner's real browser, and the run fails if a real browser starts anyway.
 */

import {chmodSync, mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  openStandIn,
  WINDOWS_BROWSER_FILE,
  windowsBrowserStandIn,
  xdgOpenStandIn,
} from '../tests/acceptance/windows/external-browser.ts';

/** The folder of the run's recording browser, first on the PATH of every launch. */
export function browserFolderOf(runFolder: string): string {
  return path.join(runFolder, 'browser-bin');
}

/** Writes the recording `xdg-open`, `open` and the Windows recording browser into the run's browser folder. */
export function writeBrowserStandIn(runFolder: string): void {
  const folder = browserFolderOf(runFolder);
  mkdirSync(folder, {recursive: true});
  for (const [name, text] of [
    ['xdg-open', xdgOpenStandIn()],
    ['open', openStandIn()],
    [WINDOWS_BROWSER_FILE, windowsBrowserStandIn()],
  ] as const) {
    const program = path.join(folder, name);
    writeFileSync(program, text);
    chmodSync(program, 0o755);
  }
}

/**
 * `current` with `folder` after the folders a launch put first of its own, and before the run's search path: a launch
 * with a recording browser of its own (the ports launch's `xdg-bin`) keeps it ahead of this one, and a system `xdg-open`
 * or `open` is never reached. `current` is kept when it holds `folder` already, `folder` alone stands for an empty one,
 * and a PATH that does not end in the search path (a launch that limits it) gets `folder` last.
 */
function pathWithBrowser(
  current: string,
  folder: string,
  searchPath: string,
): string {
  if (current === '') {
    return folder;
  }
  if (current.split(path.delimiter).includes(folder)) {
    return current;
  }
  const endsInSearchPath =
    current === searchPath ||
    current.endsWith(`${path.delimiter}${searchPath}`);
  const own = endsInSearchPath
    ? current.slice(0, current.length - searchPath.length)
    : current;
  return [
    own.endsWith(path.delimiter) ? own.slice(0, -1) : own,
    folder,
    endsInSearchPath ? searchPath : '',
  ]
    .filter(part => part !== '')
    .join(path.delimiter);
}

/**
 * `environment` with the run's browser folder on its PATH after the folders the launch put first itself and before
 * the run's search path: the launch's own PATH when it names one, else `searchPath`.
 */
export function withBrowserStandIn(
  environment: Readonly<Record<string, string | undefined>> | undefined,
  runFolder: string,
  searchPath: string,
): Record<string, string | undefined> {
  const folder = browserFolderOf(runFolder);
  const current = environment?.PATH ?? searchPath;
  return {
    ...environment,
    PATH: pathWithBrowser(current, folder, searchPath),
  };
}

/** The PowerShell that lists the host's processes on Windows as `ps -A -o pid=,etime=,comm=` does: id, `d-hh:mm:ss`, name. */
const WINDOWS_LISTING = [
  'Get-Process | ForEach-Object {',
  '$started = $null; try { $started = $_.StartTime } catch {};',
  'if ($started) { $elapsed = New-TimeSpan -Start $started;',
  '"{0} {1}-{2:d2}:{3:d2}:{4:d2} {5}" -f $_.Id, $elapsed.Days, $elapsed.Hours, $elapsed.Minutes, $elapsed.Seconds, $_.ProcessName } }',
].join(' ');

/** The command that lists the host's processes in the form `browsersStartedIn` reads: `ps` where there is one, the process table through PowerShell on Windows. */
export function processListingCommand(platform: NodeJS.Platform): {
  program: string;
  programArguments: string[];
} {
  return platform === 'win32'
    ? {
        program: 'powershell.exe',
        programArguments: ['-NoProfile', '-Command', WINDOWS_LISTING],
      }
    : {program: 'ps', programArguments: ['-A', '-o', 'pid=,etime=,comm=']};
}

/** The programs that are a web browser, by the name of the process: the runner's own, not the editor's helpers. */
const BROWSER_PROGRAMS: ReadonlySet<string> = new Set([
  'chrome',
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
  'firefox',
  'epiphany',
  'brave',
  'brave-browser',
  'msedge',
  'microsoft-edge',
  'opera',
  'vivaldi',
  'Google Chrome',
  'Safari',
  'Firefox',
  'Microsoft Edge',
  'Brave Browser',
]);

/** The seconds an `etime` of `ps` says (`[[dd-]hh:]mm:ss`), or undefined for text that is not one. */
function secondsOfElapsed(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 +
    Number(hours ?? 0) * 3600 +
    Number(minutes) * 60 +
    Number(seconds)
  );
}

/**
 * The web browsers a listing of `ps -A -o pid=,etime=,comm=` shows as started within the last `ranSeconds` (and a
 * few seconds' margin): `<pid> <name>` each. A browser that was running before the run is not the run's.
 */
export function browsersStartedIn(
  listing: string,
  ranSeconds: number,
): string[] {
  const margin = 5;
  return listing.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (match === null) {
      return [];
    }
    const [, processId, elapsed, command] = match as unknown as [
      string,
      string,
      string,
      string,
    ];
    const running = secondsOfElapsed(elapsed);
    const name = path.basename(command);
    return running !== undefined &&
      running <= ranSeconds + margin &&
      BROWSER_PROGRAMS.has(name)
      ? [`${processId} ${name}`]
      : [];
  });
}

/**
 * The command that says where the browsers `started` (lines of `browsersStartedIn`: `<pid> <name>`) came from: each
 * one's parent, its start time and the program's own name and folder, never its arguments (a link's path and query would show in a public log), so that a sighting names the program that started it.
 */
export function browserOriginsCommand(
  platform: NodeJS.Platform,
  started: readonly string[],
): {program: string; programArguments: string[]} {
  const numbers = started.map(line => String(Number.parseInt(line, 10)));
  return platform === 'win32'
    ? {
        program: 'powershell.exe',
        programArguments: [
          '-NoProfile',
          '-Command',
          [
            `Get-CimInstance Win32_Process -Filter "${numbers.map(number => `ProcessId=${number}`).join(' or ')}" | ForEach-Object {`,
            '$parent = Get-Process -Id $_.ParentProcessId -ErrorAction SilentlyContinue;',
            '"{0} parent {1} {2} started {3:o}: {4}" -f $_.ProcessId, $_.ParentProcessId, $parent.ProcessName, $_.CreationDate, $_.ExecutablePath }',
          ].join(' '),
        ],
      }
    : {
        program: 'ps',
        programArguments: [
          '-o',
          'pid=,ppid=,lstart=,comm=',
          '-p',
          numbers.join(','),
        ],
      };
}
