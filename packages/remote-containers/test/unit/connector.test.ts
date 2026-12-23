import {readShutdownRequest} from '../../src/shutdown/protocol.ts';
import {deepStrictEqual} from 'node:assert';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {mock} from 'node:test';
import type {ConnectPhase, Connected, Failed} from 'lib-authority';
import type {CliBridge} from '../../src/cli/cli-bridge.ts';
import type {ServerResult} from '../../src/connect/server-steps.ts';
import {
  devContainerPayloadOf,
  type DevContainerFolder,
} from '../../src/authority/payload.ts';
import {
  FIXTURE_STORAGE,
  AGENT_KIND,
  IPC_KIND,
  FOLDER,
  containerReadsFail,
  connected,
  inputOf,
  preparedAroundRegister,
  leaveRebuildIntent,
  PAYLOAD,
  READY,
  sceneOf,
  SECRET_TOKEN,
  STARTED_SERVER,
  type Scene,
} from './connector.fixture.ts';
import {noEngineProgramOf} from '../../src/connect/connector.ts';
import type {ContainerCanonical} from '../../src/connect/container-trust.ts';
import type {CliEvent} from '../../src/cli/cli-lines.ts';
import type {RelayKind} from '../../src/relays/relay-host.ts';
import {storePausedRetry} from '../../src/state/paused-retry.ts';
import {handoffFolderOf} from './handoff-kinds.fixture.ts';
import {settled} from './pending.ts';
import {REQUEST_MILLISECONDS} from '../../src/shutdown/window-lease.ts';
import {CREDENTIAL_WRAPPER_FOLDER} from '../../src/personalization/git-credentials.ts';

function tick(): Promise<unknown> {
  return new Promise(resolve => setImmediate(resolve));
}

function failedKind(result: Connected | Failed): string {
  return 'kind' in result ? result.kind : 'connected';
}

function messages(scene: Scene): string[] {
  return scene.sink.lines.map(line => line.message);
}

/** The messages the connect logged as warnings or errors. */
function problemLines(scene: Scene): string[] {
  return scene.sink.lines
    .filter(line => line.level === 'warn' || line.level === 'error')
    .map(line => line.message);
}

/** Holds the preparation of the next connect until the returned function releases it. */
function heldPreparation(scene: Scene): () => void {
  let release: (() => void) | undefined;
  scene.outcome = () =>
    new Promise(resolve => {
      release = () => {
        resolve(READY);
      };
    });
  return () => {
    release?.();
  };
}

/** The CLI's answer for a configuration whose merged form is `merged`. */
function configurationOf(
  merged: Record<string, unknown>,
): Scene['configuration'] {
  return {
    kind: 'configuration',
    configuration: {name: 'Proj'},
    workspaceFolder: '/workspaces/proj',
    workspaceMount: undefined,
    mergedConfiguration: merged,
  };
}

/** The CLI's answer for a configuration whose layers list these extensions. */
function withMerged(extensions: string[]): Scene['configuration'] {
  return {
    kind: 'configuration',
    configuration: {name: 'Proj'},
    workspaceFolder: '/workspaces/proj',
    workspaceMount: undefined,
    mergedConfiguration: {customizations: {vscode: [{extensions}]}},
  };
}

/** The read's answer: a named configuration with no image and no merged part. */
function namedConfiguration(): Scene['configuration'] {
  return {
    kind: 'configuration',
    configuration: {name: 'Proj'},
    workspaceFolder: '/workspaces/proj',
    workspaceMount: undefined,
    mergedConfiguration: undefined,
  };
}

/** The requirements check's failure: S034, not retryable, silent, with no hints and no diagnostics. */
function failedServer(): ServerResult {
  return {
    kind: 'failed',
    failure: {
      kind: 'serverFailed',
      reason: {id: 'S034'},
      retryable: false,
      silent: false,
      userAlreadyNotified: false,
      hints: [],
      diagnostics: [],
    },
  };
}

