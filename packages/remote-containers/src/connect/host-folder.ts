/**
 * @fileoverview A folder made on an SSH host for one run: `mktemp -d` under the host's temporary folder makes it, with
 * a name nobody else has and a mode that leaves it to the host's user alone, over the host's channel.
 */

import type {HostChannel} from 'lib-host';
import {failureOf} from '../cli/host-override-store.ts';

/** The line the script prints with the folder's path, which no other line of it starts with. */
const MADE_PREFIX = 'folder=';

/** Makes the folder, exclusively and for the user alone (mode 0700), and prints its path. */
const MAKE_SCRIPT = [
  'set -e',
  'folder=$(mktemp -d "${TMPDIR:-/tmp}/${FOLDER_PREFIX}XXXXXXXX")',
  `printf '${MADE_PREFIX}%s\\n' "$folder"`,
  '',
].join('\n');

/**
 * Makes the user's own storage folder for this extension when it is missing, and prints its path. The mask leaves the
 * folders to the user alone; a folder the user does not own alone is no place for what the extension keeps there.
 */
const STORAGE_SCRIPT = [
  'set -e',
  'umask 077',
  'folder="${XDG_STATE_HOME:-$HOME/.local/state}/remote-oss/remote-containers"',
  'mkdir -p "$folder"',
  '[ -n "$(find "$folder" -maxdepth 0 -type d -user "$(id -un)" -perm 700 2>/dev/null)" ] || { echo "the folder $folder is not a directory of the user alone" >&2; exit 1; }',
  `printf '${MADE_PREFIX}%s\\n' "$folder"`,
  '',
].join('\n');

/** The path of a new folder on the host of `channel`, its name beginning with `prefix`. */
export function hostFolderMade(
  channel: HostChannel,
  prefix: string,
  cancellation: AbortSignal,
): Promise<string> {
  return folderOf(channel, MAKE_SCRIPT, {FOLDER_PREFIX: prefix}, cancellation);
}

/** The path of the user's storage folder for this extension on the host of `channel`, made when it is missing. */
export function hostStorageFolder(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<string> {
  return folderOf(channel, STORAGE_SCRIPT, {}, cancellation);
}

/** The folder `script` prints on the host of `channel`, run with `environment`. */
async function folderOf(
  channel: HostChannel,
  script: string,
  environment: Record<string, string>,
  cancellation: AbortSignal,
): Promise<string> {
  let made: string | undefined;
  const outcome = await channel.runScript(
    {
      script,
      interpreter: 'posixShell',
      environment,
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => {
      if (line.startsWith(MADE_PREFIX)) {
        made = line.slice(MADE_PREFIX.length);
      }
    },
  );
  const failure = failureOf(outcome);
  if (failure !== undefined || made === undefined) {
    throw new Error(
      `a folder was not made on the host: ${failure ?? 'the script gave no path'}`,
    );
  }
  return made;
}
