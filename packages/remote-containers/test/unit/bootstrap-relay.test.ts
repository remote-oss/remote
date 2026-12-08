import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {HostChannel} from 'lib-host';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {EngineHost} from '../../src/engine/engine-host.ts';
import type {
  RelayHostRequest,
  RelayHostStart,
  RelayKind,
} from '../../src/relays/relay-host.ts';
import {
  type BootstrapRelay,
  startBootstrapRelay,
} from '../../src/volumes/bootstrap-relay.ts';
import {RELAY_IPC_SCRIPT} from '../../src/relays/relay-ipc-script.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;

/** A placed `node` whose path needs quoting in a shell command. */
const PLACED_NODE = '/root/server data/node';

const KIND: RelayKind = {
  kind: 'ipc',
  variables: path => ({REMOTE_CONTAINERS_IPC: path}),
  connect: () => Promise.reject(new Error('not used')),
};

/** What a scene did: the relay, the requests the relay host was asked, the log, and how often it was disposed. */
interface SceneRecord {
  relay: BootstrapRelay | undefined;
  requests: RelayHostRequest[];
  warnings: string[];
  disposed: number;
  channels: string[];
}

/** A relay host that runs with `variables`. */
function started(variables: Record<string, string>): RelayHostStart {
  return {kind: 'started', host: {variables, dispose: () => undefined}};
}

