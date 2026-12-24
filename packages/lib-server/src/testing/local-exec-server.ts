/**
 * @fileoverview An exec server whose commands are processes of this machine, so that the rows of what runs on a host
 * can run its scripts under a real shell.
 */

import {spawn} from 'node:child_process';
import type {Readable} from 'node:stream';
import type {
  ExecReadStream,
  ExecServer,
  ExecSpawnedCommand,
} from '../cli-control/exec-server.ts';
import {hostStream} from './fake-exec-host.ts';

/**
 * An exec server whose commands are processes of this machine, so that the scripts run under a real shell. Each runs
 * with `base` and the spawn's own variables.
 */
export function localExecServer(
  base: Readonly<Record<string, string>>,
): Pick<ExecServer, 'spawn'> {
  return {
    spawn: (command, argumentList, options) => {
      const child = spawn(command, argumentList, {
        env: {...base, ...options?.env},
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const ends: Array<() => void> = [];
      function streamOf(readable: Readable): ExecReadStream {
        const stream = hostStream();
        ends.push(() => {
          stream.end();
        });
        readable.on('data', (chunk: Buffer) => {
          stream.send(chunk.toString());
        });
        readable.on('end', () => {
          stream.end();
        });
        return stream.stream;
      }
      const exited = new Promise<{status: number}>(resolve => {
        child.once('close', (status: number | null) => {
          resolve({status: status ?? 1});
        });
        // A program that could not start never closes: it ends with status 1 and its streams ended, as a host's does.
        child.once('error', () => {
          for (const end of ends) {
            end();
          }
          resolve({status: 1});
        });
      });
      // A program that closed its input before the rest was written is no failure of the host: the write is lost.
      child.stdin.on('error', () => undefined);
      const stdin: ExecSpawnedCommand['stdin'] = {
        write: data => {
          child.stdin.write(data);
        },
        end: () => {
          child.stdin.end();
        },
      };
      return Promise.resolve({
        stdin,
        stdout: streamOf(child.stdout),
        stderr: streamOf(child.stderr),
        onExit: exited,
      });
    },
  };
}
