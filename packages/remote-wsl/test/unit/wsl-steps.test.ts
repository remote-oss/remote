import {deepStrictEqual} from 'node:assert';
import type {ConnectPhase, Failed} from 'lib-authority';
import type {HostChannel, ScriptOutcome, ScriptRequest} from 'lib-host';
import type {Logger} from 'lib-log';
import type {ProductProfile} from 'lib-product';
import {wslPolicy} from 'lib-server';
import type {
  ProbedHost,
  probe,
  ScriptParameters,
  startOrReuse,
  StartOutcome,
} from 'lib-server';
import {
  engineFailure,
  type MatchedDistro,
} from '../../src/connect/connect-engine.ts';
import {
  READY_SECONDS,
  transferPhaseOf,
  wslParametersOf,
  wslStepsOf,
  type WslStepsEnvironment,
} from '../../src/connect/wsl-steps.ts';
import type {
  ensureServer,
  EnsureServerOutcome,
} from '../../src/server/ensure-server.ts';

const PROFILE: ProductProfile = {
  applicationName: 'wslfixture',
  version: '9.8.7',
  commit: 'abc123',
  quality: 'stable',
  release: '',
  serverApplicationName: 'wslfixture-server',
  serverDataFolderName: '.wslfixture-server',
  dataFolderName: '.wslfixture',
  tunnelApplicationName: 'wslfixture-tunnel',
  urlProtocol: 'wslfixture',
  serverDownloadRedirectHosts: [],
  serverDownloadUrlTemplate: '',
  cliDownloadUrlTemplate: '',
  updateUrl: '',
  downloadUrl: '',
  serverLicense: [],
  serverLicenseUrl: '',
};

const HOST: ProbedHost = {
  operatingSystem: 'linux',
  architecture: 'x64',
  libc: 'glibc',
  release: 'ubuntu',
  prettyName: 'Ubuntu',
  home: '/home/user',
  temporaryFolder: '/tmp',
  loginShell: '/bin/bash',
  tools: ['wget'],
  busyboxWget: false,
  sshAuthSock: '',
  display: '',
  installed: false,
  installFolder: '/home/user/.wslfixture-server/bin/abc123',
  treeComplete: false,
};

const FOLDER = '/home/user/.wslfixture-server/bin/abc123';

const UBUNTU: MatchedDistro = {
  kind: 'match',
  registeredName: 'Ubuntu',
  version: 2,
  isDefault: true,
};

const NEVER = new AbortController().signal;

const TITLE = 'Starting VS Code in WSL (Ubuntu)';

/** A logger that keeps its info lines. */
function loggerInto(lines: string[]): Logger {
  function none(): void {
    return undefined;
  }
  return {
    trace: none,
    debug: none,
    info: (line: string) => {
      lines.push(line);
    },
    warn: none,
    error: none,
  } as unknown as Logger;
}

/** A channel whose every script prints `printed` and ends with `outcome`; each request is kept. */
function channelAnswering(
  requests: ScriptRequest[],
  printed: readonly string[] = [],
  outcome: ScriptOutcome = {kind: 'exited', status: 0},
): HostChannel {
  return {
    runScript: (request, onLine) => {
      requests.push(request);
      for (const line of printed) {
        onLine(line);
      }
      return Promise.resolve(outcome);
    },
    copyToHost: () => Promise.reject(new Error('not asked')),
    identity: () => 'Ubuntu',
    platformHint: () => 'linux',
    clientPathOnHost: localFile => Promise.resolve(localFile),
  };
}

/** What the steps of one scene did. */
interface Scene {
  steps: ReturnType<typeof wslStepsOf>;
  probed: ScriptParameters[];
  started: Array<Parameters<typeof startOrReuse>>;
  ensured: Array<Parameters<typeof ensureServer>>;
  requests: ScriptRequest[];
  phases: ConnectPhase[];
  lines: string[];
}

