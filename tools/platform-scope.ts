/**
 * @fileoverview What a unit row may know of the client's platform, in one place (`tools/check-host-script-scope.ts`
 * checks every use). A suite whose rows execute a POSIX shell script, the host's scripts, a fake host's shell or the
 * harness's fake POSIX clients, runs on POSIX clients only, through `describeHostScriptRuns`. A suite over a harness or
 * tool path that a Windows client never reaches runs on POSIX clients only, through `describePosixClientPaths`. A suite
 * that plays a Windows host under pwsh on a POSIX client, with stand-ins for Windows' own programs and calls, runs on
 * POSIX clients only, through `describePlayedWindowsHost`. On a Windows client each registers its suite as skipped,
 * under its title and a suffix that names the reason; a suite that needs the real Windows host runs there alone,
 * through `describeWindowsClientRuns`, and is skipped elsewhere under its own suffix. A row whose
 * expectation depends on the platform reads `KEEPS_MODES`, `HAS_PROCESS_GROUPS` or `HAS_CLI_PTY`, and a row whose
 * criterion is given a Linux client reads `IS_LINUX_CLIENT`.
 */

/** What the title of a suite of host scripts skipped on a Windows client ends with. */
export const HOST_SCRIPT_SUFFIX = ' [host script: POSIX clients only, #4120]';

/** What the title of a suite of POSIX client paths skipped on a Windows client ends with. */
export const POSIX_CLIENT_PATH_SUFFIX = ' [POSIX client path, #4120]';

/** What the title of a suite that plays a Windows host, skipped on a Windows client, ends with. */
export const PLAYED_WINDOWS_HOST_SUFFIX =
  ' [Windows host played on a POSIX client, #5763]';

/** What the title of a suite that needs the real Windows host, skipped on any other client, ends with. */
export const WINDOWS_CLIENT_SUFFIX = ' [Windows client only, #5763]';

/** Whether the client's file system keeps POSIX modes; Windows expresses access as access lists instead. */
export const KEEPS_MODES: boolean = process.platform !== 'win32';

/** Whether the client has process groups and POSIX signals. */
export const HAS_PROCESS_GROUPS: boolean = process.platform !== 'win32';

/** Whether the client is a Linux client: a criterion given a Linux client is read there alone. */
export const IS_LINUX_CLIENT: boolean = process.platform === 'linux';

/** Whether the CLI preload gives a pty on the client: on Linux and macOS, not on Windows, where the rows that need one are skipped. */
export const HAS_CLI_PTY: boolean =
  process.platform === 'linux' || process.platform === 'darwin';

/**
 * The program and arguments that run the `#!/bin/sh` launcher at `launcher` as the client's own tools run it: the file
 * itself where the client executes a script by its first line, and Git for Windows' `sh` on Windows, which is how Git
 * runs `GIT_ASKPASS` (#5989). `platform` is the client's.
 */
export function launcherRunOf(
  launcher: string,
  platform: string = process.platform,
): {program: string; words: string[]} {
  return platform === 'win32'
    ? {program: 'sh', words: [launcher]}
    : {program: launcher, words: []};
}

/** `value` on a client that keeps modes, and `undefined` on one that does not; `keepsModes` is the client's. */
export function whereModesAreKept<Value>(
  value: Value,
  keepsModes: boolean = KEEPS_MODES,
): Value | undefined {
  return keepsModes ? value : undefined;
}

/** Registers the suite `title` with the rows `body` declares: as itself off Windows, and skipped with `suffix` on it. */
function describeOffWindows(
  title: string,
  body: (this: Mocha.Suite) => void,
  suffix: string,
  platform: string,
): void {
  if (platform === 'win32') {
    describe.skip(`${title}${suffix}`, body);
  } else {
    describe(title, body);
  }
}

/** Registers the suite `title`, whose rows execute a POSIX shell script, for POSIX clients only. `platform` is the client's. */
export function describeHostScriptRuns(
  title: string,
  body: (this: Mocha.Suite) => void,
  platform: string = process.platform,
): void {
  describeOffWindows(title, body, HOST_SCRIPT_SUFFIX, platform);
}

/**
 * Registers the suite `title`, over a path a Windows client never reaches, for POSIX clients only. `platform` is the
 * client's.
 */
export function describePosixClientPaths(
  title: string,
  body: (this: Mocha.Suite) => void,
  platform: string = process.platform,
): void {
  describeOffWindows(title, body, POSIX_CLIENT_PATH_SUFFIX, platform);
}

/**
 * Registers the suite `title`, whose rows play a Windows host under pwsh with stand-ins for Windows' own programs and
 * calls, for POSIX clients only. `platform` is the client's.
 */
export function describePlayedWindowsHost(
  title: string,
  body: (this: Mocha.Suite) => void,
  platform: string = process.platform,
): void {
  describeOffWindows(title, body, PLAYED_WINDOWS_HOST_SUFFIX, platform);
}

/** Registers the suite `title`, whose rows need the real Windows host, for Windows clients only. `platform` is the client's. */
export function describeWindowsClientRuns(
  title: string,
  body: (this: Mocha.Suite) => void,
  platform: string = process.platform,
): void {
  if (platform === 'win32') {
    describe(title, body);
  } else {
    describe.skip(`${title}${WINDOWS_CLIENT_SUFFIX}`, body);
  }
}