describe('the container connector: the connect (card containers-08)', () => {
  it('contracts §2 step 1: a malformed payload and an outer hop fail at once, with no engine call', async () => {
    const scene = sceneOf();
    const results = [
      await scene.connector.connect(inputOf('zz')),
      await scene.connector.connect({
        ...inputOf(PAYLOAD),
        target: {
          payload: PAYLOAD,
          outer: {
            family: 'ssh-remote',
            target: {kind: 'plain', text: 'devbox'},
            rawHostString: 'devbox',
          },
        },
      }),
    ];
    deepStrictEqual(
      [results.map(failedKind), scene.engineCalls, scene.engineFiles],
      [['malformedAuthority', 'remoteEngine'], [], []],
    );
  });

  const LEGACY = Buffer.from('/work/proj').toString('hex');

  it('F-0501 AC-7: a legacy host-path payload with one configuration connects as the folder target a Reopen carries, with that configuration', async () => {
    const scene = sceneOf();
    scene.candidates = [{file: '/work/proj/.devcontainer/devcontainer.json'}];
    const result = await scene.connector.connect(inputOf(LEGACY));
    deepStrictEqual(
      [
        'connectionToken' in result,
        scene.prepared.map(request => [request.folder, request.configFile]),
      ],
      [true, [['/work/proj', '/work/proj/.devcontainer/devcontainer.json']]],
    );
  });

  it('F-0416 AC-41: a folder asks for its container with no default for the account id update, so the CLI keeps its own', async () => {
    const scene = sceneOf();
    scene.candidates = [{file: '/work/proj/.devcontainer/devcontainer.json'}];
    await scene.connector.connect(inputOf(LEGACY));
    deepStrictEqual(
      scene.prepared.map(request => 'updateRemoteUserUidDefault' in request),
      [false],
    );
  });

  it('F-0501 AC-7: a legacy payload whose folder has several configurations takes the first and logs the choice', async () => {
    const scene = sceneOf();
    scene.candidates = [
      {file: '/work/proj/.devcontainer.json'},
      {file: '/work/proj/.devcontainer/devcontainer.json'},
    ];
    await scene.connector.connect(inputOf(LEGACY));
    deepStrictEqual(
      [
        scene.prepared.map(request => request.configFile),
        messages(scene).filter(line => line.includes('names no configuration')),
      ],
      [
        ['/work/proj/.devcontainer.json'],
        [
          "the stored folder's entry names no configuration; using /work/proj/.devcontainer.json",
        ],
      ],
    );
  });

  it('F-0501 AC-7: a legacy payload whose folder has no configuration is the setup failure, logged, with nothing prepared', async () => {
    const scene = sceneOf();
    const result = await scene.connector.connect(inputOf(LEGACY));
    deepStrictEqual(
      [
        failedKind(result),
        scene.prepared.length,
        messages(scene).filter(line => line.includes('no dev container')),
      ],
      [
        'containerSetupFailed',
        0,
        ['the folder /work/proj has no dev container configuration'],
      ],
    );
  });

  it('F-0501 AC-7: a legacy payload whose folder is gone is the setup failure before any discovery', async () => {
    const scene = sceneOf();
    scene.folderExists = false;
    scene.candidates = [{file: '/work/proj/.devcontainer.json'}];
    const result = await scene.connector.connect(inputOf(LEGACY));
    deepStrictEqual(
      [failedKind(result), scene.prepared.length],
      ['containerSetupFailed', 0],
    );
  });

  it('contracts §2 step 2: a second check that fails with S104 is engineCheckFailed, and nothing is prepared', async () => {
    const scene = sceneOf();
    scene.version = {status: 1, stderr: 'permission denied'};
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [result, scene.prepared],
      [
        {
          kind: 'engineCheckFailed',
          reason: {id: 'S104'},
          retryable: false,
          silent: false,
          userAlreadyNotified: false,
          hints: [],
          diagnostics: [],
        },
        [],
      ],
    );
  });

  it("F-0301 AC-11: an image that is a number ends the connect with S081 and the configuration's path, before any container step", async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {image: 42},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [result, scene.prepared],
      [
        {
          kind: 'configurationInvalid',
          reason: {
            id: 'S081',
            values: ['/work/proj/.devcontainer/devcontainer.json'],
          },
          retryable: false,
          silent: false,
          userAlreadyNotified: false,
          hints: [],
          diagnostics: [],
        },
        [],
      ],
    );
  });

  it('F-0301 AC-11: after an invalid configuration the next connect reads it again', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {image: 42},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    const first = await scene.connector.connect(inputOf(PAYLOAD));
    scene.configuration = {
      kind: 'configuration',
      configuration: {image: 'node:22'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    const second = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(first),
        failedKind(second),
        scene.configurationReads.filter(read => read.containerId === undefined)
          .length,
        scene.prepared.length,
      ],
      ['configurationInvalid', 'connected', 2, 1],
    );
  });

  it("F-0410 AC-13: an image that is a string that doesn't exist still reaches the container step", async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {image: 'nope:latest'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    await connected(scene);
    deepStrictEqual(scene.prepared.length, 1);
  });

  it('F-0410 AC-21, F-0301 7.E3: a read before the start that fails ends the connect with S420 and the CLI’s description, and nothing is prepared', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'configurationFailed', message: 'x'};
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        'reason' in result ? result.reason : undefined,
        'kind' in result ? result.kind : undefined,
        scene.prepared.length,
      ],
      [{id: 'S420', values: ['x']}, 'containerSetupFailed', 0],
    );
  });

  it('F-0410 AC-21: a read that fails with no message from the CLI fills S420 with what the log says', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'noResult', status: 1};
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual('reason' in result ? result.reason : undefined, {
      id: 'S420',
      values: ['noResult'],
    });
  });

  it('F-0410 AC-27: a read that failed because the configuration is gone gives S034, not S420', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'configurationFailed', message: 'x'};
    scene.configurationExists = false;
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual('reason' in result ? result.reason : undefined, {
      id: 'S034',
    });
  });

  it('F-0304 AC-37 (athena on #5647): a read the CLI refused for a bare `${containerEnv}` or `${localEnv}`, which Retry meets once the container exists, gives S034 and not S420; any other read failure keeps S420', async () => {
    function refused(name: string): string {
      return `Error: '\${${name}}' in devcontainer.json can not be resolved because no environment variable name is given.`;
    }
    const reasons = [];
    for (const message of [
      refused('containerEnv'),
      refused('localEnv'),
      "'${containerEnv:HOME}' in devcontainer.json can not be resolved",
    ]) {
      const scene = sceneOf();
      scene.configuration = {kind: 'configurationFailed', message};
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      reasons.push('reason' in result ? result.reason : undefined);
    }
    deepStrictEqual(reasons, [
      {id: 'S034'},
      {id: 'S034'},
      {
        id: 'S420',
        values: [
          "'${containerEnv:HOME}' in devcontainer.json can not be resolved",
        ],
      },
    ]);
  });

  it('F-0410 AC-21: a read before the start that was cancelled is no command failure', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'cancelled'};
    await connected(scene);
    deepStrictEqual(scene.prepared.length, 1);
  });

  describe('a read made before the engine answered (card #5699, F-0202 AC-59)', () => {
    type Reading = Awaited<ReturnType<CliBridge['readConfiguration']>>;

    /** A scene whose reads before the container starts answer `first`, then `later` in order, the last one again. */
    function sceneReading(
      first: Reading,
      ...later: Reading[]
    ): ReturnType<typeof sceneOf> {
      const scene = sceneOf();
      let current = first;
      scene.configuration = () => {
        const answer = current;
        current = later.shift() ?? current;
        return Promise.resolve(answer);
      };
      return scene;
    }

    function readsBefore(scene: ReturnType<typeof sceneOf>): number {
      return scene.configurationReads.filter(
        read => read.containerId === undefined,
      ).length;
    }

    const second = {
      kind: 'configuration',
      configuration: {image: 'node:22', runArgs: ['--second']},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    } as const;

    it('F-0202 AC-59: a first read that failed, a check that passed and a second read that succeeds go on with the second read’s configuration and no S420', async () => {
      const scene = sceneReading(
        {kind: 'configurationFailed', message: 'x'},
        second,
      );
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      deepStrictEqual(
        [
          'reason' in result ? result.reason : undefined,
          readsBefore(scene),
          scene.prepared.map(request => request.runArgs),
        ],
        [undefined, 2, [['--second']]],
      );
    });

    it('F-0202 AC-59: two reads that fail give S420 as before, with the second read’s description', async () => {
      const scene = sceneReading(
        {kind: 'configurationFailed', message: 'first'},
        {kind: 'configurationFailed', message: 'second'},
      );
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      deepStrictEqual(
        [
          'reason' in result ? result.reason : undefined,
          readsBefore(scene),
          scene.prepared.length,
        ],
        [{id: 'S420', values: ['second']}, 2, 0],
      );
    });

    it('F-0202 AC-59: a first read that was cancelled is not read again', async () => {
      const scene = sceneReading({kind: 'cancelled'}, second);
      await connected(scene);
      deepStrictEqual([readsBefore(scene), scene.prepared.length], [1, 1]);
    });
  });

  it('contracts §2 step 3: unusable, discovery failed, a build failure and a cancel are rows 4, 5, 5 and 11', async () => {
    const kinds: string[] = [];
    for (const outcome of [
      {kind: 'unusable', containerId: 'c1c1c1c1c1c1c1c1', status: 'exited'},
      {kind: 'discoveryFailed', detail: 'x'},
      {kind: 'buildFailed', message: 'x'},
      {kind: 'cancelled'},
    ] as const) {
      const scene = sceneOf();
      scene.outcome = outcome;
      kinds.push(failedKind(await scene.connector.connect(inputOf(PAYLOAD))));
    }
    deepStrictEqual(kinds, [
      'containerUnusable',
      'containerSetupFailed',
      'containerSetupFailed',
      'cancelled',
    ]);
  });

  it('F-0412 AC-12, AC-25: a build failure marked as the obsolete Debian one has the reason S343, and an unmarked one the generic reason', async () => {
    const reasons: unknown[] = [];
    for (const marked of [true, false]) {
      const scene = sceneOf();
      scene.outcome = {
        kind: 'buildFailed',
        message: 'x',
        ...(marked ? {obsoleteDebian: true as const} : {}),
      };
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      reasons.push([
        'kind' in result ? result.kind : result,
        'reason' in result ? result.reason : result,
      ]);
    }
    deepStrictEqual(reasons, [
      ['buildFailed', {id: 'S343'}],
      ['containerSetupFailed', {id: 'S034'}],
    ]);
  });

  it("F-0410 AC-11, AC-12: a setup failure carries the daemon's refusal as its reason (card containers-11)", async () => {
    const reasons: unknown[] = [];
    for (const refusal of [
      'invalidMount',
      'portAllocated',
      undefined,
    ] as const) {
      const scene = sceneOf();
      scene.outcome = {
        kind: 'setupFailed',
        message: 'x',
        description: 'y',
        containerId: undefined,
        ...(refusal === undefined ? {} : {refusal}),
      };
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      reasons.push('reason' in result ? result.reason : result);
    }
    deepStrictEqual(reasons, [{id: 'S018'}, {id: 'S019'}, {id: 'S034'}]);
  });

  it("F-0414 7.E6: a setup failure whose message quotes one of the configuration's Feature keys says how that key fails, and keeps the kind of the generic one", async () => {
    const cases: Array<[Record<string, unknown>, string, string]> = [
      [{'': {}}, "Legacy feature '' not supported. Please check", 'S163'],
      [{fish: {}}, "Legacy feature 'fish' not supported. Please check", 'S220'],
      [
        {'owner/repo': {}},
        "ERR: Feature 'owner/repo' could not be processed.  You may not",
        'S357',
      ],
    ];
    const seen: unknown[] = [];
    for (const [features, message] of cases.map(
      each => [each[0], each[1]] as const,
    )) {
      const scene = sceneOf();
      scene.configuration = {
        kind: 'configuration',
        configuration: {image: 'node:22', features},
        workspaceFolder: '/workspaces/proj',
        workspaceMount: undefined,
        mergedConfiguration: undefined,
      };
      scene.outcome = {
        kind: 'setupFailed',
        message,
        description: 'An error occurred setting up the container.',
        containerId: undefined,
      };
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      seen.push('reason' in result ? [result.kind, result.reason] : result);
    }
    deepStrictEqual(
      seen,
      cases.map(each => ['containerSetupFailed', {id: each[2]}]),
    );
  });

  it("F-0414 7.E6: a setup failure that quotes none of the configuration's Feature keys, or one that is a Feature of the always-installed setting, is named by the key's shape too", async () => {
    const generic = sceneOf();
    generic.configuration = {
      kind: 'configuration',
      configuration: {image: 'node:22', features: {'./fexit': {}}},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    generic.outcome = {
      kind: 'setupFailed',
      message: 'Command failed: docker buildx build x',
      description: 'An error occurred setting up the container.',
      containerId: undefined,
    };
    const fromSetting = sceneOf();
    fromSetting.defaultFeatures = {fish: {}};
    fromSetting.outcome = {
      kind: 'setupFailed',
      message: "Legacy feature 'fish' not supported. Please check",
      description: 'An error occurred setting up the container.',
      containerId: undefined,
    };
    const results = [
      await generic.connector.connect(inputOf(PAYLOAD)),
      await fromSetting.connector.connect(inputOf(PAYLOAD)),
    ];
    deepStrictEqual(
      results.map(result => ('reason' in result ? result.reason : result)),
      [{id: 'S034'}, {id: 'S220'}],
    );
  });

  it('F-0414 7.E10: a build that stops at a disallowed Feature ends the connect with S059 or S060 and the manifest entry’s address', async () => {
    const reasons: unknown[] = [];
    for (const stoppedContainer of [false, true]) {
      const scene = sceneOf();
      scene.outcome = {
        kind: 'disallowedFeature',
        message: 'Cannot use the x Feature',
        featureId: 'ghcr.io/o/f:1',
        stoppedContainer,
        learnMoreUrl: 'https://example.org/f',
      };
      const result = await scene.connector.connect(inputOf(PAYLOAD));
      reasons.push(
        'reason' in result
          ? [result.kind, result.reason, result.hints[0]?.resources]
          : result,
      );
    }
    deepStrictEqual(reasons, [
      [
        'disallowedFeature',
        {id: 'S059', values: ['ghcr.io/o/f:1']},
        ['https://example.org/f'],
      ],
      [
        'disallowedFeature',
        {id: 'S060', values: ['ghcr.io/o/f:1']},
        ['https://example.org/f'],
      ],
    ]);
  });

  it('contracts §2 step 3: the mounts and the runArgs the first read of the configuration holds go to the preparation as they are', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {
        name: 'Proj',
        mounts: ['type=volume,source=data,target=/data'],
        runArgs: ['--init'],
      },
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    await connected(scene);
    deepStrictEqual(
      [scene.prepared[0]?.mounts, scene.prepared[0]?.runArgs],
      [['type=volume,source=data,target=/data'], ['--init']],
    );
  });

  it('F-0419 AC-20: a reserved mount ends the connect with the setup failure and the detail that names the property and the target', async () => {
    const scene = sceneOf();
    scene.outcome = {
      kind: 'reservedMount',
      property: 'mounts',
      target: '/vscode/x',
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      'reason' in result ? [result.kind, result.reason] : result,
      [
        'containerSetupFailed',
        {id: 'vscodeMountReserved', values: ['mounts', '/vscode/x']},
      ],
    );
  });

  it('contracts §2 steps 4–6: everything succeeding gives the host port and the token, untrusted, with the probed environment and no tunnels, and the phases in order', async () => {
    const scene = sceneOf();
    const phases: ConnectPhase[] = [];
    scene.connector.onPhase(phase => phases.push(phase));
    const result = await connected(scene);
    deepStrictEqual(
      [result, phases.map(phase => phase.name)],
      [
        {
          address: {host: '127.0.0.1', port: 41000},
          connectionToken: SECRET_TOKEN,
          extensionHostEnv: {ALPHA: 'probe', BRAVO: 'probe'},
          environmentTunnels: [],
          trusted: false,
        },
        ['initializing', 'installing', 'startingServer'],
      ],
    );
  });

  it('contracts §3: the first attempt takes the intent and hands it to C7', async () => {
    const scene = sceneOf();
    await leaveRebuildIntent(scene, PAYLOAD);
    await connected(scene);
    deepStrictEqual(
      [
        scene.prepared[0]?.rebuild,
        scene.files.names(handoffFolderOf('rebuild-intent')),
        messages(scene).includes(
          'the window asked for a rebuild (no cache: true)',
        ),
      ],
      [{buildNoCache: true}, [], true],
    );
  });

  it('F-0202 AC-39: a second check that fails has taken the intent already, so a Retry after it reconnects without a rebuild', async () => {
    const scene = sceneOf();
    await leaveRebuildIntent(scene, PAYLOAD);
    scene.version = {status: 1, stderr: 'Cannot connect to the Docker daemon'};
    await scene.connector.connect(inputOf(PAYLOAD));
    scene.version = {status: 0, stderr: ''};
    await scene.connector.connect(inputOf(PAYLOAD, {attempt: 2}));
    deepStrictEqual(
      [
        scene.files.names(handoffFolderOf('rebuild-intent')),
        scene.prepared.map(request => request.rebuild),
      ],
      [[], [undefined]],
    );
  });

  it('F-0502: a reconnection never takes the intent', async () => {
    const scene = sceneOf();
    await leaveRebuildIntent(scene, PAYLOAD);
    await scene.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    deepStrictEqual(
      [
        scene.prepared[0]?.rebuild,
        scene.files.names(handoffFolderOf('rebuild-intent')).length,
      ],
      [undefined, 1],
    );
  });

  it('contracts §3: a later attempt never takes the intent', async () => {
    const scene = sceneOf();
    await leaveRebuildIntent(scene, PAYLOAD);
    await scene.connector.connect(inputOf(PAYLOAD, {attempt: 2}));
    deepStrictEqual(scene.prepared[0]?.rebuild, undefined);
  });

  it('contracts §3: an unreadable store is an ordinary open, with one warning', async () => {
    const scene = sceneOf();
    scene.intentError = new Error('store gone');
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.prepared[0]?.rebuild,
        messages(scene).filter(line =>
          line.startsWith('the rebuild intent could not be read'),
        ),
        'connectionToken' in result,
      ],
      [undefined, ['the rebuild intent could not be read: store gone'], true],
    );
  });

  it('contracts §3: a store that throws something that is not an error is read by its text', async () => {
    const scene = sceneOf();
    scene.intentError = 'quota' as unknown as Error;
    await connected(scene);
    deepStrictEqual(
      messages(scene).filter(line =>
        line.startsWith('the rebuild intent could not be read'),
      ),
      ['the rebuild intent could not be read: quota'],
    );
  });

  /** The memento of a scene, as the connector's store. */
  function mementoOf(scene: Scene) {
    return {
      get: () => scene.retryStore,
      update: (key: string, value: unknown) => {
        scene.retryStore = value;
        return Promise.resolve();
      },
    };
  }

  it('F-0409 AC-22, ruling 12: C7 is handed the paused retry, which is taken once and logged', async () => {
    const scene = sceneOf();
    await connected(scene);
    await storePausedRetry(mementoOf(scene), 'a'.repeat(64), 0);
    const retry = scene.prepared[0]?.pausedRetry;
    deepStrictEqual(
      [
        await retry?.('b'.repeat(64)),
        await retry?.('a'.repeat(64)),
        await retry?.('a'.repeat(64)),
        messages(scene).filter(line => line.includes('retry the paused')),
      ],
      [
        false,
        true,
        false,
        ['the window asked to retry the paused container aaaaaaaaaaaa'],
      ],
    );
  });

  it('F-0409 ruling 12: a store that cannot be read gives no retry, with one warning, whatever it throws', async () => {
    const scene = sceneOf();
    await connected(scene);
    const retry = scene.prepared[0]?.pausedRetry;
    scene.retryError = new Error('store gone');
    const broken = await retry?.('a'.repeat(64));
    scene.retryError = 'quota' as unknown as Error;
    const refused = await retry?.('a'.repeat(64));
    deepStrictEqual(
      [
        broken,
        refused,
        messages(scene).filter(line =>
          line.startsWith('the paused retry could not be read'),
        ),
      ],
      [
        false,
        false,
        [
          'the paused retry could not be read: store gone',
          'the paused retry could not be read: quota',
        ],
      ],
    );
  });

  it('F-0409 AC-7, ruling 12: a paused container fails as containerPaused, with the same reason, and the window knows it was paused', async () => {
    const scene = sceneOf();
    scene.outcome = {kind: 'unusable', containerId: 'p1', status: 'paused'};
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(result),
        'reason' in result ? result.reason : undefined,
        scene.connector.failedContainer(),
      ],
      ['containerPaused', {id: 'S034'}, {containerId: 'p1', paused: true}],
    );
  });

  it('F-0409 AC-34, ruling 14: an unusable container that is not paused, or a failure of up that kept a container, names it; one that found none names none', async () => {
    const named = [];
    for (const outcome of [
      {kind: 'unusable', containerId: 'r1', status: 'restarting'},
      {kind: 'buildFailed', message: 'x', foundContainerId: 'e1'},
      {kind: 'buildFailed', message: 'x'},
    ] as const) {
      const scene = sceneOf();
      scene.outcome = outcome;
      await scene.connector.connect(inputOf(PAYLOAD));
      named.push(scene.connector.failedContainer());
    }
    deepStrictEqual(named, [
      {containerId: 'r1', paused: false},
      {containerId: 'e1', paused: false},
      undefined,
    ]);
  });

  it('F-0409 AC-34: a failure after the container was ready names it, and a connect that succeeds clears it', async () => {
    const scene = sceneOf();
    scene.relayOutcome = {
      kind: 'relayFailed',
      retryable: false,
      silent: false,
      userAlreadyNotified: false,
      hints: [],
      diagnostics: [],
    };
    await scene.connector.connect(inputOf(PAYLOAD));
    const afterFailure = scene.connector.failedContainer();
    scene.relayOutcome = 'open';
    await connected(scene);
    deepStrictEqual(
      [afterFailure, scene.connector.failedContainer()],
      [{containerId: READY.containerId, paused: false}, undefined],
    );
  });

  it('F-0409 AC-34: a connect that fails before it finds a container clears what the one before found', async () => {
    const scene = sceneOf();
    scene.outcome = {kind: 'unusable', containerId: 'p1', status: 'paused'};
    await scene.connector.connect(inputOf(PAYLOAD));
    scene.outcome = {kind: 'cancelled'};
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.connector.failedContainer(), undefined);
  });

  it('F-0503 AC-15: a failure before the container is ready leaves no identity, though the read gave a name', async () => {
    const scene = sceneOf();
    scene.configuration = namedConfiguration();
    scene.outcome = {
      kind: 'lifecycleFailed',
      hook: 'build',
      part: undefined,
      message: 'the build failed',
      containerId: undefined,
    };
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.connector.attemptIdentity(), undefined);
  });

  it('F-0503 AC-15: a failure after the container is ready keeps the name the read gave', async () => {
    const scene = sceneOf();
    scene.configuration = namedConfiguration();
    scene.server = failedServer();
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.connector.attemptIdentity(), {
      name: 'Proj',
      context: undefined,
    });
  });

  it('F-0409: an ordinary open hands C7 no rebuild', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(scene.prepared[0]?.rebuild, undefined);
  });

  it('F-0503 AC-1: a reused server has no installing phase', async () => {
    const scene = sceneOf();
    scene.phasesOfServer = ['startingServer'];
    const phases: string[] = [];
    scene.connector.onPhase(phase => phases.push(phase.name));
    await connected(scene);
    deepStrictEqual(phases, ['initializing', 'startingServer']);
  });

  it('containers-55: the percents of the server download reach the listeners as serverDownloadPercent phases, before the blocking commands start the server', async () => {
    const scene = sceneOf();
    scene.phasesOfServer = ['installing'];
    scene.percentsOfServer = [0, 40, 100];
    const phases: ConnectPhase[] = [];
    scene.connector.onPhase(phase => phases.push(phase));
    await connected(scene);
    deepStrictEqual(phases, [
      {name: 'initializing'},
      {name: 'installing'},
      {name: 'serverDownloadPercent', percent: 0},
      {name: 'serverDownloadPercent', percent: 40},
      {name: 'serverDownloadPercent', percent: 100},
      {name: 'startingServer'},
    ]);
  });

  it('F-0502 BR-21: a target with a context gives every engine call DOCKER_CONTEXT, gives the CLI the same, and leaves it out of every argument', async () => {
    const scene = sceneOf();
    const folder: DevContainerFolder = {...FOLDER, context: 'ctx1'};
    await scene.connector.connect(inputOf(devContainerPayloadOf(folder)));
    deepStrictEqual(
      [
        scene.engineCalls.length > 0,
        scene.engineCalls.every(
          call => call.environment?.DOCKER_CONTEXT === 'ctx1',
        ),
        scene.cliEnvironments.map(environment => environment.DOCKER_CONTEXT),
        scene.engineCalls.some(call =>
          call.argv.some(word => word.includes('DOCKER_CONTEXT')),
        ),
      ],
      [true, true, ['ctx1'], false],
    );
  });

  it('F-0502 BR-21: a target with no context sets none, in the engine or in the CLI', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      [
        scene.engineCalls.every(
          call => call.environment?.DOCKER_CONTEXT === undefined,
        ),
        scene.cliEnvironments.map(
          environment => 'DOCKER_CONTEXT' in environment,
        ),
      ],
      [true, [false]],
    );
  });

  it('contracts §6 no shell: a docker path with spaces and quotes reaches the engine as one file', async () => {
    const scene = sceneOf({dockerPath: "/opt/my docker/dk 'q'"});
    await connected(scene);
    deepStrictEqual(scene.engineFiles, ["/opt/my docker/dk 'q'"]);
  });

  it('contracts §2 step 3: an empty or non-text docker path is the program docker', async () => {
    const files: string[][] = [];
    for (const dockerPath of ['', 42]) {
      const scene = sceneOf({dockerPath});
      await connected(scene);
      files.push(scene.engineFiles);
    }
    deepStrictEqual(files, [['docker'], ['docker']]);
  });

  it('F-0201 AC-37, BR-1: a relative docker path is the folder’s file: the engine, the CLI’s read and the container request all get it, with ./ or without', async () => {
    const seen = [];
    for (const dockerPath of ['tools/dk', './tools/dk']) {
      const scene = sceneOf({dockerPath});
      await connected(scene);
      seen.push([
        scene.engineFiles,
        [
          ...new Set(
            scene.configurationReads.map(read => read.target.dockerPath),
          ),
        ],
        scene.prepared.map(request => request.dockerPath),
      ]);
    }
    const resolved = '/work/proj/tools/dk';
    deepStrictEqual(seen, [
      [[resolved], [resolved], [resolved]],
      [[resolved], [resolved], [resolved]],
    ]);
  });

  it('F-0201 AC-37 (windows-resolved): on a Windows client a bare docker path is the file the PATH holds, and the engine, the CLI’s read, the container request and the shutdown helper all get it, where an absolute one is as written', async () => {
    const seen = [];
    for (const dockerPath of ['docker', 'C:\\X\\docker.exe']) {
      const scene = sceneOf({dockerPath}, {clientPlatform: 'win32'});
      await scene.connector.connect(
        inputOf(devContainerPayloadOf({...FOLDER, hostPath: 'C:\\work\\proj'})),
      );
      seen.push([
        scene.engineFiles,
        [
          ...new Set(
            scene.configurationReads.map(read => read.target.dockerPath),
          ),
        ],
        scene.prepared.map(request => request.dockerPath),
        scene.shutdownSent[0]?.type === 'register'
          ? scene.shutdownSent[0].engine.dockerPath
          : undefined,
      ]);
    }
    const [found, written] = ['C:\\D\\docker.exe', 'C:\\X\\docker.exe'];
    deepStrictEqual(seen, [
      [[found], [found], [found], found],
      [[written], [written], [written], written],
    ]);
  });

  it('F-0417 BR-5, BR-13: a connect registers its connection with the shutdown helper after the trust gate, with the folder, the configuration file and the engine as it was', async () => {
    const scene = sceneOf({dockerPath: '/opt/docker'});
    await scene.connector.connect(
      inputOf(
        devContainerPayloadOf({...FOLDER, host: 'unix:///run/docker.sock'}),
      ),
    );
    deepStrictEqual(scene.shutdownSent[0], {
      type: 'register',
      connectionId: 'connection-1',
      identity: {
        hostPath: '/work/proj',
        configFile: '/work/proj/.devcontainer/devcontainer.json',
      },
      engine: {
        dockerPath: '/opt/docker',
        environment: {DOCKER_HOST: 'unix:///run/docker.sock'},
      },
    });
  });

  it('F-0417 BR-4: the project the lifecycle identifies reaches the shutdown helper under the connection’s id', async () => {
    const scene = sceneOf();
    await scene.connector.connect(inputOf(devContainerPayloadOf(FOLDER)));
    scene.prepared[0]?.composeIdentified?.({
      project: 'proj',
      service: 'app',
      scope: ['app', 'db'],
    });
    const sent = scene.shutdownSent.at(-1);
    deepStrictEqual(
      [sent, readShutdownRequest(sent)],
      [
        {
          type: 'compose',
          connectionId: 'connection-1',
          compose: {project: 'proj', service: 'app', scope: ['app', 'db']},
        },
        {kind: 'request', request: sent},
      ],
    );
  });

  it('F-0417 BR-13: a Docker context in the authority reaches the helper as DOCKER_CONTEXT, and no host is no variable', async () => {
    const scene = sceneOf();
    await scene.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, context: 'colima'})),
    );
    const [register] = scene.shutdownSent;
    deepStrictEqual(
      register?.type === 'register' ? register.engine.environment : register,
      {DOCKER_CONTEXT: 'colima'},
    );
  });

  it('F-0417 BR-8, BR-2: the container is told once it is ready, with the action its recorded label gives, and with the file’s value when the container has no label', async () => {
    const labelled = sceneOf();
    labelled.metadata = '[{"id":"base"},{"shutdownAction":"none"}]';
    await connected(labelled);
    const unlabelled = sceneOf();
    unlabelled.configuration = {
      kind: 'configuration',
      configuration: {name: 'Proj', shutdownAction: 'none'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    await connected(unlabelled);
    deepStrictEqual(
      [labelled, unlabelled].map(scene => scene.shutdownSent[1]),
      [
        {
          type: 'container',
          connectionId: 'connection-1',
          containerId: 'c1c1c1c1c1c1c1c1',
          action: 'none',
        },
        {
          type: 'container',
          connectionId: 'connection-1',
          containerId: 'c1c1c1c1c1c1c1c1',
          action: 'none',
        },
      ],
    );
  });

  it('F-0417 BR-2: a label without shutdownAction gives the default whatever the file says, and a label that cannot be read leaves the file’s value', async () => {
    const answers: Array<[string, unknown]> = [
      ['[{"id":"base"}]', 'none'],
      ['fails', 'none'],
      ['', undefined],
    ];
    const actions = [];
    for (const [metadata, written] of answers) {
      const scene = sceneOf();
      scene.metadata = metadata;
      scene.configuration = {
        kind: 'configuration',
        configuration: {name: 'Proj', shutdownAction: written},
        workspaceFolder: '/workspaces/proj',
        workspaceMount: undefined,
        mergedConfiguration: undefined,
      };
      await connected(scene);
      const told = scene.shutdownSent[1];
      actions.push(told?.type === 'container' ? told.action : told);
    }
    deepStrictEqual(actions, ['stop', 'none', 'stop']);
  });

  it('F-0417 AC-60, BR-8, BR-9 (#3779): a connect that fails after its container started has told the helper that container first, then that it failed, and does not leave, since a failure is not an ending', async () => {
    const scene = sceneOf();
    scene.server = failedServer();
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.shutdownSent.map(request => request.type),
      ['register', 'container', 'failed'],
    );
  });

  it('F-0409 AC-13, F-0417 BR-9 (#3779): a connect that fails before it named a container, a paused one, tells the helper it failed and does not leave', async () => {
    const scene = sceneOf();
    scene.outcome = {kind: 'unusable', containerId: 'p1', status: 'paused'};
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.shutdownSent.slice(1), [
      {type: 'failed', connectionId: 'connection-1'},
    ]);
  });

  it('F-0417 BR-4, BR-8 (#3779): a Compose connect that fails after its project was told says it failed after the project, and does not leave', async () => {
    const scene = sceneOf();
    scene.outcome = () => {
      scene.prepared[0]?.composeIdentified?.({
        project: 'proj',
        service: 'app',
        scope: ['app', 'db'],
      });
      return Promise.resolve({kind: 'buildFailed', message: 'db failed'});
    };
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.shutdownSent.map(request => request.type),
      ['register', 'compose', 'failed'],
    );
  });

  it('F-0417 BR-9 (#3779): only a connect’s own failure says failed: the window’s leave, a hand-over and its release after it send their own requests', async () => {
    const scene = sceneOf();
    scene.outcome = {kind: 'discoveryFailed', detail: 'no engine'};
    await scene.connector.connect(inputOf(PAYLOAD));
    await scene.connector.leaveShutdown();
    await scene.connector.handOverShutdown(PAYLOAD);
    await scene.connector.releaseHandOverShutdown();
    deepStrictEqual(
      scene.shutdownSent.map(
        request => `${request.type} ${request.connectionId}`,
      ),
      [
        'register connection-1',
        'failed connection-1',
        'leave connection-1',
        'register connection-2',
        'leave connection-2',
      ],
    );
  });

  it('F-0417 BR-8, 6.8 (#3779): a retry or a reconnection is the same connection and registers nothing again, and after a failed connect the next one, a Retry, ends the failed connection before it registers its own', async () => {
    const scene = sceneOf();
    await scene.connector.connect(inputOf(PAYLOAD));
    await scene.connector.connect(inputOf(PAYLOAD, {attempt: 2}));
    const failing = sceneOf();
    failing.outcome = {kind: 'discoveryFailed', detail: 'no engine'};
    await failing.connector.connect(inputOf(PAYLOAD));
    failing.outcome = READY;
    await failing.connector.connect(inputOf(PAYLOAD, {attempt: 2}));
    deepStrictEqual(
      [scene, failing].map(each =>
        each.shutdownSent.map(
          request => `${request.type} ${request.connectionId}`,
        ),
      ),
      [
        [
          'register connection-1',
          'container connection-1',
          'container connection-1',
        ],
        [
          'register connection-1',
          'failed connection-1',
          'leave connection-1',
          'register connection-2',
          'container connection-2',
        ],
      ],
    );
  });

  it('F-0417 AC-51, BR-5: the authority the window was opened on is announced before the connect starts, once, and the connect then registers nothing more', async () => {
    const scene = sceneOf();
    scene.connector.announceShutdown(`dev-container+${PAYLOAD}`);
    const before = scene.shutdownSent.length;
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        before,
        scene.shutdownSent.map(request => request.type),
        scene.readsAtShutdown[0],
      ],
      [1, ['register', 'container'], 0],
    );
  });

  it('F-0417 BR-5: an authority of another kind, a malformed or a legacy one, none at all, or a folder that is not trusted yet announces nothing', () => {
    const trusted = sceneOf();
    for (const authority of [
      undefined,
      'ssh-remote+host',
      'dev-container+not hex',
      `dev-container+${Buffer.from('/work/proj').toString('hex')}`,
    ]) {
      trusted.connector.announceShutdown(authority);
    }
    const untrusted = sceneOf();
    untrusted.trusted = false;
    untrusted.connector.announceShutdown(`dev-container+${PAYLOAD}`);
    deepStrictEqual([trusted.shutdownSent, untrusted.shutdownSent], [[], []]);
  });

  it('F-0417 BR-5, AC-61 (#3440): a hand-over before the reload names the identity and the engine the reloaded window will register, as a hand-over', async () => {
    const handing = sceneOf();
    await handing.connector.handOverShutdown(PAYLOAD);
    const reloaded = sceneOf();
    reloaded.connector.announceShutdown(`dev-container+${PAYLOAD}`);
    const [handOver] = handing.shutdownSent;
    const [register] = reloaded.shutdownSent;
    deepStrictEqual(
      [handing.shutdownSent.length, handOver],
      [1, register === undefined ? undefined : {...register, handover: true}],
    );
  });

  it('F-0417 BR-5 (#3440): a second hand-over of the same container sends nothing, one of another container takes the first back first, and a release sends the leave of the one held once', async () => {
    const scene = sceneOf();
    const other = devContainerPayloadOf({...FOLDER, hostPath: '/w/other'});
    await scene.connector.handOverShutdown(PAYLOAD);
    await scene.connector.handOverShutdown(PAYLOAD);
    await scene.connector.handOverShutdown(other);
    await scene.connector.releaseHandOverShutdown();
    await scene.connector.releaseHandOverShutdown();
    deepStrictEqual(
      scene.shutdownSent.map(request => [request.type, request.connectionId]),
      [
        ['register', 'connection-1'],
        ['leave', 'connection-1'],
        ['register', 'connection-2'],
        ['leave', 'connection-2'],
      ],
    );
  });

  it('F-0417 BR-5 (#3440): a payload that is malformed or legacy, or a folder that is not trusted, hands nothing over', async () => {
    const trusted = sceneOf();
    for (const payload of [
      'not hex',
      Buffer.from('/work/proj').toString('hex'),
    ]) {
      await trusted.connector.handOverShutdown(payload);
    }
    const untrusted = sceneOf();
    untrusted.trusted = false;
    await untrusted.connector.handOverShutdown(PAYLOAD);
    deepStrictEqual([trusted.shutdownSent, untrusted.shutdownSent], [[], []]);
  });

  it('F-0417 BR-5 (#3440): a helper that does not answer the hand-over holds the reload back no longer than a request', async () => {
    const scene = sceneOf();
    scene.registerAnswer = () => new Promise<void>(() => undefined);
    let handed = false;
    const handing = scene.connector.handOverShutdown(PAYLOAD).then(() => {
      handed = true;
    });
    await settled();
    const before = handed;
    for (const timer of scene.timers.splice(0)) {
      timer();
    }
    await handing;
    deepStrictEqual(
      [before, handed, scene.timerDelays],
      [false, true, [REQUEST_MILLISECONDS]],
    );
  });

  it('F-0417 BR-5: a folder the user did not trust registers nothing, since the helper would run its Docker program', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = false;
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(scene.shutdownSent, []);
  });

  it('F-0417 BR-5: a folder not trusted at the start and trusted at the gate registers after the answer, and tells the container', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = true;
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.shutdownSent.map(request => request.type),
      ['register', 'container'],
    );
  });

  it('F-0417 BR-9: a malformed or legacy authority and an outer hop tell the helper nothing', async () => {
    const scene = sceneOf();
    await scene.connector.connect(inputOf('not hex'));
    await scene.connector.connect(
      inputOf(Buffer.from('/work/proj').toString('hex')),
    );
    deepStrictEqual(scene.shutdownSent, []);
  });

  it('F-0417 BR-9: leaving tells the helper once for the connection the window holds, and nothing when it holds none', async () => {
    const none = sceneOf();
    await none.connector.leaveShutdown();
    const scene = sceneOf();
    await connected(scene);
    await scene.connector.leaveShutdown();
    await scene.connector.leaveShutdown();
    deepStrictEqual(
      [none.shutdownSent, scene.shutdownSent.slice(2)],
      [[], [{type: 'leave', connectionId: 'connection-1'}]],
    );
  });

  it("F-0419 AC-12: a folder's value is ignored per BR-7, and an unset setting is true", async () => {
    const scene = sceneOf();
    scene.cacheVolumeInspect = {globalValue: undefined, workspaceValue: false};
    await connected(scene);
    deepStrictEqual(scene.prepared[0]?.cacheVolume, true);
  });

  it('F-0411 BR-7: the effective consistency reaches the container request, and unset is cached', async () => {
    const consistencies: string[] = [];
    for (const effective of [undefined, 'consistent', 'fast']) {
      const scene = sceneOf();
      scene.workspaceMountConsistency = effective;
      await connected(scene);
      consistencies.push(String(scene.prepared[0]?.workspaceMountConsistency));
    }
    deepStrictEqual(consistencies, ['cached', 'consistent', 'fast']);
  });

  it('F-0411 AC-37: the worktree setting reaches the container request and both reads of the configuration, for the boolean and for the string', async () => {
    const seen: Array<[boolean | undefined, boolean[]]> = [];
    for (const value of [undefined, false, true, 'true']) {
      const scene = sceneOf();
      scene.mountGitWorktreeCommonDir = value;
      await connected(scene);
      seen.push([
        scene.prepared[0]?.mountGitWorktreeCommonDir,
        scene.configurationReads.map(
          read => read.target.mountGitWorktreeCommonDir,
        ),
      ]);
    }
    deepStrictEqual(seen, [
      [false, [false, false]],
      [false, [false, false]],
      [true, [true, true]],
      [true, [true, true]],
    ]);
  });

  it('F-0414 3.2, 6.2, 6.3: the Feature settings reach the container request and both reads of the configuration', async () => {
    const features = {'ghcr.io/devcontainers/features/node:1': {}};
    const scene = sceneOf();
    scene.defaultFeatures = features;
    scene.lockfile = false;
    await connected(scene);
    deepStrictEqual(
      [
        scene.prepared[0]?.features,
        scene.configurationReads.map(read => read.target.features),
      ],
      [
        {defaultFeatures: features, lockfile: false},
        [
          {defaultFeatures: features, lockfile: false},
          {defaultFeatures: features, lockfile: false},
        ],
      ],
    );
  });

  it('F-0206 BR-5, BR-16: the GPU availability is read at each connect and goes to the lifecycle as written', async () => {
    const scene = sceneOf();
    scene.gpuAvailability = 'detect';
    await connected(scene);
    scene.gpuAvailability = 'none';
    await connected(scene);
    scene.gpuAvailability = 'sometimes';
    await connected(scene);
    deepStrictEqual(
      scene.prepared.map(request => request.gpuAvailability),
      ['detect', 'none', 'sometimes'],
    );
  });

  it('F-0411 BR-7, BR-11: the settings are read at each connect, so a change between two connects takes effect', async () => {
    const scene = sceneOf();
    scene.workspaceMountConsistency = 'cached';
    scene.mountGitWorktreeCommonDir = false;
    await connected(scene);
    scene.workspaceMountConsistency = 'delegated';
    scene.mountGitWorktreeCommonDir = true;
    await connected(scene);
    deepStrictEqual(
      scene.prepared.map(request => [
        request.workspaceMountConsistency,
        request.mountGitWorktreeCommonDir,
      ]),
      [
        ['cached', false],
        ['delegated', true],
      ],
    );
  });

  it('F-0504 BR-2: the name comes from the configuration, read for the container that was prepared', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      [
        scene.connector.heldIdentity(),
        scene.configurationReads.map(read => [
          read.containerId,
          read.target.workspaceFolder,
          read.target.configFile,
          read.target.dockerPath,
        ]),
      ],
      [
        {name: 'Proj', context: undefined},
        [
          [
            undefined,
            '/work/proj',
            '/work/proj/.devcontainer/devcontainer.json',
            'docker',
          ],
          [
            'c1c1c1c1c1c1c1c1',
            '/work/proj',
            '/work/proj/.devcontainer/devcontainer.json',
            'docker',
          ],
        ],
      ],
    );
  });

  it('F-1101 BR-24: the server start carries the port attributes of the merged configuration as machine settings', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: {portsAttributes: {'3000': {label: 'App'}}},
    };
    await connected(scene);
    deepStrictEqual(
      scene.serverRequests.map(request => request.machineSettings),
      [{'remote.portsAttributes': {'3000': {label: 'App'}}}],
    );
  });

  it("F-0505 5.0 step 5: a new container's start carries the effective list, and the log names it", async () => {
    const scene = sceneOf();
    scene.defaultExtensions = ['c.d'];
    scene.configuration = withMerged(['a.b']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        messages(scene).filter(line => line.includes('extensions to install')),
      ],
      [
        [['a.b', 'c.d']],
        ['extensions to install in the new container: a.b, c.d'],
      ],
    );
  });

  it('F-0505 AC-7: an @prerelease entry of the setting reaches the server as it is, and a -id of the setting removes the id the image and the configuration list', async () => {
    const scene = sceneOf();
    scene.defaultExtensions = ['y.y@prerelease', '-x.x'];
    scene.configuration = configurationOf({
      customizations: {
        vscode: [{extensions: ['x.x']}, {extensions: ['x.x', 'z.z']}],
      },
    });
    await connected(scene);
    deepStrictEqual(
      scene.serverRequests.map(request => request.defaultExtensions),
      [['z.z', 'y.y@prerelease']],
    );
  });

  it('F-0505 AC-10: the same id twice with different suffixes gives the last one to the server, with no warning', async () => {
    const baseline = sceneOf();
    baseline.configuration = withMerged(['a.b']);
    await connected(baseline);
    const scene = sceneOf();
    scene.configuration = withMerged(['x.y@1', 'x.y@2']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        problemLines(scene),
      ],
      [[['x.y@2']], problemLines(baseline)],
    );
  });

  it('F-0505 AC-18: a -id of the setting that no source lists gives nothing to the server for it, with no warning or error', async () => {
    const baseline = sceneOf();
    baseline.configuration = withMerged(['a.b']);
    await connected(baseline);
    const scene = sceneOf();
    scene.defaultExtensions = ['-q.r'];
    scene.configuration = withMerged(['a.b']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        problemLines(scene),
      ],
      [[['a.b']], problemLines(baseline)],
    );
  });

  it('F-0505 AC-29: a pin of a later source wins, and the log reads the list with the other id first', async () => {
    const scene = sceneOf();
    scene.configuration = configurationOf({
      customizations: {
        vscode: [
          {extensions: ['x.x@4.9.3', 'y.y']},
          {extensions: ['x.x@3.0.1']},
        ],
      },
    });
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        messages(scene).filter(line => line.includes('extensions to install')),
      ],
      [
        [['y.y', 'x.x@3.0.1']],
        ['extensions to install in the new container: y.y, x.x@3.0.1'],
      ],
    );
  });

  it('contracts §2 step 3: a container whose outcome carries the configuration up read takes its merged part from it, with no read of its own', async () => {
    const scene = sceneOf();
    scene.defaultExtensions = ['c.d'];
    scene.outcome = {
      ...READY,
      created: true,
      configuration: {name: 'FromUp'},
      mergedConfiguration: {customizations: {vscode: [{extensions: ['a.b']}]}},
    };
    await connected(scene);
    deepStrictEqual(
      [
        scene.configurationReads.filter(
          read => read.containerId === READY.containerId,
        ),
        scene.serverRequests.map(request => request.defaultExtensions),
      ],
      [[], [['a.b', 'c.d']]],
    );
  });

  describe('the blocking run of a container that was already running (F-0408 AC-14)', () => {
    const LISTED = {
      onCreateCommands: [],
      updateContentCommands: ['npm ci'],
    };
    /** A scene whose container was already running, with `merged` as its merged configuration. */
    function reusedScene(merged: Record<string, unknown>): Scene {
      const scene = sceneOf();
      scene.outcome = {
        ...READY,
        created: false,
        configuration: {name: 'Proj'},
        mergedConfiguration: merged,
      };
      return scene;
    }
    /** What the scene did about the blocking run: whether it ran, the markers' script runs, and the skip's log line. */
    function aboutBlocking(scene: Scene): [boolean, number, string[]] {
      return [
        scene.lifecycleRuns.some(entry => entry.startsWith('blocking')),
        scene.markerScripts.length,
        messages(scene).filter(line =>
          line.includes('blocking run is skipped'),
        ),
      ];
    }

    it('is skipped, with one log line, when the markers say the commands up to waitFor ran', async () => {
      const scene = reusedScene(LISTED);
      scene.markersRan = true;
      await connected(scene);
      deepStrictEqual(aboutBlocking(scene), [
        false,
        1,
        [
          'the commands up to updateContentCommand already ran in this container: the blocking run is skipped',
        ],
      ]);
    });

    it('is skipped without reading any marker when no command up to waitFor has an entry, and says up to which command', async () => {
      const scene = reusedScene({waitFor: 'onCreateCommand', ...LISTED});
      await connected(scene);
      deepStrictEqual(aboutBlocking(scene), [
        false,
        0,
        [
          'the commands up to onCreateCommand already ran in this container: the blocking run is skipped',
        ],
      ]);
    });

    it('happens when a marker does not say the commands ran', async () => {
      const scene = reusedScene(LISTED);
      await connected(scene);
      deepStrictEqual(aboutBlocking(scene), [true, 1, []]);
    });

    it('happens, with no marker read, for a container that was newly started', async () => {
      const scene = sceneOf();
      scene.outcome = {
        ...READY,
        created: true,
        mergedConfiguration: LISTED,
      };
      scene.markersRan = true;
      await connected(scene);
      deepStrictEqual(aboutBlocking(scene), [true, 0, []]);
    });

    it('happens, with no marker read, for a waitFor that the markers are not read for, and for a configuration up did not give', async () => {
      const outcomes: unknown[] = [];
      for (const merged of [
        {waitFor: 'postStartCommand', ...LISTED},
        undefined,
      ]) {
        const scene = reusedScene(LISTED);
        scene.outcome = {
          ...READY,
          created: false,
          ...(merged === undefined ? {} : {mergedConfiguration: merged}),
        };
        scene.markersRan = true;
        await connected(scene);
        outcomes.push(aboutBlocking(scene));
      }
      deepStrictEqual(outcomes, [
        [true, 0, []],
        [true, 0, []],
      ]);
    });

    it('happens when the engine does not give the creation time', async () => {
      const outcomes: unknown[] = [];
      for (const answer of [
        'fails',
        'not json',
        '"2026-11-12T00:00:00Z"\nnot json',
      ]) {
        const scene = reusedScene(LISTED);
        scene.markersRan = true;
        scene.markerInspect = answer;
        await connected(scene);
        outcomes.push(aboutBlocking(scene));
      }
      deepStrictEqual(outcomes, [
        [true, 0, []],
        [true, 0, []],
        [true, 0, []],
      ]);
    });
  });

  it('F-0505 AC-14: a reused container installs nothing, and says nothing of it', async () => {
    const scene = sceneOf();
    scene.outcome = {...READY, created: false};
    scene.defaultExtensions = ['c.d'];
    scene.configuration = withMerged(['a.b']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        messages(scene).some(line => line.includes('extensions to install')),
      ],
      [[[]], false],
    );
  });

  it('F-0505 BR-10: an empty list says so', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      [
        scene.serverRequests.map(request => request.defaultExtensions),
        messages(scene).includes('no extensions to install'),
      ],
      [[[]], true],
    );
  });

  it("F-0504 BR-2 with F-0505: a failed identity read keeps the setting's ids", async () => {
    const scene = sceneOf();
    scene.defaultExtensions = ['c.d'];
    containerReadsFail(scene, {
      kind: 'malformedResult',
      field: 'configuration',
    });
    await connected(scene);
    deepStrictEqual(
      scene.serverRequests.map(request => request.defaultExtensions),
      [['c.d']],
    );
  });

  it('F-0505 6.4 step 8: the settings are read at each connect', async () => {
    const scene = sceneOf();
    scene.defaultExtensions = ['one.a'];
    await connected(scene);
    scene.defaultExtensions = ['two.b'];
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.serverRequests.map(request => request.defaultExtensions),
      [['one.a'], ['two.b']],
    );
  });

  it('contracts §2: a configuration file whose URI has no file system path is read by its path', async () => {
    const scene = sceneOf();
    const folder: DevContainerFolder = {
      ...FOLDER,
      configFile: {
        $mid: 1,
        path: '/work/proj/.devcontainer/devcontainer.json',
        scheme: 'vscode-fileHost',
      },
    };
    await scene.connector.connect(inputOf(devContainerPayloadOf(folder)));
    deepStrictEqual(
      scene.prepared.map(request => request.configFile),
      ['/work/proj/.devcontainer/devcontainer.json'],
    );
  });

  it('F-0504 BR-2: a name that is not a text is no name', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {name: 42},
      workspaceFolder: '/w',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    await connected(scene);
    deepStrictEqual(scene.connector.heldIdentity(), {
      name: undefined,
      context: undefined,
    });
  });

  it('F-0504 AC-31: the context is part of the identity', async () => {
    const scene = sceneOf();
    await scene.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, context: 'ctx1'})),
    );
    deepStrictEqual(scene.connector.heldIdentity(), {
      name: 'Proj',
      context: 'ctx1',
    });
  });

  it('F-0504 BR-2: a configuration that cannot be read does not fail the connect: one warning, no name', async () => {
    const scene = sceneOf();
    containerReadsFail(scene, {kind: 'configurationFailed', message: 'x'});
    const result = await connected(scene);
    deepStrictEqual(
      [
        result.address.port,
        scene.connector.heldIdentity()?.name,
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
      ],
      [
        41000,
        undefined,
        ["the configuration's name could not be read: configurationFailed: x"],
      ],
    );
  });

  it('#1367: a configuration read that fails with no message from the CLI says so in the warning', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'configurationFailed', message: ''};
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      scene.sink.lines
        .filter(line => line.level === 'warn')
        .map(line => line.message)
        .slice(0, 1),
      [
        'the configuration of /work/proj could not be read: configurationFailed, with no reason from the CLI',
      ],
    );
  });

  it('F-0408 BR-6: the log tells the connect in order, with the duration at the end', async () => {
    const scene = sceneOf();
    scene.steps = ['findingContainer', 'startingContainer', 'containerReady'];
    await connected(scene);
    deepStrictEqual(messages(scene), [
      'Resolving Remote',
      'docker: version → 0 (0 ms)',
      'findingContainer',
      'Starting container',
      'containerReady',
      'container c1c1c1c1c1c1 was newly started',
      'no extensions to install',
      'safe directory: Git accepts /workspaces/proj',
      'the environment probe (loginInteractiveShell) took 25 ms and gave 2 variables',
      'Resolving Remote: 75 ms',
    ]);
  });

  /** The phase lines of the log: the starts and ends of Resolving Remote and of the reconnection attempts. */
  function phaseLines(scene: ReturnType<typeof sceneOf>): string[] {
    return messages(scene).filter(line =>
      /^(Resolving Remote|Reconnection attempt \d+)(: \d+ ms)?$/.test(line),
    );
  }

  it('F-0502 S286: every reconnection of a connector is a Reconnection attempt phase, counted from 1 and not reset by a success', async () => {
    const scene = sceneOf();
    await connected(scene);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await scene.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    }
    deepStrictEqual(phaseLines(scene), [
      'Resolving Remote',
      'Resolving Remote: 75 ms',
      'Reconnection attempt 1',
      'Reconnection attempt 1: 25 ms',
      'Reconnection attempt 2',
      'Reconnection attempt 2: 25 ms',
      'Reconnection attempt 3',
      'Reconnection attempt 3: 25 ms',
    ]);
  });

  it('F-0502 S286: a connect after the reconnections is Resolving Remote again, and a new connector counts from 1', async () => {
    const scene = sceneOf();
    await connected(scene);
    await scene.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    await scene.connector.connect(inputOf(PAYLOAD));
    const fresh = sceneOf();
    await connected(fresh);
    await fresh.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    deepStrictEqual(
      [phaseLines(scene).slice(2), phaseLines(fresh).slice(2)],
      [
        [
          'Reconnection attempt 1',
          'Reconnection attempt 1: 25 ms',
          'Resolving Remote',
          'Resolving Remote: 75 ms',
        ],
        ['Reconnection attempt 1', 'Reconnection attempt 1: 25 ms'],
      ],
    );
  });

  it('F-0410 5.0: every connect begins the log of a new attempt, as its phase begins', async () => {
    const scene = sceneOf();
    await connected(scene);
    await scene.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    deepStrictEqual(scene.attemptsBegun, 2);
  });

  it('F-0502 BR-20: a folder that no longer exists fails the connect at once with the setup failure, naming the folder, before any read, trust question or engine check', async () => {
    const scene = sceneOf();
    scene.folderExists = false;
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        'connectionToken' in result,
        messages(scene).filter(line => line.includes("doesn't exist")),
        scene.configurationReads.length,
        scene.trustCalls,
        scene.engineCalls.length,
      ],
      [false, ["the folder /work/proj doesn't exist"], 0, [], 0],
    );
  });

  it('F-0502 BR-11: a container that was found is told as already running', async () => {
    const scene = sceneOf();
    scene.outcome = {...READY, created: false};
    await connected(scene);
    deepStrictEqual(
      messages(scene).some(message => message.endsWith('was already running')),
      true,
    );
  });

  /** A `log` event of the CLI with the level, type and text given. */
  function cliLog(
    level: number,
    type: 'raw' | 'start' | 'stop' | 'text',
    text: string,
  ): CliEvent {
    return {
      kind: 'log',
      level,
      text,
      channel: undefined,
      type,
      timestamp: undefined,
      startTimestamp: undefined,
    };
  }

  /** What the connect writes to the log for `events`, as [level, message] of the lines they gave. */
  async function loggedFor(
    events: CliEvent[],
    only: string[],
  ): Promise<string[][]> {
    const scene = sceneOf();
    scene.cliEvents = events;
    await connected(scene);
    const lines = scene.sink.lines
      .filter(line => only.includes(line.message))
      .map(line => [line.level, line.message]);
    // The connect prepares the container and reads its configuration, and each hands the events to the log.
    return lines.slice(0, lines.length / 2);
  }

  it('contracts §2 step 3: a text of level 5 is logged as an error', async () => {
    deepStrictEqual(
      await loggedFor([cliLog(5, 'text', 'it broke')], ['it broke']),
      [['error', 'it broke']],
    );
  });

  it('contracts §2 step 3: a text of level 4 is logged as a warning', async () => {
    deepStrictEqual(
      await loggedFor([cliLog(4, 'text', 'be careful')], ['be careful']),
      [['warn', 'be careful']],
    );
  });

  it('contracts §2 step 3: a text of level 3 is logged as info', async () => {
    deepStrictEqual(
      await loggedFor([cliLog(3, 'text', 'it ran')], ['it ran']),
      [['info', 'it ran']],
    );
  });

  it('contracts §2 step 3: a text of level 2, and a start of level 3, are logged as debug', async () => {
    deepStrictEqual(
      await loggedFor(
        [cliLog(2, 'text', 'detail'), cliLog(3, 'start', 'Running: x')],
        ['detail', 'Running: x'],
      ),
      [
        ['debug', 'detail'],
        ['debug', 'Running: x'],
      ],
    );
  });

  it('F-0412 AC-11: Docker’s own output is logged as info, one line for each line of its text, without control sequences or empty lines', async () => {
    deepStrictEqual(
      await loggedFor(
        [
          cliLog(
            2,
            'raw',
            '#5 [2/3] RUN false\r\n\n  \r\n\u001b[31mfailed to solve\u001b[0m: exit code 1\n\n',
          ),
        ],
        ['#5 [2/3] RUN false', 'failed to solve: exit code 1', '', '  '],
      ),
      [
        ['info', '#5 [2/3] RUN false'],
        ['info', 'failed to solve: exit code 1'],
      ],
    );
  });

  it('F-0405 AC-10: a failed lifecycle command’s line is logged as an error without its colour codes and line end', async () => {
    deepStrictEqual(
      await loggedFor(
        [
          cliLog(
            5,
            'text',
            '\u001b[1m\u001b[31mpostCreateCommand from devcontainer.json failed with exit code 7. Skipping any further user-provided commands.\u001b[39m\u001b[22m\r',
          ),
        ],
        [
          'postCreateCommand from devcontainer.json failed with exit code 7. Skipping any further user-provided commands.',
        ],
      ),
      [
        [
          'error',
          'postCreateCommand from devcontainer.json failed with exit code 7. Skipping any further user-provided commands.',
        ],
      ],
    );
  });

  it('F-0408 BR-6: a progress event is logged as a debug line', async () => {
    const scene = sceneOf();
    scene.cliEvents = [
      {
        kind: 'progress',
        name: 'Running',
        status: 'succeeded',
        detail: undefined,
      },
    ];
    await connected(scene);
    deepStrictEqual(
      scene.sink.lines
        .filter(line => line.message === 'Running: succeeded')
        .map(line => line.level),
      ['debug', 'debug'],
    );
  });

  it('contracts §2: the server’s steps get the channel, the user and the volume, and a failure of theirs is the connect’s', async () => {
    const scene = sceneOf();
    scene.outcome = {...READY, volumeMounted: true};
    scene.server = {
      kind: 'failed',
      failure: {
        kind: 'serverFailed',
        retryable: false,
        silent: false,
        userAlreadyNotified: false,
        hints: [],
        diagnostics: [],
      },
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(result),
        scene.serverRequests.map(request => [
          request.remoteUser,
          request.volumeMounted,
        ]),
        scene.relayRequests,
      ],
      [['serverFailed'][0], [['node', true]], []],
    );
  });

  it('contracts §5.2: the connector passes a root channel of the same container', async () => {
    const scene = sceneOf();
    await scene.connector.connect(inputOf(PAYLOAD));
    const [request] = scene.serverRequests;
    const before = scene.engineCalls.length;
    await request?.rootChannel.runScript(
      {
        script: 'true',
        interpreter: 'posixShell',
        environment: {},
        input: {kind: 'text', text: ''},
        cancellation: new AbortController().signal,
      },
      () => undefined,
    );
    const argv = scene.engineCalls[before]?.argv ?? [];
    deepStrictEqual(
      [argv.slice(0, 4), argv.includes(READY.containerId)],
      [['exec', '-i', '--user', 'root'], true],
    );
  });

  it('F-0502 BR-3: the relay is opened for the server’s port, with its paths, and a failure of it is the connect’s', async () => {
    const scene = sceneOf();
    scene.relayOutcome = {
      kind: 'relayFailed',
      retryable: false,
      silent: false,
      userAlreadyNotified: false,
      hints: [],
      diagnostics: [],
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        failedKind(result),
        scene.relayRequests.map(request => [
          request.containerId,
          request.remoteUser,
          request.nodePath,
          request.relayPath,
          request.containerPort,
        ]),
      ],
      [
        'relayFailed',
        [
          [
            'c1c1c1c1c1c1c1c1',
            'node',
            STARTED_SERVER.kind === 'started' ? STARTED_SERVER.nodePath : '',
            STARTED_SERVER.kind === 'started' ? STARTED_SERVER.relayPath : '',
            41000,
          ],
        ],
      ],
    );
  });

  it('R-26: the token appears in no log line, no engine argument and no diagnostic', async () => {
    const scene = sceneOf();
    const result = await connected(scene);
    deepStrictEqual(
      [
        messages(scene).some(message => message.includes(SECRET_TOKEN)),
        scene.engineCalls.some(call =>
          call.argv.some(word => word.includes(SECRET_TOKEN)),
        ),
        JSON.stringify(scene.prepared).includes(SECRET_TOKEN),
        result.connectionToken,
      ],
      [false, false, false, SECRET_TOKEN],
    );
  });

  it('contracts §2: the details link reveals the log', () => {
    const scene = sceneOf();
    scene.connector.revealDetails();
    deepStrictEqual(scene.revealed, 1);
  });

  it('contracts §2: a new connect gives back the held connection', async () => {
    const scene = sceneOf();
    await connected(scene);
    await connected(scene);
    deepStrictEqual(
      scene.relays.map(relay => relay.closed),
      [1, 0],
    );
  });

  it('contracts §2: a reconnection with nothing held runs the whole connect', async () => {
    const scene = sceneOf();
    const result = await scene.connector.connect(
      inputOf(PAYLOAD, {isReconnection: true}),
    );
    deepStrictEqual(
      [failedKind(result), scene.prepared.length],
      ['connected', 1],
    );
  });

  it('contracts §2: a phase listener that throws does not keep the others from hearing', async () => {
    const scene = sceneOf();
    const heard: string[] = [];
    scene.connector.onPhase(() => {
      throw new Error('a listener’s fault');
    });
    scene.connector.onPhase(phase => heard.push(phase.name));
    await connected(scene);
    deepStrictEqual(heard, ['initializing', 'installing', 'startingServer']);
  });

  it('contracts §2: a phase listener that has stopped hears no more', async () => {
    const scene = sceneOf();
    const heard: string[] = [];
    const stop = scene.connector.onPhase(phase => heard.push(phase.name));
    stop();
    await connected(scene);
    deepStrictEqual(heard, []);
  });
});

