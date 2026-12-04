/**
 * @fileoverview The CLI host of a command whose engine is in a WSL distro: the placed CLI runs on the `node` of the
 * editor's server in the distro, started through `wsl.exe` as the leader of a process group of its own, so that a cancel
 * ends the CLI and the `docker` children it started. Only the run's own variables cross into the distro, through
 * `WSLENV`; the rest of its environment is the distro's, which is what the configuration's `${localEnv}` reads.
 */

import {PassThrough} from 'node:stream';
import type {WslRunner} from 'lib-wsl';
import type {RegisteredDistro} from '../engine/wsl-distro-check.ts';
import {liveProcessOf} from '../engine/wsl-engine-host.ts';
import type {CliHost} from './cli-host.ts';
import type {PlacedCli} from './cli-paths.ts';
import {nodeCliHost} from './node-cli-host.ts';
import type {NodeCliPorts} from './node-cli-ports.ts';

/** Prints the shell's process id, which `setsid` made the id of a new group, then becomes the program. */
const GROUP_LEADER_SCRIPT = 'echo "$$"; exec "$@"';

/** The run's variables that have a value: `WSLENV` carries values, never an unset one. */
function definedOf(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(environment).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/**
 * The first line of `stream`, and a stream of everything after it; the line is undefined when the stream ends before
 * a whole one came.
 */
function firstLineOf(
  stream: NodeJS.ReadableStream,
): Promise<{line: string | undefined; rest: NodeJS.ReadableStream}> {
  const rest = new PassThrough();
  return new Promise(resolve => {
    let pending = '';
    let found = false;
    stream.on('data', (chunk: Buffer | string) => {
      if (found) {
        rest.write(chunk);
        return;
      }
      pending += chunk.toString();
      const end = pending.indexOf('\n');
      if (end !== -1) {
        found = true;
        rest.write(pending.slice(end + 1));
        resolve({line: pending.slice(0, end), rest});
      }
    });
    stream.on('end', () => {
      if (!found) {
        rest.write(pending);
        resolve({line: undefined, rest});
      }
      rest.end();
    });
  });
}

/** Settles when `stream` has been read to its end, so that a run's last lines are read before its end is told. */
function drained(stream: NodeJS.ReadableStream): Promise<void> {
  return new Promise(resolve => {
    stream.once('end', resolve);
  });
}

/** The CLI at `placed` in the registered distro `distro`, started through `runner`. */
export function wslCliHost(
  runner: WslRunner,
  distro: RegisteredDistro,
  placed: PlacedCli,
): CliHost {
  /** The end of each run's `wsl.exe` by its group's id, which the last signal uses when the group's own end did not come. */
  const runs = new Map<number, () => void>();
  const ports: NodeCliPorts = {
    spawn: async (program, programArguments, options) => {
      const started = await runner.start({
        distro,
        folder: '~',
        program: 'setsid',
        programArguments: [
          'sh',
          '-c',
          GROUP_LEADER_SCRIPT,
          'sh',
          program,
          ...programArguments,
        ],
        environment: definedOf(options.env),
        cancellation: new AbortController().signal,
      });
      if (started.kind === 'failed') {
        return {
          kind: 'failed',
          message: `${started.failure.kind}: ${started.failure.detail}`,
        };
      }
      const process = liveProcessOf(started.process);
      const {line, rest} = await firstLineOf(process.stdout);
      const leader = Number(line);
      const processId =
        Number.isInteger(leader) && leader > 0 ? leader : undefined;
      if (processId !== undefined) {
        runs.set(processId, () => {
          process.kill();
        });
      }
      const exited = Promise.all([
        process.exited,
        drained(rest),
        drained(process.stderr),
      ]).then(([status]) => {
        if (processId !== undefined) {
          runs.delete(processId);
        }
        return status ?? null;
      });
      return {
        kind: 'spawned',
        process: {
          processId,
          stdin: process.stdin,
          stdout: rest,
          stderr: process.stderr,
          exited,
        },
      };
    },
    killGroup: (processId, signal) => {
      if (signal === 'SIGKILL') {
        runs.get(processId)?.();
      }
      void runner.exec(
        {
          distro,
          program: 'kill',
          programArguments: [
            '-s',
            signal === 'SIGTERM' ? 'TERM' : 'KILL',
            '--',
            `-${String(processId)}`,
          ],
          environment: {},
          input: {kind: 'none'},
          cancellation: new AbortController().signal,
        },
        () => undefined,
      );
    },
  };
  return nodeCliHost(placed, {}, ports);
}
