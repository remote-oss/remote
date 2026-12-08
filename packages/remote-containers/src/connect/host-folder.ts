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

/** The path of a new folder on the host of `channel`, its name beginning with `prefix`. */
export async function hostFolderMade(
  channel: HostChannel,
  prefix: string,
  cancellation: AbortSignal,
): Promise<string> {
  let made: string | undefined;
  const outcome = await channel.runScript(
    {
      script: MAKE_SCRIPT,
      interpreter: 'posixShell',
      environment: {FOLDER_PREFIX: prefix},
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