describe('the container connector: the folder trust (card containers-17)', () => {
  it('F-0106 6.3: the connect asks for trust after the configuration read and before any engine call', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    await connected(scene);
    deepStrictEqual(scene.atTrust, {reads: 1, engineCalls: 0});
  });

  it('F-0201 AC-55: with the folder untrusted and dockerPath a relative file, the read before the answer is given a program that does not exist and the CLI the name to answer for, and what comes after it the folder’s own', async () => {
    const scene = sceneOf({dockerPath: 'tools/dk'});
    scene.trusted = false;
    await connected(scene);
    deepStrictEqual(
      [
        scene.configurationReads.map(read => read.target.dockerPath),
        scene.cliEnvironments
          .map(environment => environment.REMOTE_OSS_NO_ENGINE)
          .filter(name => name !== undefined),
        scene.prepared.map(request => request.dockerPath),
      ],
      [
        [noEngineProgramOf(FIXTURE_STORAGE), '/work/proj/tools/dk'],
        [noEngineProgramOf(FIXTURE_STORAGE)],
        ['/work/proj/tools/dk'],
      ],
    );
  });

  it('F-0201 AC-55: with the preload absent, the program of the read fails with ENOENT on a path in the extension’s own storage, no program runs, and the path is still absent', async () => {
    const storage = mkdtempSync(path.join(tmpdir(), 'no-engine-'));
    try {
      const program = noEngineProgramOf(storage);
      const failure = await new Promise<string>(resolve => {
        spawn(program).on('error', caught => {
          resolve((caught as NodeJS.ErrnoException).code ?? '');
        });
      });
      deepStrictEqual(
        [
          program.startsWith(storage),
          failure,
          existsSync(program),
          existsSync(path.dirname(program)),
        ],
        [true, 'ENOENT', false, false],
      );
    } finally {
      rmSync(storage, {recursive: true, force: true});
    }
  });

  it('F-0201 AC-55: nothing a connect with the folder untrusted does creates the program of the read, or the folder it would be in', async () => {
    const scene = sceneOf({dockerPath: 'tools/dk'});
    scene.trusted = false;
    await connected(scene);
    const program = noEngineProgramOf(FIXTURE_STORAGE);
    deepStrictEqual(
      [existsSync(program), existsSync(path.dirname(program))],
      [false, false],
    );
  });

  it('F-0201 AC-55: with the folder untrusted and an absolute dockerPath, the read uses that program', async () => {
    const scene = sceneOf({dockerPath: '/opt/docker'});
    scene.trusted = false;
    await connected(scene);
    deepStrictEqual(
      scene.configurationReads.map(read => read.target.dockerPath),
      ['/opt/docker', '/opt/docker'],
    );
  });

  it('F-0106 6.2: a trusted folder connects with no request and no modal', async () => {
    const scene = sceneOf();
    const result = await connected(scene);
    deepStrictEqual(
      [scene.trustCalls, 'connectionToken' in result],
      [['isTrusted'], true],
    );
  });

  it('F-0106 BR-2: trust granted in the resolve goes on to prepare the container', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    await connected(scene);
    deepStrictEqual([scene.trustCalls.length, scene.prepared.length], [2, 1]);
  });

  it('F-0106 6.4a, AC-42: a decline shows S360 with S377, reopens the folder locally, and ends silent with nothing prepared', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = false;
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        scene.trustCalls.slice(2),
        failedKind(result),
        'silent' in result && result.silent,
        'retryable' in result && result.retryable,
        scene.prepared,
        scene.engineCalls,
        scene.timers.length,
      ],
      [
        [
          'showDeclined The local folder is currently not trusted. | Trust is required to build a dev container from it. The folder will now reopen locally.',
          'reopenLocally /work/proj',
        ],
        'trustDeclined',
        true,
        false,
        [],
        [],
        0,
      ],
    );
  });

  it('F-0301 AC-68: with the decline’s modal left open, the folder reopens locally when its 5 s are up, not before', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = false;
    scene.declinedHeld = true;
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    await new Promise(resolve => setImmediate(resolve));
    const waiting = [
      scene.trustCalls.slice(2).map(call => call.split(' ')[0]),
      scene.timerDelays.at(-1),
      scene.timers.length,
    ];
    scene.timers[0]?.();
    const result = await connecting;
    deepStrictEqual(
      [
        waiting,
        failedKind(result),
        'silent' in result && result.silent,
        scene.trustCalls.at(-1),
      ],
      [
        [['showDeclined'], 5000, 1],
        'trustDeclined',
        true,
        'reopenLocally /work/proj',
      ],
    );
  });

  it('F-0301 AC-68: a modal that fails still reopens the folder locally, with no timer left', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = false;
    scene.declinedFails = true;
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [failedKind(result), scene.trustCalls.at(-1), scene.timers.length],
      ['trustDeclined', 'reopenLocally /work/proj', 0],
    );
  });

  it('brief ruling 9: an unavailable trust request reopens locally without the modal, after the setup notice', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    scene.trustAnswer = new Error('proposal');
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        scene.setupAgains,
        scene.trustCalls.slice(2),
        failedKind(result),
        scene.prepared,
      ],
      [1, ['reopenLocally /work/proj'], 'trustDeclined', []],
    );
  });

  it('F-0106 6.3: a connect cancelled while the trust dialog is open neither shows the modal nor reopens the folder', async () => {
    const scene = sceneOf();
    scene.trusted = false;
    let answer: ((trusted: boolean) => void) | undefined;
    scene.trustAnswer = () =>
      new Promise(resolve => {
        answer = resolve;
      });
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    await tick();
    scene.connector.cancel();
    answer?.(false);
    const result = await connecting;
    deepStrictEqual(
      [scene.trustCalls.slice(2), failedKind(result)],
      [[], 'trustDeclined'],
    );
  });
});

