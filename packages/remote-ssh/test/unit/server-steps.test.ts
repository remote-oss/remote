import {deepStrictEqual, rejects, strictEqual} from 'node:assert';
import {RecordingChannel} from 'lib-host/testing/recording-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  cliNotUsedLine,
  createServerSteps,
  type ServerStepDependencies,
} from '../../src/pipeline/server-steps.ts';
import type {ConnectInput} from '../../src/pipeline/steps.ts';
import {
  type ProbedHost,
  type RelayRequest,
  type RelaySink,
  type ServerPolicyRecord,
  SSH_POLICY,
  sshPolicyFor,
} from 'lib-server';
import {
  BOOTSTRAP_ARCHIVE,
  channelAnswering,
  dependencies,
  HOST,
  leaseOn,
  lines,
  modalAnswering,
  PROFILE,
  settingsWith,
  storeOf,
} from './server-steps.fixture.ts';

const INPUT: ConnectInput = {
  target: {kind: 'plain', text: 'devbox'},
  rawHostString: 'devbox',
  attempt: 1,
  isReconnection: false,
  windowId: 'window-1',
  windowWorkspace: undefined,
};

const NEVER_CANCELLED = new AbortController().signal;

/** The check message each target string id gives, in English, as the log names it. */
const TARGET_MESSAGES = {
  S119: 'SSH host name cannot begin with',
  S120: 'SSH host name cannot include the character',
  S121: 'SSH user name cannot begin with',
  S122: 'SSH user name cannot include the character',
} as const;

/** The failure the target check gives the validate step, for a row to compare: the reason for the dialog and the check message for the log. */
function targetFailure(
  stringId: 'S119' | 'S120' | 'S121' | 'S122',
  character: string,
) {
  return {
    kind: 'failed',
    failure: {
      kind: 'invalidSetting',
      reason: {id: stringId, values: [character]},
      logDetail: `${TARGET_MESSAGES[stringId]} ${character}`,
      hints: [
        {
          status: 'InvalidHostName',
          message: 'Error: InvalidHostName',
          details: {text: `${TARGET_MESSAGES[stringId]} ${character}`},
          mitigations: [],
          resources: [],
        },
      ],
    },
  };
}

const PROBE_FACTS = [
  'host.os=linux',
  'host.arch=x64',
  'host.libc=glibc',
  'host.release=debian',
  'host.home=/home/alex',
  'host.tmp=/tmp',
  'host.shell=/bin/sh',
  'host.tool.tar=yes',
  'host.tool.wget=yes',
  'host.tool.curl=no',
  'host.tool.unzip=no',
  'host.tool.flock=yes',
  'host.wgetBusybox=no',
  'host.sshAuthSock=',
  'host.display=',
  'server.installDir=/home/alex/.fixture-server/bin/abc123',
  'server.installed=no',
];

const STARTED = lines(
  'Ok',
  'server.port=4321',
  'server.pid=77',
  'server.token=abcdefghijklmnopqrstuvwxyz012345',
);

describe('the server steps: probe', () => {
  it('asks the host over the lease and reads what it reports', async () => {
    const steps = createServerSteps(dependencies());
    const outcome = await steps.probe(
      INPUT,
      leaseOn(channelAnswering(lines('Ok', ...PROBE_FACTS))),
      new AbortController().signal,
    );
    deepStrictEqual(
      outcome.kind === 'probed'
        ? [outcome.host.operatingSystem, outcome.host.home]
        : outcome,
      ['linux', '/home/alex'],
    );
  });

  it('passes a platform the host cannot run as the probe failure', async () => {
    const steps = createServerSteps(dependencies());
    const outcome = await steps.probe(
      INPUT,
      leaseOn(
        channelAnswering(lines('UnsupportedPlatform', 'host.os=FreeBSD')),
      ),
      new AbortController().signal,
    );
    deepStrictEqual(outcome, {
      kind: 'failed',
      failure: {kind: 'unsupportedPlatform', reported: 'FreeBSD'},
    });
  });
});

describe('the server steps: maintain', () => {
  /** The script the step sent to a host that answered `Ok`, and the outcome. */
  async function maintained(action: 'kill' | 'uninstall') {
    const channel = channelAnswering(lines('Ok'));
    const outcome = await createServerSteps(dependencies()).maintain(
      INPUT,
      leaseOn(channel),
      action,
      new AbortController().signal,
    );
    const call = channel.calls[0];
    return {
      outcome,
      script: call?.operation === 'runScript' ? call.request.script : '',
    };
  }

  it('F-2411.BR-1: a kill runs the kill script over the lease, which is done on Ok', async () => {
    deepStrictEqual((await maintained('kill')).outcome, {kind: 'done'});
  });

  it('F-2412.BR-1: an uninstall runs the uninstall script over the lease, which is done on Ok', async () => {
    deepStrictEqual((await maintained('uninstall')).outcome, {kind: 'done'});
  });

  it('F-2411.BR-4: the kill script removes the install folder and keeps the data folder', async () => {
    strictEqual(
      (await maintained('kill')).script.includes('rm -rf "${DATA_DIR:?}/bin"'),
      true,
    );
  });

  it('F-2412.BR-3: the uninstall script removes the data folder', async () => {
    const {script} = await maintained('uninstall');
    deepStrictEqual(
      [
        script.includes('rm -rf "${DATA_DIR:?}"\n'),
        script.includes('rm -rf "${DATA_DIR:?}/bin"'),
      ],
      [true, false],
    );
  });
});

/**
 * Whether the script `runStep` sends runs in the held server's folder: for a data folder given, and for none, when it runs
 * in the settings' folder.
 */
async function runsInHeldFolder(
  runStep: (
    channel: ReturnType<typeof channelAnswering>,
    dataFolder: string | undefined,
  ) => Promise<unknown>,
): Promise<boolean[]> {
  async function rootOf(dataFolder: string | undefined): Promise<boolean> {
    const channel = channelAnswering(lines('Ok'));
    await runStep(channel, dataFolder);
    const call = channel.calls[0];
    return (
      call?.operation === 'runScript' &&
      call.request.script.includes("INSTALL_ROOT='/srv/held'")
    );
  }
  return [await rootOf('/srv/held/.server-data'), await rootOf(undefined)];
}

describe('the server steps: the held server', () => {
  /** The script a step sent to a host that answered with `answer`, and the outcome. */
  async function heldIn(
    answer: readonly string[],
  ): Promise<{outcome: unknown; script: string}> {
    const channel = channelAnswering(answer);
    const outcome = await createServerSteps(dependencies()).heldServer(
      INPUT,
      leaseOn(channel),
      HOST,
      '/srv/held/.server-data',
      new AbortController().signal,
    );
    const call = channel.calls[0];
    return {
      outcome,
      script: call?.operation === 'runScript' ? call.request.script : '',
    };
  }

  it("ruling-2995-held-server: the check runs in the record's data folder, not the settings', and reads the port", async () => {
    const {outcome, script} = await heldIn(
      lines('Ok', 'server.alive=yes', 'server.port=4321'),
    );
    deepStrictEqual(
      [
        outcome,
        script.includes("INSTALL_ROOT='/srv/held'"),
        script.includes("DATA_FOLDER='.server-data'"),
      ],
      [{kind: 'alive', port: 4321}, true, true],
    );
  });

  it("ruling-2995-takeup-cleanup: a clean-up given a data folder runs there, and without one in the settings' folder", async () => {
    deepStrictEqual(
      await runsInHeldFolder((channel, dataFolder) =>
        createServerSteps(dependencies()).maintain(
          INPUT,
          leaseOn(channel),
          'cleanup',
          new AbortController().signal,
          HOST,
          dataFolder,
        ),
      ),
      [true, false],
    );
  });
});

