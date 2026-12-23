/**
 * @fileoverview The fakes of an SSH host's exec server that the rows of the shutdown helper's host side share: a read
 * stream, a process that really runs, a rejection and a file system of the members a row gives.
 */

import {spawn} from 'node:child_process';
import type {
  ExecFileSystem,
  ExecReadStream,
  ExecServer,
  ExecSpawnedCommand,
} from 'lib-server';

/** Encodes the text a fake host sends. */
export const ENCODER = new TextEncoder();

/** A read stream that gives `text` to its listeners at once and ends. */
export function readOf(text: string): ExecReadStream {
  return {
    onDidReceiveMessage: listener => {
      listener(ENCODER.encode(text));
      return {dispose: () => undefined};
    },
    onEnd: Promise.resolve(),
  };
}

/** The process the host's `sh` or program really runs, as the exec server gives it. */
export function realProcess(
  command: string,
  commandArguments: string[],
  environment?: Record<string, string>,
): ExecSpawnedCommand {
  const child = spawn(
    'sh',
    ['-c', 'exec "$0" "$@"', command, ...commandArguments],
    {
      env: environment ?? process.env,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  // A child that exits before the write ends leaves a broken pipe, which the exit status already reports.
  child.stdin.on('error', () => undefined);
  return {
    stdin: {
      write: data => {
        child.stdin.write(data);
      },
      end: () => {
        child.stdin.end();
      },
    },
    stdout: {
      onDidReceiveMessage: listener => {
        child.stdout.on('data', (chunk: Buffer) => {
          listener(new Uint8Array(chunk));
        });
        return {dispose: () => undefined};
      },
      onEnd: new Promise(resolve => {
        child.stdout.once('end', resolve);
      }),
    },
    stderr: readOf(''),
    onExit: new Promise(resolve => {
      child.once('exit', status => {
        resolve({status: status ?? -1});
      });
      child.once('error', () => {
        resolve({status: 127});
      });
    }),
  };
}

/** Rejects with `caught`, as the exec server does for a call that does not go through. */
export function failed<Value>(error: Error): Promise<Value> {
  return Promise.reject(error);
}

/** A server whose file system answers only what `members` give; the rest of its members are never called. */
export function withFileSystem(
  members: Partial<ExecFileSystem>,
): Pick<ExecServer, 'fs'> {
  // eslint-disable-next-line id-length -- the editor's name for the member
  return {fs: members as ExecFileSystem};
}