describe('the container connector: cancelling (card containers-08)', () => {
  it('contracts §2 cancel: a cancel during the preparation ends the connect as cancelled, stops the background and opens no relay', async () => {
    const scene = sceneOf();
    const release = heldPreparation(scene);
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    await tick();
    scene.connector.cancel();
    release();
    const result = await connecting;
    deepStrictEqual(
      [
        failedKind(result),
        scene.stopped,
        scene.serverRequests.length,
        scene.configurationReads.length,
        scene.relayRequests.length,
      ],
      ['cancelled', 1, 0, 1, 0],
    );
  });

  /** What a held step lets go of once the connect is cancelled. */
  interface Gate {
    release?: () => void;
  }

  /** Starts a connect, lets it run for `ticks` turns, cancels it, lets the held step go and gives the connect's end. */
  async function cancelledConnect(
    scene: Scene,
    gate: Gate,
    ticks: number,
  ): Promise<Connected | Failed> {
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    for (let turn = 0; turn < ticks; turn += 1) {
      await tick();
    }
    scene.connector.cancel();
    gate.release?.();
    return connecting;
  }

  it('contracts §2 cancel: a cancel while the server starts ends the connect as cancelled and opens no relay', async () => {
    const scene = sceneOf();
    const gate: Gate = {};
    scene.server = () =>
      new Promise(resolve => {
        gate.release = () => {
          resolve(STARTED_SERVER);
        };
      });
    const result = await cancelledConnect(scene, gate, 13);
    deepStrictEqual(
      [failedKind(result), scene.relayRequests.length],
      ['cancelled', 0],
    );
  });

  it('contracts §2 cancel: a cancel while the environment probe runs ends the connect as cancelled and opens no relay', async () => {
    const scene = sceneOf();
    const gate: Gate = {};
    scene.probe = process =>
      new Promise(resolve => {
        gate.release = () => {
          process.exit(0);
          resolve();
        };
      });
    const result = await cancelledConnect(scene, gate, 11);
    deepStrictEqual(
      [
        failedKind(result),
        scene.probeScripts.length,
        scene.relayRequests.length,
      ],
      ['cancelled', 1, 0],
    );
  });

  it('contracts §2 cancel: a cancel while the relay opens gives back the relay that opened, and the connect is cancelled', async () => {
    const scene = sceneOf();
    const gate: Gate = {};
    scene.relayGate = () =>
      new Promise(resolve => {
        gate.release = resolve;
      });
    const result = await cancelledConnect(scene, gate, 13);
    deepStrictEqual(
      [failedKind(result), scene.relays.map(relay => relay.closed)],
      ['cancelled', [1]],
    );
  });

  it('contracts §2 cancel: a cancel gives back the connection the window holds', async () => {
    const scene = sceneOf();
    await connected(scene);
    scene.connector.cancel();
    deepStrictEqual(
      [scene.relays.map(relay => relay.closed), scene.connector.heldIdentity()],
      [[1], undefined],
    );
  });

  it('F-0903 AC-8, card containers-33: listeners hear when the connection is made and when it is given back, and not after they stop listening', async () => {
    const scene = sceneOf();
    const heard: string[] = [];
    const stop = scene.connector.onHeldChanged(() => {
      heard.push(
        scene.connector.heldConnection() === undefined ? 'none' : 'held',
      );
    });
    await connected(scene);
    scene.connector.cancel();
    stop();
    await connected(scene);
    deepStrictEqual(heard, ['held', 'none']);
  });

  it('F-0303 §9, card containers-141: the held connection names the configuration file it was made for, and says whether the connect created the container', async () => {
    const created = sceneOf();
    await connected(created);
    const found = sceneOf();
    found.outcome = {...READY, created: false};
    await connected(found);
    deepStrictEqual(
      [created, found].map(scene => {
        const held = scene.connector.heldConnection();
        return [held?.configFile, held?.created, held?.podWindow];
      }),
      [
        ['/work/proj/.devcontainer/devcontainer.json', true, undefined],
        ['/work/proj/.devcontainer/devcontainer.json', false, undefined],
      ],
    );
  });

  it('F-1302 AC-4, card #4979: a plain connect holds the program the settings name, resolved as the tools had it, and the engine on this machine', async () => {
    const scene = sceneOf({dockerPath: '/opt/docker'});
    await connected(scene);
    const held = scene.connector.heldConnection();
    deepStrictEqual(
      [held?.dockerPath, held?.engineHost],
      ['/opt/docker', 'local'],
    );
  });

  it('F-0901 6.21 step 4: the held connection of a compose service built from a Dockerfile names that Dockerfile', async () => {
    const scene = sceneOf();
    scene.outcome = {...READY, serviceDockerfile: '/work/proj/Dockerfile'};
    await connected(scene);
    deepStrictEqual(
      scene.connector.heldConnection()?.serviceDockerfile,
      '/work/proj/Dockerfile',
    );
  });

  it('F-0901 6.21 step 4, card containers-30: the held connection names the container, its folders and the engine the connect used, and it is nothing before the connect and after a cancel', async () => {
    const scene = sceneOf();
    const before = scene.connector.heldConnection();
    await connected(scene);
    const held = scene.connector.heldConnection();
    await held?.engine.run(
      ['ps'],
      {kind: 'none'},
      {cancellation: new AbortController().signal},
    );
    const during = [
      held?.containerId,
      held?.hostPath,
      held?.remoteWorkspaceFolder,
      scene.engineCalls.at(-1)?.argv,
    ];
    scene.connector.cancel();
    deepStrictEqual(
      [before, during, scene.connector.heldConnection()],
      [
        undefined,
        ['c1c1c1c1c1c1c1c1', '/work/proj', '/workspaces/proj', ['ps']],
        undefined,
      ],
    );
  });

  it('contracts §2 cancel: a cancel with nothing running and nothing held changes nothing', () => {
    const scene = sceneOf();
    scene.connector.cancel();
    deepStrictEqual(scene.stopped, 0);
  });
});