describe('the server steps: the default extensions', () => {
  it("ruling-2995-takeup-cleanup (1): the install of the default extensions runs in a given data folder, and without one in the settings' folder", async () => {
    deepStrictEqual(
      await runsInHeldFolder((channel, dataFolder) =>
        createServerSteps(
          dependencies({
            settings: settingsWith({defaultExtensions: ['pub.ext']}),
          }),
        ).installExtensions(
          INPUT,
          leaseOn(channel),
          new AbortController().signal,
          dataFolder,
        ),
      ),
      [true, false],
    );
  });
});

describe('the server steps: the archive the CLI may delegate (F-2403 AC-25)', () => {
  const SINK: RelaySink = {start: () => undefined, write: () => undefined};

  it('F-2403 AC-25: before a plan, and after a plan that resolved no source, there is no archive', () => {
    const steps = createServerSteps(dependencies({override: undefined}));
    const before = steps.delegatedArchive(INPUT, NEVER_CANCELLED);
    steps.plan(INPUT, HOST);
    deepStrictEqual(
      [before, steps.delegatedArchive(INPUT, NEVER_CANCELLED)],
      [undefined, undefined],
    );
  });

  it("F-2403 AC-25: the archive is the plan's address, relayed with its redirect rule and the client download's bounds", async () => {
    const requests: RelayRequest[] = [];
    const sinks: RelaySink[] = [];
    const percents: number[] = [];
    const steps = createServerSteps(
      dependencies({
        download: {
          download: () => Promise.reject(new Error('not downloaded')),
          relay: (request, sink) => {
            requests.push(request);
            sinks.push(sink);
            request.onPercent(100);
            return Promise.resolve({kind: 'relayed'});
          },
        },
      }),
    );
    steps.plan(INPUT, HOST);
    const archive = steps.delegatedArchive(INPUT, NEVER_CANCELLED);
    const outcome = await archive?.relay(SINK, percent => {
      percents.push(percent);
    });
    deepStrictEqual(
      [
        archive?.address,
        outcome,
        requests.map(request => [
          request.address,
          request.redirect,
          request.deadlineMilliseconds,
          request.stallMilliseconds,
        ]),
        sinks,
        percents,
      ],
      [
        'https://example.invalid/server-linux-x64-abc123.tar.gz',
        {kind: 'relayed'},
        [
          [
            'https://example.invalid/server-linux-x64-abc123.tar.gz',
            {kind: 'any'},
            60_000,
            SSH_POLICY.downloadStallMilliseconds,
          ],
        ],
        [SINK],
        [100],
      ],
    );
  });
});

describe('the server steps: plan', () => {
  it('downloads from the address the override gives, for the host platform', () => {
    const steps = createServerSteps(dependencies());
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? [result.plan.address, result.plan.installFolder]
        : result,
      [
        'https://example.invalid/server-linux-x64-abc123.tar.gz',
        '/home/alex/.fixture-server/bin/abc123',
      ],
    );
  });

  it("server-22: the download plan carries the resolution's redirect rule", () => {
    const steps = createServerSteps(
      dependencies({
        override: undefined,
        profile: {
          ...PROFILE,
          serverDownloadUrlTemplate:
            'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
          serverDownloadRedirectHosts: ['cdn.product.invalid'],
        },
      }),
    );
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? result.plan.redirect
        : result,
      {
        kind: 'hosts',
        hosts: ['product.invalid', 'cdn.product.invalid'],
        settingKey: 'remote.SSH.serverDownloadRedirectHosts',
      },
    );
  });

  it('card #3738: the user’s redirect hosts join the rule of a product template, the table and the override stays any', () => {
    const templated = {
      ...PROFILE,
      serverDownloadUrlTemplate:
        'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
    };
    const redirects = [
      dependencies({
        override: undefined,
        profile: templated,
        redirectHosts: ['Mirror.Example.net', 'https://bad.example.net'],
      }),
      dependencies({redirectHosts: ['mirror.example.net']}),
    ].map(each => {
      const result = createServerSteps(each).plan(INPUT, HOST);
      return 'plan' in result && result.plan.kind === 'download'
        ? result.plan.redirect
        : result;
    });
    deepStrictEqual(redirects, [
      {
        kind: 'hosts',
        hosts: ['product.invalid', 'mirror.example.net'],
        settingKey: 'remote.SSH.serverDownloadRedirectHosts',
      },
      {kind: 'any'},
    ]);
  });

  it('card #3738: the plan logs the hosts the list adds and warns once of an entry that is no host name', () => {
    const sink = new MemorySink();
    createServerSteps(
      dependencies({
        override: undefined,
        profile: {
          ...PROFILE,
          serverDownloadUrlTemplate:
            'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
        },
        redirectHosts: ['mirror.example.net', 'https://bad.example.net'],
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
      }),
    ).plan(INPUT, HOST);
    deepStrictEqual(
      sink.lines
        .filter(line => line.message.includes('serverDownloadRedirectHosts'))
        .map(line => [line.level, line.message]),
      [
        [
          'warn',
          'remote.SSH.serverDownloadRedirectHosts ignores https://bad.example.net: not a host name',
        ],
        [
          'info',
          'server download: remote.SSH.serverDownloadRedirectHosts also allows redirects to mirror.example.net',
        ],
      ],
    );
  });

  it('names the host an Alpine one when it runs musl', () => {
    const steps = createServerSteps(dependencies());
    const result = steps.plan(INPUT, {...HOST, libc: 'musl'});
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? result.plan.address
        : result,
      'https://example.invalid/server-alpine-x64-abc123.tar.gz',
    );
  });

  it('reuses the server that is installed', () => {
    const steps = createServerSteps(dependencies());
    const result = steps.plan(INPUT, {...HOST, installed: true});
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'reuse');
  });

  it('has no source when there is no override and the product names none', () => {
    const steps = createServerSteps(dependencies({override: undefined}));
    deepStrictEqual(steps.plan(INPUT, HOST), {failure: {kind: 'noSource'}});
  });

  it('reports an override that cannot be used, with the kind of the problem', () => {
    const steps = createServerSteps(
      dependencies({
        override: {
          value: 'https://example.invalid/${nothing}',
          layer: 'defaultProfileUser',
        },
      }),
    );
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'failure' in result ? result.failure.kind : result,
      'invalidOverride',
    );
  });

  it('puts the server in the folder the install path setting names', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({
          serverInstallPath: {devbox: '/data'},
          defaultExtensions: undefined,
        }),
      }),
    );
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? result.plan.installFolder
        : result,
      '/data/.fixture-server/bin/abc123',
    );
  });
});

