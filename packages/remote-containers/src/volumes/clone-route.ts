/**
 * @fileoverview Clone Repository in Container Volume in a window reached through an SSH host: the editor's exec server
 * is asked for first, a refusal is one dialog and nothing else, and the engine check, the repository check and the
 * window the clone opens are the host's. In any other window the command runs on this machine.
 */

import type {HostRouteOutcome, RoutedHost} from '../open/reopen-ports.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import {type CloneCommandPorts, cloneInUniqueVolume} from './clone-command.ts';

/** What the command reads of the window and makes from the host route. */
export interface CloneRoutePorts {
  /** The name of the remote the window is on; none for a local window. */
  remoteName(): string | undefined;
  /** Asks the editor for the exec server of the window's authority and makes the host's ports from it. */
  hostRoute(): Promise<HostRouteOutcome>;
  /** Tells the user, in a modal, that the host of the window could not be used, for `reason`. */
  refused(reason: string): Promise<void>;
  /** The engine this machine's window is pinned to. */
  pinnedEngine(): Promise<PinnedEngine>;
  /** The command's ports, for the engine and, in an SSH window, the host route. */
  portsOf(engine: () => PinnedEngine, route?: RoutedHost): CloneCommandPorts;
}

/** The command: `argument` is the repository a link or a caller names, when it is a text. */
export async function cloneCommandOf(
  ports: CloneRoutePorts,
  argument: unknown,
): Promise<void> {
  const route =
    ports.remoteName() === 'ssh-remote' ? await ports.hostRoute() : undefined;
  if (route?.kind === 'refused') {
    await ports.refused(route.reason);
    return;
  }
  const engine = route === undefined ? await ports.pinnedEngine() : {};
  await cloneInUniqueVolume(
    ports.portsOf(() => engine, route),
    new AbortController().signal,
    typeof argument === 'string' ? argument : undefined,
  );
}