/** The connector after a connect, with listeners counting what it tells about the transport. */
async function held() {
  const scene = sceneOf();
  const told = {lost: 0, closed: 0};
  scene.connector.onTransportLost(() => {
    told.lost += 1;
  });
  scene.connector.onTransportClosed(() => {
    told.closed += 1;
  });
  const result = await connected(scene);
  return {scene, told, result};
}

function inspectsOf(scene: Scene): number {
  return scene.engineCalls.filter(call => call.argv[0] === 'inspect').length;
}

/** A relayed connection ends, and the check that follows runs. */
async function connectionEnds(scene: Scene): Promise<void> {
  scene.relayRequests.at(-1)?.onConnectionClosed();
  await tick();
  await tick();
}

describe('the container connector: the transport (card containers-08)', () => {
  it('F-0502 BR-8: a relayed connection that ends while the container has exited tells that the transport closed, once', async () => {
    const {scene, told} = await held();
    scene.inspect.answer = {
      status: 'exited',
      startedAt: '2026-10-14T10:00:00Z',
    };
    await connectionEnds(scene);
    deepStrictEqual(told, {lost: 0, closed: 1});
  });

  it('F-0502 7.E15: the same with a paused container tells that the transport was lost, once', async () => {
    const {scene, told} = await held();
    scene.inspect.answer = {
      status: 'paused',
      startedAt: '2026-10-14T10:00:00Z',
    };
    await connectionEnds(scene);
    deepStrictEqual(told, {lost: 1, closed: 0});
  });

  it('F-0502 BR-7: the same with a running container of the same start tells nothing', async () => {
    const {scene, told} = await held();
    await connectionEnds(scene);
    deepStrictEqual(told, {lost: 0, closed: 0});
  });

  it('F-0502 7.E16: a container that runs again from a new start tells that the transport closed', async () => {
    const {scene, told} = await held();
    scene.inspect.answer = {
      status: 'running',
      startedAt: '2026-10-14T11:00:00Z',
    };
    await connectionEnds(scene);
    deepStrictEqual(told, {lost: 0, closed: 1});
  });

  it('F-0502 BR-8: a container that is gone tells that the transport closed', async () => {
    const {scene, told} = await held();
    scene.inspect.answer = 'missing';
    await connectionEnds(scene);
    deepStrictEqual(told, {lost: 0, closed: 1});
  });

  it('F-0502 BR-7: a container whose state cannot be read tells nothing', async () => {
    const {scene, told} = await held();
    for (const answer of [
      'unreachable',
      'refused',
      'garbled',
      'incomplete',
    ] as const) {
      scene.inspect.answer = answer;
      await connectionEnds(scene);
    }
    deepStrictEqual(told, {lost: 0, closed: 0});
  });

  it('F-0502 BR-8: connections that end while a check runs are one check', async () => {
    const {scene} = await held();
    const before = inspectsOf(scene);
    scene.relayRequests.at(-1)?.onConnectionClosed();
    scene.relayRequests.at(-1)?.onConnectionClosed();
    await tick();
    await tick();
    deepStrictEqual(inspectsOf(scene) - before, 1);
  });

  it('F-0502 BR-8: a connection of a relay the window no longer holds tells nothing', async () => {
    const scene = sceneOf();
    const told = {closed: 0};
    scene.connector.onTransportClosed(() => {
      told.closed += 1;
    });
    await connected(scene);
    const first = scene.relayRequests[0];
    await connected(scene);
    scene.inspect.answer = 'missing';
    first?.onConnectionClosed();
    await tick();
    await tick();
    deepStrictEqual(told, {closed: 0});
  });

  it('F-0502 7.E15: a listener that fails by itself tells that the transport was lost', async () => {
    const {scene, told} = await held();
    scene.relays[0]?.failListeners.forEach(listener => {
      listener();
    });
    deepStrictEqual(told, {lost: 1, closed: 0});
  });

  it('F-0502 7.E15: the failure of a relay the window no longer holds tells nothing', async () => {
    const scene = sceneOf();
    const told = {lost: 0};
    scene.connector.onTransportLost(() => {
      told.lost += 1;
    });
    await connected(scene);
    await connected(scene);
    scene.relays[0]?.failListeners.forEach(listener => {
      listener();
    });
    deepStrictEqual(told, {lost: 0});
  });

  it('F-0502 BR-8: a container whose start could not be read at the connect is a different start later', async () => {
    const scene = sceneOf();
    scene.inspect.answer = 'unreachable';
    await connected(scene);
    scene.inspect.answer = {
      status: 'running',
      startedAt: '2026-10-14T10:00:00Z',
    };
    const result = await scene.connector.connect(
      inputOf(PAYLOAD, {isReconnection: true}),
    );
    deepStrictEqual(failedKind(result), 'containerGone');
  });
});

describe('the container connector: a reconnection (card containers-08)', () => {
  /** The answer of a reconnection resolve after the connect, with the inspect answer and the server’s check set. */
  async function reconnection(
    answer: Scene['inspect']['answer'],
    killStatuses: number[] = [],
  ) {
    const {scene, result} = await held();
    scene.inspect.answer = answer;
    scene.killStatuses = killStatuses;
    const prepared = scene.prepared.length;
    const servers = scene.serverRequests.length;
    const again = await scene.connector.connect(
      inputOf(PAYLOAD, {isReconnection: true, attempt: 2}),
    );
    return {
      again,
      first: result,
      reran:
        scene.prepared.length !== prepared ||
        scene.serverRequests.length !== servers,
      logged: messages(scene).filter(message =>
        message.startsWith('reconnection:'),
      ),
    };
  }

  it('F-0502 7.E15: a running container of the same start with its server alive answers the held connection again', async () => {
    const outcome = await reconnection(
      {status: 'running', startedAt: '2026-10-14T10:00:00Z'},
      [0],
    );
    deepStrictEqual([outcome.again, outcome.reran], [outcome.first, false]);
  });

  it('F-0502 7.E1: the held server’s process is asked about by its own id', async () => {
    const {scene} = await held();
    scene.inspect.answer = {
      status: 'running',
      startedAt: '2026-10-14T10:00:00Z',
    };
    await scene.connector.connect(inputOf(PAYLOAD, {isReconnection: true}));
    deepStrictEqual(
      scene.killScripts.map(text => text.includes('kill -0 77')),
      [true],
    );
  });

  it('F-0502 7.E1: a running container whose server is gone is transportLost, and nothing is prepared or started again', async () => {
    const outcome = await reconnection(
      {status: 'running', startedAt: '2026-10-14T10:00:00Z'},
      [1],
    );
    deepStrictEqual(
      [
        failedKind(outcome.again),
        'retryable' in outcome.again && outcome.again.retryable,
        outcome.reran,
      ],
      ['transportLost', true, false],
    );
  });

  it('F-0502 7.E15: a paused container is transportLost, with the server not asked', async () => {
    const outcome = await reconnection({
      status: 'paused',
      startedAt: '2026-10-14T10:00:00Z',
    });
    deepStrictEqual(failedKind(outcome.again), 'transportLost');
  });

  it('F-0502 7.E2: a stopped container is containerGone, silent', async () => {
    const outcome = await reconnection({
      status: 'exited',
      startedAt: '2026-10-14T10:00:00Z',
    });
    deepStrictEqual(
      [
        failedKind(outcome.again),
        'silent' in outcome.again && outcome.again.silent,
      ],
      ['containerGone', true],
    );
  });

  it('F-0502 7.E16: a container that runs again from a new start is containerGone', async () => {
    const outcome = await reconnection({
      status: 'running',
      startedAt: '2026-10-14T11:00:00Z',
    });
    deepStrictEqual(failedKind(outcome.again), 'containerGone');
  });

  it('F-0502 BR-8: a container that is no more is containerGone', async () => {
    const outcome = await reconnection('missing');
    deepStrictEqual(failedKind(outcome.again), 'containerGone');
  });

  it('F-0502 7.E1: a container whose state cannot be read is transportLost', async () => {
    const outcome = await reconnection('unreachable');
    deepStrictEqual(failedKind(outcome.again), 'transportLost');
  });

  it('containers-61: each answer to a reconnecting window is logged with what was found of the container and the server', async () => {
    const SAME = '2026-10-14T10:00:00Z';
    const cases: Array<[Scene['inspect']['answer'], number[], string]> = [
      [
        {status: 'running', startedAt: SAME},
        [0],
        'is running, same start, server alive: held',
      ],
      [
        {status: 'running', startedAt: SAME},
        [1],
        'is running, same start, server down: transportLost',
      ],
      [
        {status: 'paused', startedAt: SAME},
        [],
        'is paused, same start, server not checked: transportLost',
      ],
      [
        {status: 'exited', startedAt: SAME},
        [],
        'is exited, same start, server not checked: containerGone',
      ],
      [
        {status: 'running', startedAt: '2026-10-14T11:00:00Z'},
        [],
        'is running, another start, server not checked: containerGone',
      ],
      [
        'missing',
        [],
        'is missing, no start, server not checked: containerGone',
      ],
      [
        'unreachable',
        [],
        'is unreachable, no start, server not checked: transportLost',
      ],
    ];
    const logged = [];
    for (const [answer, statuses] of cases) {
      logged.push((await reconnection(answer, statuses)).logged);
    }
    deepStrictEqual(
      logged,
      cases.map(([, , text]) => [
        `reconnection: container c1c1c1c1c1c1 ${text}`,
      ]),
    );
  });

  it('F-0502 7.E1: a server that cannot be asked about is not alive', async () => {
    const outcome = await reconnection(
      {status: 'running', startedAt: '2026-10-14T10:00:00Z'},
      [127],
    );
    deepStrictEqual(failedKind(outcome.again), 'transportLost');
  });
});