describe('the server steps: plan, the CLI path', () => {
  const CLI_TEMPLATE =
    'https://example.invalid/cli-${os}-${arch}-${version}.tar.gz';

  /** The plan and the log lines of a plan step for a product with `cliTemplate`, planning `host` with `options`. */
  function planned(
    cliTemplate: string,
    changes: Parameters<typeof dependencies>[0] = {},
    host: typeof HOST = HOST,
    options: {direct: boolean} = {direct: false},
  ) {
    const sink = new MemorySink();
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, cliDownloadUrlTemplate: cliTemplate},
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
        ...changes,
      }),
    );
    const result = steps.plan(INPUT, host, options);
    return {result, messages: sink.lines.map(line => line.message)};
  }

  /** The log's lines about the CLI path, for a row to compare. */
  function cliPathLines(messages: string[]) {
    return messages.filter(message => message.startsWith('the CLI path'));
  }

  it('F-3902 rule 5 (ii): a product with a usable CLI template plans the CLI', () => {
    const {result} = planned(CLI_TEMPLATE);
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'cli');
  });

  it("#670 R3: a plan from the user's own template says so", () => {
    const {result} = planned(CLI_TEMPLATE, {useExecServer: false});
    deepStrictEqual('plan' in result ? result.step : result, 'override');
  });

  it('F-3902 rule 5 (i): the CLI is placed as <applicationName>-<commit> in the data folder', () => {
    const {result} = planned(CLI_TEMPLATE);
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'cli'
        ? result.plan.cliPath
        : result,
      '/home/alex/.fixture-server/fixture-abc123',
    );
  });

  it('brief §2 row 1: useExecServer off plans the direct install', () => {
    const {result} = planned(CLI_TEMPLATE, {useExecServer: false});
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('brief §2 row 1: useExecServer off logs no reason', () => {
    const {messages} = planned(CLI_TEMPLATE, {useExecServer: false});
    deepStrictEqual(cliPathLines(messages), []);
  });

  it('F-2410 AC-3: a socket-mode connect plans the direct install even when the CLI could be used', () => {
    const {result} = planned(CLI_TEMPLATE, {socketMode: () => true});
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('F-2410 AC-3: a socket-mode connect logs why the CLI was not used', () => {
    const {messages} = planned(CLI_TEMPLATE, {socketMode: () => true});
    deepStrictEqual(
      messages.filter(message => message.startsWith('the CLI path')),
      [
        'the CLI path was not used: the server listens on a socket, which the CLI does not',
      ],
    );
  });

  it('brief §2 row 2: no CLI template plans the direct install', () => {
    const {result} = planned('');
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('F-3902 AC-6: a product with no CLI template logs the line once, with the no CLI source reason', () => {
    const {messages} = planned('');
    deepStrictEqual(cliPathLines(messages), [cliNotUsedLine('noCliSource')]);
  });

  it('F-3902 AC-6: the direct plan without a CLI source carries the no CLI source note', () => {
    const {result} = planned('');
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? result.plan.notes
        : result,
      [{kind: 'cliNotUsed', reason: 'noCliSource'}],
    );
  });

  it('brief §2 row 3: a template with an unknown placeholder plans the direct install', () => {
    const {result} = planned('https://example.invalid/${platform}.tar.gz');
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('ruling-2995-takeup-mode: wherever a connect is certainly direct, its plan is the direct install; and it is not certain where the plan is the CLI', () => {
    const installed = {
      ...HOST,
      installed: true,
      installFolder: '/home/u/.server/bin/abc123',
    };
    const cases: Array<
      [string, Parameters<typeof dependencies>[0], typeof HOST]
    > = [
      [CLI_TEMPLATE, {}, HOST],
      [CLI_TEMPLATE, {useExecServer: false}, HOST],
      [CLI_TEMPLATE, {useExecServer: false}, installed],
      [CLI_TEMPLATE, {socketMode: () => true}, HOST],
      [CLI_TEMPLATE, {policy: sshPolicyFor('manualBootstrap')}, HOST],
      ['', {}, HOST],
      ['not a url ${os}', {}, HOST],
    ];
    const judged = cases.map(([template, changes, host]) => {
      const steps = createServerSteps(
        dependencies({
          profile: {...PROFILE, cliDownloadUrlTemplate: template},
          ...changes,
        }),
      );
      const result = steps.plan(INPUT, host);
      const kind = 'plan' in result ? result.plan.kind : 'failed';
      return [
        steps.certainlyDirect(INPUT, host),
        kind === 'cli' ? 'cli' : 'not the CLI',
      ];
    });
    deepStrictEqual(judged, [
      [false, 'cli'],
      [true, 'not the CLI'],
      [true, 'not the CLI'],
      [true, 'not the CLI'],
      [true, 'not the CLI'],
      [true, 'not the CLI'],
      [true, 'not the CLI'],
    ]);
  });

  it('brief §2 row 3: an unusable template is logged once, with its reason', () => {
    const {messages} = planned('not a url ${os}');
    deepStrictEqual(cliPathLines(messages), [
      'the CLI path was not used: the CLI template is unusable',
    ]);
  });

  it('brief §2 row 4: a host without a CLI build plans the direct install, logged', () => {
    const {messages} = planned(
      CLI_TEMPLATE,
      {},
      {
        ...HOST,
        architecture: 'riscv64' as typeof HOST.architecture,
      },
    );
    deepStrictEqual(cliPathLines(messages), [
      'the CLI path was not used: there is no CLI build for this host',
    ]);
  });

  it('brief §2 row 5: a CLI source under the terms plans the direct install, logged', () => {
    const {messages} = planned(
      'https://update.code.visualstudio.com/cli-${os}-${arch}',
    );
    deepStrictEqual(cliPathLines(messages), [
      "the CLI path was not used: the server's terms must be accepted first",
    ]);
  });

  it("§6: the fallback's plan, asked for the direct install, never takes the CLI path", () => {
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, cliDownloadUrlTemplate: CLI_TEMPLATE},
      }),
    );
    const result = steps.plan(INPUT, HOST, {direct: true});
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('F-3902 AC-6: a direct re-plan without a CLI template logs no line', () => {
    const {messages} = planned('', {}, HOST, {direct: true});
    deepStrictEqual(cliPathLines(messages), []);
  });

  it('F-3902 AC-6: a direct re-plan with a CLI template logs no line either', () => {
    const {messages} = planned(CLI_TEMPLATE, {}, HOST, {direct: true});
    deepStrictEqual(cliPathLines(messages), []);
  });

  it('brief §2 row 5: a server source under the terms keeps the CLI out too', () => {
    const {result} = planned(CLI_TEMPLATE, {
      override: {
        value: 'https://update.code.visualstudio.com/server-${os}-${arch}',
        layer: 'defaultProfileUser',
      },
    });
    deepStrictEqual('plan' in result ? result.plan.kind : result, 'download');
  });

  it('cliNotUsedLine: the line of each reason', () => {
    deepStrictEqual(
      [
        cliNotUsedLine('noCliSource'),
        cliNotUsedLine('noBuildForPlatform'),
        cliNotUsedLine('termsToAccept'),
      ],
      [
        'the CLI path was not used: the editor names no CLI source',
        'the CLI path was not used: there is no CLI build for this host',
        "the CLI path was not used: the server's terms must be accepted first",
      ],
    );
  });
});

describe("the server steps: the CLI's install and start", () => {
  const CLI_TEMPLATE =
    'https://example.invalid/cli-${os}-${arch}-${version}.tar.gz';

  /** The steps for a product with a CLI template, and the CLI plan they make for HOST. */
  function cliSteps(
    changes: {
      override?: undefined;
      serverDownloadUrlTemplate?: string;
    } = {},
  ) {
    const {serverDownloadUrlTemplate = '', ...rest} = changes;
    const steps = createServerSteps(
      dependencies({
        ...rest,
        profile: {
          ...PROFILE,
          cliDownloadUrlTemplate: CLI_TEMPLATE,
          serverDownloadUrlTemplate,
        },
      }),
    );
    const result = steps.plan(INPUT, HOST);
    if (!('plan' in result) || result.plan.kind !== 'cli') {
      throw new Error('the plan should take the CLI path');
    }
    return {steps, cliPlan: result.plan};
  }

  /** The scripts a channel was asked to run, with their environments. */
  function scriptsOf(channel: RecordingChannel) {
    return channel.calls.flatMap(call =>
      call.operation === 'runScript' ? [call.request] : [],
    );
  }

  it("server-22: the CLI's client download is handed the product-template rule of its address", async () => {
    const requests: Array<{redirect: unknown}> = [];
    const steps = createServerSteps(
      dependencies({
        profile: {
          ...PROFILE,
          cliDownloadUrlTemplate: CLI_TEMPLATE,
          serverDownloadRedirectHosts: ['cdn.example.invalid'],
        },
        download: {
          relay: () => Promise.reject(new Error('not relayed')),
          download: request => {
            requests.push(request);
            return Promise.resolve({kind: 'failed', detail: 'stop here'});
          },
        },
      }),
    );
    const result = steps.plan(INPUT, HOST);
    if (!('plan' in result) || result.plan.kind !== 'cli') {
      throw new Error('the plan should take the CLI path');
    }
    await steps.installCli(
      INPUT,
      leaseOn(channelAnswering(lines('Ok'))),
      HOST,
      {...result.plan, where: 'client', clientFallback: false, download: true},
      () => undefined,
      new AbortController().signal,
    );
    deepStrictEqual(
      requests.map(request => request.redirect),
      [
        {
          kind: 'hosts',
          hosts: ['example.invalid', 'cdn.example.invalid'],
          settingKey: 'remote.SSH.serverDownloadRedirectHosts',
        },
      ],
    );
  });

  it('F-3902 rule 5 (i): a CLI already on the host is reported where the plan puts it', async () => {
    const {steps, cliPlan} = cliSteps();
    const outcome = await steps.installCli(
      INPUT,
      leaseOn(
        channelAnswering(
          lines('Ok', 'cli.path=/home/alex/.fixture-server/fixture-abc123'),
        ),
      ),
      HOST,
      {...cliPlan, download: false},
      () => undefined,
      new AbortController().signal,
    );
    deepStrictEqual(outcome, {
      kind: 'placed',
      path: '/home/alex/.fixture-server/fixture-abc123',
    });
  });

  it('F-3902 rule 5 (i): the install step names the CLI <applicationName>-<commit>', async () => {
    const {steps, cliPlan} = cliSteps();
    const channel = channelAnswering(
      lines('Ok', 'cli.path=/home/alex/.fixture-server/fixture-abc123'),
    );
    await steps.installCli(
      INPUT,
      leaseOn(channel),
      HOST,
      {...cliPlan, download: false},
      () => undefined,
      new AbortController().signal,
    );
    deepStrictEqual(
      scriptsOf(channel)[0]?.script.includes("CLI_NAME='fixture-abc123'"),
      true,
    );
  });

  /** The scripts of a start with the control token `control-token-1`. */
  async function startScripts(changes?: Parameters<typeof cliSteps>[0]) {
    const {steps, cliPlan} = cliSteps(changes);
    const channel = channelAnswering(
      lines(
        'Ok',
        'cli.port=5432',
        'cli.pid=88',
        'cli.connectionToken=abcdefghijklmnopqrstuvwxyz012345',
      ),
    );
    await steps.startCli(
      INPUT,
      leaseOn(channel),
      HOST,
      cliPlan,
      'control-token-1',
      new AbortController().signal,
    );
    return scriptsOf(channel);
  }

  it('contracts S10: the CLI is started with the control token in its environment, and the source of the override', async () => {
    deepStrictEqual((await startScripts())[0]?.environment, {
      VSCODE_CLI_REQUIRE_TOKEN: 'control-token-1',
      VSCODE_CLI_SERVER_DOWNLOAD_URL_TEMPLATE:
        'https://example.invalid/server-${os}-${arch}-abc123.tar.gz',
      VSCODE_CLI_COMMIT: 'abc123',
      VSCODE_CLI_QUALITY: 'stable',
    });
  });

  it("F-3902 rule 5 (i): the CLI is told the product's template when no override applies", async () => {
    deepStrictEqual(
      (
        await startScripts({
          override: undefined,
          serverDownloadUrlTemplate:
            'https://product.invalid/${os}-${arch}-${quality}-${commit}.tar.gz',
        })
      )[0]?.environment.VSCODE_CLI_SERVER_DOWNLOAD_URL_TEMPLATE,
      'https://product.invalid/${os}-${arch}-stable-abc123.tar.gz',
    );
  });

  it('F-3902 rule 5 (i): a CLI planned where no source resolves is told only its token', async () => {
    deepStrictEqual(
      (await startScripts({override: undefined}))[0]?.environment,
      {VSCODE_CLI_REQUIRE_TOKEN: 'control-token-1'},
    );
  });

  it('contracts S10: the control token is in no script text', async () => {
    deepStrictEqual(
      (await startScripts()).some(request =>
        request.script.includes('control-token-1'),
      ),
      false,
    );
  });

  it('a CLI step before a CLI plan is a defect', async () => {
    const steps = createServerSteps(dependencies());
    const {cliPlan} = cliSteps();
    await rejects(
      steps.startCli(
        INPUT,
        leaseOn(channelAnswering([])),
        HOST,
        cliPlan,
        'control-token-1',
        new AbortController().signal,
      ),
      /a CLI step ran before a CLI plan/,
    );
  });

  it('V7a: a started CLI gives its port and process', async () => {
    const {steps, cliPlan} = cliSteps();
    const outcome = await steps.startCli(
      INPUT,
      leaseOn(
        channelAnswering(
          lines(
            'Ok',
            'cli.port=5432',
            'cli.pid=88',
            'cli.connectionToken=abcdefghijklmnopqrstuvwxyz012345',
          ),
        ),
      ),
      HOST,
      cliPlan,
      'control-token-1',
      new AbortController().signal,
    );
    deepStrictEqual(
      outcome.kind === 'started' ? outcome.server.endpoint : outcome,
      {kind: 'port', port: 5432},
    );
  });
});

describe("the server steps: the CLI's stop", () => {
  const CLI_TEMPLATE =
    'https://example.invalid/cli-${os}-${arch}-${version}.tar.gz';

  /** Stops process 88 over a channel that answers `output`, with the log the steps wrote. */
  async function stopped(output: readonly string[]) {
    const sink = new MemorySink();
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, cliDownloadUrlTemplate: CLI_TEMPLATE},
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
      }),
    );
    const result = steps.plan(INPUT, HOST);
    if (!('plan' in result) || result.plan.kind !== 'cli') {
      throw new Error('the plan should take the CLI path');
    }
    const channel = channelAnswering(output);
    const bound = new AbortController();
    await steps.stopCli(
      INPUT,
      leaseOn(channel),
      HOST,
      result.plan,
      88,
      bound.signal,
    );
    return {
      channel,
      bound: bound.signal,
      messages: sink.lines.map(line => line.message),
      steps,
      plan: result.plan,
    };
  }

  it('ruling-3028-shared-cli: the stop script the connection server keeps is the one the stop runs', async () => {
    const {channel, steps, plan} = await stopped(
      lines('Ok', 'cli.stopped=yes'),
    );
    const [call] = channel.calls;
    deepStrictEqual(
      steps.stopCliScript(INPUT, leaseOn(channel), HOST, plan, 88),
      call?.operation === 'runScript' ? call.request.script : '',
    );
  });

  it("themis on #458: the stop names the CLI's process", async () => {
    const {channel} = await stopped(lines('Ok', 'cli.stopped=yes'));
    const [call] = channel.calls;
    deepStrictEqual(
      call?.operation === 'runScript' &&
        call.request.script.includes("CLI_STOP_PID='88'"),
      true,
    );
  });

  it('athena on #518: the stop runs with the cancellation it is given', async () => {
    const {channel, bound} = await stopped(lines('Ok', 'cli.stopped=yes'));
    const [call] = channel.calls;
    deepStrictEqual(
      call?.operation === 'runScript' && call.request.cancellation === bound,
      true,
    );
  });

  it('themis on #458: a stop that ran logs nothing', async () => {
    const {messages} = await stopped(lines('Ok', 'cli.stopped=no'));
    deepStrictEqual(
      messages.filter(message => message.includes('not stopped')),
      [],
    );
  });

  it('themis on #458: a stop that failed is logged with its kind', async () => {
    const {messages} = await stopped([]);
    deepStrictEqual(
      messages.filter(message => message.startsWith('the CLI was not stopped')),
      ['the CLI was not stopped: noResultBlock'],
    );
  });
});

