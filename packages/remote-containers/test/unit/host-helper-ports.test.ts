import {deepStrictEqual, rejects} from 'node:assert';
import {spawn} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {SpawnSpecification} from 'lib-helper';
import type {
  ExecConnection,
  ExecFileSystem,
  ExecReadStream,
  ExecServer,
  ExecSpawnedCommand,
} from 'lib-server';
import {
  execServerEndpointPort,
  execServerRegistryFiles,
  execServerSpawner,
} from '../../src/shutdown/host-helper-ports.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const ENCODER = new TextEncoder();

/** A read stream that gives `text` to its listeners at once and ends. */
function readOf(text: string): ExecReadStream {
  return {
    onDidReceiveMessage: listener => {
      listener(ENCODER.encode(text));
      return {dispose: () => undefined};
    },
    onEnd: Promise.resolve(),
  };
}

/** The process the host's `sh` or program really runs, as the exec server gives it. */
function realProcess(
  command: string,
  commandArguments: string[],
  environment?: Record<string, string>,
): ExecSpawnedCommand {
  const child = spawn(
    'sh',
    ['-c', 'exec "$0" "$@"', command, ...commandArguments],
    {
      env: environment ?? process.env,
      stdio: ['pipe', 'ignore', 'ignore'],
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
    stdout: readOf(''),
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
function failed<Value>(error: Error): Promise<Value> {
  return Promise.reject(error);
}

/** A server whose file system answers only what `members` give; the rest of its members are never called. */
function withFileSystem(
  members: Partial<ExecFileSystem>,
): Pick<ExecServer, 'fs'> {
  // eslint-disable-next-line id-length -- the editor's name for the member
  return {fs: members as ExecFileSystem};
}

/** An exec server whose spawn runs for real, and whose file system reads and removes files for real. */
function serverOverDisk(): Pick<ExecServer, 'fs' | 'spawn'> {
  return {
    spawn: (command, commandArguments, options) =>
      Promise.resolve(realProcess(command, commandArguments, options?.env)),
    ...withFileSystem({
      read: file => {
        try {
          return Promise.resolve(readOf(readFileSync(file, 'utf8')));
        } catch (caught) {
          return failed(caught as Error);
        }
      },
      // eslint-disable-next-line id-length -- the editor's name for the member
      rm: file => {
        try {
          rmSync(file);
          return Promise.resolve();
        } catch (caught) {
          return failed(caught as Error);
        }
      },
    }),
  };
}

describe('the ports of the shutdown helper over the exec server of an SSH host (card #5665)', () => {
  describeHostScriptRuns('the registry files', function () {
    this.timeout(30_000);
    let folder = '';

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'host-helper-ports-'));
    });

    afterEach(() => {
      rmSync(folder, {recursive: true, force: true});
    });

    it('creates the record once, in a private folder made on the way, and then says it is there', async () => {
      const files = execServerRegistryFiles(serverOverDisk());
      const record = path.join(folder, 'registry', 'shutdown.json');
      const first = await files.createExclusive(record, '{"nonce":"a"}');
      const second = await files.createExclusive(record, '{"nonce":"b"}');
      deepStrictEqual(
        [first, second, readFileSync(record, 'utf8')],
        ['created', 'exists', '{"nonce":"a"}'],
      );
    });

    it('gives the record to the script on its standard input and never on its command line', async () => {
      const commandLines: string[][] = [];
      const files = execServerRegistryFiles({
        ...serverOverDisk(),
        spawn: (command, commandArguments, options) => {
          commandLines.push([command, ...commandArguments]);
          return Promise.resolve(
            realProcess(command, commandArguments, options?.env),
          );
        },
      });
      const record = path.join(folder, 'registry', 'shutdown.json');
      await files.createExclusive(record, '{"nonce":"secret-nonce"}');
      deepStrictEqual(
        [
          commandLines.flat().some(each => each.includes('secret-nonce')),
          readFileSync(record, 'utf8'),
        ],
        [false, '{"nonce":"secret-nonce"}'],
      );
    });

    it('fails to create a record whose folder cannot be made', async () => {
      const blocker = path.join(folder, 'blocker');
      writeFileSync(blocker, '');
      await rejects(
        execServerRegistryFiles(serverOverDisk()).createExclusive(
          path.join(blocker, 'shutdown.json'),
          '{}',
        ),
        /could not be created \(4\)/,
      );
    });

    it('the starter takes a write larger than the pipe to a child that exits at once without an uncaught broken pipe, and reports its status', async () => {
      const child = realProcess('sh', ['-c', 'exit 4']);
      child.stdin.write(new Uint8Array(4_000_000));
      child.stdin.end();
      const {status} = await child.onExit;
      await new Promise(resolve => setImmediate(resolve));
      deepStrictEqual(status, 4);
    });

    it('reads a record, gives nothing for a record that is not there, and removes a record and then none', async () => {
      const files = execServerRegistryFiles(serverOverDisk());
      const record = path.join(folder, 'shutdown.json');
      mkdirSync(folder, {recursive: true});
      writeFileSync(record, '{"nonce":"é"}');
      const read = await files.read(record);
      await files.remove(record);
      await files.remove(record);
      deepStrictEqual(
        [read, await files.read(record)],
        ['{"nonce":"é"}', undefined],
      );
    });
  });

  describe('the endpoint', () => {
    /** What a test needs of the host's side of a connection. */
    interface Loopback {
      connection: ExecConnection;
      /** The host ends the stream. */
      endHost: () => void;
      /** The host sends `text` on the stream. */
      push: (text: string) => void;
      /** What the window wrote. */
      written: string[];
    }

    /** A host connection that records what is written to it and that the host can end and write to. */
    function loopback(): Loopback {
      const listeners: Array<(data: Uint8Array) => void> = [];
      const settle: Array<() => void> = [];
      const onEnd = new Promise<void>(resolve => {
        settle.push(resolve);
      });
      function ending(): void {
        for (const resolve of settle) {
          resolve();
        }
      }
      const written: string[] = [];
      return {
        written,
        endHost: ending,
        push: text => {
          for (const each of listeners) {
            each(ENCODER.encode(text));
          }
        },
        connection: {
          done: onEnd,
          stream: {
            onEnd,
            onDidReceiveMessage: listener => {
              listeners.push(listener);
              return {dispose: () => undefined};
            },
            write: data => {
              written.push(new TextDecoder().decode(data));
            },
            end: () => {
              ending();
            },
          },
        },
      };
    }

    /** The endpoint port over a file system whose connect gives `host`'s connection, and the paths it was asked for. */
    function portOver(host: Loopback): {
      port: ReturnType<typeof execServerEndpointPort>;
      asked: string[];
    } {
      const asked: string[] = [];
      return {
        asked,
        port: execServerEndpointPort(
          withFileSystem({
            connect: socket => {
              asked.push(socket);
              return Promise.resolve(host.connection);
            },
          }),
        ),
      };
    }

    it('carries one JSON value per line both ways, and tells the close when the host ends the stream', async () => {
      const host = loopback();
      const {port, asked} = portOver(host);
      const connection = await port.connect('/run/user/1/shutdown.sock');
      const received: unknown[] = [];
      let closed = false;
      connection.onMessage(message => received.push(message));
      connection.onClose(() => {
        closed = true;
      });
      connection.send({type: 'hello'});
      host.push('{"type":"welcome"}\n');
      host.endHost();
      await host.connection.done;
      await new Promise(resolve => setImmediate(resolve));
      deepStrictEqual(
        [asked, host.written, received, closed],
        [
          ['/run/user/1/shutdown.sock'],
          ['{"type":"hello"}\n'],
          [{type: 'welcome'}],
          true,
        ],
      );
    });

    it('ends its own side when the connection is closed', async () => {
      const host = loopback();
      const connection = await portOver(host).port.connect('/socket');
      let closed = false;
      connection.onClose(() => {
        closed = true;
      });
      connection.close();
      await host.connection.done;
      await new Promise(resolve => setImmediate(resolve));
      deepStrictEqual(closed, true);
    });

    it('ends the connection when the host sends a line that is not JSON', async () => {
      const host = loopback();
      const connection = await portOver(host).port.connect('/socket');
      const received: unknown[] = [];
      connection.onMessage(message => received.push(message));
      host.push('not json\n');
      await host.connection.done;
      deepStrictEqual(received, []);
    });

    it('rejects when nothing listens there', async () => {
      const port = execServerEndpointPort(
        withFileSystem({connect: () => failed(new Error('refused'))}),
      );
      await rejects(port.connect('/socket'), /refused/);
    });

    it('never listens itself', async () => {
      const port = execServerEndpointPort(withFileSystem({}));
      await rejects(
        port.listen('/socket', () => undefined),
        /does not listen/,
      );
    });
  });

  describeHostScriptRuns('the spawner', function () {
    this.timeout(30_000);

    /** An exec server whose spawn records what it is asked and runs `shell` for real in its place. */
    function recording(script: string): {
      server: Pick<ExecServer, 'spawn'>;
      asked: Array<[string, string[], Record<string, string> | undefined]>;
    } {
      const asked: Array<
        [string, string[], Record<string, string> | undefined]
      > = [];
      return {
        asked,
        server: {
          spawn: (command, commandArguments, options) => {
            asked.push([command, commandArguments, options?.env]);
            return Promise.resolve(realProcess('sh', ['-c', script]));
          },
        },
      };
    }

    const SPECIFICATION: SpawnSpecification = {
      command: '/host/node',
      commandArguments: ['/host/launcher.js', '/host/helper.js'],
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      environment: {HOME: '/home/engine'},
    };

    it('runs the command on the host with its environment, and waits for a launcher to exit 0', async () => {
      const {server, asked} = recording('exit 0');
      await execServerSpawner(server)({...SPECIFICATION, waitForExit: true});
      deepStrictEqual(asked, [
        [
          '/host/node',
          ['/host/launcher.js', '/host/helper.js'],
          {HOME: '/home/engine'},
        ],
      ]);
    });

    it('fails when a launcher exits with another status', async () => {
      await rejects(
        execServerSpawner(recording('exit 1').server)({
          ...SPECIFICATION,
          waitForExit: true,
        }),
        /launcher ended with status 1/,
      );
    });

    it('does not wait for a command that is not a launcher', async () => {
      const {server, asked} = recording('sleep 5');
      await execServerSpawner(server)({...SPECIFICATION});
      deepStrictEqual(asked.length, 1);
    });
  });
});
