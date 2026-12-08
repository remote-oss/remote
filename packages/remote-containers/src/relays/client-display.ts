/**
 * @fileoverview Where the client's X server is: on Linux and macOS the machine's own `DISPLAY`, reached directly; on a
 * Windows-local window the default WSL distro's, reached through the distro, and none when the distro
 * has no display, no bridge or does not exist. Windows' own `DISPLAY` is never read.
 */

import type {WslRunner} from 'lib-wsl';
import type {DisplayTarget} from './host-display.ts';
import type {HostEnd} from './relay-session.ts';
import {connectThroughWsl, wslDisplayOf} from './wsl-display.ts';

/** The host kind S097 names. */
type DisplayHostKind = 'local' | 'WSL';

/** The display a connection forwards, and the way to it. */
export interface ClientDisplay {
  /** The `DISPLAY` to forward, or undefined when there is none. */
  display: string | undefined;
  connect: (
    target: DisplayTarget,
    cancellation: AbortSignal,
  ) => Promise<HostEnd>;
  /** The kind of host the display lives on, the `{1}` of S097. */
  hostKind: DisplayHostKind;
}

/** What the lookup needs of this machine. */
export interface ClientDisplayPorts {
  platform: NodeJS.Platform;
  /** The editor's own environment. */
  environment: Readonly<Record<string, string | undefined>>;
  runner: WslRunner;
  setTimer(milliseconds: number, callback: () => void): () => void;
  /** Connects to a socket of this machine. */
  connectLocal: (
    target: DisplayTarget,
    cancellation: AbortSignal,
  ) => Promise<HostEnd>;
}

/** The display of the client of a connection. */
export async function clientDisplayOf(
  ports: ClientDisplayPorts,
  cancellation: AbortSignal,
): Promise<ClientDisplay> {
  if (ports.platform !== 'win32') {
    return {
      display: ports.environment.DISPLAY,
      connect: ports.connectLocal,
      hostKind: 'local',
    };
  }
  const found = await wslDisplayOf(ports.runner, cancellation);
  return {
    display: found?.display,
    connect:
      found === undefined
        ? ports.connectLocal
        : connectThroughWsl(found, ports),
    hostKind: 'WSL',
  };
}
