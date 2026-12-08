/**
 * @fileoverview Where the client's X server is: on Linux and macOS the machine's own `DISPLAY`, reached directly; on a
 * Windows-local window the default WSL distro's, reached through the distro, and none when the distro
 * has no display, no bridge or does not exist. Windows' own `DISPLAY` is never read.
 */

import type {WslRunner} from 'lib-wsl';
import type {DisplayTarget} from './host-display.ts';
import type {HostEnd} from './relay-session.ts';
import {
  connectThroughWsl,
  type WslDisplay,
  wslDisplayOf,
} from './wsl-display.ts';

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
  /** Says a line in the log. */
  log(message: string): void;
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
  const found = await boundedWslDisplay(ports, cancellation);
  return {
    display: found?.display,
    connect:
      found === undefined
        ? ports.connectLocal
        : connectThroughWsl(found, ports),
    hostKind: 'WSL',
  };
}

/** How long the distro check and the probe may take together, in milliseconds. */
const WSL_BOUND_MILLISECONDS = 10_000;

/** The default distro's display, or undefined, with a line in the log, when WSL does not answer within the bound. */
async function boundedWslDisplay(
  ports: ClientDisplayPorts,
  cancellation: AbortSignal,
): Promise<WslDisplay | undefined> {
  const late = new AbortController();
  const timer: {stop: (() => void) | undefined} = {stop: undefined};
  const lateOutcome = new Promise<'late'>(resolve => {
    timer.stop = ports.setTimer(WSL_BOUND_MILLISECONDS, () => {
      late.abort();
      resolve('late');
    });
  });
  const outcome = await Promise.race([
    wslDisplayOf(ports.runner, AbortSignal.any([cancellation, late.signal])),
    lateOutcome,
  ]);
  timer.stop?.();
  if (outcome === 'late') {
    ports.log('X11 forwarding: WSL did not answer within 10 s; no X11 relay');
    return undefined;
  }
  return outcome;
}