describe('the container connector: the canonical path (card containers-22)', () => {
  const AUTHORITY = `dev-container+${PAYLOAD}`;

  /** The canonical paths of `paths` in the window of `authority`, in order. */
  async function pathsOf(
    scene: Scene,
    paths: readonly string[],
    authority = AUTHORITY,
  ): Promise<unknown[]> {
    const answers: unknown[] = [];
    for (const path of paths) {
      answers.push(await scene.connector.canonicalPathOf(authority, path));
    }
    return answers;
  }

  /** The canonical URI of the extension's own scheme for `path` in the fixture's container. */
  function trustedUri(path: string): unknown {
    return {
      scheme: 'dev-container-trust',
      authority: READY.containerId,
      path,
    };
  }

  it('F-0411 AC-10 (#4421): a window the user trusted over its local folder records its container, and a path of it with no local path then names the container in the extension’s own scheme, while a mapped path keeps its local path', async () => {
    const scene = sceneOf();
    scene.windowRoot = '/workspaces/proj';
    await connected(scene);
    deepStrictEqual(
      [
        scene.trustStore,
        await pathsOf(scene, [
          '/tmp',
          '/workspaces/main',
          '/workspaces/proj/a',
        ]),
      ],
      [
        {trustedContainers: {[READY.containerId]: PAYLOAD}},
        [trustedUri('/tmp'), trustedUri('/workspaces/main'), '/work/proj/a'],
      ],
    );
  });

  it('F-0411 AC-10 (#4421): a record the store refuses to write leaves the connect connected, with one warning, and the container’s paths answer nothing', async () => {
    const scene = sceneOf();
    scene.windowRoot = '/workspaces/proj';
    scene.trustWriteError = new Error('store gone');
    const result = await connected(scene);
    await Promise.resolve();
    deepStrictEqual(
      [
        result.address.port,
        messages(scene).filter(line =>
          line.startsWith('the trusted container could not be recorded'),
        ),
        await pathsOf(scene, ['/tmp']),
      ],
      [
        41000,
        ['the trusted container could not be recorded: store gone'],
        [undefined],
      ],
    );
  });

  it('F-0411 AC-10 (#4421): a window whose folder has no local path records nothing, and its paths answer nothing', async () => {
    const scene = sceneOf();
    scene.windowRoot = '/tmp';
    await connected(scene);
    deepStrictEqual(
      [scene.trustStore, await pathsOf(scene, ['/tmp'])],
      [{}, [undefined]],
    );
  });

  it('F-0411 AC-10 (#4421): a window that starts untrusted drops its container’s record and keeps the others, and the container’s paths answer nothing', async () => {
    const scene = sceneOf();
    scene.trustStore = {
      trustedContainers: {[READY.containerId]: PAYLOAD, other: 'elsewhere'},
    };
    scene.trusted = false;
    scene.trustAnswer = false;
    await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [scene.trustStore, await pathsOf(scene, ['/tmp'])],
      [{trustedContainers: {other: 'elsewhere'}}, [undefined]],
    );
  });

  it('F-0411 AC-10 (#4421): a recorded container the engine no longer has, or an engine that doesn’t answer, gives nothing', async () => {
    const answers: unknown[] = [];
    for (const answer of ['missing', 'unreachable'] as const) {
      const scene = sceneOf();
      scene.trustStore = {trustedContainers: {[READY.containerId]: PAYLOAD}};
      scene.inspect = {answer};
      answers.push(...(await pathsOf(scene, ['/tmp'])));
    }
    deepStrictEqual(answers, [undefined, undefined]);
  });

  it('F-0106 6.11: the workspace folder and a file under it map to the local folder; a sibling and a path outside don’t', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      await pathsOf(scene, [
        '/workspaces/proj',
        '/workspaces/proj/src/a.ts',
        '/workspaces/proj-other',
        '/etc/hosts',
      ]),
      ['/work/proj', '/work/proj/src/a.ts', undefined, undefined],
    );
  });

  it('F-0411 BR-12: with the common dir mounted, the .git of the main worktree and what is under it have their host paths, and nothing else of the folder that holds both does, not even the main worktree’s folder', async () => {
    const scene = sceneOf();
    scene.mountGitWorktreeCommonDir = true;
    scene.hostFiles.set(
      path.join('/work/proj', '.git'),
      'gitdir: /work/main/.git/worktrees/proj\n',
    );
    const mainGit = path.join(path.resolve('/work/main'), '.git');
    await connected(scene);
    deepStrictEqual(
      await pathsOf(scene, [
        '/workspaces/main',
        '/workspaces/main/.git',
        '/workspaces/main/.git/worktrees/proj/HEAD',
        '/workspaces/main/',
        '/workspaces/main/src/a.ts',
        '/workspaces/proj/src/a.ts',
        '/workspaces/main-other',
        '/etc/hosts',
      ]),
      [
        undefined,
        mainGit,
        `${mainGit}/worktrees/proj/HEAD`,
        undefined,
        undefined,
        '/work/proj/src/a.ts',
        undefined,
        undefined,
      ],
    );
  });

  it('F-0411 BR-12: a main worktree in another branch of the tree is placed through the nearest folder that holds both', async () => {
    const scene = sceneOf();
    scene.mountGitWorktreeCommonDir = true;
    scene.outcome = {...READY, remoteWorkspaceFolder: '/workspaces/work/proj'};
    scene.hostFiles.set(
      path.join('/work/proj', '.git'),
      'gitdir: ../../other/main/.git/worktrees/proj\n',
    );
    await connected(scene);
    deepStrictEqual(
      await pathsOf(scene, [
        '/workspaces/other/main',
        '/workspaces/other/main/.git',
        '/workspaces/work/proj/a.ts',
      ]),
      [
        undefined,
        path.join(path.resolve('/other/main'), '.git'),
        '/work/proj/a.ts',
      ],
    );
  });

  it('F-0411 BR-12: without the setting, or for a folder whose .git is no worktree’s or cannot be read, the main worktree has no canonical path', async () => {
    const answers: Array<string | ContainerCanonical | undefined> = [];
    for (const [setting, text] of [
      [false, 'gitdir: /work/main/.git/worktrees/proj\n'],
      [true, 'not a git file'],
      [true, undefined],
    ] as const) {
      const scene = sceneOf();
      scene.mountGitWorktreeCommonDir = setting;
      if (text !== undefined) {
        scene.hostFiles.set(path.join('/work/proj', '.git'), text);
      }
      await connected(scene);
      answers.push(
        await scene.connector.canonicalPathOf(
          AUTHORITY,
          '/workspaces/main/.git',
        ),
      );
    }
    deepStrictEqual(answers, [undefined, undefined, undefined]);
  });

  it('F-0106 6.11, F-0411 AC-4: a workspace folder written with a trailing slash maps the folder, written with or without it, and a file under it', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/srv/app/',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    deepStrictEqual(
      await pathsOf(scene, ['/srv/app', '/srv/app/', '/srv/app/a.ts']),
      ['/work/proj', '/work/proj', '/work/proj/a.ts'],
    );
  });

  it('F-0106 6.11: a workspace folder that is the root of the container maps the root and everything under it', async () => {
    const scene = sceneOf();
    scene.configuration = {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
    deepStrictEqual(await pathsOf(scene, ['/', '/a/b']), [
      '/work/proj',
      '/work/proj/a/b',
    ]);
  });

  it('F-0106 6.11 (athena on #3804): a configuration that cannot be read leaves the window’s root folder to stand for the workspace folder: it maps to the host path, what is under it relatively, and anything else to nothing', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'configurationFailed', message: 'not found'};
    scene.windowRoot = '/srv/app/';
    deepStrictEqual(
      await pathsOf(scene, ['/srv/app', '/srv/app/sub/a.ts', '/etc', '/srv']),
      ['/work/proj', '/work/proj/sub/a.ts', undefined, undefined],
    );
  });

  it('F-0106 6.11 (athena on #3804): with no readable configuration and no root folder in the window nothing is mapped, and no default folder is guessed', async () => {
    const scene = sceneOf();
    scene.configuration = {kind: 'configurationFailed', message: 'not found'};
    deepStrictEqual(
      await pathsOf(scene, ['/workspaces/proj', '/workspaces/proj/a']),
      [undefined, undefined],
    );
  });

  it('F-0106 6.11 (athena on #3804): a readable configuration still decides the root, whatever the window shows', async () => {
    const scene = sceneOf();
    scene.windowRoot = '/srv/app';
    deepStrictEqual(await pathsOf(scene, ['/workspaces/proj', '/srv/app']), [
      '/work/proj',
      undefined,
    ]);
  });

  it("contracts §3.2: another family's authority and a payload that isn't a folder map nothing", async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      [
        await scene.connector.canonicalPathOf('ssh-remote+h', '/x'),
        await scene.connector.canonicalPathOf('dev-container+zz', '/x'),
        scene.configurationReads.length,
      ],
      [undefined, undefined, 2],
    );
  });

  it('contracts §3.2 (T0): with no connection held, the answer comes from the read alone', async () => {
    const scene = sceneOf();
    deepStrictEqual(
      [
        await pathsOf(scene, ['/workspaces/proj/a']),
        scene.configurationReads.length,
        scene.prepared.length,
        messages(scene).filter(message => message.startsWith('the canonical')),
      ],
      [
        ['/work/proj/a'],
        1,
        0,
        [
          'the canonical path of /workspaces/proj/a is /work/proj/a (from the configuration read)',
        ],
      ],
    );
  });

  it('contracts §3.2: the canonical request and the connect’s start share one read without a container, and the name keeps its own read with the container (ADR-0009 deviation 4)', async () => {
    const scene = sceneOf();
    await pathsOf(scene, ['/workspaces/proj']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.configurationReads.map(read => read.containerId),
        scene.connector.heldIdentity()?.name,
      ],
      [[undefined, 'c1c1c1c1c1c1c1c1'], 'Proj'],
    );
  });

  it('contracts §3.2: the connect first, then the canonical request, answered before prepare settles', async () => {
    const scene = sceneOf();
    const release = heldPreparation(scene);
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    await tick();
    const answer = await scene.connector.canonicalPathOf(
      AUTHORITY,
      '/workspaces/proj',
    );
    const preparedBefore = scene.prepared.length;
    release();
    await connecting;
    deepStrictEqual(
      [answer, preparedBefore, scene.configurationReads.length],
      ['/work/proj', 1, 2],
    );
  });

  it('contracts §3.2: a failed read answers nothing and warns, and the next request reads again', async () => {
    const scene = sceneOf();
    const answers = [
      {kind: 'configurationFailed' as const, message: 'x'},
      {
        kind: 'configuration' as const,
        configuration: {},
        workspaceFolder: '/workspaces/proj',
        workspaceMount: undefined,
        mergedConfiguration: undefined,
      },
    ];
    scene.configuration = () =>
      Promise.resolve(answers.shift() ?? {kind: 'cancelled'});
    deepStrictEqual(
      [
        await pathsOf(scene, ['/workspaces/proj', '/workspaces/proj']),
        scene.configurationReads.length,
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
      ],
      [
        [undefined, '/work/proj'],
        2,
        [
          'the configuration of /work/proj could not be read: configurationFailed: x',
        ],
      ],
    );
  });

  it('F-0501 AC-7: the canonical path of a legacy authority reads the first configuration of its folder; a folder with none gives nothing', async () => {
    const legacy = `dev-container+${Buffer.from('/work/proj').toString('hex')}`;
    const withConfig = sceneOf();
    withConfig.candidates = [{file: '/work/proj/.devcontainer.json'}];
    const without = sceneOf();
    deepStrictEqual(
      [
        await pathsOf(withConfig, ['/workspaces/proj'], legacy),
        await pathsOf(without, ['/workspaces/proj'], legacy),
      ],
      [['/work/proj'], [undefined]],
    );
  });

  it('contracts §3.2: the canonical request gives up after 30 s', async () => {
    const scene = sceneOf();
    scene.configuration = () => new Promise(() => undefined);
    const asking = scene.connector.canonicalPathOf(
      AUTHORITY,
      '/workspaces/proj',
    );
    for (const fire of scene.timers) {
      fire();
    }
    deepStrictEqual([await asking, scene.timerDelays], [undefined, [30_000]]);
  });

  it('contracts §3.2: a read that settles first stops the timer', async () => {
    const scene = sceneOf();
    await pathsOf(scene, ['/workspaces/proj']);
    deepStrictEqual([scene.timerDelays, scene.timers], [[30_000], []]);
  });

  it('contracts §3.2: a held connection wins over the read', async () => {
    const scene = sceneOf();
    scene.outcome = {...READY, remoteWorkspaceFolder: '/srv/app'};
    await connected(scene);
    deepStrictEqual(
      [
        await pathsOf(scene, ['/srv/app/x', '/workspaces/proj/x']),
        messages(scene).filter(message => message.startsWith('the canonical')),
      ],
      [
        ['/work/proj/x', undefined],
        [
          'the canonical path of /srv/app/x is /work/proj/x (from the connection)',
        ],
      ],
    );
  });
});

describe('the container connector: the remote environment (card containers-45)', () => {
  const MERGED = {remoteEnv: {ALPHA: 'remote', CHARLIE: null, DELTA: 7}};

  function withMergedConfiguration(
    mergedConfiguration: Record<string, unknown>,
  ): Scene['configuration'] {
    return {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration,
    };
  }

  function dropLines(scene: Scene): string[] {
    return messages(scene).filter(message =>
      message.startsWith('the environment probe was dropped'),
    );
  }

  it('F-0416 BR-11a: the probe and remoteEnv merge, remoteEnv winning, null kept, and a bad value named in the log without its value', async () => {
    const scene = sceneOf();
    scene.configuration = withMergedConfiguration(MERGED);
    const result = await connected(scene);
    deepStrictEqual(
      [
        result.extensionHostEnv,
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
      ],
      [
        {ALPHA: 'remote', BRAVO: 'probe', CHARLIE: null},
        ['remoteEnv DELTA is neither a string nor null'],
      ],
    );
  });

  it('brief-personalization §1 step 5 (#2086): the relay variables sit between the probe and remoteEnv in the extension host’s environment', async () => {
    const scene = sceneOf();
    scene.configuration = withMergedConfiguration({
      remoteEnv: {ALPHA: 'remote'},
    });
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {ALPHA: 'relay', BRAVO: 'relay', ECHO_SOCK: '/tmp/e.sock'},
        kinds: [],
        dispose: () => undefined,
      },
    };
    const result = await connected(scene);
    deepStrictEqual(result.extensionHostEnv, {
      ALPHA: 'remote',
      BRAVO: 'relay',
      ECHO_SOCK: '/tmp/e.sock',
    });
  });

  it('F-0416 BR-11b: a probe that fails, exits 1, prints no end marker or never answers is dropped, once each with its reason, and the connect goes on', async () => {
    const results: unknown[] = [];
    const probes: Array<{probe: Scene['probe']; expires: boolean}> = [
      {
        probe: process => {
          process.exit(undefined);
        },
        expires: false,
      },
      {
        probe: process => {
          process.print('motd\n');
          process.exit(1);
        },
        expires: false,
      },
      {
        probe: process => {
          process.print('remote-oss-env-probe-begin\nA=probe\0');
          process.exit(0);
        },
        expires: false,
      },
      {probe: () => undefined, expires: true},
    ];
    for (const {probe, expires} of probes) {
      const scene = sceneOf();
      scene.configuration = withMergedConfiguration(MERGED);
      scene.probe = probe;
      const timeout = expires
        ? mock.method(AbortSignal, 'timeout', () => AbortSignal.abort())
        : undefined;
      const result = await connected(scene);
      timeout?.mock.restore();
      results.push([result.extensionHostEnv, dropLines(scene)]);
    }
    const remote = {ALPHA: 'remote', CHARLIE: null};
    deepStrictEqual(results, [
      [remote, ['the environment probe was dropped: channelClosed']],
      [remote, ['the environment probe was dropped: exit status 1']],
      [remote, ['the environment probe was dropped: no end marker']],
      [remote, ['the environment probe was dropped: cancelled']],
    ]);
  });

  it('F-0416 BR-11b: the probe is given ten seconds', async () => {
    const scene = sceneOf();
    const timeout = mock.method(AbortSignal, 'timeout');
    await connected(scene);
    timeout.mock.restore();
    deepStrictEqual(
      timeout.mock.calls.map(call => call.arguments),
      [[10_000]],
    );
  });

  it('F-0416 6.10: two connects of one reused server each build their own environment', async () => {
    const scene = sceneOf();
    scene.configuration = withMergedConfiguration({remoteEnv: {ALPHA: 'one'}});
    const first = await connected(scene);
    scene.configuration = withMergedConfiguration({remoteEnv: {ALPHA: 'two'}});
    const second = await connected(scene);
    deepStrictEqual(
      [first.extensionHostEnv, second.extensionHostEnv],
      [
        {ALPHA: 'one', BRAVO: 'probe'},
        {ALPHA: 'two', BRAVO: 'probe'},
      ],
    );
  });

  it('F-0416 BR-11: userEnvProbe none runs no probe, and the environment is remoteEnv', async () => {
    const scene = sceneOf();
    scene.configuration = withMergedConfiguration({
      userEnvProbe: 'none',
      remoteEnv: {ALPHA: 'remote'},
    });
    const result = await connected(scene);
    deepStrictEqual(
      [result.extensionHostEnv, scene.probeScripts.length],
      [{ALPHA: 'remote'}, 0],
    );
  });

  it('F-0416 BR-11: a configuration that could not be read gives the default mode and an empty remoteEnv', async () => {
    const scene = sceneOf();
    containerReadsFail(scene, {kind: 'configurationFailed', message: 'x'});
    const result = await connected(scene);
    deepStrictEqual(
      [result.extensionHostEnv, scene.probeScripts.length],
      [{ALPHA: 'probe', BRAVO: 'probe'}, 1],
    );
  });

  it('F-0416 BR-11: the mode reaches the script', async () => {
    const scene = sceneOf();
    scene.configuration = withMergedConfiguration({
      userEnvProbe: 'interactiveShell',
    });
    await connected(scene);
    deepStrictEqual(
      scene.probeScripts.map(script => script.includes(' -i -c ')),
      [true],
    );
  });
});

