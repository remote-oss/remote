import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {
  acquire,
  AcquireOutcome,
  ClientEnvironment,
  AcquireRequest,
  HelperLease,
} from 'lib-helper';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {ExecServer} from 'lib-server';
import {
  hostHelperPlaceOf,
  hostLeaseAcquirer,
} from '../../src/shutdown/host-lease.ts';
import {SHUTDOWN_END_POLICY} from '../../src/shutdown/shutdown-handler.ts';
import {failed, realProcess, withFileSystem} from './host-exec.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const PLACE = {
  node: '/host/server/node',
  script: '/host/cli/1.0/shutdown-helper.js',
  launcher: '/host/cli/1.0/helper-launcher.js',
};

/** What `acquire` was asked, and what it answers. */
interface Acquiring {
  asked: Array<{environment: ClientEnvironment; request: AcquireRequest}>;
  acquire: typeof acquire;
}

/** An acquire that records what it is asked and gives `outcome`. */
function acquiring(outcome: AcquireOutcome): Acquiring {
  const asked: Acquiring['asked'] = [];
  return {
    asked,
    acquire: (environment, request) => {
      asked.push({environment, request: request as AcquireRequest});
      return Promise.resolve(outcome as never);
    },
  };
}

/** The lines the logger kept, as `level: text`. */
function linesOf(sink: MemorySink): string[] {
  return sink.lines.map(line => `${line.level}: ${line.message}`);
}

const LEASE = {leaseId: 3} as unknown as HelperLease;

