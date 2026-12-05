/**
 * @fileoverview The folder of the shutdown helper's socket on an SSH host, and the checks that stand before the helper
 * binds and before any lease connects: the folder is a directory of the user alone, and the socket in it is a socket of
 * the user's, neither of them a link. The script prints the checked path, and the window connects to that path only.
 */

import type {HostChannel, ScriptRequest} from 'lib-host';

/** The line the folder script prints with the checked folder, which no other line of it starts with. */
const FOLDER_PREFIX = 'socketfolder=';

/**
 * Names the folder: the host's runtime folder when `RUNTIME_DIR` is set, else a folder of the user's own under the
 * temporary folder `TEMPORARY`, made with mode 0700 when it is missing. Then checks that it is a directory (a link
 * is none) owned by the user, with mode 0700, and prints it.
 */
const FOLDER_SCRIPT = [
  'set -e',
  'umask 077',
  'if [ -n "$RUNTIME_DIR" ]; then',
  '  folder="$RUNTIME_DIR"',
  'else',
  '  folder="${TEMPORARY:-/tmp}/remote-oss-$(id -u)"',
  '  mkdir -p -- "$folder"',
  'fi',
  'if [ -L "$folder" ] || [ -z "$(find "$folder" -maxdepth 0 -type d -user "$(id -un)" -perm 700 2>/dev/null)" ]; then',
  '  echo "the folder $folder is not a directory of the user alone" >&2',
  '  exit 1',
  'fi',
  `printf '${FOLDER_PREFIX}%s\\n' "$folder"`,
  '',
].join('\n');

/** Succeeds when `SOCKET` is not there, or is a socket (not a link) of the user. */
const SOCKET_SCRIPT = [
  'if [ ! -e "$SOCKET" ] && [ ! -L "$SOCKET" ]; then exit 0; fi',
  'if [ -L "$SOCKET" ] || [ ! -S "$SOCKET" ] || [ -z "$(find "$SOCKET" -maxdepth 0 -user "$(id -un)" 2>/dev/null)" ]; then',
  '  echo "the path $SOCKET is not a socket of the user" >&2',
  '  exit 1',
  'fi',
  '',
].join('\n');

/** The folder that was checked, or why none was. */
export type SocketFolder =
  {kind: 'checked'; folder: string} | {kind: 'refused'; reason: string};

/** What a script run gave: its last standard error line and its status, or why it did not run. */
function refusalOf(
  outcome: Awaited<ReturnType<HostChannel['runScript']>>,
  fallback: string,
): string | undefined {
  if (outcome.kind === 'failed') {
    return outcome.failure.detail;
  }
  return outcome.status === 0 ? undefined : fallback;
}

/** The request of one of the scripts, run for the user's shell with `environment`. */
function requestOf(
  script: string,
  environment: Record<string, string>,
  cancellation: AbortSignal,
): ScriptRequest {
  return {
    script,
    interpreter: 'posixShell',
    environment,
    input: {kind: 'text', text: ''},
    cancellation,
  };
}

/**
 * The checked folder of the helper's socket on the host of `channel`. `runtimeFolder` is the host's `XDG_RUNTIME_DIR` as
 * its environment sets it, and `temporaryFolder` its temporary folder.
 */
export async function checkedSocketFolderOf(
  channel: HostChannel,
  places: {runtimeFolder: string | undefined; temporaryFolder: string},
  cancellation: AbortSignal,
): Promise<SocketFolder> {
  let folder: string | undefined;
  const outcome = await channel.runScript(
    requestOf(
      FOLDER_SCRIPT,
      {
        RUNTIME_DIR: places.runtimeFolder ?? '',
        TEMPORARY: places.temporaryFolder,
      },
      cancellation,
    ),
    line => {
      if (line.startsWith(FOLDER_PREFIX)) {
        folder = line.slice(FOLDER_PREFIX.length);
      }
    },
  );
  const refusal = refusalOf(
    outcome,
    'the folder for the shutdown helper is not a directory of the user alone',
  );
  if (refusal !== undefined) {
    return {kind: 'refused', reason: refusal};
  }
  return folder === undefined
    ? {kind: 'refused', reason: 'the check gave no folder'}
    : {kind: 'checked', folder};
}

/** Whether the socket at `socket` is no link and is the user's, or is not there yet; the reason when it is not. */
export async function socketCheckedOn(
  channel: HostChannel,
  socket: string,
  cancellation: AbortSignal,
): Promise<{kind: 'checked'} | {kind: 'refused'; reason: string}> {
  const refusal = refusalOf(
    await channel.runScript(
      requestOf(SOCKET_SCRIPT, {SOCKET: socket}, cancellation),
      () => undefined,
    ),
    `the path ${socket} is not a socket of the user`,
  );
  return refusal === undefined
    ? {kind: 'checked'}
    : {kind: 'refused', reason: refusal};
}
