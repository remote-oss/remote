/**
 * @fileoverview The one way a unit suite runs only on a client whose own shell is POSIX: a suite whose rows execute a
 * script meant for the remote host, or a fake host's shell. Such a script only ever runs on a POSIX host, so on a
 * Windows client the suite is registered as skipped, under its title and a suffix that names the reason
 * (`tools/check-host-script-scope.ts` checks every use).
 */

/** What the title of a suite skipped on a Windows client ends with. */
export const HOST_SCRIPT_SUFFIX = ' [host script: POSIX clients only, #4120]';

/**
 * Registers the suite `title` with the rows `body` declares: as `describe` on a POSIX client, and skipped with the
 * suffix on a Windows one. `platform` is the client's.
 */
export function describeHostScriptRuns(
  title: string,
  body: (this: Mocha.Suite) => void,
  platform: string = process.platform,
): void {
  if (platform === 'win32') {
    describe.skip(`${title}${HOST_SCRIPT_SUFFIX}`, body);
  } else {
    describe(title, body);
  }
}
