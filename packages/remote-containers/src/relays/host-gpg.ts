/**
 * @fileoverview The host's own GnuPG for the `gpg` relay: where its agent's extra socket is and what its home folder
 * holds, asked of the host's `gpgconf` (found on the `PATH` of the editor's process) in the user's home folder. The
 * single-item form of `gpgconf --list-dirs` prints the path as it is, with no escaping. A host with no `gpgconf`, or
 * that does not answer with one absolute path, has no agent and no keyring for the container.
 */

import {readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import type {ProgramLookup} from 'lib-host';
import {
  type KeyringFile,
  type KeyringFileName,
  usesKeyboxd,
} from '../personalization/gpg-agent.ts';
import {type HostGit, runHostProgram} from './host-git-credential.ts';

/** How long `gpgconf` may take, in milliseconds. */
const GPGCONF_MILLISECONDS = 10_000;

/** How long `gpgconf --launch gpg-agent` may take, in milliseconds. */
const LAUNCH_MILLISECONDS = 10_000;

/** The files of the keyring the container gets, in the order they are copied, and the one of keyboxd mode. */
const KEYRING_FILES: readonly KeyringFileName[] = [
  'pubring.kbx',
  'pubring.gpg',
  'trustdb.gpg',
];
const KEYBOXD_KEYRING_FILES: readonly KeyringFileName[] = ['trustdb.gpg'];

/** What a host's GnuPG holds for the container: whether it stores its keys in keyboxd, and the keyring files that are there to copy. */
export interface HostGnupg {
  keyboxd: boolean;
  files: KeyringFile[];
}

/** What a host reading needs of this machine. */
export interface HostGnupgPorts {
  host: HostGit;
  lookup?: ProgramLookup;
  /** The bytes of the file at `file`, or `undefined` when it is not there or cannot be read. */
  readKeyringFile?: (file: string) => Promise<Buffer | undefined>;
  /** Whether `folder` exists and is a folder. */
  directoryExists?: (folder: string) => Promise<boolean>;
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

/** Whether `folder` exists and is a folder. */
async function isDirectory(folder: string): Promise<boolean> {
  try {
    return (await stat(folder)).isDirectory();
  } catch {
    return false;
  }
}

/** The path of the host's keyboxd socket; none when the host has no answer. */
export function hostKeyboxdSocket(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  return listedDirectory('keyboxd-socket', ports, cancellation);
}

/** Starts the host's keyboxd, which `gpgconf` launches on demand; a failure is not told, the connect that follows shows it. */
export async function launchHostKeyboxd(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<void> {
  await runHostProgram(
    'gpgconf',
    ['--launch', 'keyboxd'],
    '',
    cancellation,
    {...ports.host, milliseconds: GPGCONF_MILLISECONDS},
    ports.lookup,
  );
}

/** The host's public keys as armored text, from the host's `gpg --export`; none when the host has no keys or does not answer. */
export async function exportHostKeys(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const run = await runHostProgram(
    'gpg',
    ['--batch', '--armor', '--export'],
    '',
    cancellation,
    {...ports.host, milliseconds: GPGCONF_MILLISECONDS},
    ports.lookup,
  );
  return run.status === 0 && run.stdout.trim() !== '' ? run.stdout : undefined;
}

/** The bytes of `file` or nothing: a file that is not there, or that cannot be read, is not copied. */
async function readOrNothing(file: string): Promise<Buffer | undefined> {
  try {
    return await readFile(file);
  } catch {
    return undefined;
  }
}

/**
 * The host's mode and the files of its keyring that exist, from the folder its `gpgconf` names as the home. A host in
 * keyboxd mode (its `common.conf` there has the line) keeps its keys in keyboxd, so only `trustdb.gpg` is copied.
 */
export async function hostGnupg(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<HostGnupg> {
  const home = await listedDirectory('homedir', ports, cancellation);
  return home === undefined
    ? {keyboxd: false, files: []}
    : keyringOf(
        home,
        (...parts) => path.join(...parts),
        ports.readKeyringFile ?? readOrNothing,
      );
}

/**
 * The mode and the keyring files that exist of the GnuPG home `home`, each file read with `read` at the path `join`
 * makes: the three files in their order, or `trustdb.gpg` alone in keyboxd mode.
 */
export async function keyringOf(
  home: string,
  join: (...parts: string[]) => string,
  read: (file: string) => Promise<Buffer | undefined>,
): Promise<HostGnupg> {
  const commonConf = await read(join(home, 'common.conf'));
  const keyboxd =
    commonConf !== undefined && usesKeyboxd(commonConf.toString('utf8'));
  const files: KeyringFile[] = [];
  for (const name of keyboxd ? KEYBOXD_KEYRING_FILES : KEYRING_FILES) {
    const bytes = await read(join(home, name));
    if (bytes !== undefined) {
      files.push({name, bytes});
    }
  }
  return {keyboxd, files};
}

/** What starting the host's agent came to: it was started, the host has no home folder so nothing was, or it failed. */
export type GpgAgentLaunch =
  {kind: 'launched'} | {kind: 'no-home'} | {kind: 'failed'; detail: string};

/**
 * Starts the host's `gpg-agent` with `gpgconf --launch gpg-agent`, which leaves one that is running as it is, when the
 * host's home folder exists; without one nothing is started and no folder is made. It never rejects.
 */
export async function launchedHostAgent(
  ports: HostGnupgPorts,
  cancellation: AbortSignal,
): Promise<GpgAgentLaunch> {
  const home = await listedDirectory('homedir', ports, cancellation);
  if (home === undefined) {
    return {kind: 'failed', detail: 'gpgconf did not name the home folder'};
  }
  if (!(await (ports.directoryExists ?? isDirectory)(home))) {
    return {kind: 'no-home'};
  }
  const run = await runHostProgram(
    'gpgconf',
    ['--launch', 'gpg-agent'],
    '',
    cancellation,
    {...ports.host, milliseconds: LAUNCH_MILLISECONDS},
    ports.lookup,
  );
  return run.status === 0
    ? {kind: 'launched'}
    : {
        kind: 'failed',
        detail: `gpgconf --launch gpg-agent ended with status ${String(run.status)}: ${run.stderr.trim()}`,
      };
}
