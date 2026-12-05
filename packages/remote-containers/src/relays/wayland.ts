/**
 * @fileoverview The Wayland socket of the host in a container: the bind mount a container is created with, and, for every
 * session of a container that carries it, the symlink and the variables that name it.
 */

import path from 'node:path';
import type {HostChannel} from 'lib-host';
import type {ContainerEnvironment} from '../connect/connector.ts';

/** The socket a Wayland server listens on when `WAYLAND_DISPLAY` names none. */
const DEFAULT_SOCKET = 'wayland-0';

/** The name of the socket's mount in the container: `/tmp/vscode-wayland-<uuid>.sock`. */
const MOUNT_TARGET = /^\/tmp\/vscode-wayland-[0-9a-f-]+\.sock$/;

/** What decides whether a container gets the host's Wayland socket. */
export interface WaylandMountRequest {
  /** The connecting process's environment. */
  environment: Readonly<Record<string, string | undefined>>;
  /** The user's value of `dev.containers.mountWaylandSocket`, by default on. */
  enabled: boolean;
  /** Whether the engine is the one the connecting machine reaches by its default local socket, so it sees this path. */
  engineSeesHostPaths: boolean;
  /** Whether `file` is a socket. */
  isSocket(file: string): boolean;
  /** A fresh random name for the mount's target. */
  randomName(): string;
}

/** The host's Wayland socket, by `WAYLAND_DISPLAY` or the default name under `XDG_RUNTIME_DIR`; none when it names no socket. */
function hostSocketOf(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const named = environment.WAYLAND_DISPLAY;
  const wanted = named === undefined || named === '' ? DEFAULT_SOCKET : named;
  if (path.isAbsolute(wanted)) {
    return wanted;
  }
  const runtime = environment.XDG_RUNTIME_DIR;
  return runtime === undefined || runtime === ''
    ? undefined
    : path.join(runtime, wanted);
}

/** The `--mount` value of a container this connect creates, or none: the host's socket bound at a fresh path. */
export function waylandMountOf(
  request: WaylandMountRequest,
): string | undefined {
  if (!request.enabled || !request.engineSeesHostPaths) {
    return undefined;
  }
  const source = hostSocketOf(request.environment);
  return source !== undefined && request.isSocket(source)
    ? `type=bind,source=${source},target=/tmp/vscode-wayland-${request.randomName()}.sock`
    : undefined;
}

/** The mount of the Wayland socket among the mounts of `inspected` (`docker inspect` output), by its path in the container. */
export function waylandTargetOf(inspected: unknown): string | undefined {
  const first: unknown = Array.isArray(inspected) ? inspected[0] : undefined;
  const mounts: unknown =
    typeof first === 'object' && first !== null && 'Mounts' in first
      ? first.Mounts
      : undefined;
  for (const mount of Array.isArray(mounts) ? (mounts as unknown[]) : []) {
    const destination: unknown =
      typeof mount === 'object' && mount !== null && 'Destination' in mount
        ? mount.Destination
        : undefined;
    if (typeof destination === 'string' && MOUNT_TARGET.test(destination)) {
      return destination;
    }
  }
  return undefined;
}

/**
 * Makes the folder the session's `XDG_RUNTIME_DIR` is and the link in it to the mount, as the channel's user, and prints
 * the folder. The folder the user's id names under `/tmp/user` is made private; a folder the configuration names is
 * only used.
 */
const WIRE_SCRIPT = [
  'umask 077',
  'folder="$WAYLAND_FOLDER"',
  'if [ -z "$folder" ]; then',
  '  folder="/tmp/user/$(id -u)"',
  '  mkdir -p "$folder" || exit 3',
  'fi',
  '[ -d "$folder" ] && [ -w "$folder" ] || exit 4',
  'ln -sf "$WAYLAND_TARGET" "$folder/$WAYLAND_NAME" || exit 5',
  'printf "%s\\n" "$folder"',
].join('\n');

/**
 * The variables of a session in a container that carries the Wayland mount at `mountTarget`: `WAYLAND_DISPLAY` is the
 * mount's own name and `XDG_RUNTIME_DIR` the folder the link is in, which the configuration's `containerEnv` may name.
 * A configuration that names its own `WAYLAND_DISPLAY` gets no wiring. A link that cannot be made leaves the session
 * without Wayland variables.
 */
export async function waylandVariablesOf(
  channel: HostChannel,
  mountTarget: string,
  containerEnv: ContainerEnvironment,
  cancellation: AbortSignal,
): Promise<Readonly<Record<string, string>>> {
  const own = containerEnv.WAYLAND_DISPLAY;
  if (typeof own === 'string' && own !== '') {
    return {};
  }
  const runtime = containerEnv.XDG_RUNTIME_DIR;
  const name = mountTarget.slice(mountTarget.lastIndexOf('/') + 1);
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: WIRE_SCRIPT,
      interpreter: 'posixShell',
      environment: {
        WAYLAND_FOLDER: typeof runtime === 'string' ? runtime : '',
        WAYLAND_TARGET: mountTarget,
        WAYLAND_NAME: name,
      },
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => lines.push(line),
  );
  const folder = lines.at(-1)?.trim();
  return outcome.kind !== 'failed' &&
    outcome.status === 0 &&
    folder !== undefined &&
    folder !== ''
    ? {WAYLAND_DISPLAY: name, XDG_RUNTIME_DIR: folder}
    : {};
}
