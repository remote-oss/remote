import {deepStrictEqual} from 'node:assert';
import type {Failed} from 'lib-authority';
import type {HostChannel, ScriptOutcome, ScriptRequest} from 'lib-host';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type BootstrapCli,
  bootstrapCliOf,
  type BootstrapCliPorts,
} from '../../src/cli/bootstrap-cli.ts';
import type {
  CliFolders,
  ClientCli,
  PlaceRequest,
  PlaceResult,
} from '../../src/cli/placed-cli.ts';
import {cancelled, containerSetupFailed} from '../../src/connect/failures.ts';

const CLIENT: ClientCli = {
  cliFolder: '/ext/dist/devcontainers-cli',
  preload: '/ext/dist/cli-preload.js',
  programs: {},
  hashes: {'devcontainer.js': 'a', 'cli-preload.js': 'b'},
};

const SERVER_CLI = {
  node: '/root/.server/bin/abc/node',
  entry: '/root/.server/remote-oss-containers-cli/1.2.3/devcontainer.js',
  preload: '/root/.server/remote-oss-containers-cli/1.2.3/cli-preload.js',
  editorModules: ['/root/.server/bin/abc/node_modules'],
};

/** How the fake's `node --version` ends: with a status after printing `lines`, or only once its signal aborts. */
type NodeAnswer = {status: number; lines?: string[]} | 'never';

/** What a run did. */
interface Run {
  outcome: BootstrapCli;
  calls: string[];
  scripts: ScriptRequest[];
  logLines: string[];
}

/** A channel whose scripts end as `answer` says, recording each request. */
function channelOf(answer: NodeAnswer, scripts: ScriptRequest[]): HostChannel {
  return {
    runScript: (request, onLine) => {
      scripts.push(request);
      if (answer !== 'never') {
        for (const line of answer.lines ?? []) {
          onLine(line);
        }
        return Promise.resolve({kind: 'exited', status: answer.status});
      }
      return new Promise<ScriptOutcome>(resolve => {
        function end(): void {
          resolve({
            kind: 'failed',
            failure: {kind: 'cancelled', detail: 'cancelled'},
          });
        }
        if (request.cancellation.aborted) {
          end();
        }
        request.cancellation.addEventListener('abort', end);
      });
    },
    copyToHost: () => Promise.resolve({kind: 'copied'}),
    identity: () => 'boot1',
    platformHint: () => 'linux',
  };
}

