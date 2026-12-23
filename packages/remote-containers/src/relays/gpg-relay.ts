/**
 * @fileoverview The `gpg` relay kind: a stream of the socket at the container's GnuPG agent path is piped to the host's
 * `agent-extra-socket`, whose path the host's own `gpgconf` gives. On Windows that path is a socket file of Gpg4win or
 * Cygwin (`assuan-socket-file.ts`): the stream connects to its local port and sends the handshake first. The host end
 * connects when a stream opens, so a missing agent shows on first use only, and the first failure tells the user once.
 * Bytes are never logged: the log names the paths and a failure.
 */

import type {Logger} from 'lib-log';
import {assuanTargetOf} from './assuan-socket-file.ts';
import type {RelayKind} from './relay-host.ts';
import type {HostEnd} from './relay-session.ts';

/** The sockets this relay reaches: the agent's, and keyboxd's in keyboxd mode. */
export type GnupgSocketKind = 'gpg' | 'keyboxd';

/** What the gpg relay needs of this machine. */
export interface GpgRelayDependencies {
  logger: Logger;
  /** The platform this machine runs, as Node names it. */
  platform: string;
  /** The process number the Cygwin handshake carries. */
  processId: number;
  /** The path of the host agent's `agent-extra-socket`, or `undefined` when the host has no `gpgconf` or no answer. */
  hostSocketPath(cancellation: AbortSignal): Promise<string | undefined>;
  /** The bytes of the file at `path`. */
  readSocketFile(path: string): Promise<Buffer>;
  /** Connects to the Unix socket at `path`; it rejects when nothing accepts there or the signal aborts. */
  connectUnix(path: string, cancellation: AbortSignal): Promise<HostEnd>;
  /** Connects to `127.0.0.1:port`; it rejects when nothing accepts there or the signal aborts. */
  connectTcp(port: number, cancellation: AbortSignal): Promise<HostEnd>;
  /** Tells the user that the agent at `path` did not answer; called once, at the first failed use. */
  unreachable(path: string): void;
  /**
   * Starts the program behind the socket, which the host starts on demand, and tells whether it did: a stream whose
   * first connect fails runs it once and, when it started, connects once more. Absent for a socket that is always there.
   */
  launchHost?(cancellation: AbortSignal): Promise<boolean>;
}

/** `end` without the first `skip` bytes its listeners would be given, which are the agent's handshake answer. */
function withoutHeader(end: HostEnd, skip: number): HostEnd {
  let remaining = skip;
  return {
    ...end,
    onData: listener => {
      end.onData(bytes => {
        const dropped = Math.min(remaining, bytes.length);
        remaining -= dropped;
        if (dropped < bytes.length) {
          listener(bytes.subarray(dropped));
        }
      });
    },
  };
}

/** The kind `kind`, whose container socket is at `socketPath` (an absolute path). */
export function gpgRelayKind(
  dependencies: GpgRelayDependencies,
  socketPath: string,
  kind: GnupgSocketKind = 'gpg',
): RelayKind {
  let told = false;
  async function reach(
    path: string,
    cancellation: AbortSignal,
  ): Promise<HostEnd> {
    if (dependencies.platform !== 'win32') {
      return dependencies.connectUnix(path, cancellation);
    }
    const target = assuanTargetOf(
      await dependencies.readSocketFile(path),
      dependencies.processId,
    );
    if (target === undefined) {
      throw new Error(`the socket file ${path} names no agent`);
    }
    const end = await dependencies.connectTcp(target.port, cancellation);
    end.write(target.handshake);
    return withoutHeader(end, target.skip);
  }
  return {
    kind,
    variables: () => ({}),
    exactPath: socketPath,
    connect: async cancellation => {
      const path = await dependencies.hostSocketPath(cancellation);
      try {
        if (path === undefined) {
          throw new Error('there is no GnuPG agent on this machine');
        }
        try {
          return await reach(path, cancellation);
        } catch (first) {
          if (
            dependencies.launchHost === undefined ||
            cancellation.aborted ||
            !(await dependencies.launchHost(cancellation))
          ) {
            throw first;
          }
          return await reach(path, cancellation);
        }
      } catch (error) {
        dependencies.logger.info(
          `the GnuPG agent at ${path ?? 'no path'} did not accept a connection`,
        );
        if (!told && !cancellation.aborted) {
          told = true;
          dependencies.unreachable(path ?? '');
        }
        throw error;
      }
    },
  };
}
