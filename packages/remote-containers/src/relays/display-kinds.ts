/**
 * @fileoverview The relay kinds display forwarding contributes to a connection: the `x11` relay, when the host
 * has a display and the configuration doesn't name the container's own.
 */

import type {ContainerEnvironment} from './container-environment.ts';
import type {RelayKind} from './relay-host.ts';
import {type X11RelayPorts, x11RelayKindOf} from './x11-relay.ts';

/** What the connecting process and the configuration say about displays. */
export interface DisplayRequest {
  /** The connecting process's `DISPLAY`. */
  display: string | undefined;
  /** What the window's `devcontainer.json` sets in the container's environment. */
  containerEnv: ContainerEnvironment;
  ports: X11RelayPorts;
}

/**
 * The display relay kinds of a connection. X11 is forwarded when the host's `DISPLAY` is not empty, and not when the
 * configuration sets the container's own `DISPLAY` to anything but the empty text.
 */
export function displayKindsOf(request: DisplayRequest): RelayKind[] {
  const configured = request.containerEnv.DISPLAY;
  const own = typeof configured === 'string' && configured !== '';
  return request.display === undefined || request.display === '' || own
    ? []
    : [x11RelayKindOf(request.display, request.ports)];
}
