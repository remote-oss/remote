/**
 * @fileoverview The `x11` relay kind: a socket `/tmp/.X11-unix/X<N>` in the container, numbered by the lowest
 * name the folder has no entry for, whose connections go to the X server the connecting process's `DISPLAY` names. The
 * session's `DISPLAY` is `:<N>`, the relay's own number. A relay that cannot be made leaves X11 out of the connection,
 * silently.
 */

import type {HostChannel} from 'lib-host';
import {type DisplayTarget, displayTargetOf} from './host-display.ts';
import type {RelayKind} from './relay-host.ts';
import type {HostEnd} from './relay-session.ts';

/** The folder of the container's X11 sockets. */
const X11_FOLDER = '/tmp/.X11-unix';

/** The variable that carries the relay's socket path to the commands and the terminals of a session. */
const DISPLAY_SOCKET_VARIABLE = 'REMOTE_CONTAINERS_DISPLAY_SOCK';

/**
 * The script that takes the lowest number with no entry in the folder: it makes the folder when it's missing, needs it
 * writable, and reserves the number by creating the name, which the relay host replaces with its socket. It prints the
 * number.
 */
const RESERVE_SCRIPT = [
  `folder=${X11_FOLDER}`,
  '[ -d "$folder" ] || mkdir "$folder" || exit 3',
  '[ -w "$folder" ] && [ -x "$folder" ] || exit 4',
  'number=0',
  'until (set -C; : > "$folder/X$number") 2>/dev/null; do',
  '  number=$((number + 1))',
  '  [ "$number" -lt 4096 ] || exit 5',
  'done',
  'echo "$number"',
].join('\n');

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

/** Reserves the relay's name in the container as the channel's user, or none when the folder can't take one. */
async function reserveName(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const lines: string[] = [];
  const outcome = await channel.runScript(
    {
      script: RESERVE_SCRIPT,
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => lines.push(line),
  );
  const number = lines.at(-1)?.trim() ?? '';
  return outcome.kind !== 'failed' &&
    outcome.status === 0 &&
    /^\d+$/.test(number)
    ? `${X11_FOLDER}/X${number}`
    : undefined;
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
    reserveAlias: reserveName,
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