/** Starts the bootstrap relay with the client written as `channel` says and the relay host answering `start`. */
async function sceneOf(
  channel: HostChannel,
  start: (variables: Record<string, string>) => RelayHostStart,
  variables: Record<string, string> = {
    REMOTE_CONTAINERS_IPC: '/tmp/remote-oss-abc123/ipc.sock',
  },
  node = PLACED_NODE,
): Promise<SceneRecord> {
  const sink = new MemorySink();
  const record: SceneRecord = {
    relay: undefined,
    requests: [],
    warnings: [],
    disposed: 0,
    channels: [],
  };
  const engine: EngineHost = {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: () => Promise.reject(new Error('not used')),
    spawn: () => Promise.reject(new Error('not used')),
  };
  record.relay = await startBootstrapRelay(
    {
      engine,
      channelOf: container => {
        record.channels.push(container);
        return channel;
      },
      startRelayHost: request => {
        record.requests.push(request);
        return Promise.resolve(start(variables));
      },
      kind: KIND,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
    'boot1',
    node,
    NEVER,
  );
  record.warnings = sink.lines
    .filter(line => line.level === 'warn')
    .map(line => line.message);
  return record;
}

describe('the credential relay of a clone in a volume (card containers-181, F-1002 AC-9)', () => {
  it('F-1002 6.4 step 5: one relay host with the ipc kind alone runs in the bootstrap as root, on the node it is given, with the client in the image’s folder, and what a git call takes is the socket variable and a helper option', async () => {
    let disposed = 0;
    const scene = await sceneOf(
      endingChannel({kind: 'exit', status: 0}),
      variables => ({
        kind: 'started',
        host: {
          variables,
          dispose: () => {
            disposed += 1;
          },
        },
      }),
    );
    scene.relay?.dispose();
    const [request] = scene.requests;
    deepStrictEqual(
      [
        scene.channels,
        scene.requests.length,
        request?.containerId,
        request?.remoteUser,
        request?.nodePath,
        request?.dataFolder,
        request?.kinds.map(kind => kind.kind),
        scene.relay?.environment,
        scene.relay?.helperArguments.length,
        scene.relay?.helperArguments[0],
        scene.relay?.helperArguments[1]?.startsWith(
          "credential.helper=!'/root/server data/node' '/usr/local/share/remote-oss/relay-ipc-",
        ),
        scene.relay?.helperArguments[1]?.endsWith(".js' git-credential"),
        disposed,
        scene.warnings,
      ],
      [
        ['boot1'],
        1,
        'boot1',
        'root',
        PLACED_NODE,
        '/usr/local/share/remote-oss',
        ['ipc'],
        {REMOTE_CONTAINERS_IPC: '/tmp/remote-oss-abc123/ipc.sock'},
        2,
        '-c',
        true,
        true,
        1,
        [],
      ],
    );
  });

  it('F-1002 6.4 step 5, §3.6 (card containers-181): a client that is not written, a relay host that does not start, or one with no credential socket gives no relay and a warn line, never a throw', async () => {
    const noClient = await sceneOf(
      endingChannel({kind: 'exit', status: 1}),
      started,
    );
    const noHost = await sceneOf(
      endingChannel({kind: 'exit', status: 0}),
      () => ({kind: 'failed', detail: 'its sockets were not listening'}),
    );
    let ended = 0;
    const noSocket = await sceneOf(
      endingChannel({kind: 'exit', status: 0}),
      variables => ({
        kind: 'started',
        host: {
          variables,
          dispose: () => {
            ended += 1;
          },
        },
      }),
      {OTHER: '/tmp/x'},
    );
    deepStrictEqual(
      [
        [noClient, noHost, noSocket].map(scene => scene.relay),
        noClient.requests.length,
        noClient.warnings.map(line =>
          line.startsWith(
            'the Git credential helper of the clone was not written',
          ),
        ),
        noHost.warnings,
        noSocket.warnings,
        ended,
      ],
      [
        [undefined, undefined, undefined],
        0,
        [true],
        [
          'the relay host of the clone did not start: its sockets were not listening',
        ],
        ['the relay host of the clone has no credential socket'],
        1,
      ],
    );
  });

  describeHostScriptRuns('run by a real Git', () => {
    let folder = '';
    let server: Server | undefined;

    beforeEach(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'bootstrap-relay-'));
    });

    afterEach(() => {
      server?.close();
      server = undefined;
      rmSync(folder, {recursive: true, force: true});
    });

    /** `git credential fill` with the relay's options, as the clone's git calls run, and the socket in `variable`. */
    async function fill(variable: string | undefined) {
      const relay = await sceneOf(
        endingChannel({kind: 'exit', status: 0}),
        started,
        undefined,
        process.execPath,
      );
      const option = (relay.relay?.helperArguments[1] ?? '').replace(
        '/usr/local/share/remote-oss',
        folder,
      );
      const clientFile = /'([^']+\.js)'/u.exec(option)?.[1] ?? '';
      writeFileSync(clientFile, RELAY_IPC_SCRIPT);
      const environment = {
        ...process.env,
        HOME: folder,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0',
        ...(variable === undefined ? {} : {REMOTE_CONTAINERS_IPC: variable}),
      };
      return new Promise<{status: number | null; stdout: string}>(resolve => {
        const child = spawn(
          'sh',
          ['-c', 'git -c "$0" credential fill', option],
          {
            env: environment,
          },
        );
        let stdout = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString();
        });
        child.on('close', status => {
          resolve({status, stdout});
        });
        child.stdin.end('protocol=https\nhost=h.example\n\n');
      });
    }

    it('F-1002 AC-9 (card containers-181): Git runs the relay’s helper option as a `!` command on the node it was given and the host’s answer is the credential; without the socket variable it has none', async () => {
      const socketPath = path.join(folder, 'ipc.sock');
      server = createServer(socket => {
        socket.on('data', () => {
          socket.end(
            `${JSON.stringify({stdout: 'protocol=https\nhost=h.example\nusername=u\npassword=p\n', stderr: ''})}\n`,
          );
        });
      });
      await new Promise<void>(resolve => {
        server?.listen(socketPath, resolve);
      });
      const relayed = await fill(socketPath);
      const bare = await fill(undefined);
      deepStrictEqual(
        [
          relayed.status,
          relayed.stdout.includes('username=u\npassword=p\n'),
          bare.status,
          bare.stdout.includes('password='),
        ],
        [0, true, 128, false],
      );
    });
  });
});