describe('the server steps: gate', () => {
  it('clears a server that is free of the terms without asking and sets no flag', async () => {
    const asked: string[] = [];
    const steps = createServerSteps(
      dependencies({modal: modalAnswering('accept', asked)}),
    );
    steps.plan(INPUT, HOST);
    deepStrictEqual(
      [await steps.gate(INPUT, NEVER_CANCELLED), asked],
      [{kind: 'cleared', acceptanceFlag: false, remembered: false}, []],
    );
  });

  it('F-3902 AC-10, AC-11: asks about a reused server of a product that lists licence lines, and clears it on accept', async () => {
    const asked: string[] = [];
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, serverLicense: ['terms']},
        modal: modalAnswering('accept', asked),
      }),
    );
    steps.plan(INPUT, {...HOST, installed: true});
    deepStrictEqual(
      [await steps.gate(INPUT, NEVER_CANCELLED), asked.length],
      [{kind: 'cleared', acceptanceFlag: true, remembered: true}, 1],
    );
  });

  it('declines when the user cancels', async () => {
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, serverLicense: ['terms']},
        modal: modalAnswering('cancel', []),
      }),
    );
    steps.plan(INPUT, {...HOST, installed: true});
    deepStrictEqual(await steps.gate(INPUT, NEVER_CANCELLED), {
      kind: 'licenceDeclined',
    });
  });

  it('is a cancellation when the signal is aborted, without asking and without a flag', async () => {
    const asked: string[] = [];
    const store = storeOf();
    const controller = new AbortController();
    controller.abort();
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, serverLicense: ['terms']},
        store,
        modal: modalAnswering('accept', asked),
      }),
    );
    steps.plan(INPUT, {...HOST, installed: true});
    deepStrictEqual(
      [await steps.gate(INPUT, controller.signal), asked],
      [{kind: 'cancelled'}, []],
    );
  });
});