/** The steps of one connect with stand-in operations, each answering as `answers` says. */
function scene(
  answers: {
    probed?: Awaited<ReturnType<typeof probe>>;
    ensured?: EnsureServerOutcome;
    started?: StartOutcome;
    printed?: readonly string[];
    scriptOutcome?: ScriptOutcome;
    settings?: WslStepsEnvironment['settings'];
  } = {},
): Scene {
  const probed: ScriptParameters[] = [];
  const started: Array<Parameters<typeof startOrReuse>> = [];
  const ensured: Array<Parameters<typeof ensureServer>> = [];
  const requests: ScriptRequest[] = [];
  const phases: ConnectPhase[] = [];
  const lines: string[] = [];
  const channel = channelAnswering(
    requests,
    answers.printed,
    answers.scriptOutcome,
  );
  const environment: WslStepsEnvironment = {
    profile: PROFILE,
    commit: 'abc123',
    settings: answers.settings ?? {
      scriptLessStartup: false,
      polling: undefined,
      pollingInterval: undefined,
      useShellEnvironment: true,
    },
    override: undefined,
    windowsHome: 'C:\\Users\\user',
    clientFolder: 'C:\\Temp',
    channelOf: () => channel,
    server: Object.create(null) as WslStepsEnvironment['server'],
    phase: phase => {
      phases.push(phase);
    },
    logger: loggerInto(lines),
    now: () => 1700000000000,
    operations: {
      probe: (...input) => {
        probed.push(input[1]);
        return Promise.resolve(answers.probed ?? {kind: 'probed', host: HOST});
      },
      ensureServer: (...input) => {
        ensured.push(input);
        input[1].onPhase({kind: 'progress', step: 'unpack', percent: 50});
        return Promise.resolve(
          answers.ensured ?? {
            kind: 'installed',
            installFolder: FOLDER,
            acceptanceFlag: false,
            fromCache: false,
          },
        );
      },
      startOrReuse: (...input) => {
        started.push(input);
        return Promise.resolve(
          answers.started ?? {
            kind: 'started',
            server: {
              endpoint: {kind: 'port', port: 33000},
              processId: 812,
              connectionToken: 'server-token',
              reused: false,
            },
            notices: [],
          },
        );
      },
    },
  };
  return {
    steps: wslStepsOf(environment, () => TITLE),
    probed,
    started,
    ensured,
    requests,
    phases,
    lines,
  };
}

/** Runs the probe, then the server step, of `current`. */
async function ensureAfterProbe(
  current: Scene,
): Promise<Awaited<ReturnType<Scene['steps']['ensureServer']>>> {
  await current.steps.probe(UBUNTU, NEVER);
  return current.steps.ensureServer(UBUNTU, NEVER);
}