/** Runs the placement with the fakes' answers. */
async function runOf(options: {
  nodeFound: boolean;
  client?: ClientCli | undefined;
  placed?: PlaceResult;
  filesFailure?: Failed;
  node?: NodeAnswer;
  cancellation?: AbortSignal;
}): Promise<Run> {
  const sink = new MemorySink();
  const calls: string[] = [];
  const scripts: ScriptRequest[] = [];
  const ports: BootstrapCliPorts = {
    place: (request: PlaceRequest) => {
      calls.push(
        `place ${request.remoteUser} root=${request.installRoot} ${request.version} ${request.newToken()}`,
      );
      request.onPhase('installing');
      request.onDownloadPercent(50);
      return Promise.resolve(
        options.placed ?? {kind: 'placed', placed: SERVER_CLI},
      );
    },
    placeFiles: (request, folders: CliFolders) => {
      calls.push(
        `files ${request.remoteUser} ${folders.cliFolder} ${folders.versionFolder} ${request.newToken()}`,
      );
      return Promise.resolve(options.filesFailure);
    },
    clientCli: () =>
      Promise.resolve('client' in options ? options.client : CLIENT),
    version: '1.2.3',
    newToken: () => 'token',
    nodeCheckMilliseconds: 20,
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  const outcome = await bootstrapCliOf(ports, {
    channel: channelOf(options.node ?? {status: 0}, scripts),
    nodeFound: options.nodeFound,
    cancellation: options.cancellation ?? new AbortController().signal,
  });
  return {
    outcome,
    calls,
    scripts,
    logLines: sink.lines.map(line => line.message),
  };
}

describe('the CLI in a custom bootstrap image (card #4183)', () => {
  it('F-0704 6.1: an image with its own node gets the CLI and its preload placed under root’s home for this version, and runs on that node with no server', async () => {
    const placement = await runOf({nodeFound: true});
    deepStrictEqual(
      {
        outcome: placement.outcome,
        calls: placement.calls,
        scripts: placement.scripts.length,
      },
      {
        outcome: {
          kind: 'placed',
          placedCli: {
            node: 'node',
            entry: '/root/remote-oss-containers-cli/1.2.3/devcontainer.js',
            preload: '/root/remote-oss-containers-cli/1.2.3/cli-preload.js',
            editorModules: [],
          },
        },
        calls: [
          'files root /root/remote-oss-containers-cli /root/remote-oss-containers-cli/1.2.3 token',
        ],
        scripts: 0,
      },
    );
  });

  it('F-0704 6.1: a placement that fails ends with its failure', async () => {
    const placement = await runOf({nodeFound: true, filesFailure: cancelled()});
    deepStrictEqual(placement.outcome, {kind: 'failed', failure: cancelled()});
  });

  it('F-0704 5.0 step 5, BR-12: an image with no node logs the install, gets the server for the running commit as root, and runs the CLI on the server’s node once it answers its version; the placement gets a fresh token', async () => {
    const placement = await runOf({nodeFound: false});
    deepStrictEqual(
      {
        outcome: placement.outcome,
        calls: placement.calls,
        logLines: placement.logLines,
        check: placement.scripts.map(script => [
          script.script,
          script.environment,
        ]),
      },
      {
        outcome: {kind: 'placed', placedCli: SERVER_CLI},
        calls: ['place root root= 1.2.3 token'],
        logLines: ['Installing VS Code Server'],
        check: [['"$NODE" --version 2>&1\n', {NODE: SERVER_CLI.node}]],
      },
    );
  });

  it('F-0704 BR-9a, A2: an install that fails, the licence refused among them, ends with the install’s own failure and checks no node', async () => {
    const placement = await runOf({
      nodeFound: false,
      placed: {kind: 'failed', failure: cancelled()},
    });
    deepStrictEqual(
      [placement.outcome, placement.scripts.length],
      [{kind: 'failed', failure: cancelled()}, 0],
    );
  });

  it('F-0704 7.E3, AC-9: an installed node that fails its version, with or without output, or doesn’t answer within the bound, ends the attempt with S034, and the log says which and what it printed', async () => {
    const runs = await Promise.all([
      runOf({
        nodeFound: false,
        node: {
          status: 127,
          lines: ['Error loading shared library libstdc++.so.6'],
        },
      }),
      runOf({nodeFound: false, node: {status: 1}}),
      runOf({nodeFound: false, node: 'never'}),
    ]);
    deepStrictEqual(
      runs.map(placement => [placement.outcome, placement.logLines.at(-1)]),
      [
        [
          {kind: 'failed', failure: containerSetupFailed()},
          `the installed node ${SERVER_CLI.node} exited with status 127: Error loading shared library libstdc++.so.6`,
        ],
        [
          {kind: 'failed', failure: containerSetupFailed()},
          `the installed node ${SERVER_CLI.node} exited with status 1`,
        ],
        [
          {kind: 'failed', failure: containerSetupFailed()},
          `the installed node ${SERVER_CLI.node} did not answer its version within 20 ms`,
        ],
      ],
    );
  });

  it('the node check ends with the resolve: a cancelled resolve stops it at once', async () => {
    const controller = new AbortController();
    const running = runOf({
      nodeFound: false,
      node: 'never',
      cancellation: controller.signal,
    });
    controller.abort();
    const placement = await running;
    deepStrictEqual(
      [placement.outcome, placement.logLines.at(-1)],
      [
        {kind: 'failed', failure: containerSetupFailed()},
        `the installed node ${SERVER_CLI.node} could not be run: cancelled`,
      ],
    );
  });

  it('a package that holds no CLI places nothing and fails as cliNotPlaced', async () => {
    const placement = await runOf({nodeFound: true, client: undefined});
    deepStrictEqual(
      {
        kind:
          placement.outcome.kind === 'failed' && placement.outcome.failure.kind,
        calls: placement.calls,
        line: placement.logLines.at(-1),
      },
      {
        kind: 'cliNotPlaced',
        calls: [],
        line: 'the extension holds no CLI to place in the bootstrap container',
      },
    );
  });
});