describe('the server steps: transfer and start', () => {
  it('installs on the host from the plan and reports the install folder', async () => {
    const steps = createServerSteps(dependencies());
    const result = steps.plan(INPUT, HOST);
    if (!('plan' in result) || result.plan.kind !== 'download') {
      throw new Error('the plan should download');
    }
    const outcome = await steps.transfer(
      INPUT,
      leaseOn(
        channelAnswering(
          lines(
            'Ok',
            'server.installDir=/home/alex/.fixture-server/bin/abc123',
            'timing.install=5',
          ),
        ),
      ),
      HOST,
      result.plan,
      () => undefined,
      new AbortController().signal,
    );
    deepStrictEqual(outcome, {
      kind: 'transferred',
      installFolder: '/home/alex/.fixture-server/bin/abc123',
    });
  });

  it('starts the server and gives its port, process and token', async () => {
    const steps = createServerSteps(dependencies());
    const outcome = await steps.start(
      INPUT,
      leaseOn(channelAnswering(STARTED)),
      HOST,
      false,
      new AbortController().signal,
    );
    deepStrictEqual(outcome.kind === 'started' ? outcome.server : outcome, {
      endpoint: {kind: 'port', port: 4321},
      processId: 77,
      connectionToken: 'abcdefghijklmnopqrstuvwxyz012345',
      reused: false,
    });
  });

  async function transferOver(
    channel: RecordingChannel,
  ): Promise<ReturnType<ReturnType<typeof createServerSteps>['transfer']>> {
    const steps = createServerSteps(dependencies());
    const result = steps.plan(INPUT, HOST);
    if (!('plan' in result) || result.plan.kind !== 'download') {
      throw new Error('the plan should download');
    }
    return steps.transfer(
      INPUT,
      leaseOn(channel),
      HOST,
      result.plan,
      () => undefined,
      new AbortController().signal,
    );
  }

  it('F-2408 BR-4: the install of a host with flock has the session shell hold the host lock, so its run carries the lock path the host named, and the session keeps it when the script took the lock', async () => {
    const channel = channelAnswering(
      lines(
        'Ok',
        'server.installDir=/home/alex/.fixture-server/bin/abc123',
        'timing.install=5',
        'server.lockHeld=yes',
      ),
      'flock',
    );
    await transferOver(channel);
    deepStrictEqual(channel.sessionLocks(), [{path: '/lock', action: 'open'}]);
  });

  it('F-2402 AC-26: an install that found the server installed took no lock, so the session gives up what the shell made', async () => {
    const channel = channelAnswering(
      lines(
        'Ok',
        'server.installDir=/home/alex/.fixture-server/bin/abc123',
        'timing.install=5',
      ),
      'flock',
    );
    await transferOver(channel);
    deepStrictEqual(channel.sessionLocks(), [
      {path: '/lock', action: 'open'},
      {path: '/lock', action: 'release'},
    ]);
  });

  it('F-2408 BR-4: an install that fails gives the session lock up', async () => {
    const channel = channelAnswering(lines('CreateInstallDirFailed'), 'flock');
    await transferOver(channel);
    deepStrictEqual(channel.sessionLocks(), [
      {path: '/lock', action: 'open'},
      {path: '/lock', action: 'release'},
    ]);
  });

  it('F-2408 BR-4: the start carries no session lock of its own: the install holds it', async () => {
    const steps = createServerSteps(dependencies());
    const channel = channelAnswering(STARTED, 'flock');
    await steps.start(
      INPUT,
      leaseOn(channel),
      HOST,
      false,
      new AbortController().signal,
    );
    deepStrictEqual(channel.sessionLocks(), []);
  });

  it('F-3902 AC-13: starts the server with the licence flag only when the gate cleared it', async () => {
    const steps = createServerSteps(dependencies());
    const withFlag = channelAnswering(STARTED);
    const without = channelAnswering(STARTED);
    await steps.start(
      INPUT,
      leaseOn(withFlag),
      HOST,
      true,
      new AbortController().signal,
    );
    await steps.start(
      INPUT,
      leaseOn(without),
      HOST,
      false,
      new AbortController().signal,
    );
    function scriptOf(channel: RecordingChannel): boolean {
      return channel.calls.some(
        call =>
          call.operation === 'runScript' &&
          call.request.script.includes('--accept-server-license-terms'),
      );
    }
    deepStrictEqual([scriptOf(withFlag), scriptOf(without)], [true, false]);
  });
});