describe('the container connector: the shutdown register before the lookup (card #2645)', () => {
  it('F-0417 BR-5: a folder looks its container up only once the helper has answered its register', async () => {
    deepStrictEqual(await preparedAroundRegister(sceneOf(), PAYLOAD), [0, 1]);
  });
});

describe('the container connector: the declared ports (card containers-72)', () => {
  function configurationWith(
    mergedConfiguration: Record<string, unknown> | undefined,
  ): Scene['configuration'] {
    return {
      kind: 'configuration',
      configuration: {name: 'Proj'},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration,
    };
  }

  it('F-1101 BR-1, BR-10: the connection holds the forwardPorts, portsAttributes and otherPortsAttributes of the merged configuration, and the attribute settings it wrote', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({
      forwardPorts: [3000, 'side:4000'],
      portsAttributes: {'3000': {label: 'web'}},
      otherPortsAttributes: {onAutoForward: 'silent'},
    });
    await connected(scene);
    deepStrictEqual(scene.connector.heldPorts(), {
      forwardPorts: [3000, 'side:4000'],
      portsAttributes: {'3000': {label: 'web'}},
      otherPortsAttributes: {onAutoForward: 'silent'},
    });
  });

  it('F-1101 AC-11, AC-30: a reconnect keeps the ports read when the connection was made', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({forwardPorts: [3000]});
    await connected(scene);
    scene.configuration = configurationWith({forwardPorts: [4000]});
    await scene.connector.connect({...inputOf(PAYLOAD), isReconnection: true});
    deepStrictEqual(scene.connector.heldPorts()?.forwardPorts, [3000]);
  });

  it('F-1101 AC-1: a configuration that cannot be read declares no ports, and a connector that never connected holds none', async () => {
    const scene = sceneOf();
    const before = scene.connector.heldPorts();
    containerReadsFail(scene, {kind: 'configurationFailed', message: 'x'});
    await connected(scene);
    deepStrictEqual(
      [before, scene.connector.heldPorts()],
      [
        undefined,
        {
          forwardPorts: undefined,
          portsAttributes: undefined,
          otherPortsAttributes: undefined,
        },
      ],
    );
  });
});

describe('the container connector: the appPort rows (card containers-74)', () => {
  function configurationWith(
    configuration: Record<string, unknown>,
  ): Scene['configuration'] {
    return {
      kind: 'configuration',
      configuration: {name: 'Proj', ...configuration},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
  }

  const STATIC_ROW = {
    remoteAddress: {host: '0.0.0.0', port: 8080},
    localAddress: '127.0.0.1:8080',
  };

  it('F-1101 BR-15: the connection hands core the rows of the configuration’s appPort', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({appPort: [8080]});
    deepStrictEqual((await connected(scene)).environmentTunnels, [STATIC_ROW]);
  });

  it('F-1101 BR-14: a Compose configuration hands core none', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({
      appPort: [8080],
      dockerComposeFile: 'compose.yml',
    });
    deepStrictEqual((await connected(scene)).environmentTunnels, []);
  });

  const COMPOSE_CONFIGURATION = {
    dockerComposeFile: 'compose.yml',
    service: 'app',
    appPort: [8080],
  };

  it('F-1101 AC-27: a Compose configuration hands core a row for each port the container publishes, its host port shown on the loopback', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith(COMPOSE_CONFIGURATION);
    scene.published = JSON.stringify({
      '80/tcp': [
        {HostIp: '0.0.0.0', HostPort: '8081'},
        {HostIp: '::', HostPort: '8081'},
      ],
      '9000/tcp': null,
    });
    deepStrictEqual((await connected(scene)).environmentTunnels, [
      {
        remoteAddress: {host: '0.0.0.0', port: 80},
        localAddress: '[::1]:8081',
      },
    ]);
  });

  it('F-1101 AC-19, AC-27: a Compose configuration whose ports cannot be read hands core none, and the appPort is ignored', async () => {
    const answers = ['fails', 'not json', 'unreachable'];
    const handed: unknown[] = [];
    for (const answer of answers) {
      const scene = sceneOf();
      scene.configuration = configurationWith(COMPOSE_CONFIGURATION);
      scene.published = answer;
      handed.push((await connected(scene)).environmentTunnels);
    }
    deepStrictEqual(handed, [[], [], []]);
  });

  /** The tunnels a connect over a remote engine hands core, for the configuration the scene holds. */
  async function remoteEngineTunnels(scene: Scene): Promise<unknown> {
    const connection = await scene.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, host: 'tcp://10.0.0.5:2375'})),
    );
    return 'environmentTunnels' in connection
      ? connection.environmentTunnels
      : connection;
  }

  it('F-1101 AC-27: an engine that is not local hands core no row of a Compose container either', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith(COMPOSE_CONFIGURATION);
    scene.published = '{"80/tcp":[{"HostIp":"0.0.0.0","HostPort":"8081"}]}';
    deepStrictEqual(await remoteEngineTunnels(scene), []);
  });

  it('F-1101 BR-22, AC-23: an engine that is not local hands core none', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({appPort: [8080]});
    deepStrictEqual(await remoteEngineTunnels(scene), []);
  });

  /** The tunnels a connect hands core for the engine pinned as `pinned`, for an `appPort` of one port. */
  async function tunnelsOver(pinned: Partial<typeof FOLDER>): Promise<unknown> {
    const scene = sceneOf();
    scene.configuration = configurationWith({appPort: [8080]});
    const connection = await scene.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, ...pinned})),
    );
    return 'environmentTunnels' in connection
      ? connection.environmentTunnels
      : connection;
  }

  it('F-1101 AC-41: a Docker context, the current one or a named one, with no DOCKER_HOST gives the static rows', async () => {
    const rows = [
      {
        remoteAddress: {host: '0.0.0.0', port: 8080},
        localAddress: '127.0.0.1:8080',
      },
    ];
    deepStrictEqual(await tunnelsOver({context: 'desktop-linux'}), rows);
  });

  it("F-1101 AC-41: a DOCKER_HOST naming the engine's own socket gives none", async () => {
    deepStrictEqual(
      await tunnelsOver({host: 'unix:///var/run/docker.sock'}),
      [],
    );
  });

  it('F-1101 BR-14: a configuration that cannot be read hands core none', async () => {
    const scene = sceneOf();
    containerReadsFail(scene, {kind: 'configurationFailed', message: 'x'});
    deepStrictEqual((await connected(scene)).environmentTunnels, []);
  });
});