describe('the window’s lease on the shutdown helper of an SSH host (card #5665)', () => {
  it('puts the helper’s programs beside the preload of the placed CLI, on the host’s paths', () => {
    deepStrictEqual(
      hostHelperPlaceOf({
        node: '/host/server/node',
        preload: '/host/cli/1.0/cli-preload.js',
      }),
      PLACE,
    );
  });

  describeHostScriptRuns('acquiring it', function () {
    this.timeout(30_000);
    let base = '';
    let runtime = '';

    beforeEach(() => {
      base = mkdtempSync(path.join(tmpdir(), 'host-lease-'));
      runtime = path.join(base, 'runtime');
      mkdirSync(runtime, {mode: 0o700});
    });

    afterEach(() => {
      rmSync(base, {recursive: true, force: true});
    });

    /** The exec server of a host with `platform` whose environment gives `environment`, and whose programs really run. */
    function hostWith(
      environment: Record<string, string>,
      platform = 'linux',
    ): Pick<ExecServer, 'env' | 'fs' | 'spawn'> {
      return {
        env: () =>
          Promise.resolve({
            env: environment,
            osPlatform: platform,
            osRelease: '6.1',
          }),
        spawn: (command, commandArguments, options) =>
          Promise.resolve(realProcess(command, commandArguments, options?.env)),
        ...withFileSystem({}),
      };
    }

    /** The acquirer over `server`, with the lines the log gets. */
    function acquirerOver(
      server: Pick<ExecServer, 'env' | 'fs' | 'spawn'>,
      acquisition: Acquiring,
    ): {
      run: () => ReturnType<ReturnType<typeof hostLeaseAcquirer>>;
      sink: MemorySink;
    } {
      const sink = new MemorySink();
      return {
        sink,
        run: hostLeaseAcquirer({
          server,
          place: PLACE,
          acquire: acquisition.acquire,
          newNonce: () => 'nonce-1',
          logger: createLogger(sink, {minimumLevel: () => 'info'}),
        }),
      };
    }

    /** A host whose connections are all refused, each one noted in `connected`. */
    function serverRecording(connected: string[]) {
      return {
        ...hostWith({XDG_RUNTIME_DIR: runtime}),
        ...withFileSystem({
          connect: socket => {
            connected.push(socket);
            return failed(new Error('connected'));
          },
        }),
      };
    }

    /** The endpoint port the acquirer gave lib-helper, over a host that refuses every connection, with what it was asked to connect and logged. */
    async function acquiredEndpoints() {
      const acquisition = acquiring({kind: 'acquired', lease: LEASE});
      const connected: string[] = [];
      const {run, sink} = acquirerOver(serverRecording(connected), acquisition);
      await run();
      const endpoints = acquisition.asked[0]?.environment.endpoints;
      if (endpoints === undefined) {
        throw new Error('the acquirer asked lib-helper for no lease');
      }
      return {endpoints, connected, sink};
    }

    it('gives the lease that lib-helper gives, asked for the checked folder, the host’s node and programs, and a log in the folder', async () => {
      const acquisition = acquiring({kind: 'acquired', lease: LEASE});
      const {run} = acquirerOver(
        hostWith({XDG_RUNTIME_DIR: runtime, HOME: '/home/engine'}),
        acquisition,
      );
      const outcome = await run();
      const [call] = acquisition.asked;
      deepStrictEqual(
        [
          outcome,
          call && {
            runtime: call.environment.runtime,
            platform: call.environment.platform,
            endpointFolder: call.environment.endpointFolder,
            hostHome: call.environment.parentEnvironment.HOME,
            nonce: call.environment.newNonce(),
            folder: call.request.folder,
            script: call.request.script,
            launcher:
              'launcherScript' in call.request && call.request.launcherScript,
            leaveStarterTree:
              'leaveStarterTree' in call.request &&
              call.request.leaveStarterTree,
            policy: call.request.policy,
            prepared: await call.request.prepare(),
          },
        ],
        [
          {kind: 'acquired', lease: LEASE},
          {
            runtime: PLACE.node,
            platform: 'linux',
            endpointFolder: runtime,
            hostHome: '/home/engine',
            nonce: 'nonce-1',
            folder: runtime,
            script: PLACE.script,
            launcher: PLACE.launcher,
            leaveStarterTree: true,
            policy: SHUTDOWN_END_POLICY,
            prepared: {
              kind: 'ready',
              options: {
                logFile: `${runtime}/remote-oss-shutdown-helper.log`,
              },
              payload: {},
            },
          },
        ],
      );
    });

    it('says why there is none when lib-helper gives none', async () => {
      const {run} = acquirerOver(
        hostWith({XDG_RUNTIME_DIR: runtime}),
        acquiring({kind: 'failed', failure: 'endpointUnreachable'}),
      );
      deepStrictEqual(await run(), {
        kind: 'failed',
        failure: 'endpointUnreachable',
      });
    });

    it('asks for no helper and logs one line when the socket’s folder is refused', async () => {
      const open = path.join(base, 'open');
      mkdirSync(open, {mode: 0o755});
      chmodSync(open, 0o755);
      const acquisition = acquiring({kind: 'acquired', lease: LEASE});
      const {run, sink} = acquirerOver(
        hostWith({XDG_RUNTIME_DIR: open}),
        acquisition,
      );
      deepStrictEqual(
        [await run(), acquisition.asked.length, linesOf(sink)],
        [
          {kind: 'failed', failure: 'the socket folder was refused'},
          0,
          [
            "info: the shutdown helper's socket folder on the SSH host was refused (not-private): this window's container on the host won't be stopped when it closes",
          ],
        ],
      );
    });

    it('asks for no helper on a Windows host, which has no shell to run the check', async () => {
      const acquisition = acquiring({kind: 'acquired', lease: LEASE});
      const {run} = acquirerOver(hostWith({}, 'win32'), acquisition);
      deepStrictEqual(
        [await run(), acquisition.asked.length],
        [{kind: 'failed', failure: 'a Windows host has no shutdown helper'}, 0],
      );
    });

    it('connects to nothing and logs one line when the record names an endpoint outside the checked folder', async () => {
      const {endpoints, connected, sink} = await acquiredEndpoints();
      const outside = path.join(
        path.dirname(runtime),
        'elsewhere',
        'rh-0123.sock',
      );
      const refused = await endpoints
        .connect(outside)
        .catch((caught: unknown) => (caught as Error).message);
      deepStrictEqual(
        [refused, connected, linesOf(sink)],
        [
          'the endpoint is outside the socket folder',
          [],
          [
            `info: the shutdown helper's record names an endpoint outside ${runtime}: no lease`,
          ],
        ],
      );
    });

    it('checks the folder again, with the socket’s name, before every connection, and connects to nothing when it is no longer private', async () => {
      const {endpoints, connected, sink} = await acquiredEndpoints();
      const socket = path.join(runtime, 'rh-0123.sock');
      const first = await endpoints
        .connect(socket)
        .catch((caught: unknown) => (caught as Error).message);
      chmodSync(runtime, 0o755);
      const second = await endpoints
        .connect(socket)
        .catch((caught: unknown) => (caught as Error).message);
      deepStrictEqual(
        [first, second, connected, linesOf(sink).length],
        ['connected', 'the socket folder was refused', [socket], 1],
      );
    });
  });
});
