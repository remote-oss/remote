/**
 * @fileoverview The GnuPG of the SSH host of a window reached through Remote - SSH: the host account's own GnuPG home
 * and agent, as the exec server of the resolve reaches them. The folder and the agent's extra socket are asked of the
 * host's `gpgconf` (on the `PATH` of the exec server's shell), the keyring files are read with the exec server's file
 * system, and a relay stream connects to the socket through the exec server, so nothing of this machine's GnuPG is read
 * or reached. A host with no `gpgconf`, or that does not answer with one absolute path, has no agent and no keyring.
 *
 * The single-name form `gpgconf --list-dirs <name>` prints the value as it is: the GnuPG manual says that "if names are
 * given only the directories or file names specified by the list names are printed without any escaping"
 * ([gnupg-manual] "Invoking gpgconf", `--list-dirs`), so a home with a space or a `%` is used as printed, and it is not
 * unescaped, which only the colon-separated form without names needs.
 */

import path from 'node:path';
import type {HostChannel} from 'lib-host';
import type {ExecConnection, ExecServer} from 'lib-server';
import {hostFileBytes} from '../exec/host-file-bytes.ts';
import {runScriptLines} from '../exec/script-lines.ts';
import {type GpgAgentLaunch, type HostGnupg, keyringOf} from './host-gpg.ts';
import type {GpgRelayDependencies} from './gpg-relay.ts';
import type {HostEnd} from './relay-session.ts';

/** How long the host's `gpgconf` may take, in milliseconds. */
const GPGCONF_MILLISECONDS = 10_000;

/** The single-name form of `gpgconf --list-dirs`, which prints the path without any escaping. */
const LIST_SCRIPT =
  'gpgconf --list-dirs "$REMOTE_OSS_GPG_DIRECTORY" 2>/dev/null';

/** The status the launch script ends with when the host has no home folder for GnuPG. */
const NO_HOME = 5;

/** The launch of the component in `REMOTE_OSS_GPG_COMPONENT`: only when the home folder exists, as the local launch is. */
const LAUNCH_SCRIPT = [
  'home=$(gpgconf --list-dirs homedir) || exit 4',
  `[ -d "$home" ] || exit ${String(NO_HOME)}`,
  'gpgconf --launch "$REMOTE_OSS_GPG_COMPONENT"',
].join('\n');

/** The export of the host's public keys, which the container's keyboxd gets imported. */
const EXPORT_SCRIPT = 'gpg --batch --armor --export 2>/dev/null';

/** The programs `gpgconf --launch` starts for the host's GnuPG. */
type GpgComponent = 'gpg-agent' | 'keyboxd';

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
  /** Starts the host's `component` when the host has a home folder; it never rejects. */
  launch(
    component: GpgComponent,
    cancellation: AbortSignal,
  ): Promise<GpgAgentLaunch>;
  /** The host's public keys as armored text, never logged; none when the host has none or does not answer. */
  exportKeys(cancellation: AbortSignal): Promise<string | undefined>;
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
  /** Runs `script` on the host with `environment`, ended after the bound or when `cancellation` ends. */
  function bounded(
    script: string,
    environment: Record<string, string>,
    cancellation: AbortSignal,
  ): ReturnType<typeof runScriptLines> {
    return runScriptLines(channel, {
      script,
      interpreter: 'posixShell',
      environment,
      input: {kind: 'text', text: ''},
      cancellation: AbortSignal.any([
        cancellation,
        AbortSignal.timeout(GPGCONF_MILLISECONDS),
      ]),
    });
  }

  /** What `gpgconf --list-dirs <name>` printed, when it is one absolute path on one line. */
  async function listed(
    name: string,
    cancellation: AbortSignal,
  ): Promise<string | undefined> {
    const outcome = await bounded(
      LIST_SCRIPT,
      {REMOTE_OSS_GPG_DIRECTORY: name},
      cancellation,
    );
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
    launch: async (component, cancellation) => {
      const outcome = await bounded(
        LAUNCH_SCRIPT,
        {REMOTE_OSS_GPG_COMPONENT: component},
        cancellation,
      );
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
            detail: `gpgconf --launch ${component} ended with status ${String(outcome.status)}`,
          };
    },
    exportKeys: async cancellation => {
      const outcome = await bounded(EXPORT_SCRIPT, {}, cancellation);
      const text =
        outcome.kind === 'ran' ? `${outcome.lines.join('\n')}\n` : '';
      return outcome.kind === 'ran' &&
        outcome.status === 0 &&
        text.trim() !== ''
        ? text
        : undefined;
    },
  };
}

/**
 * The parts of a relay's dependencies of `kind` that reach the SSH host `sshGnupg`: the path of its socket, its Unix
 * connection and its launch, which the keyboxd kind never fails on, as the local one does not.
 */
export function sshRelayPartsOf(
  sshGnupg: SshGnupg,
  kind: 'gpg' | 'keyboxd',
): Pick<
  GpgRelayDependencies,
  'platform' | 'hostSocketPath' | 'connectUnix' | 'launchHost'
> {
  return {
    platform: 'linux',
    hostSocketPath: cancellation =>
      sshGnupg.socket(
        kind === 'gpg' ? 'agent-extra-socket' : 'keyboxd-socket',
        cancellation,
      ),
    connectUnix: (socket, cancellation) =>
      sshGnupg.connect(socket, cancellation),
    launchHost: async cancellation => {
      const outcome = await sshGnupg.launch(
        kind === 'gpg' ? 'gpg-agent' : 'keyboxd',
        cancellation,
      );
      return kind === 'keyboxd' || outcome.kind === 'launched';
    },
  };
}
