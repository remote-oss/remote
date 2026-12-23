/**
 * @fileoverview The container's end of GPG agent forwarding: where GnuPG in the container keeps its agent socket and its
 * home folder, asked of the container's own `gpgconf` as the remote user with the container's own environment (so a
 * `GNUPGHOME` of `containerEnv` counts and one of `remoteEnv` does not), and the copy of the host's `pubring.kbx` and
 * `trustdb.gpg` into that home: each file tested for first and never overwritten. Nothing here stops a connection: a
 * step that fails is logged, and the step ends.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {runScriptLines} from '../exec/script-lines.ts';

/** Where GnuPG in the container keeps what the forwarding needs. */
export interface GpgTarget {
  /** The absolute path of the agent's socket. */
  socket: string;
  /** The absolute path of the home folder, where the keyring files go. */
  home: string;
  /** The absolute path of the keyboxd socket, when the container's GnuPG names one. */
  keyboxdSocket?: string;
}

/** The status the script ends with when a program of GnuPG is not in the container. */
const NO_GPG = 3;

/** The reading: the three programs must be there, then each directory is one line of its own. */
const TARGET_SCRIPT = [
  `command -v gpg >/dev/null 2>&1 && command -v gpgconf >/dev/null 2>&1 && command -v gpg-agent >/dev/null 2>&1 || exit ${String(NO_GPG)}`,
  'socket=$(gpgconf --list-dirs agent-socket) || exit 4',
  'home=$(gpgconf --list-dirs homedir) || exit 5',
  'printf "socket %s\\n" "$socket"',
  'printf "home %s\\n" "$home"',
  'keyboxd=$(gpgconf --list-dirs keyboxd-socket 2>/dev/null) && [ -n "$keyboxd" ] && printf "keyboxd %s\\n" "$keyboxd"',
  'exit 0',
].join('\n');

/** A directory a line names: an absolute path with no line break in it. */
function directoryOf(
  lines: readonly string[],
  name: string,
): string | undefined {
  const line = lines.find(each => each.startsWith(`${name} `));
  const value = line?.slice(name.length + 1);
  return value?.startsWith('/') === true ? value : undefined;
}

/** What asking the container found. */
export type GpgTargetOutcome =
  | {kind: 'found'; target: GpgTarget}
  | {kind: 'absent'}
  | {kind: 'failed'; detail: string};

/** The socket and the home of GnuPG in the container, asked as the user `channel` runs as; it never rejects. */
export async function gpgTargetOf(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<GpgTargetOutcome> {
  const ended = await runScriptLines(channel, {
    script: TARGET_SCRIPT,
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  if (ended.status === NO_GPG) {
    return {kind: 'absent'};
  }
  const socket = directoryOf(ended.lines, 'socket');
  const home = directoryOf(ended.lines, 'home');
  const keyboxdSocket = directoryOf(ended.lines, 'keyboxd');
  return ended.status === 0 && socket !== undefined && home !== undefined
    ? {
        kind: 'found',
        target: {
          socket,
          home,
          ...(keyboxdSocket === undefined ? {} : {keyboxdSocket}),
        },
      }
    : {
        kind: 'failed',
        detail: `gpgconf did not name the agent socket and the home folder (exit ${String(ended.status)})`,
      };
}

/** The files the container's GnuPG home gets: the host's keyring files and, in keyboxd mode, a `common.conf`. */
export type KeyringFileName = 'pubring.kbx' | 'trustdb.gpg' | 'common.conf';

/** One file the container's GnuPG home gets. */
export interface KeyringFile {
  name: KeyringFileName;
  bytes: Buffer;
  /** Whether the file is readable by others, as a configuration file is (mode 644); the keyring files are 600. */
  shared?: boolean;
}

/** The `common.conf` of a container whose GnuPG is to use the host's keyboxd (the host's keyboxd mode). */
export const KEYBOXD_COMMON_CONF: KeyringFile = {
  name: 'common.conf',
  bytes: Buffer.from('use-keyboxd\n'),
  shared: true,
};

/**
 * The write of one file: its base64 is the input, the folder is made as 700 when it is missing, and the file is made
 * beside itself and linked into place, so that anything there already, a link included, is never replaced. `wrote` when
 * it landed.
 */
const COPY_SCRIPT = [
  'umask "$REMOTE_OSS_GPG_UMASK"',
  'target="$REMOTE_OSS_GPG_HOME/$REMOTE_OSS_GPG_FILE"',
  'if [ -e "$target" ] || [ -L "$target" ]; then exit 0; fi',
  'read -r data',
  'mkdir -p -m 700 "$REMOTE_OSS_GPG_HOME" 2>/dev/null || exit 6',
  'part="$target.remote-oss-$$"',
  'if ! printf "%s" "$data" | base64 -d > "$part" 2>/dev/null; then rm -f "$part"; exit 7; fi',
  'if ln "$part" "$target" 2>/dev/null; then echo wrote; fi',
  'rm -f "$part"',
].join('\n');

/** What a copy needs. */
export interface KeyringCopyRequest {
  /** A channel that runs as the remote user, whose container gets the files. */
  channel: HostChannel;
  /** The home folder of GnuPG in the container. */
  home: string;
  /** The host's files of the keyring; the container gets each that it does not have. */
  files: readonly KeyringFile[];
  logger: Logger;
  cancellation: AbortSignal;
}

/** Copies each file the container lacks into its GnuPG home, one log line a failure. It never rejects. */
export async function copyKeyring(request: KeyringCopyRequest): Promise<void> {
  const {channel, logger, cancellation} = request;
  for (const file of request.files) {
    try {
      const written = await runScriptLines(channel, {
        script: COPY_SCRIPT,
        interpreter: 'posixShell',
        environment: {
          REMOTE_OSS_GPG_HOME: request.home,
          REMOTE_OSS_GPG_FILE: file.name,
          REMOTE_OSS_GPG_UMASK: file.shared === true ? '022' : '077',
        },
        input: {kind: 'text', text: `${file.bytes.toString('base64')}\n`},
        cancellation,
      });
      if (written.kind === 'failed') {
        logger.warn(`${file.name} was not copied: ${written.detail}`);
      } else if (written.status !== 0) {
        logger.warn(
          `${file.name} was not copied: its script ended with status ${String(written.status)}`,
        );
      } else if (written.lines.includes('wrote')) {
        logger.info(`${file.name} was copied into the container`);
      }
    } catch (error) {
      logger.warn(`${file.name} was not copied: ${String(error)}`);
    }
  }
}