describe('the container connector: the extensions cache after the start (#1810)', () => {
  it('F-0419 AC-17: the started server’s background step runs once the connection is held, and its lifetime ends when the connection is given back', async () => {
    const scene = sceneOf();
    const lifetimes: AbortSignal[] = [];
    scene.server = {
      ...(STARTED_SERVER as Extract<ServerResult, {kind: 'started'}>),
      afterReady: lifetime => {
        lifetimes.push(lifetime);
        return Promise.resolve();
      },
    };
    await connected(scene);
    const whileHeld = lifetimes.map(lifetime => lifetime.aborted);
    scene.connector.cancel();
    deepStrictEqual(
      [whileHeld, lifetimes.map(lifetime => lifetime.aborted)],
      [[false], [true]],
    );
  });

  it('F-0419: a background step that fails is one log line, and the connection stays', async () => {
    const scene = sceneOf();
    scene.server = {
      ...(STARTED_SERVER as Extract<ServerResult, {kind: 'started'}>),
      afterReady: () => Promise.reject(new Error('disk full')),
    };
    await connected(scene);
    await tick();
    deepStrictEqual(
      [
        scene.connector.heldConnection() === undefined,
        scene.sink.lines
          .map(({message}) => message)
          .filter(message =>
            message.startsWith('the extensions cache stopped'),
          ),
      ],
      [false, ['the extensions cache stopped: disk full']],
    );
  });

  it('brief-personalization §1 steps 2 to 6: the server files, then phase E’s relay host, then the blocking commands with the relay variables, then the start; the background only once connected', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(scene.lifecycleRuns, [
      'server files',
      'relay host',
      'blocking {}',
      'server start',
      'background {}',
    ]);
  });

  it('F-1007 AC-1, AC-17: the background run gets the dotfiles the user’s settings name, and the container’s machine file’s over them; with no repository it gets none', async () => {
    const byUser = sceneOf();
    byUser.personalization.dotfilesRepository = 'owner/user';
    byUser.personalization.dotfilesInstallCommand = 'make-setup';
    const byMachine = sceneOf();
    byMachine.personalization.dotfilesRepository = 'owner/user';
    byMachine.machineSettingsFile = '{"dotfiles.repository": "owner/machine"}';
    const none = sceneOf();
    await Promise.all([
      connected(byUser),
      connected(byMachine),
      connected(none),
    ]);
    deepStrictEqual(
      [
        byUser.backgroundDotfiles,
        byMachine.backgroundDotfiles,
        none.backgroundDotfiles,
      ],
      [
        [{repository: 'owner/user', installCommand: 'make-setup'}],
        [{repository: 'owner/machine'}],
        [undefined],
      ],
    );
  });

  it('F-0410 with brief-personalization §1 step 4: a failed blocking command ends the connect with the setup failure, and the server never starts', async () => {
    const scene = sceneOf();
    scene.blockingResult = {
      kind: 'lifecycleFailed',
      hook: 'onCreateCommand',
      part: undefined,
      message: 'exit 1',
      containerId: 'c1',
      foundContainerId: 'c1',
    };
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [failedKind(result), scene.lifecycleRuns],
      ['containerSetupFailed', ['server files', 'relay host', 'blocking {}']],
    );
  });

  it('brief-personalization §1 step 3 (#2086): phase E starts the relay host for the connect’s kinds, as the remote user, on the server’s node and data folder', async () => {
    const scene = sceneOf();
    const echo: RelayKind = {
      kind: 'echo',
      variables: path => ({ECHO_SOCK: path}),
      connect: () => Promise.reject(new Error('unused')),
    };
    scene.relayKinds = [echo];
    await connected(scene);
    const request = scene.relayHostRequests[0];
    deepStrictEqual(
      [
        request?.kinds,
        request?.containerId,
        request?.remoteUser,
        request?.nodePath,
      ],
      [
        [AGENT_KIND, echo, IPC_KIND],
        'c1c1c1c1c1c1c1c1',
        'node',
        '/home/node/.server/bin/abc/node',
      ],
    );
  });

  /** A scene whose relay host started with the `ipc` variable. */
  function withIpc(): Scene {
    const scene = sceneOf();
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {REMOTE_CONTAINERS_IPC: '/tmp/i.sock'},
        kinds: [],
        dispose: () => undefined,
      },
    };
    return scene;
  }

  it('brief-personalization §3.3 (card containers-181): the connect’s kinds hold ipc unless the helper location is none, whether the user’s or the container’s', async () => {
    const byDefault = sceneOf();
    const byUser = sceneOf();
    byUser.personalization.gitCredentialHelperConfigLocation = 'none';
    const byContainer = sceneOf();
    byContainer.machineSettingsFile =
      '{"dev.containers.gitCredentialHelperConfigLocation": "none"}';
    const scenes = [byDefault, byUser, byContainer];
    for (const scene of scenes) {
      await connected(scene);
    }
    deepStrictEqual(
      scenes.map(scene =>
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
      ),
      [['ssh-agent', 'ipc'], ['ssh-agent'], ['ssh-agent']],
    );
  });

  it('brief-personalization §3.3 (card containers-181): with the ipc socket up, phase E writes the client as the remote user, then, as root, this connection’s wrapper for that user’s id and sets the system helper, once each', async () => {
    const scene = withIpc();
    scene.remoteUserId = '1234';
    await connected(scene);
    const system = scene.helperScripts[1] ?? '';
    deepStrictEqual(
      [
        scene.helperScripts.length,
        scene.helperScripts[0]?.includes('relay-ipc-'),
        system.includes('git config --system --replace-all credential.helper'),
        system.includes(`[ "$(id -u)" = '1234' ] || exit 0`),
        system.includes(`exec '/home/node/.server/bin/abc/node' `),
        scene.lifecycleRuns.slice(0, 3),
        scene.sink.lines.filter(
          line => line.message === 'the system Git credential helper is set',
        ).length,
      ],
      [
        2,
        true,
        true,
        true,
        true,
        [
          'server files',
          'relay host',
          'blocking {"REMOTE_CONTAINERS_IPC":"/tmp/i.sock"}',
        ],
        1,
      ],
    );
  });

  it('brief-personalization §3.3 (card containers-181): with the helper location none, or no ipc socket, nothing is written and no system step runs', async () => {
    const none = withIpc();
    none.personalization.gitCredentialHelperConfigLocation = 'none';
    const noSocket = sceneOf();
    await connected(none);
    await connected(noSocket);
    deepStrictEqual([none.helperScripts, noSocket.helperScripts], [[], []]);
  });

  it('F-0502 AC-2 (card #4814): the remote user’s id for the system helper is read while the relay host starts, not after it has', async () => {
    const scene = withIpc();
    let release: (() => void) | undefined;
    scene.relayHostHold = new Promise(resolve => {
      release = resolve;
    });
    const running = connected(scene);
    for (let tick = 0; tick < 200 && scene.userIdReads === 0; tick += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    const whileStarting = scene.userIdReads;
    release?.();
    await running;
    deepStrictEqual([whileStarting, scene.userIdReads], [1, 1]);
  });

  it('brief-personalization §3.6 (card containers-181): a system step that fails is logged at warn, and the connect goes on', async () => {
    const scene = withIpc();
    scene.systemHelperStatus = 1;
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        'connectionToken' in result,
      ],
      [['the system credential helper was not set (exit 1)'], true],
    );
  });

  it('brief-personalization §4.2 (card containers-181): phase P copies the Git configuration once, as the remote user, after the first background run; the main file goes in without core.editor', async () => {
    const scene = sceneOf();
    await connected(scene);
    await scene.personalize();
    const [probe = '', write = ''] = scene.copyScripts;
    deepStrictEqual(
      [
        scene.copyScripts.length,
        scene.hostConfigAsked,
        probe.includes('REMOTE_OSS_XDG'),
        write.includes(
          `main ${Buffer.from('[user]\n\tname = A\n').toString('base64')}\n`,
        ),
        scene.sink.lines.some(
          line => line.message === 'the Git configuration was copied: main',
        ),
        scene.lifecycleRuns.some(stage => stage.startsWith('background')),
      ],
      [2, 1, true, true, true, true],
    );
  });

  it('F-1001 AC-5, AC-6 (card containers-181): with copyGitConfig off, in either key, nothing of the host is asked and nothing is run', async () => {
    const current = sceneOf();
    current.personalization.copyGitConfig = false;
    const deprecated = sceneOf();
    deprecated.personalization.deprecatedCopyGitConfig = false;
    const scenes = [current, deprecated];
    for (const scene of scenes) {
      await connected(scene);
      await scene.personalize();
    }
    deepStrictEqual(
      scenes.map(scene => [scene.hostConfigAsked, scene.copyScripts.length]),
      [
        [0, 0],
        [0, 0],
      ],
    );
  });

  it('F-1001 AC-43 (card containers-181): the container XDG_CONFIG_HOME the configuration gives, remoteEnv before containerEnv, is the one the copy tests and writes', async () => {
    const byContainer = sceneOf();
    byContainer.configuration = configurationOf({
      containerEnv: {XDG_CONFIG_HOME: '/home/node/.xdgc'},
    });
    const byRemote = sceneOf();
    byRemote.configuration = configurationOf({
      containerEnv: {XDG_CONFIG_HOME: '/home/node/.xdgc'},
      remoteEnv: {XDG_CONFIG_HOME: '/home/node/.xdgr'},
    });
    const scenes = [byContainer, byRemote];
    for (const scene of scenes) {
      await connected(scene);
      await scene.personalize();
    }
    deepStrictEqual(
      scenes.map(scene => [
        scene.copyEnvironments[0]?.includes(
          '"REMOTE_OSS_XDG":"/home/node/.xdgc"',
        ),
        scene.copyEnvironments[0]?.includes(
          '"REMOTE_OSS_XDG":"/home/node/.xdgr"',
        ),
      ]),
      [
        [true, false],
        [false, true],
      ],
    );
  });

  it('F-1002 5.3, BR-1 (card containers-181): phase P, after the copy, sets the global helper to the system step’s own value, once, as the remote user', async () => {
    const scene = withIpc();
    await connected(scene);
    await scene.personalize();
    const [global = ''] = scene.globalScripts;
    deepStrictEqual(
      [
        scene.globalScripts.length,
        global.includes(
          `"REMOTE_OSS_HELPER":"!'${CREDENTIAL_WRAPPER_FOLDER}/git-credential-n1.sh'"`,
        ),
        scene.copyScripts.length,
        scene.sink.lines.filter(
          line => line.message === 'the global Git credential helper is set',
        ).length,
      ],
      [1, true, 2, 1],
    );
  });

  it('F-0411 BR-13 (safe-wired): the connect asks Git as the remote user about the workspace folder of a folder window, once, before it reports ready, and with Git accepting it nothing runs as root', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      [
        scene.safeScripts.length,
        scene.safeScripts[0]?.includes(
          '"REMOTE_OSS_FOLDER":"/workspaces/proj"',
        ),
        scene.safeRootCalls,
      ],
      [1, true, []],
    );
  });

  it('F-0411 BR-13 (safe-before-ready): the connect waits for the safe-directory step: while Git’s answer is held the connect has not reported ready, and it reports ready once the answer comes', async () => {
    const scene = sceneOf();
    const gate: {release?: () => void} = {};
    scene.safeHold = () =>
      new Promise(resolve => {
        gate.release = resolve;
      });
    const connecting = scene.connector.connect(inputOf(PAYLOAD));
    let settled = false;
    void connecting.then(() => {
      settled = true;
    });
    for (let turn = 0; turn < 30; turn += 1) {
      await tick();
    }
    const before = [
      settled,
      scene.safeScripts.length,
      scene.relayRequests.length,
    ];
    gate.release?.();
    const result = await connecting;
    deepStrictEqual(
      [before, 'connectionToken' in result],
      [[false, 1, 0], true],
    );
  });

  /** A scene whose Git refuses the workspace folder for its owner, on a bind mount of a host folder. */
  function refusedScene(options: Parameters<typeof sceneOf>[1] = {}): Scene {
    const scene = sceneOf({}, options);
    scene.safeGit = {
      status: 128,
      text: "fatal: detected dubious ownership in repository at '/workspaces/proj'",
    };
    scene.mountsText = JSON.stringify([
      {Type: 'bind', Source: '/host/proj', Destination: '/workspaces/proj'},
    ]);
    return scene;
  }

  it('F-0411 BR-13 (safe-wired-add): Git refusing the workspace folder for its owner, on a bind mount whose host folder the host user owns, adds the folder to the container’s system list once, as root, before the connect reports ready', async () => {
    const scene = refusedScene();
    await connected(scene);
    deepStrictEqual(
      scene.safeRootCalls.map(call => call.slice(-4)),
      [
        ['config', '--system', '--get-all', 'safe.directory'],
        ['--system', '--add', 'safe.directory', '/workspaces/proj'],
      ],
    );
  });

  it('F-0411 BR-13 (safe-wired-foreign): the host shell says the folder is not the host user’s: nothing runs as root', async () => {
    const scene = refusedScene();
    scene.ownerText = 'owner=0 user=1000';
    await connected(scene);
    deepStrictEqual(scene.safeRootCalls, []);
  });

  it('F-0411 BR-13 (safe-wired-windows): on this machine’s Windows the owner is read from the Windows path of the mount’s source, a foreign repository root gets no entry, and the folder the window opened is never read', async () => {
    const scene = refusedScene({clientPlatform: 'win32'});
    scene.mountsText = JSON.stringify([
      {
        Type: 'bind',
        Source: '/run/desktop/mnt/host/c/Users/other/repo',
        Destination: '/workspaces/proj',
      },
    ]);
    scene.ownerText = 'owner=0 user=1000';
    await connected(scene);
    const read = scene.engineCalls.find(call => call.argv[0] === '-NoProfile');
    deepStrictEqual(
      [
        read?.environment,
        scene.engineFiles.includes('powershell'),
        scene.safeRootCalls,
      ],
      [{REMOTE_OSS_FOLDER: 'C:\\Users\\other\\repo'}, true, []],
    );
  });

  it('F-1002 BR-1 (card containers-181): with the location system or none the global file is not touched', async () => {
    const system = withIpc();
    system.personalization.gitCredentialHelperConfigLocation = 'system';
    const none = withIpc();
    none.personalization.gitCredentialHelperConfigLocation = 'none';
    for (const scene of [system, none]) {
      await connected(scene);
      await scene.personalize();
    }
    deepStrictEqual([system.globalScripts, none.globalScripts], [[], []]);
  });

  it('F-1002 BR-5, 7.E1 (card containers-181): the global helper is set with copyGitConfig copyOff or a copy that threw, and not when the copy ended on an unreadable host file', async () => {
    const copyOff = withIpc();
    copyOff.personalization.copyGitConfig = false;
    const threw = withIpc();
    threw.hostSourcesFail = true;
    const unreadable = withIpc();
    unreadable.hostMainUnreadable = true;
    for (const scene of [copyOff, threw, unreadable]) {
      await connected(scene);
      await scene.personalize();
    }
    deepStrictEqual(
      [copyOff, threw, unreadable].map(scene => scene.globalScripts.length),
      [1, 1, 0],
    );
  });

  it('F-1002 6.12 (card containers-181): the container XDG_CONFIG_HOME of the configuration is handed to the step, and a failing step or no system helper is logged or skipped, never failing the connect', async () => {
    const withXdg = withIpc();
    withXdg.configuration = configurationOf({
      containerEnv: {XDG_CONFIG_HOME: '/home/node/.xdgc'},
    });
    const failing = withIpc();
    failing.globalHelperStatus = 1;
    const noHelper = withIpc();
    noHelper.systemHelperStatus = 1;
    const results = [];
    for (const scene of [withXdg, failing, noHelper]) {
      results.push(await connected(scene));
      await scene.personalize();
    }
    deepStrictEqual(
      [
        withXdg.globalScripts[0]?.includes(
          '"REMOTE_OSS_XDG":"/home/node/.xdgc"',
        ),
        failing.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        noHelper.globalScripts.length,
        results.map(result => 'connectionToken' in result),
      ],
      [
        true,
        ['the global credential helper was not set (exit 1)'],
        0,
        [true, true, true],
      ],
    );
  });

  it('brief-personalization §3.6 (card containers-181): a host that cannot be read ends the copy with a warn line, never the connect', async () => {
    const scene = sceneOf();
    scene.hostSourcesFail = true;
    await connected(scene);
    await scene.personalize();
    deepStrictEqual(
      scene.sink.lines
        .filter(line => line.level === 'warn')
        .map(line => line.message),
      ['the Git configuration was not copied: Error: the host files are gone'],
    );
  });

  it('brief-personalization §3.6 (card containers-181): a client that is not written, or a remote user whose id is not read, is logged at warn, the system step is not run, and the connect goes on', async () => {
    const noClient = withIpc();
    noClient.clientStatus = 1;
    const noId = withIpc();
    noId.remoteUserId = '';
    const results = [await connected(noClient), await connected(noId)];
    deepStrictEqual(
      [
        noClient.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        noId.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        noClient.helperScripts.length,
        noId.helperScripts.length,
        results.map(result => 'connectionToken' in result),
      ],
      [
        [
          'the Git credential helper was not written: relay-ipc script not written (exit 1)',
        ],
        [
          "the Git credential helper was not written: the remote user's id was not read (exit 0)",
        ],
        1,
        1,
        [true, true],
      ],
    );
  });

  it('brief-personalization §1 steps 4 and 6 (#2086): the relay variables reach the blocking run and the background', async () => {
    const scene = sceneOf();
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {ECHO_SOCK: '/tmp/e.sock'},
        kinds: [],
        dispose: () => undefined,
      },
    };
    await connected(scene);
    deepStrictEqual(scene.lifecycleRuns, [
      'server files',
      'relay host',
      'blocking {"ECHO_SOCK":"/tmp/e.sock"}',
      'server start',
      'background {"ECHO_SOCK":"/tmp/e.sock"}',
    ]);
  });

  /** A scene whose relay host started with the agent relay's socket, and whose machine has an agent at `hostAgentPath`. */
  function withAgentRelay(hostAgentPath: string | undefined): Scene {
    const scene = sceneOf();
    scene.hostAgentPath = hostAgentPath;
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {
          SSH_AUTH_SOCK: '/tmp/remote-oss-abc123/ssh-agent.sock',
          REMOTE_CONTAINERS_SOCKETS:
            '["/tmp/remote-oss-abc123/ssh-agent.sock"]',
        },
        kinds: [],
        dispose: () => undefined,
      },
    };
    return scene;
  }

  it('F-1003 AC-1, AC-20, 5.0 steps 3 and 5: with a host agent the relay path is SSH_AUTH_SOCK and the first of REMOTE_CONTAINERS_SOCKETS, in the lifecycle runs and the extension host, and the log says what it forwards to', async () => {
    const scene = withAgentRelay('/run/user/1000/agent.sock');
    const result = await connected(scene);
    const variables =
      '{"REMOTE_CONTAINERS_SOCKETS":"[\\"/tmp/remote-oss-abc123/ssh-agent.sock\\"]","SSH_AUTH_SOCK":"/tmp/remote-oss-abc123/ssh-agent.sock"}';
    deepStrictEqual(
      [
        result.extensionHostEnv,
        scene.lifecycleRuns.filter(entry => entry.startsWith('blocking')),
        scene.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('ssh-agent:')),
      ],
      [
        {
          ALPHA: 'probe',
          BRAVO: 'probe',
          SSH_AUTH_SOCK: '/tmp/remote-oss-abc123/ssh-agent.sock',
          REMOTE_CONTAINERS_SOCKETS:
            '["/tmp/remote-oss-abc123/ssh-agent.sock"]',
        },
        [`blocking ${variables}`],
        [
          'ssh-agent: SSH_AUTH_SOCK in container (/tmp/remote-oss-abc123/ssh-agent.sock) forwarded to local host (/run/user/1000/agent.sock).',
        ],
      ],
    );
  });

  it('F-1003 AC-4, AC-8, 6.1 step 3: with no host agent SSH_AUTH_SOCK is not given, the socket is still listed first in REMOTE_CONTAINERS_SOCKETS, and nothing says it forwards', async () => {
    const scene = withAgentRelay(undefined);
    const result = await connected(scene);
    deepStrictEqual(
      [
        result.extensionHostEnv,
        scene.sink.lines.filter(line => line.message.startsWith('ssh-agent:')),
      ],
      [
        {
          ALPHA: 'probe',
          BRAVO: 'probe',
          REMOTE_CONTAINERS_SOCKETS:
            '["/tmp/remote-oss-abc123/ssh-agent.sock"]',
        },
        [],
      ],
    );
  });

  it('F-1003 AC-15, AC-16, 5.0 step 4: a machine with a known_hosts file has it copied once, whatever the agent, and one with none runs no copy', async () => {
    const withFile = sceneOf();
    withFile.hostKnownHosts = Buffer.from('host key\n');
    const without = sceneOf();
    await connected(withFile);
    await connected(without);
    deepStrictEqual(
      [
        withFile.knownHostsScripts.length,
        withFile.knownHostsScripts[0]?.includes(
          Buffer.from('host key\n').toString('base64'),
        ),
        without.knownHostsScripts.length,
      ],
      [1, true, 0],
    );
  });

  /** The info lines of a connect, which say the Git credential helper is not enabled. */
  function notEnabledLines(scene: Scene): string[] {
    return scene.sink.lines
      .filter(line => line.level === 'info')
      .map(line => line.message)
      .filter(message => message.includes('credential helper'));
  }

  it('brief-personalization §5 (card containers-181): phase E reads the container’s machine settings file under the server’s data folder, once', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(
      scene.machineReads.map(script =>
        script.includes('/home/node/.server/data/Machine/settings.json'),
      ),
      [true],
    );
  });

  it('brief-personalization §5 (card containers-181): a container’s none, or the user’s, is logged as the helper not enabled; the default says nothing', async () => {
    const byContainer = sceneOf();
    byContainer.machineSettingsFile =
      '{"dev.containers.gitCredentialHelperConfigLocation": "none"}';
    byContainer.personalization.gitCredentialHelperConfigLocation = 'global';
    await connected(byContainer);
    const byUser = sceneOf();
    byUser.personalization.gitCredentialHelperConfigLocation = 'none';
    await connected(byUser);
    const byDefault = sceneOf();
    await connected(byDefault);
    deepStrictEqual([byContainer, byUser, byDefault].map(notEnabledLines), [
      ['the Git credential helper is not enabled'],
      ['the Git credential helper is not enabled'],
      [],
    ]);
  });

  it('brief-personalization §5 (card containers-181): a machine settings file that cannot be read is logged at warn, and the user’s values apply', async () => {
    const scene = sceneOf();
    scene.machineReadStatus = 2;
    scene.personalization.gitCredentialHelperConfigLocation = 'none';
    await connected(scene);
    deepStrictEqual(
      [
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        notEnabledLines(scene),
      ],
      [
        [
          "the container's machine settings were not read: settings file not read (exit 2)",
        ],
        ['the Git credential helper is not enabled'],
      ],
    );
  });

  it('brief-personalization §2 (#2086): a relay host that does not start is logged at warn, and the connect goes on with no relay variables', async () => {
    const scene = sceneOf();
    scene.relayHostStart = {kind: 'failed', detail: 'no node'};
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.sink.lines
          .filter(line => line.level === 'warn')
          .map(line => line.message),
        scene.lifecycleRuns[2],
        result.extensionHostEnv,
      ],
      [
        ['the relay host did not start: no node'],
        'blocking {}',
        {ALPHA: 'probe', BRAVO: 'probe'},
      ],
    );
  });

  it('brief-personalization §2 (#2086): the relay host lives as long as the connection: a connect that fails after phase E ends it, a held one keeps it until it is given back', async () => {
    const failing = sceneOf();
    failing.blockingResult = {
      kind: 'lifecycleFailed',
      hook: 'onCreateCommand',
      part: undefined,
      message: 'exit 1',
      containerId: 'c1',
      foundContainerId: 'c1',
    };
    await failing.connector.connect(inputOf(PAYLOAD));
    const held = sceneOf();
    await connected(held);
    const whileHeld = held.relayHostsEnded;
    held.connector.cancel();
    deepStrictEqual(
      [failing.relayHostsEnded, whileHeld, held.relayHostsEnded],
      [1, 0, 1],
    );
  });
});

describe('the connector and display forwarding (card containers-184)', () => {
  /** The configuration of a window whose `devcontainer.json` holds `own`. */
  function configurationWith(
    own: Record<string, unknown>,
  ): Scene['configuration'] {
    return {
      kind: 'configuration',
      configuration: {name: 'Proj', ...own},
      workspaceFolder: '/workspaces/proj',
      workspaceMount: undefined,
      mergedConfiguration: undefined,
    };
  }

  it('F-1008 AC-7, AC-28: the relay kinds are asked for with the containerEnv of the window’s configuration', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({
      containerEnv: {DISPLAY: ':5', OTHER: 'x'},
    });
    await connected(scene);
    deepStrictEqual(scene.relayKindsAsked, [{DISPLAY: ':5', OTHER: 'x'}]);
  });

  it('F-1008 AC-1: a configuration that sets no containerEnv asks for the kinds with none', async () => {
    const scene = sceneOf();
    await connected(scene);
    deepStrictEqual(scene.relayKindsAsked, [{}]);
  });

  it('F-1008 AC-2, AC-14: a container the connect creates gets the display mounts, asked for with whether the engine is the machine’s own', async () => {
    const own = sceneOf();
    own.displayMounts = [
      'type=bind,source=/run/w,target=/tmp/vscode-wayland-a.sock',
    ];
    await connected(own);
    const remote = sceneOf();
    await remote.connector.connect(
      inputOf(devContainerPayloadOf({...FOLDER, host: 'tcp://10.0.0.5:2375'})),
    );
    deepStrictEqual(
      [
        own.prepared.map(request => request.extraMounts),
        own.displayMountsAsked,
        remote.displayMountsAsked,
      ],
      [[own.displayMounts], [true], [false]],
    );
  });

  it('F-1008 AC-2, AC-18: a container that carries the Wayland mount gets the wiring: the lifecycle commands and the extension host see WAYLAND_DISPLAY and XDG_RUNTIME_DIR', async () => {
    const scene = sceneOf();
    scene.outcome = () =>
      Promise.resolve({...READY, waylandTarget: '/tmp/vscode-wayland-ab.sock'});
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.lifecycleRuns.find(entry => entry.startsWith('blocking ')),
        result.extensionHostEnv.WAYLAND_DISPLAY,
        result.extensionHostEnv.XDG_RUNTIME_DIR,
        scene.waylandScripts.length,
      ],
      [
        'blocking {"WAYLAND_DISPLAY":"vscode-wayland-ab.sock","XDG_RUNTIME_DIR":"/tmp/user/1000"}',
        'vscode-wayland-ab.sock',
        '/tmp/user/1000',
        1,
      ],
    );
  });

  it('F-1008 AC-8: a configuration that names its own WAYLAND_DISPLAY gets no wiring, though the container carries the mount', async () => {
    const scene = sceneOf();
    scene.configuration = configurationWith({
      containerEnv: {WAYLAND_DISPLAY: 'mine'},
    });
    scene.outcome = () =>
      Promise.resolve({...READY, waylandTarget: '/tmp/vscode-wayland-ab.sock'});
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.waylandScripts.length,
        'WAYLAND_DISPLAY' in result.extensionHostEnv,
        'XDG_RUNTIME_DIR' in result.extensionHostEnv,
      ],
      [0, false, false],
    );
  });

  it('F-1008 AC-20, AC-4: a container without the Wayland mount gets no wiring', async () => {
    const scene = sceneOf();
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.waylandScripts.length,
        'WAYLAND_DISPLAY' in result.extensionHostEnv,
      ],
      [0, false],
    );
  });

  it('F-1008 AC-33: a wiring script that fails leaves the session with no Wayland variables, and the connect goes on', async () => {
    const scene = sceneOf();
    scene.waylandStatus = 5;
    scene.outcome = () =>
      Promise.resolve({...READY, waylandTarget: '/tmp/vscode-wayland-ab.sock'});
    const result = await connected(scene);
    deepStrictEqual(
      [
        scene.waylandScripts.length,
        'WAYLAND_DISPLAY' in result.extensionHostEnv,
      ],
      [1, false],
    );
  });
});
