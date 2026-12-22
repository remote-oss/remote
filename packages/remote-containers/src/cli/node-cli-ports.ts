/**
 * @fileoverview The operating system calls under the CLI host, behind a port so that the host's rows can fake them:
 * starting the program, and ending what it started.
 */

import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {renameSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {Writable} from 'node:stream';
import {type GroupSystem, NODE_GROUP_SYSTEM} from 'lib-host';
import type {TerminalSize} from './cli-host.ts';

/** A process that started, with its streams and its end. */
export interface SpawnedCli {
  processId: number | undefined;
  /** The process's stdin: the CLI's keys go to it, and it gives them to a lifecycle command. */
  stdin: Writable;
  stdout: NodeJS.ReadableStream;
  stderr: NodeJS.ReadableStream;
  /** Settles once, with the exit status, or null after a signal. */
  exited: Promise<number | null>;
}

/** How a start ended. */
type CliSpawn =
  {kind: 'spawned'; process: SpawnedCli} | {kind: 'failed'; message: string};

/** Where a run's terminal size goes: the variable that names its file, a resize of the process, and the file's removal. */
export interface TerminalSizeChannel {
  environment: Readonly<Record<string, string>>;
  resize(processId: number, size: TerminalSize): boolean;
  close(): void;
}

/** What the host asks of the system. */
export interface NodeCliPorts {
  spawn(
    program: string,
    programArguments: readonly string[],
    options: {
      shell: false;
      detached: true;
      stdio: ['pipe', 'pipe', 'pipe'];
      env: Readonly<Record<string, string | undefined>>;
    },
  ): Promise<CliSpawn>;
  /** Signals the process group led by `pid`; it throws when the group is gone. */
  killGroup(processId: number, signal: 'SIGTERM' | 'SIGKILL'): void;
  terminalSize?(): TerminalSizeChannel;
}

/** The size channel over `file`: each size is written whole, then the process is sent SIGWINCH. */
export function terminalSizeChannelAt(file: string): TerminalSizeChannel {
  const next = `${file}.next`;
  let closed = false;
  return {
    environment: {REMOTE_OSS_TERMINAL_SIZE: file},
    resize: (processId, size) => {
      if (closed) {
        return false;
      }
      try {
        writeFileSync(next, JSON.stringify(size));
        renameSync(next, file);
        process.kill(processId, 'SIGWINCH');
        return true;
      } catch {
        return false;
      }
    },
    close: () => {
      closed = true;
      rmSync(file, {force: true});
      rmSync(next, {force: true});
    },
  };
}

/**
 * The signal to the CLI's group on `system`. On POSIX it signals the group, and throws when the group is gone. Windows
 * has no process groups, so the first signal ends the CLI's whole process tree, its engine's processes included, and
 * a later one does nothing, since by then the CLI's id may be another process's.
 */
export function killGroupOn(
  system: Pick<GroupSystem, 'posix' | 'killTree'>,
): NodeCliPorts['killGroup'] {
  return (processId, signal) => {
    if (system.posix) {
      process.kill(-processId, signal);
    } else if (signal === 'SIGTERM') {
      system.killTree(processId);
    }
  };
}

/** The ports over `node:child_process` and `process.kill`. */
export const systemCliPorts: NodeCliPorts = {
  spawn: (program, programArguments, options) =>
    new Promise(resolve => {
      const child = spawn(program, [...programArguments], options);
      child.once('error', error => {
        resolve({kind: 'failed', message: error.message});
      });
      child.once('spawn', () => {
        resolve({
          kind: 'spawned',
          process: {
            processId: child.pid,
            stdin: child.stdin,
            stdout: child.stdout,
            stderr: child.stderr,
            exited: new Promise(done => {
              child.once('close', (code: number | null) => {
                done(code);
              });
            }),
          },
        });
      });
    }),
  killGroup: killGroupOn(NODE_GROUP_SYSTEM),
  terminalSize: () =>
    terminalSizeChannelAt(
      path.join(tmpdir(), `remote-oss-terminal-size-${randomUUID()}.json`),
    ),
};