describe('remote-wsl connect steps in the distro (card #5226)', () => {
  it('F-6304 BR-12, BR-14 (§3): the probe runs with the WSL parameters: host proxy, no telemetry, wget only, the ready wait over the watchdog’s silence', async () => {
    const current = scene();
    await current.steps.probe(UBUNTU, NEVER);
    const [parameters] = current.probed;
    deepStrictEqual(
      [
        parameters?.dataFolderName,
        parameters?.launcher,
        parameters?.commit,
        parameters?.downloader,
        parameters?.alpineProbe,
        parameters?.start.useHostProxy,
        parameters?.start.disableTelemetry,
        parameters?.start.requirementsHelper,
        parameters?.start.readySeconds,
        parameters?.environmentSetup,
      ],
      [
        '.wslfixture-server',
        'bin/wslfixture-server',
        'abc123',
        {useConfigurationFiles: false, wgetOnly: true, timeoutSeconds: 1800},
        true,
        true,
        true,
        true,
        READY_SECONDS,
        '/.wslfixture-server/server-env-setup',
      ],
    );
  });

  it('F-6303 BR-2: a policy with no setup file gives the scripts none to source', () => {
    deepStrictEqual(
      wslParametersOf(
        {profile: PROFILE, commit: 'abc123', now: () => 0},
        wslPolicy({scriptLessStartup: false, environmentSetupPath: undefined}),
        {licenceAccepted: false, fileWatcherPollingMilliseconds: 0},
      ).environmentSetup,
      '',
    );
  });

  it('F-6302 (§2): a probe that fails gives its kind, and the log names it', async () => {
    const current = scene({
      probed: {
        kind: 'failed',
        failure: {kind: 'unsupportedPlatform', reported: 'sunos'},
      },
    });
    deepStrictEqual(
      [await current.steps.probe(UBUNTU, NEVER), current.lines],
      [
        engineFailure('unsupportedPlatform'),
        ['the probe failed: unsupportedPlatform'],
      ],
    );
  });

  it('F-6303 BR-2 (§3): the server step uses the probed home for the setup file and the script-less setting for the mode, and shows the unpack', async () => {
    const current = scene({
      settings: {
        scriptLessStartup: true,
        polling: undefined,
        pollingInterval: undefined,
        useShellEnvironment: true,
      },
    });
    const ready = await ensureAfterProbe(current);
    const [input, dependencies] = current.ensured[0] ?? [];
    deepStrictEqual(
      [
        ready,
        input?.host,
        dependencies?.policy.environmentSetup,
        dependencies?.policy.installMode,
        current.phases,
      ],
      [
        {
          kind: 'ready',
          installFolder: FOLDER,
          acceptanceFlag: false,
          installedBefore: false,
        },
        HOST,
        '/home/user/.wslfixture-server/server-env-setup',
        'stepwise',
        [
          {
            name: 'unpackingPercent',
            progressTitle: TITLE,
            percent: 50,
            barPosition: 23,
          },
        ],
      ],
    );
  });

  it('F-7902 rules 7 and 9 (§2): each outcome of the server step that is no server is its failure', async () => {
    const outcomes: unknown[] = [];
    for (const ensured of [
      {
        kind: 'noSource',
        applicationName: 'wslfixture',
        settingKey: 'remote.WSL.serverDownloadUrlTemplate',
      },
      {
        kind: 'invalidTemplate',
        settingKey: 'remote.WSL.serverDownloadUrlTemplate',
        problem: {kind: 'empty'},
      },
      {kind: 'licenceDeclined'},
      {kind: 'cancelled'},
      {kind: 'failed', failure: {kind: 'serverDownload', detail: 'HTTP 404'}},
    ] as EnsureServerOutcome[]) {
      outcomes.push(await ensureAfterProbe(scene({ensured})));
    }
    deepStrictEqual(outcomes, [
      engineFailure('noServerSource'),
      engineFailure('invalidServerTemplate'),
      engineFailure('licenceDeclined', {userAlreadyNotified: true}),
      engineFailure('cancelled', {silent: true}),
      engineFailure('serverDownload'),
    ]);
  });

  it('F-6304 BR-15 (§3): a reused server whose licence record is there starts with the switch; one without it, or whose record cannot be read, without', async () => {
    const reused: EnsureServerOutcome = {
      kind: 'reused',
      installFolder: FOLDER,
      acceptanceFlag: false,
    };
    const flags: unknown[] = [];
    for (const printed of [['present'], ['absent'], ['garbled']]) {
      const current = scene({ensured: reused, printed});
      const ready = await ensureAfterProbe(current);
      flags.push([
        'acceptanceFlag' in ready ? ready.acceptanceFlag : 'failed',
        'installedBefore' in ready ? ready.installedBefore : 'failed',
        current.requests[0]?.environment,
      ]);
    }
    deepStrictEqual(flags, [
      [true, true, {RECORD: `${FOLDER}/licence-accepted`}],
      [false, true, {RECORD: `${FOLDER}/licence-accepted`}],
      [false, true, {RECORD: `${FOLDER}/licence-accepted`}],
    ]);
  });

  it('F-6304 BR-15 (§3): a reused server whose licence applied this time reads no record', async () => {
    const current = scene({
      ensured: {kind: 'reused', installFolder: FOLDER, acceptanceFlag: true},
    });
    const ready = await ensureAfterProbe(current);
    deepStrictEqual(
      ['acceptanceFlag' in ready && ready.acceptanceFlag, current.requests],
      [true, []],
    );
  });

  it('F-6304 BR-15 (§3): a server installed after the licence dialog writes the record in its folder; one installed without it writes none', async () => {
    const accepted = scene({
      ensured: {
        kind: 'installed',
        installFolder: FOLDER,
        acceptanceFlag: true,
        fromCache: true,
      },
    });
    const plain = scene();
    await ensureAfterProbe(accepted);
    await ensureAfterProbe(plain);
    deepStrictEqual(
      [accepted.requests.map(each => each.environment), plain.requests],
      [[{RECORD: `${FOLDER}/licence-accepted`}], []],
    );
  });

  it('F-6304 BR-15 (§3): a licence record that cannot be written is logged, and the server still starts with the switch', async () => {
    const current = scene({
      ensured: {
        kind: 'installed',
        installFolder: FOLDER,
        acceptanceFlag: true,
        fromCache: false,
      },
      scriptOutcome: {kind: 'exited', status: 1},
    });
    const ready = await ensureAfterProbe(current);
    deepStrictEqual(
      ['acceptanceFlag' in ready && ready.acceptanceFlag, current.lines],
      [
        true,
        [
          `the licence record ${FOLDER}/licence-accepted was not written (the script ended with 1)`,
        ],
      ],
    );
  });

  it('F-6304 BR-15, F-6601 (§3): the start passes the licence switch of the server step and the polling a WSL 1 distro asks for, on a loopback port the server picks', async () => {
    const current = scene({
      settings: {
        scriptLessStartup: false,
        polling: true,
        pollingInterval: undefined,
        useShellEnvironment: true,
      },
    });
    const wslOne: MatchedDistro = {...UBUNTU, version: 1};
    await current.steps.probe(wslOne, NEVER);
    await current.steps.ensureServer(wslOne, NEVER);
    const outcome = await current.steps.start(
      wslOne,
      {installFolder: FOLDER, acceptanceFlag: true, installedBefore: false},
      NEVER,
    );
    const [, parameters, options] = current.started[0] ?? [];
    deepStrictEqual(
      [
        outcome,
        parameters?.start.licenceAccepted,
        options?.licenceAccepted,
        options?.fileWatcherPollingMilliseconds,
        options?.bindHost,
        options?.portRange,
        options?.readySeconds,
        current.lines,
      ],
      [
        {
          kind: 'started',
          port: 33000,
          processId: 812,
          connectionToken: 'server-token',
        },
        true,
        true,
        5000,
        '127.0.0.1',
        '0',
        READY_SECONDS,
        ['server listening on 127.0.0.1:33000 in the distro'],
      ],
    );
  });

  it('F-6208 7.E1 (§5): a start that fails is serverStartFailed, a missing prerequisite prerequisiteMissing, others keep their kind; a socket is a failed start', async () => {
    const outcomes: unknown[] = [];
    for (const started of [
      {kind: 'failed', failure: {kind: 'serverStart'}},
      {
        kind: 'failed',
        failure: {kind: 'prerequisitesMissing', detail: 'glibc'},
      },
      {kind: 'failed', failure: {kind: 'retriesExhausted', attempts: 3}},
      {
        kind: 'started',
        server: {
          endpoint: {kind: 'socket', path: '/tmp/server.sock'},
          processId: 1,
          connectionToken: 'token',
          reused: false,
        },
        notices: [],
      },
    ] as StartOutcome[]) {
      const current = scene({started});
      await ensureAfterProbe(current);
      outcomes.push(
        await current.steps.start(
          UBUNTU,
          {
            installFolder: FOLDER,
            acceptanceFlag: false,
            installedBefore: false,
          },
          NEVER,
        ),
      );
    }
    deepStrictEqual(outcomes, [
      engineFailure('serverStartFailed'),
      engineFailure('prerequisiteMissing'),
      engineFailure('retriesExhausted'),
      engineFailure('serverStartFailed'),
    ]);
  });

  it('the server step before a probe, and a start before the server step, fail without running anything', async () => {
    const current = scene();
    const ready = {
      installFolder: FOLDER,
      acceptanceFlag: false,
      installedBefore: false,
    };
    const outcomes: Array<Failed | object> = [
      await current.steps.ensureServer(UBUNTU, NEVER),
      await current.steps.start(UBUNTU, ready, NEVER),
    ];
    deepStrictEqual(
      [outcomes, current.ensured.length, current.started.length],
      [
        [engineFailure('probeFailed'), engineFailure('serverStartFailed')],
        0,
        0,
      ],
    );
  });

  it('F-6208 7.E3 (reading-2348-node-check): the node check asks whether <installFolder>/node is executable, and only an exit of 0 says yes', async () => {
    const answers: unknown[] = [];
    for (const scriptOutcome of [
      {kind: 'exited', status: 0},
      {kind: 'exited', status: 1},
      {kind: 'failed', failure: {kind: 'spawnFailed', detail: 'gone'}},
    ] as ScriptOutcome[]) {
      const current = scene({scriptOutcome});
      answers.push([
        await current.steps.nodeExecutable(UBUNTU, FOLDER, NEVER),
        current.requests[0]?.environment,
      ]);
    }
    const environment = {REMOTE_OSS_SERVER_NODE: `${FOLDER}/node`};
    deepStrictEqual(answers, [
      [true, environment],
      [false, environment],
      [false, environment],
    ]);
  });

  it('F-6301 5.0 (§2): the transfer’s phases are the connect’s stages; its in-distro download has none of its own until its percent', () => {
    deepStrictEqual(
      [
        transferPhaseOf({kind: 'downloadingLocally'}, TITLE)?.name,
        transferPhaseOf({kind: 'copying'}, TITLE)?.name,
        transferPhaseOf({kind: 'installing'}, TITLE)?.name,
        transferPhaseOf(
          {kind: 'progress', step: 'download', percent: 30},
          TITLE,
        ),
        transferPhaseOf({kind: 'downloading'}, TITLE),
      ],
      [
        'downloadingLocally',
        'unpackingServer',
        'installing',
        {
          name: 'downloadingInDistro',
          progressTitle: TITLE,
          percent: 30,
          barPosition: 1,
        },
        undefined,
      ],
    );
  });
});