describe('the server steps: validate and the names', () => {
  it('accepts the default install folder', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(steps.validate(INPUT), {kind: 'done', value: undefined});
  });

  it('F-2407: checkInstallFolder fails an install folder the setting does not allow, as an invalid setting', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({serverInstallPath: {devbox: '/data/$HOME'}}),
      }),
    );
    deepStrictEqual(steps.checkInstallFolder(INPUT), {
      kind: 'failed',
      failure: {
        kind: 'invalidSetting',
        reason: {id: 'installPathProvided', values: ['/data/$HOME']},
      },
    });
  });

  it('F-2404 7.E1: checkProxy fails a value the parser rejects, as an invalid setting with the parser message, and keeps its hint', () => {
    const rejected: unknown[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({httpProxy: ' http://proxy:1'}),
        parseUri: text => {
          if (text.startsWith(' ')) {
            throw new Error('[UriError]: Scheme contains illegal characters.');
          }
        },
        onProxyRejected: problem => {
          rejected.push(problem);
        },
      }),
    );
    deepStrictEqual(
      [steps.checkProxy(INPUT), rejected],
      [
        {
          kind: 'failed',
          failure: {
            kind: 'invalidSetting',
            reason: {text: '[UriError]: Scheme contains illegal characters.'},
            logDetail:
              "the proxy value ' http://proxy:1' is no URI: [UriError]: Scheme contains illegal characters.",
          },
        },
        [
          {
            value: ' http://proxy:1',
            error: '[UriError]: Scheme contains illegal characters.',
          },
        ],
      ],
    );
  });

  it('F-2404 6.3: checkProxy passes values the parser accepts and keeps no hint', () => {
    const rejected: unknown[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({httpProxy: 'proxy:3128'}),
        onProxyRejected: problem => {
          rejected.push(problem);
        },
      }),
    );
    deepStrictEqual(
      [steps.checkProxy(INPUT), rejected],
      [{kind: 'done', value: undefined}, []],
    );
  });

  it('F-2409 7.E1: checkStartSettings shows the notice for a refused bind host and goes on', () => {
    const rejected: Array<[string, string]> = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({bindHost: {devbox: 'not a host!'}}),
        rejectBindHost: (alias, configured) => {
          rejected.push([alias, configured]);
        },
      }),
    );
    deepStrictEqual(
      [steps.checkStartSettings(INPUT), rejected],
      [{kind: 'done', value: undefined}, [['devbox', 'not a host!']]],
    );
  });

  it('F-2409 7.E1: checkStartSettings shows no notice for an accepted bind host', () => {
    const rejected: string[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({bindHost: {devbox: '10.99.99.99'}}),
        rejectBindHost: configured => {
          rejected.push(configured);
        },
      }),
    );
    steps.checkStartSettings(INPUT);
    deepStrictEqual(rejected, []);
  });

  it('F-2409 7.E6: a reversed range fails before ssh with the reference reason', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({
          serverPickPortsFromRange: {devbox: '5000-4000'},
        }),
      }),
    );
    deepStrictEqual(steps.checkStartSettings(INPUT), {
      kind: 'failed',
      failure: {
        kind: 'invalidSetting',
        reason: {id: 'reversedPortRange', values: []},
      },
    });
  });

  for (const entry of ['45030', 'abc', 70000, null, {}]) {
    it(`F-2409 7.E7: the range ${JSON.stringify(entry)} fails with no reason`, () => {
      const steps = createServerSteps(
        dependencies({
          settings: settingsWith({
            serverPickPortsFromRange: {devbox: entry},
          }),
        }),
      );
      deepStrictEqual(steps.checkStartSettings(INPUT), {
        kind: 'failed',
        failure: {kind: 'invalidSetting'},
      });
    });
  }

  for (const entry of ['45000-45010', '', undefined]) {
    it(`F-2409 BR-2: the range ${JSON.stringify(entry)} passes checkStartSettings`, () => {
      const steps = createServerSteps(
        dependencies({
          settings: settingsWith({
            serverPickPortsFromRange: {devbox: entry},
          }),
        }),
      );
      deepStrictEqual(steps.checkStartSettings(INPUT), {
        kind: 'done',
        value: undefined,
      });
    });
  }

  it('F-2409 7.E6: a range with a problem is reported before a bind host is announced', () => {
    const rejected: string[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({
          bindHost: {devbox: 'not a host!'},
          serverPickPortsFromRange: {devbox: 'abc'},
        }),
        rejectBindHost: configured => {
          rejected.push(configured);
        },
      }),
    );
    steps.checkStartSettings(INPUT);
    deepStrictEqual(rejected, []);
  });

  it('F-2407: validate is done for an install folder the setting does not allow', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({serverInstallPath: {devbox: '/data/$HOME'}}),
      }),
    );
    deepStrictEqual(steps.validate(INPUT), {kind: 'done', value: undefined});
  });

  it('F-2409 BR-2: validate is done for a reversed range', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({
          serverPickPortsFromRange: {devbox: '5000-4000'},
        }),
      }),
    );
    deepStrictEqual(steps.validate(INPUT), {kind: 'done', value: undefined});
  });

  it('F-2409 7.E1: validate is done and shows no notice for a refused bind host', () => {
    const rejected: string[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({bindHost: {devbox: 'not a host!'}}),
        rejectBindHost: configured => {
          rejected.push(configured);
        },
      }),
    );
    deepStrictEqual(
      [steps.validate(INPUT), rejected],
      [{kind: 'done', value: undefined}, []],
    );
  });

  it('F-2205 7.E1: a host that is an option name fails as an invalid setting', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'plain', text: '-oProxyCommand=x'},
      }),
      targetFailure('S119', '-'),
    );
  });

  it('F-2205 BR-1: a host with a forbidden character names it', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({...INPUT, target: {kind: 'plain', text: 'a%b'}}),
      targetFailure('S120', '%'),
    );
  });

  it('F-2205 BR-1: a user that begins with a dash is reported', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({...INPUT, target: {kind: 'plain', text: '-u@h.invalid'}}),
      targetFailure('S121', '-'),
    );
  });

  it('F-2205 BR-1: a user with a backslash is reported', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'plain', text: 'u\\x@h.invalid'},
      }),
      targetFailure('S122', '\\'),
    );
  });

  it('F-2205 BR-2: a bad user and a bad host report the host first', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({...INPUT, target: {kind: 'plain', text: '-u@-h'}}),
      targetFailure('S119', '-'),
    );
  });

  it('F-2205 BR-3: the first forbidden character in order is reported', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'plain', text: "a%b'c"},
      }),
      targetFailure('S120', "'"),
    );
  });

  it('F-2205 BR-1, R-93: a control character is named by its code point', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({...INPUT, target: {kind: 'plain', text: 'a\nb'}}),
      targetFailure('S120', 'U+000A'),
    );
  });

  it('F-2205 BR-1: a structured target with a bad host name fails', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'host', hostName: '-h', user: 'u'},
      }),
      targetFailure('S119', '-'),
    );
  });

  it('F-2205 POST-1: a good user, host and port pass the validate step', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'plain', text: 'alex@dev:2222'},
      }),
      {kind: 'done', value: undefined},
    );
  });

  it('F-2205 BR-2: a bad host is reported before an invalid install folder', () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({serverInstallPath: {devbox: '/data/$HOME'}}),
      }),
    );
    deepStrictEqual(
      steps.validate({
        ...INPUT,
        target: {kind: 'plain', text: '-oProxyCommand=x'},
      }),
      targetFailure('S119', '-'),
    );
  });

  it('F-2102: the default settings pass the connection check', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(steps.validate(INPUT), {kind: 'done', value: undefined});
  });

  it('F-2205 BR-2: a bad host is reported by the validate step', () => {
    const steps = createServerSteps(dependencies());
    deepStrictEqual(
      steps.validate({...INPUT, target: {kind: 'plain', text: '-h'}}),
      targetFailure('S119', '-'),
    );
  });

  it('names the data folder after the application when the product declares none', () => {
    const steps = createServerSteps(
      dependencies({
        profile: {...PROFILE, serverDataFolderName: ''},
      }),
    );
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'plan' in result && result.plan.kind === 'download'
        ? result.plan.dataFolder
        : result,
      '/home/alex/.fixture-server',
    );
  });

  it('starts the launcher the profile names', async () => {
    const steps = createServerSteps(dependencies());
    const channel = channelAnswering(STARTED);
    await steps.start(INPUT, leaseOn(channel), HOST, false, NEVER_CANCELLED);
    deepStrictEqual(
      channel.calls.some(
        call =>
          call.operation === 'runScript' &&
          call.request.script.includes('bin/fixture-server'),
      ),
      true,
    );
  });
});

