/**
 * @fileoverview The GnuPG of the SSH host of a window reached through Remote - SSH: the host account's own GnuPG home
 * and agent, as the exec server of the resolve reaches them. The folder and the agent's extra socket are asked of the
 * host's `gpgconf` (on the `PATH` of the exec server's shell), the keyring files are read with the exec server's file
 * system, and a relay stream connects to the socket through the exec server, so nothing of this machine's GnuPG is read
 * or reached. A host with no `gpgconf`, or that does not answer with one absolute path, has no agent and no keyring.
 */

import path from 'node:path';
import type {HostChannel} from 'lib-host';
import type {ExecConnection, ExecServer} from 'lib-server';
import {hostFileBytes} from '../exec/host-file-bytes.ts';
import {runScriptLines} from '../exec/script-lines.ts';
import {type GpgAgentLaunch, type HostGnupg, keyringOf} from './host-gpg.ts';
import type {HostEnd} from './relay-session.ts';

/** How long the host's `gpgconf` may take, in milliseconds. */
const GPGCONF_MILLISECONDS = 10_000;

/** The single-item form of `gpgconf --list-dirs`, which prints the path as it is. */
const LIST_SCRIPT =
  'gpgconf --list-dirs "$REMOTE_OSS_GPG_DIRECTORY" 2>/dev/null';

/** The status the launch script ends with when the host has no home folder for GnuPG. */
const NO_HOME = 5;

/** The launch: only when the home folder exists, as the local launch is. */
const LAUNCH_SCRIPT = [
  'home=$(gpgconf --list-dirs homedir) || exit 4',
  `[ -d "$home" ] || exit ${String(NO_HOME)}`,
  'gpgconf --launch gpg-agent',
].join('\n');

/** The part of the exec server's file system that the host's GnuPG uses. */
export interface SshFileSystem {
  fs: Pick<ExecServer['fs'], 'read' | 'connect'>;
}

/** What a window's connect needs of the SSH host's GnuPG. */
export interface SshGnupg {
  /** The mode and the files of the host's keyring that exist; none when the host has no home folder or no `gpgconf`. */
  keyring(cancellation: AbortSignal): Promise<HostGnupg>;
  /** The path on the host of its agent's extra socket or of its keyboxd's socket; none when the host has no answer. */
  socket(
    name: 'agent-extra-socket' | 'keyboxd-socket',
    cancellation: AbortSignal,
  ): Promise<string | undefined>;
  /** A relay stream's host end: a connection to the Unix socket at `socket` on the host; it rejects when nothing accepts there. */
  connect(socket: string, cancellation: AbortSignal): Promise<HostEnd>;
  /** Starts the host's `gpg-agent` when the host has a home folder; it never rejects. */
  launch(cancellation: AbortSignal): Promise<GpgAgentLaunch>;
}

/** The stream's host end over the host's `connection`. */
function hostEndOver(connection: ExecConnection): HostEnd {
  const {stream} = connection;
  return {
    write: bytes => {
      stream.write(bytes);
      return true;
    },
    onData: listener => {
      stream.onDidReceiveMessage(listener);
    },
    onDrain: () => undefined,
    onClose: listener => {
      void Promise.race([stream.onEnd, connection.done]).then(
        listener,
        listener,
      );
    },
    end: () => {
      stream.end();
    },
  };
}

/** The bytes of the file `file` on the host, or nothing when it is not there or cannot be read. */
async function hostBytes(
  server: SshFileSystem,
  file: string,
): Promise<Buffer | undefined> {
  try {
    return await hostFileBytes(server, file);
  } catch {
    return undefined;
  }
}

/** The GnuPG of the host that `server` reaches, whose programs run through `channel`. */
export function sshGnupgOf(
  server: SshFileSystem,
  channel: HostChannel,
): SshGnupg {
  /** What `gpgconf --list-dirs <name>` printed, when it is one absolute path on one line. */
  async function listed(
    name: string,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const outcome = await runScriptLines(channel, {
      script: LIST_SCRIPT,
      interpreter: 'posixShell',
      environment: {REMOTE_OSS_GPG_DIRECTORY: name},
      input: {kind: 'text', text: ''},
      cancellation: AbortSignal.any([
        cancellation,
        AbortSignal.timeout(GPGCONF_MILLISECONDS),
      ]),
    });
    const lines =
      outcome.kind === 'ran' ? outcome.lines.filter(line => line !== '') : [];
    const [line] = lines;
    return outcome.kind === 'ran' &&
      outcome.status === 0 &&
      lines.length === 1 &&
      line?.startsWith('/') === true
      ? line
      : undefined;
  }
  return {
    keyring: async cancellation => {
      const home = await listed('homedir', cancellation);
      return home === undefined
        ? {keyboxd: false, files: []}
        : keyringOf(
            home,
            (...parts) => path.posix.join(...parts),
            file => hostBytes(server, file),
          );
    },
    socket: listed,
    connect: async (socket, cancellation) => {
      const connection = await server.fs.connect(socket);
      if (cancellation.aborted) {
        connection.stream.end();
        throw new Error('the connection was cancelled');
      }
      return hostEndOver(connection);
    },
    launch: async cancellation => {
      const outcome = await runScriptLines(channel, {
        script: LAUNCH_SCRIPT,
        interpreter: 'posixShell',
        environment: {},
        input: {kind: 'text', text: ''},
        cancellation: AbortSignal.any([
          cancellation,
          AbortSignal.timeout(GPGCONF_MILLISECONDS),
        ]),
      });
      if (outcome.kind === 'failed') {
        return {kind: 'failed', detail: outcome.detail};
      }
      if (outcome.status === NO_HOME) {
        return {kind: 'no-home'};
      }
      return outcome.status === 0
        ? {kind: 'launched'}
        : {
            kind: 'failed',
            detail: `gpgconf --launch gpg-agent ended with status ${String(outcome.status)}`,
          };
    },
  };
}
