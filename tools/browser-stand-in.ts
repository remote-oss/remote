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

/** The folder of the run's recording browser, first on the PATH of every launch, as `paths` joins it. */
export function browserFolderOf(
  runFolder: string,
  paths: path.PlatformPath = path,
): string {
  return paths.join(runFolder, 'browser-bin');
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
 * Whether the `PATH` entry `entry` names `folder`, however its separators are written, and with both resolved alike:
 * on Windows a folder written without its drive resolves to one with it (#5355).
 */
function namesFolder(
  entry: string,
  folder: string,
  paths: path.PlatformPath,
): boolean {
  return entry !== '' && paths.resolve(entry) === paths.resolve(folder);
}

/**
 * `current` with `folder` after the folders a launch put first of its own, and before the run's search path: a launch
 * with a recording browser of its own (a launch's own PATH folder) keeps it ahead of this one, and a system `xdg-open`
 * or `open` is never reached. When `current` names `folder` already it keeps its place, written as `folder` is and
 * named once: on Windows a launch's `<run>/browser-bin` holds a `/`, which cmd reads as a switch in the path of the
 * recording browser it starts, so that no link is recorded (#5197). `folder` alone stands for an empty `current`, and
 * a PATH that does not end in the search path (a launch that limits it) gets `folder` last.
 */
function pathWithBrowser(
  current: string,
  folder: string,
  searchPath: string,
  paths: path.PlatformPath,
): string {
  if (current === '') {
    return folder;
  }
  const entries = current.split(paths.delimiter);
  if (entries.some(entry => namesFolder(entry, folder, paths))) {
    const first = entries.findIndex(entry => namesFolder(entry, folder, paths));
    return entries
      .map((entry, index) => (index === first ? folder : entry))
      .filter(
        (entry, index) => index === first || !namesFolder(entry, folder, paths),
      )
      .join(paths.delimiter);
  }
  const endsInSearchPath =
    current === searchPath ||
    current.endsWith(`${paths.delimiter}${searchPath}`);
  const own = endsInSearchPath
    ? current.slice(0, current.length - searchPath.length)
    : current;
  return [
    own.endsWith(paths.delimiter) ? own.slice(0, -1) : own,
    folder,
    endsInSearchPath ? searchPath : '',
  ]
    .filter(part => part !== '')
    .join(paths.delimiter);
}

/**
 * `environment` with the run's browser folder on its PATH after the folders the launch put first itself and before
 * the run's search path: the launch's own PATH when it names one, else `searchPath`. `paths` is the client's path
 * module, the host's unless a test names Windows'.
 */
export function withBrowserStandIn(
  environment: Readonly<Record<string, string | undefined>> | undefined,
  runFolder: string,
  searchPath: string,
  paths: path.PlatformPath = path,
): Record<string, string | undefined> {
  const folder = browserFolderOf(runFolder, paths);
  const current = environment?.PATH ?? searchPath;
  return {
    ...environment,
    PATH: pathWithBrowser(current, folder, searchPath, paths),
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
 * one's process, parent, start time and command line, in the form `reducedOrigins` reads.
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
            '"{0}`t{1}`t{2}`t{3:o}`t{4}" -f $_.ProcessId, $_.ParentProcessId, $parent.ProcessName, $_.CreationDate, $_.CommandLine }',
          ].join(' '),
        ],
      }
    : {
        program: 'ps',
        programArguments: [
          '-o',
          'pid=,ppid=,lstart=,args=',
          '-p',
          numbers.join(','),
        ],
      };
}

/** The scheme and authority of a URL-looking word, without its user, path, query or fragment; `file:` alone for a file URL. */
function addressOf(word: string): string | undefined {
  const match = /^"?([a-z][a-z0-9+.-]*):(?:\/\/([^/\\?#"\s]+))?/iu.exec(word);
  if (match === null) {
    return undefined;
  }
  const [, scheme = '', authority] = match;
  if (scheme.toLowerCase() === 'file') {
    return 'file:';
  }
  // A user and password come before the last `@` of the authority, whatever they hold.
  return authority === undefined
    ? undefined
    : `${scheme}://${authority.slice(authority.lastIndexOf('@') + 1)}`;
}

/** The words of a command line, a double-quoted run being one word. */
function wordsOf(commandLine: string): string[] {
  return [...commandLine.matchAll(/"[^"]*"|\S+/gu)].map(each => each[0]);
}

/** One origin line of `browserOriginsCommand`'s answer, reduced to what a public log may hold. */
function reducedOrigin(line: string, platform: NodeJS.Platform): string {
  const [processId, parentId, ...rest] =
    platform === 'win32'
      ? line.split('\t')
      : (/^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/u
          .exec(line)
          ?.slice(1) ?? []);
  // Windows gives the parent's name and the start time before the command line, which may itself hold tabs.
  const middle = platform === 'win32' ? rest.slice(0, 2) : rest.slice(0, 1);
  const commandLine = (
    platform === 'win32' ? rest.slice(2) : rest.slice(1)
  ).join('\t');
  const [program = '', ...others] = wordsOf(commandLine);
  const addresses = others.flatMap(word => addressOf(word) ?? []);
  return [
    `${processId ?? '?'} parent ${parentId ?? '?'}`,
    ...middle,
    `program ${program.replaceAll('"', '')}`,
    ...addresses.map(address => `address ${address}`),
  ].join(' ');
}

/**
 * What `browserOriginsCommand` printed, reduced for a public log: for each process its id, its parent's id (and name on
 * Windows), its start time and its program, and of its arguments only the scheme and host (with the port) of a URL, or
 * `file:` for a file URL. No other argument, and no path, query, fragment or user of a URL, is kept: a link can carry an
 * OAuth code and state.
 */
export function reducedOrigins(
  platform: NodeJS.Platform,
  answer: string,
): string {
  return answer
    .split('\n')
    .map(line => line.replace(/\r$/u, ''))
    .filter(line => line.trim() !== '')
    .map(line => reducedOrigin(line, platform))
    .join('\n');
}
