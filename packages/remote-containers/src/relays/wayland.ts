/**
 * @fileoverview The Wayland socket of the host in a container: the bind mount a container is created with, and, for every
 * session of a container that carries it, the symlink and the variables that name it.
 */

import path from 'node:path';
import type {HostChannel} from 'lib-host';
import {mountFieldOf} from '../volumes/bootstrap.ts';
import type {ContainerEnvironment} from './container-environment.ts';

/** The folder whose subfolder named for the user's id is the session's `XDG_RUNTIME_DIR` when the configuration names none. */
const RUNTIME_BASE = '/tmp/user';

/** The socket a Wayland server listens on when `WAYLAND_DISPLAY` names none. */
const DEFAULT_SOCKET = 'wayland-0';

/** Whether the user's own value of `dev.containers.mountWaylandSocket` lets a container get the socket: only a `false` stops it. */
export function mountWaylandSocketOf(userValue: unknown): boolean {
  return userValue !== false;
}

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
    ? `type=bind,${mountFieldOf('source', source)},target=/tmp/vscode-wayland-${request.randomName()}.sock`
    : undefined;
}

/**
 * Makes the folder the session's `XDG_RUNTIME_DIR` is and the link in it to the mount, as the channel's user, and prints
 * the folder. The folder the user's id names under `$WAYLAND_BASE` is made private, and used only when it is a real
 * folder of the user's own that no group or other can write to; the base itself must be a real folder of root's or the
 * user's that no group or other can write to unless it is sticky (exit 6 otherwise); a folder the configuration names is
 * only used.
 */
const WIRE_SCRIPT = [
  'folder="$WAYLAND_FOLDER"',
  'if [ -z "$folder" ]; then',
  '  uid=$(id -u) || exit 3',
  '  folder="$WAYLAND_BASE/$uid"',
  '  [ -d "$WAYLAND_BASE" ] || mkdir -m 1777 "$WAYLAND_BASE" 2>/dev/null',
  '  set -- $(ls -ldn "$WAYLAND_BASE") || exit 6',
  '  case "$1" in d????-??-*|d????????[tT]*) ;; *) exit 6 ;; esac',
  '  [ "$3" = 0 ] || [ "$3" = "$uid" ] || exit 6',
  '  [ -d "$folder" ] || mkdir -m 700 "$folder" || exit 3',
  '  set -- $(ls -ldn "$folder") || exit 6',
  '  case "$1" in d????-??-*) ;; *) exit 6 ;; esac',
  '  [ "$3" = "$uid" ] || exit 6',
  'fi',
  '[ -d "$folder" ] && [ -w "$folder" ] || exit 4',
  '[ "$folder/$WAYLAND_NAME" = "$WAYLAND_TARGET" ] || ln -sfn "$WAYLAND_TARGET" "$folder/$WAYLAND_NAME" || exit 5',
  'printf "%s\\n" "$folder"',
].join('\n');

/**
 * The variables of a session in a container that carries the Wayland mount at `mountTarget`: `WAYLAND_DISPLAY` is the
 * mount's own name and `XDG_RUNTIME_DIR` the folder the link is in, which the configuration's `containerEnv` may name.
 * A configuration that names its own `WAYLAND_DISPLAY` gets no wiring. A link that cannot be made leaves the session
 * without Wayland variables. One log line says where the link went when the configuration names no folder, and one why
 * there is no wiring when the script fails.
 */
export async function waylandVariablesOf(
  channel: HostChannel,
  mountTarget: string,
  containerEnv: ContainerEnvironment,
  cancellation: AbortSignal,
  logLine: (line: string) => void,
  runtimeBase = RUNTIME_BASE,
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
        WAYLAND_BASE: runtimeBase,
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
  if (
    outcome.kind === 'failed' ||
    outcome.status !== 0 ||
    folder === undefined ||
    folder === ''
  ) {
    logLine(
      `no Wayland link was made (${outcome.kind === 'failed' ? outcome.kind : `status ${String(outcome.status)}`})`,
    );
    return {};
  }
  if (typeof runtime !== 'string' || runtime === '') {
    logLine(
      `XDG_RUNTIME_DIR is not set for the container: the Wayland link is in ${folder}`,
    );
  }
  return {WAYLAND_DISPLAY: name, XDG_RUNTIME_DIR: folder};
}
