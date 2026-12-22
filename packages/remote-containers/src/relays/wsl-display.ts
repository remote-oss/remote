/**
 * @fileoverview The display of a Windows-local window (`ruling-2346-windows-x11-target`): the default
 * WSL distro's `DISPLAY`, read inside the distro, and the bridge that carries each relay connection to its X server, one
 * `wsl.exe` process per connection whose standard streams are the stream. Windows' own `DISPLAY` is never used.
 */

import {type LiveProcess, type WslRunner} from 'lib-wsl';
import {
  checkedDistroOf,
  type RegisteredDistro,
} from '../engine/wsl-distro-check.ts';
import type {DisplayTarget} from './host-display.ts';
import type {HostEnd} from './relay-session.ts';

/** The programs of the distro that can carry a stream to a socket, in the order they are preferred. */
export type Bridge = 'socat' | 'nc' | 'python3';

/** The default distro's display, and the way into it. */
export interface WslDisplay {
  distro: RegisteredDistro;
  /** The distro's `DISPLAY`, not empty. */
  display: string;
  bridge: Bridge;
}

/** What the probe asks of the distro: its `DISPLAY`, and which bridge programs it has (`nc` only when it can `-U`). */
const PROBE_SCRIPT = [
  'printf "DISPLAY=%s\\n" "$DISPLAY"',
  'command -v socat >/dev/null 2>&1 && echo HAS=socat',
  'command -v nc >/dev/null 2>&1 && nc -h 2>&1 | grep -q -e -U && echo HAS=nc',
  'command -v python3 >/dev/null 2>&1 && echo HAS=python3',
].join('; ');

/** The preference order of the bridges. */
const BRIDGES: readonly Bridge[] = ['socat', 'nc', 'python3'];

/**
 * The python bridge: standard input to the socket and the socket to standard output, until either side ends. It is
 * handed to `python3 -c` as base64, so that the command line holds no quote and no line break.
 */
const PYTHON_BRIDGE = [
  'import os, socket, sys, threading',
  'kind = sys.argv[2]',
  'link = socket.socket(socket.AF_UNIX if kind == "unix" else socket.AF_INET)',
  'link.connect(sys.argv[3] if kind == "unix" else (sys.argv[3], int(sys.argv[4])))',
  'def forward():',
  '    while True:',
  '        data = os.read(0, 65536)',
  '        if not data:',
  '            break',
  '        link.sendall(data)',
  '    link.shutdown(socket.SHUT_WR)',
  'threading.Thread(target=forward, daemon=True).start()',
  'while True:',
  '    data = link.recv(65536)',
  '    if not data:',
  '        break',
  '    os.write(1, data)',
].join('\n');

/** The loader the command line carries: it runs the base64 text of its first argument. */
const PYTHON_LOADER = 'import sys,base64;exec(base64.b64decode(sys.argv[1]))';

/** How long a started bridge may take to end before it is taken as connected, in milliseconds. */
const SETTLE_MILLISECONDS = 500;

/** The default distro's display and bridge, or undefined when there is no default distro, no display or no bridge. */
export async function wslDisplayOf(
  runner: WslRunner,
  cancellation: AbortSignal,
): Promise<WslDisplay | undefined> {
  const checked = await checkedDistroOf(runner, '', cancellation);
  if (checked.kind !== 'registered') {
    return undefined;
  }
  const lines: string[] = [];
  const probed = await runner.exec(
    {
      distro: checked.name,
      program: 'sh',
      programArguments: ['-c', PROBE_SCRIPT],
      environment: {},
      input: {kind: 'none'},
      cancellation,
    },
    line => {
      lines.push(line.trim());
    },
  );
  if (probed.kind !== 'exited') {
    return undefined;
  }
  const display =
    lines.find(line => line.startsWith('DISPLAY='))?.slice('DISPLAY='.length) ??
    '';
  const bridge = BRIDGES.find(each => lines.includes(`HAS=${each}`));
  return display === '' || bridge === undefined
    ? undefined
    : {distro: checked.name, display, bridge};
}

/** The program and arguments with which `bridge` carries its standard streams to `target`. */
export function bridgeCommandOf(
  bridge: Bridge,
  target: DisplayTarget,
): {program: string; programArguments: string[]} {
  if (bridge === 'socat') {
    return {
      program: 'socat',
      programArguments: [
        '-',
        target.kind === 'unix'
          ? `UNIX-CONNECT:${target.path}`
          : `TCP:${target.host}:${String(target.port)}`,
      ],
    };
  }
  if (bridge === 'nc') {
    return {
      program: 'nc',
      programArguments:
        target.kind === 'unix'
          ? ['-U', target.path]
          : [target.host, String(target.port)],
    };
  }
  return {
    program: 'python3',
    programArguments: [
      '-c',
      PYTHON_LOADER,
      Buffer.from(PYTHON_BRIDGE, 'utf8').toString('base64'),
      ...(target.kind === 'unix'
        ? ['unix', target.path]
        : ['tcp', target.host, String(target.port)]),
    ],
  };
}

/** What the bridge needs besides the runner. */
export interface WslBridgePorts {
  runner: WslRunner;
  /** Calls `callback` after `milliseconds`; the result stops the wait. */
  setTimer(milliseconds: number, callback: () => void): () => void;
}

/** The stream's host end over a bridge process. */
function hostEndOver(process: LiveProcess): HostEnd {
  return {
    write: bytes => {
      void process.write(bytes).catch(() => undefined);
      return true;
    },
    onData: listener => {
      process.onOutput(listener);
    },
    onDrain: () => undefined,
    onClose: listener => {
      void process.exited.then(listener);
    },
    end: () => {
      process.kill();
    },
  };
}

/**
 * How a relay connection reaches `target` in `found`'s distro: one bridge process, whose end within the settle time
 * means the X server did not answer.
 */
export function connectThroughWsl(
  found: WslDisplay,
  ports: WslBridgePorts,
): (target: DisplayTarget, cancellation: AbortSignal) => Promise<HostEnd> {
  return async (target, cancellation) => {
    const started = await ports.runner.start({
      distro: found.distro,
      ...bridgeCommandOf(found.bridge, target),
      environment: {},
      cancellation,
    });
    if (started.kind === 'failed') {
      throw new Error(`${started.failure.kind}: ${started.failure.detail}`);
    }
    const {process} = started;
    const ended = await new Promise<string | undefined>(resolve => {
      const stop = ports.setTimer(SETTLE_MILLISECONDS, () => {
        resolve(undefined);
      });
      void process.exited.then(outcome => {
        stop();
        resolve(
          outcome.kind === 'exited'
            ? `the bridge ended with status ${String(outcome.status)}`
            : `${outcome.failure.kind}: ${outcome.failure.detail}`,
        );
      });
    });
    if (ended !== undefined) {
      throw new Error(ended);
    }
    return hostEndOver(process);
  };
}
