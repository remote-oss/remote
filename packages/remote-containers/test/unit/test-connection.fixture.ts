import {PassThrough} from 'node:stream';
import type {
  EngineHost,
  EngineProcess,
  EngineSpawn,
} from '../../src/engine/engine-host.ts';

/** How a scripted shell behaves: it answers each probe, holds each answer until it is released, never answers, or ends at once with a status and a message. */
export type ShellScript =
  | {kind: 'answers'}
  | {kind: 'silent'}
  | {kind: 'held'}
  | {kind: 'ends'; status: number | undefined; stderr: string}
  | {kind: 'refused'; detail: string};

/** A host whose every spawn follows `script`, recording each spawn's arguments. */
export function scriptedHost(script: ShellScript): {
  host: EngineHost;
  spawned: string[][];
  killed: number;
  /** Gives every probe a held shell has been sent its answer. */
  release: () => void;
} {
  const record = {spawned: [] as string[][], killed: 0};
  const held: Array<() => void> = [];
  const host: EngineHost = {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: () => {
      return Promise.resolve({kind: 'failed', detail: 'not used'});
    },
    spawn: (argv): Promise<EngineSpawn> => {
      record.spawned.push([...argv]);
      if (script.kind === 'refused') {
        return Promise.resolve({kind: 'failed', detail: script.detail});
      }
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const resolvers: Array<(status: number | undefined) => void> = [];
      const exited = new Promise<number | undefined>(resolve => {
        resolvers.push(resolve);
      });
      function finish(status: number | undefined): void {
        resolvers.forEach(resolve => {
          resolve(status);
        });
      }
      stdin.on('data', () => {
        if (script.kind === 'answers') {
          stdout.write('ok\n\n');
        } else if (script.kind === 'held') {
          held.push(() => {
            stdout.write('ok\n\n');
          });
        }
      });
      stdin.on('end', () => {
        if (script.kind === 'answers' || script.kind === 'held') {
          finish(0);
        }
      });
      if (script.kind === 'ends') {
        stderr.write(script.stderr);
        setImmediate(() => {
          finish(script.status);
        });
      }
      const shell: EngineProcess = {
        stdin,
        stdout,
        stderr,
        exited,
        kill: () => {
          record.killed += 1;
          finish(undefined);
        },
      };
      return Promise.resolve({kind: 'spawned', process: shell});
    },
  };
  return {
    host,
    release: () => {
      held.splice(0).forEach(answer => {
        answer();
      });
    },
    spawned: record.spawned,
    get killed() {
      return record.killed;
    },
  };
}
