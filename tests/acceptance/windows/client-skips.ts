/**
 * @fileoverview The skips of the rows whose criterion does not hold on the client of the run, in one place. Each skip
 * prints its reason before it skips, as `skipUntilEngineFakes` does, so a run's output says why a row did not run.
 */

/** The part of a row's or a hook's `this` that a skip uses. */
interface Skippable {
  skip(): never;
}

/**
 * Why a row about the local connection server skips on a Windows client: the extension reads
 * `remote.SSH.useLocalServer` as false there, and each window runs its own ssh in a hidden login terminal.
 */
export const NO_LOCAL_SERVER =
  'limitation #3943: a Windows client has no local connection server (remote.SSH.useLocalServer reads false), so each window runs its own ssh and a row about the shared connection would meet the terminal mode';

/** Why a row that needs an X server on the client skips where the client has none. */
export const NO_DISPLAY =
  'the client has no X display (DISPLAY is unset), so no X client can open what ssh forwards';

/** Why a row about the user's ControlMaster or ControlPersist skips on a Windows client. */
export const NO_CONNECTION_SHARING =
  'F-2102 BR-14: connection sharing is turned off on a Windows client';

/** Why a row about ProxyUseFdpass skips on a Windows client. */
export const NO_FDPASS = 'Windows OpenSSH has no ProxyUseFdpass';

/** Why a row that starts a second ssh-agent at a path of its own skips on a Windows client. */
export const NO_SECOND_AGENT =
  'Windows OpenSSH has one ssh-agent, the service at \\\\.\\pipe\\openssh-ssh-agent: ssh-agent -D -a <path> starts that service, which listens at no path the row names';

/** Why a row whose criterion names `ProxyCommand nc %h %p` skips on a Windows client. */
export const NO_NC =
  'a Windows client has no nc, which the ProxyCommand of the criterion runs';

/** Why a row that bounds a ProxyJump's recursion with an ssh of its own skips on a Windows client. */
export const NO_BOUNDED_RECURSION =
  "Windows OpenSSH starts a ProxyJump's ssh as its own argv[0] through CreateProcessW, which looks in ssh.exe's folder before the search path, so the ssh the row puts first on the path to bound the recursion is not the one the chain starts";

/** Prints `reason` and skips the row. */
function skipWith(context: Skippable, reason: string): never {
  console.log(`skipped: ${reason}`);
  return context.skip();
}

/** Whether the extension uses the local connection server on a client of `platform`: everywhere but Windows (#3943). */
export function usesLocalServer(platform: string = process.platform): boolean {
  return platform !== 'win32';
}

/** Skips the row on a Windows client (`platform`), printing `reason`. */
export function skipOnWindows(
  context: Skippable,
  reason: string,
  platform: string = process.platform,
): void {
  if (platform === 'win32') {
    skipWith(context, reason);
  }
}

/** Skips the row where the extension does not use the local connection server, for the reason of `NO_LOCAL_SERVER`. */
export function skipWhereNoLocalServer(
  context: Skippable,
  platform: string = process.platform,
): void {
  if (!usesLocalServer(platform)) {
    skipWith(context, NO_LOCAL_SERVER);
  }
}

/** Skips the row where the client has no X display: the `DISPLAY` of `environment`, the client's, unset or empty. */
export function skipWhereNoDisplay(
  context: Skippable,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): void {
  if (environment.DISPLAY === undefined || environment.DISPLAY === '') {
    skipWith(context, NO_DISPLAY);
  }
}
