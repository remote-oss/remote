/**
 * @fileoverview The `x11` relay kind: a plain socket file `/tmp/.X11-unix/X<N>` in the container, bound by the relay host
 * as the remote user, mode 0600, at the lowest number the folder has no entry for, whose connections go to the X server
 * the host's `DISPLAY` names. The session's `DISPLAY` is `:<N>`, the relay's own number. A relay that cannot be bound
 * leaves X11 out of the connection, silently.
 */

import {type DisplayTarget, displayTargetOf} from './host-display.ts';
import type {RelayKind} from './relay-host.ts';
import type {HostEnd} from './relay-session.ts';

/** The folder of the container's X11 sockets. */
const X11_FOLDER = '/tmp/.X11-unix';

/** The variable that carries the relay's socket path to the commands and the terminals of a session. */
const DISPLAY_SOCKET_VARIABLE = 'REMOTE_CONTAINERS_DISPLAY_SOCK';

/** What the relay needs of this machine and the editor. */
export interface X11RelayPorts {
  /** Connects to the X server at `target`; rejects when it can't be reached. */
  connect(target: DisplayTarget, cancellation: AbortSignal): Promise<HostEnd>;
  /** Tells the user the host display `display` did not answer; the relay calls it once, at the first failed use. */
  unreachable(display: string): void;
}

/** The number a reserved socket path carries. */
function numberOf(path: string): string {
  return path.slice(path.lastIndexOf('/X') + 2);
}

/** The `x11` kind for the host display `display`, which is not empty. */
export function x11RelayKindOf(
  display: string,
  ports: X11RelayPorts,
): RelayKind {
  let told = false;
  return {
    kind: 'x11',
    listed: true,
    variables: path => ({
      DISPLAY: `:${numberOf(path)}`,
      [DISPLAY_SOCKET_VARIABLE]: path,
    }),
    ownPath: `${X11_FOLDER}/X`,
    connect: async cancellation => {
      const target = displayTargetOf(display);
      try {
        if (target === undefined) {
          throw new Error(`the display ${display} names no X server`);
        }
        return await ports.connect(target, cancellation);
      } catch (error) {
        if (!told && !cancellation.aborted) {
          told = true;
          ports.unreachable(display);
        }
        throw error;
      }
    },
  };
}
