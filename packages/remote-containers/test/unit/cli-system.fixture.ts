import {PassThrough} from 'node:stream';
import type {TerminalSize} from '../../src/cli/cli-host.ts';
import type {NodeCliPorts} from '../../src/cli/node-cli-ports.ts';

/** The preload's marker line, saying whether it loaded `node-pty`. */
export function markerLine(loaded: boolean): string {
  return `${JSON.stringify({marker: 'remote-oss-cli-preload', nodePty: {loaded, from: loaded ? 'editor' : 'none'}})}\n`;
}

/** What a test sees of the fake system. */
export interface Fake {
  ports: NodeCliPorts;
  spawns: Array<{
    program: string;
    programArguments: readonly string[];
    options: unknown;
  }>;
  signals: Array<[number, string]>;
  /** What a test wrote to the process's stdin. */
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  stdinWrote: string[];
  resizes: Array<[number, TerminalSize]>;
  sizeChannelsClosed: number;
  /** Ends the process with `status`. */
  exit(status: number | null): void;
}

/** A system whose one process the test drives: its streams, its end, and the signals sent to its group. */
export function fakeSystem(
  options: {
    failure?: string;
    gone?: boolean;
    sizeChannel?: boolean;
    processId?: number | undefined;
  } = {},
): Fake {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdinWrote: string[] = [];
  stdin.on('data', (chunk: Buffer) => stdinWrote.push(chunk.toString()));
  const ends: Array<(status: number | null) => void> = [];
  const exited = new Promise<number | null>(resolve => {
    ends.push(resolve);
  });
  const spawns: Fake['spawns'] = [];
  const signals: Fake['signals'] = [];
  const resizes: Fake['resizes'] = [];
  const fake: Fake = {
    spawns,
    signals,
    resizes,
    sizeChannelsClosed: 0,
    stdin,
    stdout,
    stderr,
    stdinWrote,
    exit: status => {
      stdout.end();
      stderr.end();
      ends[0]?.(status);
    },
    ports: {
      spawn: (program, programArguments, spawnOptions) => {
        spawns.push({program, programArguments, options: spawnOptions});
        return Promise.resolve(
          options.failure === undefined
            ? {
                kind: 'spawned',
                process: {
                  processId: 'processId' in options ? options.processId : 4242,
                  stdin,
                  stdout,
                  stderr,
                  exited,
                },
              }
            : {kind: 'failed', message: options.failure},
        );
      },
      killGroup: (processId, signal) => {
        signals.push([processId, signal]);
        if (options.gone === true) {
          throw new Error('ESRCH');
        }
      },
      ...(options.sizeChannel === true
        ? {
            terminalSize: () => ({
              environment: {REMOTE_OSS_TERMINAL_SIZE: '/tmp/size.json'},
              resize: (processId, size) => {
                resizes.push([processId, size]);
                return true;
              },
              close: () => {
                fake.sizeChannelsClosed += 1;
              },
            }),
          }
        : {}),
    },
  };
  return fake;
}
