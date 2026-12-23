/**
 * @fileoverview The host's own GnuPG for the `gpg` relay: where its agent's extra socket is and what its home folder
 * holds, asked of the host's `gpgconf` (found on the `PATH` of the editor's process) in the user's home folder. The
 * single-item form of `gpgconf --list-dirs` prints the path as it is, with no escaping. A host with no `gpgconf`, or
 * that does not answer with one absolute path, has no agent and no keyring for the container.
 */

import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {ProgramLookup} from 'lib-host';
import type {
  KeyringFile,
  KeyringFileName,
} from '../personalization/gpg-agent.ts';
import {type HostGit, runHostProgram} from './host-git-credential.ts';

/** How long `gpgconf` may take, in milliseconds. */
const GPGCONF_MILLISECONDS = 10_000;

/** The files of the keyring the container gets, in the order they are copied. */
const KEYRING_FILES: readonly KeyringFileName[] = [
  'pubring.kbx',
  'trustdb.gpg',
];

/** What a host reading needs of this machine. */
export interface HostGnupgPorts {
  host: HostGit;
  lookup?: ProgramLookup;
  /** The bytes of the file at `file`, or `undefined` when it is not there or cannot be read. */
  readKeyringFile?: (file: string) => Promise<Buffer | undefined>;
}

/** The text `gpgconf --list-dirs <name>` printed, when it is one absolute path on one line. */
async function listedDirectory(
  name: string,
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const run = await runHostProgram(
    'gpgconf',
    ['--list-dirs', name],
    '',
    cancellation,
    {...ports.host, milliseconds: GPGCONF_MILLISECONDS},
    ports.lookup,
  );
  const lines = run.stdout.split(/\r?\n/u).filter(line => line !== '');
  const [line] = lines;
  return run.status === 0 &&
    lines.length === 1 &&
    line !== undefined &&
    path.isAbsolute(line)
    ? line
    : undefined;
}

/** The path of the agent's extra socket, which a container may reach; none when the host has no answer. */
export function hostAgentExtraSocket(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  return listedDirectory('agent-extra-socket', ports, cancellation);
}

/** The bytes of `file` or nothing: a file that is not there, or that cannot be read, is not copied. */
async function readOrNothing(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch {
    return undefined;
  }
}

/** The files of the host's keyring that exist, from the folder its `gpgconf` names as the home. */
export async function hostKeyringFiles(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<KeyringFile[]> {
  const home = await listedDirectory('homedir', ports, cancellation);
  if (home === undefined) {
    return [];
  }
  const read = ports.readKeyringFile ?? readOrNothing;
  const files: KeyringFile[] = [];
  for (const name of KEYRING_FILES) {
    const bytes = await read(path.join(home, name));
    if (bytes !== undefined) {
      files.push({name, bytes});
    }
  }
  return files;
}