describe('the server steps: the default extensions', () => {
  it('installs the extensions the setting lists, over the lease', async () => {
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({defaultExtensions: ['publisher.name']}),
      }),
    );
    const channel = channelAnswering(
      lines('Ok', 'extension.publisher.name=installed'),
    );
    await steps.installExtensions(INPUT, leaseOn(channel), NEVER_CANCELLED);
    deepStrictEqual(
      channel.calls.some(
        call =>
          call.operation === 'runScript' &&
          call.request.script.includes('publisher.name'),
      ),
      true,
    );
  });

  it('runs nothing when the setting lists none', async () => {
    const steps = createServerSteps(dependencies());
    const channel = channelAnswering([]);
    await steps.installExtensions(INPUT, leaseOn(channel), NEVER_CANCELLED);
    deepStrictEqual(channel.calls.length, 0);
  });
});

/** Runs the transfer of a downloading plan with `changes` to the dependencies; the host answers `status`. */
async function transferWith(
  changes: Partial<ServerStepDependencies>,
  status: string,
  ...facts: string[]
): Promise<void> {
  const steps = createServerSteps(dependencies(changes));
  const result = steps.plan(INPUT, HOST);
  if (!('plan' in result) || result.plan.kind !== 'download') {
    throw new Error('the plan should download');
  }
  await steps.transfer(
    INPUT,
    leaseOn(channelAnswering(lines(status, ...facts))),
    HOST,
    result.plan,
    () => undefined,
    new AbortController().signal,
  );
}

describe('the host download that is refused with local download off (card connect-121)', () => {
  /** What `onHostDownloadRefused` heard when the host answered `status` under `policy`; the client's download fails. */
  async function heard(
    status: string,
    policy: ServerPolicyRecord,
  ): Promise<string[]> {
    const causes: string[] = [];
    await transferWith(
      {
        policy,
        download: {
          relay: () => Promise.reject(new Error('not relayed')),
          download: () =>
            Promise.resolve({kind: 'failed' as const, detail: 'offline'}),
        },
        onHostDownloadRefused: cause => {
          causes.push(cause);
        },
      },
      status,
    );
    return causes;
  }

  it('F-2405 AC-20: a failed download on the host with the mode off is told as downloadFailed', async () => {
    deepStrictEqual(await heard('ServerDownloadFailed', sshPolicyFor('off')), [
      'downloadFailed',
    ]);
  });

  it('F-2405 AC-20: a host with no download tool and the mode off is told as noDownloader', async () => {
    deepStrictEqual(await heard('NoDownloaderAvailable', sshPolicyFor('off')), [
      'noDownloader',
    ]);
  });

  it('F-2405 AC-20: with the mode auto neither failure is told', async () => {
    deepStrictEqual(
      [
        await heard('ServerDownloadFailed', sshPolicyFor('auto')),
        await heard('NoDownloaderAvailable', sshPolicyFor('auto')),
      ],
      [[], []],
    );
  });

  it('F-2405 AC-20: with the client downloading alone the host is never blamed', async () => {
    deepStrictEqual(
      await heard('ServerDownloadFailed', {
        ...sshPolicyFor('off'),
        downloadPlacement: {kind: 'clientOnly'},
      }),
      [],
    );
  });

  it('F-2405 AC-20: another failure of the host with the mode off is not told', async () => {
    deepStrictEqual(await heard('UnpackFailed', sshPolicyFor('off')), []);
  });
});

describe('the hint of an install folder setting the check rejects (card #2712)', () => {
  /** What `onInstallFolderInvalid` heard when the check ran over the install folder `setting`. */
  function heard(setting: string): string[] {
    const values: string[] = [];
    const steps = createServerSteps(
      dependencies({
        settings: settingsWith({serverInstallPath: {devbox: setting}}),
        onInstallFolderInvalid: value => {
          values.push(value);
        },
      }),
    );
    steps.checkInstallFolder(INPUT);
    return values;
  }

  it('F-2407 AC-9: a value that is not a plain absolute path is told as written, and a path that is one is not', () => {
    deepStrictEqual([heard('~x'), heard('/srv/vs')], [['~x'], []]);
  });
});

describe('the hints of an install folder the host cannot create and a download the client cannot make (card #2708)', () => {
  /** How many times `onInstallFolderRefused` was told when the host answered `status` to the transfer, and to the start. */
  async function installFolderTold(
    status: string,
  ): Promise<{transfer: number; start: number}> {
    const told = {transfer: 0, start: 0};
    await transferWith(
      {
        download: {
          relay: () => Promise.reject(new Error('not relayed')),
          download: () =>
            Promise.resolve({kind: 'failed' as const, detail: 'offline'}),
        },
        onInstallFolderRefused: () => {
          told.transfer += 1;
        },
      },
      status,
    );
    const steps = createServerSteps(
      dependencies({
        onInstallFolderRefused: () => {
          told.start += 1;
        },
      }),
    );
    await steps.start(
      INPUT,
      leaseOn(channelAnswering(lines(status))),
      HOST,
      false,
      NEVER_CANCELLED,
    );
    return told;
  }

  it('F-2602 AC-14: a transfer and a start that end in CreateInstallDirFailed tell the install folder, each once', async () => {
    deepStrictEqual(await installFolderTold('CreateInstallDirFailed'), {
      transfer: 1,
      start: 1,
    });
  });

  it('F-2602 AC-14: another status of the script tells nothing', async () => {
    deepStrictEqual(await installFolderTold('UnpackFailed'), {
      transfer: 0,
      start: 0,
    });
  });

  it('F-2602 AC-17: a download the client cannot make tells its reason, and a download that works tells nothing', async () => {
    const told: string[] = [];
    await transferWith(
      {
        policy: sshPolicyFor('always'),
        download: {
          relay: () => Promise.reject(new Error('not relayed')),
          download: () =>
            Promise.resolve({kind: 'failed' as const, detail: 'offline'}),
        },
        onLocalDownloadFailed: value => {
          told.push(value);
        },
      },
      'Ok',
    );
    deepStrictEqual(told, ['Failed to fetch']);
  });
});

describe('the hint of an install that stopped for a program the host lacks (card #2856)', () => {
  /** What `onCommandMissing` heard when the host answered `status` with `facts` to the transfer. */
  async function heard(status: string, ...facts: string[]): Promise<string[]> {
    const programs: string[] = [];
    await transferWith(
      {
        policy: sshPolicyFor('off'),
        onCommandMissing: program => {
          programs.push(program);
        },
      },
      status,
      ...facts,
    );
    return programs;
  }

  it('F-2402 7.E3: a transfer that ends in CommandMissing tells the program the host named, once', async () => {
    deepStrictEqual(
      [
        await heard('CommandMissing', 'install.missing=tar'),
        await heard('CommandMissing', 'install.missing=gzip'),
      ],
      [['tar'], ['gzip']],
    );
  });

  it('F-2402 7.E3: an unpack that failed for another reason tells no program', async () => {
    deepStrictEqual(await heard('UnpackFailed'), []);
  });
});

describe('the hint of a host the server’s requirements check refused (card #2879)', () => {
  /** How many times `onPrerequisitesMissing` was told when the host answered `status` to the start. */
  async function told(status: string): Promise<number> {
    let count = 0;
    const steps = createServerSteps(
      dependencies({
        onPrerequisitesMissing: () => {
          count += 1;
        },
      }),
    );
    await steps.start(
      INPUT,
      leaseOn(channelAnswering(lines(status))),
      HOST,
      false,
      NEVER_CANCELLED,
    );
    return count;
  }

  it('F-2401 7.E1: a start that ends in LinuxPrereqs tells the prerequisites, once, and another failure of the start tells nothing', async () => {
    deepStrictEqual(
      [await told('LinuxPrereqs'), await told('ServerFailedToStart')],
      [1, 0],
    );
  });
});

describe('the hint of a server start that failed with STR:S135 (card #3878)', () => {
  /** How many times `onServerStartFailed` was told when the start failed with the facts `facts`, under `useExecServer`. */
  async function told(
    useExecServer: boolean,
    ...facts: string[]
  ): Promise<number> {
    let count = 0;
    const steps = createServerSteps(
      dependencies({
        useExecServer,
        onServerStartFailed: () => {
          count += 1;
        },
      }),
    );
    await steps.start(
      INPUT,
      leaseOn(channelAnswering(lines('ServerFailedToStart', ...facts))),
      HOST,
      false,
      NEVER_CANCELLED,
    );
    return count;
  }

  it('F-2409 AC-18 (c3878-told): a failed start tells the hint when its reason is STR:S135, with the exec server off or with no free port, and not for the CVE cause or with the exec server on and no cause', async () => {
    deepStrictEqual(
      [
        await told(false),
        await told(true, 'server.failure=noFreePort'),
        await told(false, 'server.failure=cveTerminated'),
        await told(true),
      ],
      [1, 1, 0, 0],
    );
  });
});

describe('the stall bounds of the transfer (card connect-122)', () => {
  /** The stall bound the client download is asked with under `policy`. */
  async function downloadStallUnder(
    policy: ServerPolicyRecord,
  ): Promise<number | undefined> {
    const asked: number[] = [];
    await transferWith(
      {
        policy,
        download: {
          relay: () => Promise.reject(new Error('not relayed')),
          download: request => {
            asked.push(request.stallMilliseconds);
            return Promise.resolve({
              kind: 'failed' as const,
              detail: 'offline',
            });
          },
        },
      },
      'Ok',
    );
    return asked[0];
  }

  it('F-2405 AC-21: the client download is asked for the stall bound of the policy', async () => {
    deepStrictEqual(
      [
        await downloadStallUnder({
          ...sshPolicyFor('always'),
          downloadStallMilliseconds: 12_345,
        }),
        await downloadStallUnder({
          ...sshPolicyFor('always'),
          transferStallMilliseconds: undefined,
        }),
      ],
      [12_345, 30_000],
    );
  });
});

describe('the manual bootstrap (F-2406, ruling-2878-manual-bootstrap)', () => {
  /** A client whose bootstrap archive exists when `present`, and stages as `staged` says. */
  function filesWith(
    present: boolean,
    staged:
      {kind: 'staged'; archive: string} | {kind: 'failed'; detail: string},
  ): ServerStepDependencies['files'] {
    return {
      remove: () => Promise.resolve(),
      exists: () => Promise.resolve(false),
      entryExists: file =>
        Promise.resolve(present && file === BOOTSTRAP_ARCHIVE),
      size: () => Promise.resolve(0),
      sha256: () => Promise.resolve(''),
      rename: () => Promise.resolve({kind: 'renamed'}),
      stage: () => Promise.resolve(staged),
    };
  }

  /** A transfer in the manual bootstrap on `host`, with what the steps told and logged and what the host ran. */
  async function bootstrapRun(
    host: ProbedHost,
    files: ServerStepDependencies['files'],
  ) {
    const told: unknown[] = [];
    const sink = new MemorySink();
    const channel = new RecordingChannel({
      identity: 'devbox',
      platformHint: 'linux',
      scripts: [
        {
          // The host names the lock's place to the install; it has no `flock`, so no session lock follows.
          interpreter: 'posixShell',
          matches: script => script.includes('lock-path='),
          lines: ['lock-method=link', 'lock-path=/lock'],
          ending: {kind: 'exit', status: 0},
        },
        {
          interpreter: 'posixShell',
          matches: script => !script.includes('lock-path='),
          lines: lines('Ok', 'timing.install=5'),
          ending: {kind: 'exit', status: 0},
        },
      ],
      copies: [{matches: () => true, ending: {kind: 'copied'}}],
    });
    const steps = createServerSteps(
      dependencies({
        policy: sshPolicyFor('manualBootstrap'),
        files,
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
        onLocalBootstrapFailed: failure => {
          told.push(failure);
        },
      }),
    );
    const result = steps.plan(INPUT, host);
    if (!('plan' in result) || result.plan.kind !== 'download') {
      throw new Error('the plan should download');
    }
    const outcome = await steps.transfer(
      INPUT,
      leaseOn(channel),
      host,
      result.plan,
      () => undefined,
      new AbortController().signal,
    );
    return {
      outcome,
      told,
      warnings: sink.lines
        .filter(line => line.level === 'warn')
        .map(line => line.message),
      channel,
      plan: result.plan,
    };
  }

  it('BR-2: the mode forces the direct install even where the editor names a CLI source, and nothing is downloaded on either side', () => {
    const steps = createServerSteps(
      dependencies({
        policy: sshPolicyFor('manualBootstrap'),
        profile: {
          ...PROFILE,
          cliDownloadUrlTemplate:
            'https://example.invalid/cli-${os}-${arch}-${version}.tar.gz',
        },
      }),
    );
    const result = steps.plan(INPUT, HOST);
    deepStrictEqual(
      'plan' in result
        ? [
            result.plan.kind,
            result.plan.kind === 'download' ? result.plan.where : '',
            result.plan.kind === 'download' ? result.plan.clientFallback : '',
          ]
        : result,
      ['download', 'client', false],
    );
  });

  it('7.E1: no archive at its path tells the hint its path, and the log says where to put which download', async () => {
    const bootstrapped = await bootstrapRun(
      HOST,
      filesWith(false, {kind: 'failed', detail: 'unused'}),
    );
    deepStrictEqual(
      {
        told: bootstrapped.told,
        warnings: bootstrapped.warnings.filter(line =>
          /^(To stage the server, download |and save it as )/.test(line),
        ),
      },
      {
        told: [
          {kind: 'localBootstrap', cause: 'missing', path: BOOTSTRAP_ARCHIVE},
        ],
        warnings: [
          `To stage the server, download ${bootstrapped.plan.address}`,
          `and save it as ${BOOTSTRAP_ARCHIVE}`,
        ],
      },
    );
  });

  it("7.E2: an archive that cannot be staged tells the hint the file system's text", async () => {
    const bootstrapped = await bootstrapRun(
      HOST,
      filesWith(true, {kind: 'failed', detail: 'EACCES: permission denied'}),
    );
    deepStrictEqual(bootstrapped.told, [
      {
        kind: 'localBootstrap',
        cause: 'unreadable',
        detail: 'EACCES: permission denied',
      },
    ]);
  });

  it('5.0 steps 4–6: a staged archive is installed into the install folder', async () => {
    const bootstrapped = await bootstrapRun(
      HOST,
      filesWith(true, {
        kind: 'staged',
        archive: '/tmp/vsc_server_1/vscode-server.tar.gz',
      }),
    );
    deepStrictEqual(
      [
        bootstrapped.outcome.kind,
        bootstrapped.channel.calls.some(
          call =>
            call.operation === 'runScript' &&
            call.request.script.includes("ARCHIVE_INTO_INSTALL='yes'"),
        ),
      ],
      ['transferred', true],
    );
  });

  it('7.E7: a Windows host is refused with no transfer at all', async () => {
    const bootstrapped = await bootstrapRun(
      {...HOST, operatingSystem: 'win32'},
      filesWith(true, {kind: 'failed', detail: 'unused'}),
    );
    deepStrictEqual(
      {
        outcome: bootstrapped.outcome,
        told: bootstrapped.told,
        calls: bootstrapped.channel.calls.length,
      },
      {
        outcome: {
          kind: 'failed',
          failure: {kind: 'localBootstrap', cause: 'windowsHost'},
        },
        told: [],
        calls: 0,
      },
    );
  });
});
