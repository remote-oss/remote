import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type CopyAnswer,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import type {Failed} from 'lib-authority';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {OverrideValue, ProductProfile} from 'lib-product';
import {
  archiveKeyOf,
  type ClientFilePort,
  clientArchiveFolder,
  type DownloadPort,
  type DownloadRequest,
  type DownloadResult,
  type AcceptanceStore,
  type LicenceModal,
  LAUNCHING_LINE,
  RESULT_BEGIN,
  RESULT_END,
} from 'lib-server';
import type {Clock} from 'lib-server';
import {FakeClock} from 'lib-server/testing/fake-clock';
import {
  containersOverridePolicy,
  installedServerOnHost,
  lockWaitLine,
  runServerSteps,
  type ServerRequest,
  type ServerResult,
  type ServerStepDependencies,
  transferredDetail,
} from '../../src/connect/server-steps.ts';
import {CACHE_SCRIPT} from '../../src/connect/extension-cache.ts';
import {VOLUME_FOLDERS_SCRIPT} from '../../src/connect/volume-folders.ts';
import {answer, PROFILE} from './server-profile.fixture.ts';

const OVERRIDE: OverrideValue = {
  value: 'https://example.invalid/server-${os}-${arch}.tar.gz',
  layer: 'defaultProfileUser',
};

const NEVER = new AbortController().signal;
const TREE = '/vscode/fixture-server/bin/linux-x64/abc123';

/** A SHA-256 the gallery publishes beside a package. */
const CHECKSUM = 'a'.repeat(64);

function blockOf(status: string, ...facts: string[]): string[] {
  return [RESULT_BEGIN, `status=${status}`, ...facts, RESULT_END];
}

function hostFacts(
  libc: string,
  treeComplete: boolean | undefined,
  installed = false,
  prettyName = '',
  architecture = 'x64',
): string[] {
  return [
    'host.os=linux',
    `host.arch=${architecture}`,
    `host.libc=${libc}`,
    'host.release=debian',
    `host.prettyName=${prettyName}`,
    'host.home=/home/node',
    'host.tmp=/tmp',
    'host.shell=/bin/sh',
    'host.tool.tar=yes',
    'host.tool.wget=yes',
    'host.tool.curl=no',
    'host.tool.unzip=no',
    'host.tool.flock=no',
    'host.wgetBusybox=no',
    'host.sshAuthSock=',
    'host.display=',
    `server.installDir=/home/node/.fixture-server/bin/abc123`,
    `server.installed=${installed ? 'yes' : 'no'}`,
    ...(treeComplete === undefined
      ? []
      : [`server.treeComplete=${treeComplete ? 'yes' : 'no'}`]),
  ];
}

const STARTED = blockOf(
  'Ok',
  'server.port=4321',
  'server.pid=77',
  'server.token=abcdefghijklmnopqrstuvwxyz012345',
  'server.reused=no',
);

/** What a start prints when it launches a server: the streamed line, then the block. */
const LAUNCHED = [LAUNCHING_LINE, ...STARTED];

/** What a start prints when a server already runs: no launching line, and a block that says so. */
const REUSED = blockOf(
  'Ok',
  'server.port=4321',
  'server.pid=77',
  'server.token=abcdefghijklmnopqrstuvwxyz012345',
  'server.reused=yes',
);

function isProbe(script: string): boolean {
  return script.includes('fact host.os');
}
function isTreeProbe(script: string): boolean {
  return isProbe(script) && script.includes("INSTALL_TREE='/vscode");
}
function isFirstProbe(script: string): boolean {
  return isProbe(script) && !script.includes("INSTALL_TREE='/vscode");
}
function isRelay(script: string): boolean {
  return script.includes('cat > ');
}
function isInstall(script: string): boolean {
  return (
    script.includes('unpack_into "$ARCHIVE" "$INSTALL_DIR"') ||
    script.includes('install_tree "$ARCHIVE" ||')
  );
}
function isStart(script: string): boolean {
  return script.includes('ready_port()');
}

function isDrop(script: string): boolean {
  return script.includes('rm -rf -- "$folder"');
}

const DROPPED = ['result=removed'];

function isDiscard(script: string): boolean {
  return script.includes("ARCHIVE_REMOVE='yes'");
}

function isSettingsRead(script: string): boolean {
  return script.includes('echo marker:present');
}

function isToolsProbe(script: string): boolean {
  return script.includes('for TOOL in git curl wget ssh make gcc');
}

function isSettingsMark(script: string): boolean {
  return script.includes('.writeMachineSettingsMarker.part');
}

function isSettingsWrite(script: string): boolean {
  return script.includes('Machine/settings.json.part');
}

function isMcpRead(script: string): boolean {
  return script.includes('.writeMachineMCPConfigMarker');
}

function isMcpMark(script: string): boolean {
  return script.includes('.writeMachineMCPConfigMarker.part');
}

/** The settings and the MCP configuration of a first start: no marker and no file for either, the PATH probed, the settings file written and its marker made, then the MCP read and its marker made. */
const FIRST_START: readonly ScriptAnswer[] = [
  answer(isSettingsRead, []),
  answer(isToolsProbe, ['git', 'node']),
  answer(isSettingsWrite, []),
  answer(isSettingsMark, []),
  answer(isMcpRead, []),
  answer(isMcpMark, []),
];

const COPIED: CopyAnswer = {matches: () => true, ending: {kind: 'copied'}};

/** The channel of a container whose probe finds `libc`, with the answers of a fresh install. */
function channelOf(
  options: {
    libc?: string;
    volume?: boolean;
    treeComplete?: boolean;
    installed?: boolean;
    start?: readonly string[];
    startStatus?: number;
    install?: readonly string[];
    extra?: ScriptAnswer[];
    copies?: CopyAnswer[];
    prettyName?: string;
    architecture?: string;
  } = {},
): RecordingChannel {
  const libc = options.libc ?? 'glibc';
  const volume = options.volume ?? false;
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: [
      answer(
        isFirstProbe,
        blockOf(
          'Ok',
          ...hostFacts(
            libc,
            volume ? false : undefined,
            false,
            options.prettyName,
            options.architecture,
          ),
        ),
      ),
      ...(volume
        ? [
            answer(
              isTreeProbe,
              blockOf(
                'Ok',
                ...hostFacts(
                  libc,
                  options.treeComplete ?? false,
                  options.installed ?? false,
                ),
              ),
            ),
          ]
        : []),
      answer(isRelay, []),
      answer(isStart, options.start ?? LAUNCHED, options.startStatus ?? 0),
      answer(isInstall, options.install ?? blockOf('Ok')),
      ...(options.extra ?? []),
      ...FIRST_START,
    ],
    copies: options.copies ?? [COPIED],
  });
}

/** What a run recorded besides the channel. */
interface Seen {
  downloads: DownloadRequest[];
  renames: Array<[string, string]>;
  removed: string[];
  asked: string[];
  phases: string[];
  percents: number[];
  sink: MemorySink;
}

function dependenciesOf(
  seen: Seen,
  options: {
    profile?: ProductProfile;
    override?: OverrideValue | undefined;
    downloadFolder?: unknown;
    /** The user's value of `remote.serverDownloadRedirectHosts`; none by default. */
    redirectHosts?: unknown;
    downloads?: DownloadResult[];
    modal?: LicenceModal;
    /** The record of acceptances, shared by the runs of a profile; none remembers by default. */
    store?: AcceptanceStore;
    /** The percents the download reports while the body arrives. */
    percents?: number[];
    /** The clock of the lock waits; a fake one that no row advances by default. */
    clock?: Clock;
    /** Whether an archive of an earlier connect is in the client's cache. */
    cached?: boolean;
    /** What the extension gallery answers every query with. */
    galleryAnswer?: unknown;
    /** The checksum the gallery publishes beside every package; none by default. */
    checksum?: string;
  } = {},
): ServerStepDependencies {
  const downloads = [...(options.downloads ?? [])];
  const download: DownloadPort = {
    relay: () => Promise.reject(new Error('not relayed')),
    download: request => {
      seen.downloads.push(request);
      for (const percent of options.percents ?? []) {
        request.onPercent(percent);
      }
      return Promise.resolve(
        downloads.shift() ?? {
          kind: 'downloaded',
          facts: {},
          finalAddress: request.address,
        },
      );
    },
  };
  const files: ClientFilePort = {
    remove: file => {
      seen.removed.push(file);
      return Promise.resolve();
    },
    exists: file =>
      Promise.resolve(
        options.cached === true
          ? !seen.removed.includes(file)
          : seen.renames.some(([, kept]) => kept === file),
      ),
    entryExists: () => Promise.resolve(false),
    size: () => Promise.resolve(10),
    sha256: () => Promise.resolve('00'),
    stage: () =>
      Promise.resolve({kind: 'failed', detail: 'nothing is staged here'}),
    rename: (source, destination) => {
      seen.renames.push([source, destination]);
      return Promise.resolve({kind: 'renamed'});
    },
  };
  return {
    profile: options.profile ?? PROFILE,
    override: 'override' in options ? options.override : OVERRIDE,
    downloadFolder: options.downloadFolder,
    redirectHosts: options.redirectHosts,
    temporaryFolder: '/tmp',
    defaultCacheFolder: () => '/tmp/vscode-remote-containers',
    archiveHashes: {read: () => '00', record: () => Promise.resolve()},
    store: options.store ?? {
      isAccepted: () => false,
      accept: () => Promise.resolve(),
    },
    modal: options.modal ?? {
      askUser: terms => {
        seen.asked.push(terms);
        return Promise.resolve('accept');
      },
    },
    download,
    credentials: {readNetrc: () => Promise.resolve(undefined)},
    files,
    clock: options.clock ?? new FakeClock(),
    newTemporaryToken: () => 'token',
    ownFile: () => Promise.resolve(true),
    queryGallery: () => Promise.resolve(options.galleryAnswer),
    readText: file =>
      Promise.resolve(file.endsWith('.sha256') ? options.checksum : undefined),
    logger: createLogger(seen.sink, {minimumLevel: () => 'info'}),
    translate: template => template,
  };
}

/**
 * A root channel whose folders script prints `lines` and ends as `ending` says, `onRun` seeing when it runs, and whose
 * install of the tree alone ends with `install`.
 */
function rootChannelOf(
  lines: readonly string[] = blockOf('Ok', 'server.created='),
  ending: ScriptAnswer['ending'] = {kind: 'exit', status: 0},
  onRun: () => void = () => undefined,
  install: readonly string[] = blockOf('Ok', 'server.treeInstalled=yes'),
): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: [
      {
        interpreter: 'posixShell',
        matches: script => script === VOLUME_FOLDERS_SCRIPT,
        lines: () => {
          onRun();
          return lines;
        },
        ending,
      },
      answer(isInstall, install),
    ],
    copies: [COPIED],
  });
}

/** What a run saw, before it has seen anything. */
function freshSeen(): Seen {
  return {
    downloads: [],
    renames: [],
    removed: [],
    asked: [],
    phases: [],
    percents: [],
    sink: new MemorySink(),
  };
}

async function runSteps(
  channel: RecordingChannel,
  options: Parameters<typeof dependenciesOf>[1] & {
    volume?: boolean;
    defaultExtensions?: readonly string[];
    machineSettings?: Record<string, unknown>;
    lateMachineSettings?: Record<string, unknown>;
    mcpConfiguration?: Record<string, unknown>;
    devPort?: string;
    created?: boolean;
    previewNoteAlways?: boolean;
    extensionsOncePerUser?: boolean;
    cancellation?: AbortSignal;
    root?: RecordingChannel;
    beforeStart?: ServerRequest['beforeStart'];
  } = {},
): Promise<{result: ServerResult; seen: Seen}> {
  const seen = freshSeen();
  const request: ServerRequest = {
    channel,
    rootChannel: options.root ?? rootChannelOf(),
    ...(options.volume === true
      ? {volumeMounted: true, channelAs: () => rootChannelOf()}
      : {volumeMounted: false}),
    remoteUser: 'node',
    defaultExtensions: options.defaultExtensions ?? [],
    devPort: options.devPort ?? '',
    created: options.created ?? false,
    ...(options.previewNoteAlways === true ? {previewNoteAlways: true} : {}),
    ...(options.extensionsOncePerUser === true
      ? {extensionsOncePerUser: true}
      : {}),
    machineSettings: options.machineSettings ?? {},
    lateMachineSettings: options.lateMachineSettings ?? {},
    mcpConfiguration: options.mcpConfiguration ?? {},
    onPhase: phase => {
      seen.phases.push(phase);
    },
    onDownloadPercent: percent => {
      seen.percents.push(percent);
    },
    cancellation: options.cancellation ?? NEVER,
    ...(options.beforeStart === undefined
      ? {}
      : {beforeStart: options.beforeStart}),
  };
  return {
    result: await runServerSteps(dependenciesOf(seen, options), request),
    seen,
  };
}

function scriptsOf(channel: RecordingChannel): string[] {
  return channel.calls.flatMap(call =>
    call.operation === 'runScript' ? [call.request.script] : [],
  );
}

function failureKind(result: ServerResult): string | undefined {
  return result.kind === 'failed' ? result.failure.kind : undefined;
}

function treesOf(channel: RecordingChannel): string[] {
  return scriptsOf(channel).map(script => {
    const found = /INSTALL_TREE='([^']*)'/.exec(script);
    return found?.[1] ?? 'none';
  });
}

/** A gallery's answer offering acme.tool 1.2.0 for every platform. */
const ACME_TOOL_ANSWER = {
  results: [
    {
      extensions: [
        {
          versions: [
            {
              version: '1.2.0',
              targetPlatform: 'universal',
              files: [
                {
                  assetType: 'Microsoft.VisualStudio.Services.VSIXPackage',
                  source: 'https://gallery.invalid/acme.tool-1.2.0.vsix',
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

/** A profile whose product template, not an override, chooses the source. */
const TEMPLATED: ProductProfile = {
  ...PROFILE,
  serverDownloadUrlTemplate:
    'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
};

describe('the server steps of a connect (card containers-08)', () => {
  it('transport contracts 5.0: every script of a connect sets umask 022 (F-0419 AC-37)', async () => {
    const channel = channelOf();
    await runSteps(channel);
    const scripts = scriptsOf(channel);
    const bootstrap = scripts.filter(script =>
      script.includes('INSTALL_TREE='),
    );
    const relay = scripts.filter(script => !script.includes('INSTALL_TREE='));
    deepStrictEqual(
      [
        bootstrap.length > 0 &&
          bootstrap.every(script => script.includes("INSTALL_UMASK='022'")),
        relay.length > 0 && relay.every(script => script.includes('umask 022')),
      ],
      [true, true],
    );
  });

  it('F-0503 5.0: a fresh install downloads, installs, starts and gives the port, the token and the paths', async () => {
    const channel = channelOf();
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [result, seen.phases],
      [
        {
          kind: 'started',
          port: 4321,
          connectionToken: 'abcdefghijklmnopqrstuvwxyz012345',
          processId: 77,
          reused: false,
          nodePath: '/home/node/.fixture-server/bin/abc123/node',
          relayPath: result.kind === 'started' ? result.relayPath : '',
        },
        ['installing', 'startingServer'],
      ],
    );
  });

  it('brief-personalization §1 step 4: the hook before the start runs after the server files are in place, given the server’s node and data folder, and the server then starts', async () => {
    const channel = channelOf();
    const atHook: boolean[] = [];
    const given: unknown[] = [];
    const {result} = await runSteps(channel, {
      beforeStart: files => {
        given.push(files);
        atHook.push(
          channel.calls.some(call => call.operation === 'copyToHost'),
          scriptsOf(channel).some(isStart),
        );
        return Promise.resolve(undefined);
      },
    });
    deepStrictEqual(
      [result.kind, atHook, scriptsOf(channel).some(isStart), given],
      [
        'started',
        [true, false],
        true,
        [
          {
            nodePath: '/home/node/.fixture-server/bin/abc123/node',
            dataFolder: '/home/node/.fixture-server',
          },
        ],
      ],
    );
  });

  it('brief-personalization §1 step 4: a failure the hook before the start returns ends the steps with it, and the server never starts', async () => {
    const channel = channelOf();
    const failure: Failed = {
      kind: 'containerSetupFailed',
      retryable: false,
      silent: false,
      userAlreadyNotified: false,
      hints: [],
      diagnostics: [],
    };
    const {result, seen} = await runSteps(channel, {
      beforeStart: () => Promise.resolve(failure),
    });
    deepStrictEqual(
      [result, seen.phases, scriptsOf(channel).some(isStart)],
      [{kind: 'failed', failure}, ['installing'], false],
    );
  });

  it("F-0505 5.0 step 5: the new container's extensions reach the start as installs, in order", async () => {
    const channel = channelOf();
    await runSteps(channel, {defaultExtensions: ['a.b', 'c.d']});
    const start = scriptsOf(channel).find(isStart) ?? '';
    deepStrictEqual(
      [
        start.indexOf("'--install-extension' 'a.b'") <
          start.indexOf("'--install-extension' 'c.d'"),
        start.includes("'--install-extension' 'a.b'"),
      ],
      [true, true],
    );
  });

  /** The steps for acme.tool with a gallery and a volume, whose container side answers `cached`. */
  async function galleryRun(cached: 'yes' | 'no'): Promise<{
    channel: RecordingChannel;
    result: ServerResult;
  }> {
    const channel = channelOf({
      volume: true,
      extra: [
        answer(
          script => script === CACHE_SCRIPT,
          blockOf('Ok', `server.cached=${cached}`),
        ),
      ],
    });
    const {result} = await runSteps(channel, {
      volume: true,
      defaultExtensions: ['acme.tool'],
      profile: {...PROFILE, gallery: {serviceUrl: 'https://gallery.invalid'}},
      galleryAnswer: ACME_TOOL_ANSWER,
      checksum: CHECKSUM,
    });
    return {channel, result};
  }

  it('F-0419 AC-17: with a gallery, a package no cache holds reaches the start as its id, and the result carries the background step', async () => {
    const {channel, result} = await galleryRun('no');
    const ended = new AbortController();
    ended.abort();
    await (result.kind === 'started' ? result.afterReady : undefined)?.(
      ended.signal,
    );
    deepStrictEqual(
      [
        (scriptsOf(channel).find(isStart) ?? '').includes(
          "'--install-extension' 'acme.tool'",
        ),
        result.kind === 'started' && result.afterReady !== undefined,
      ],
      [true, true],
    );
  });

  it('F-0419 AC-5: with a gallery, a cached package leaves no background step', async () => {
    const {result} = await galleryRun('yes');
    deepStrictEqual(
      result.kind === 'started' ? result.afterReady : 'not started',
      undefined,
    );
  });

  it('F-0419 AC-5: with a gallery, a package the shared cache holds reaches the start as the file to install', async () => {
    const channel = channelOf({
      volume: true,
      extra: [
        answer(
          script => script === CACHE_SCRIPT,
          blockOf('Ok', 'server.cached=yes'),
        ),
      ],
    });
    await runSteps(channel, {
      volume: true,
      defaultExtensions: ['acme.tool'],
      profile: {...PROFILE, gallery: {serviceUrl: 'https://gallery.invalid'}},
      galleryAnswer: ACME_TOOL_ANSWER,
      checksum: CHECKSUM,
    });
    deepStrictEqual(
      (scriptsOf(channel).find(isStart) ?? '').includes(
        "'--install-extension' '/home/node/.fixture-server/extensionsCache/acme.tool-1.2.0.vsix'",
      ),
      true,
    );
  });

  it('F-0419: with a gallery and no volume, an extension the gallery offers nothing of reaches the start as its id', async () => {
    const channel = channelOf();
    await runSteps(channel, {
      defaultExtensions: ['acme.tool'],
      profile: {...PROFILE, gallery: {serviceUrl: 'https://gallery.invalid'}},
    });
    deepStrictEqual(
      (scriptsOf(channel).find(isStart) ?? '').includes(
        "'--install-extension' 'acme.tool'",
      ),
      true,
    );
  });

  it('F-0505 BR-11: a request with no extensions starts the server with no install', async () => {
    const channel = channelOf();
    await runSteps(channel);
    deepStrictEqual(
      (scriptsOf(channel).find(isStart) ?? '').includes('--install-extension'),
      false,
    );
  });

  it('F-0503 AC-52: the start runs with telemetry off (BR-17) and in host-proxy mode', async () => {
    const channel = channelOf();
    await runSteps(channel);
    const start = scriptsOf(channel).find(isStart) ?? '';
    deepStrictEqual(
      [
        start.includes("'--telemetry-level' 'off'"),
        start.includes("'--use-host-proxy'"),
      ],
      [true, true],
    );
  });

  it('F-1402, F-0503 BR-14(e): the override, the product template and the built-in table each give the address', async () => {
    const withTemplate: ProductProfile = {
      ...PROFILE,
      serverDownloadUrlTemplate:
        'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
    };
    const codium: ProductProfile = {...PROFILE, applicationName: 'codium'};
    const addresses: string[] = [];
    for (const [profile, override] of [
      [PROFILE, OVERRIDE],
      [withTemplate, undefined],
      [codium, undefined],
    ] as const) {
      const {seen} = await runSteps(channelOf(), {profile, override});
      addresses.push(seen.downloads[0]?.address ?? '');
    }
    deepStrictEqual(addresses, [
      'https://example.invalid/server-linux-x64.tar.gz',
      'https://product.invalid/linux-x64-abc123.tar.gz',
      'https://github.com/VSCodium/vscodium/releases/download/1.2.3/vscodium-reh-linux-x64-1.2.3.tar.gz',
    ]);
  });

  it("server-22: the download is handed the resolution's redirect rule", async () => {
    const withTemplate: ProductProfile = {
      ...PROFILE,
      serverDownloadUrlTemplate:
        'https://product.invalid/${os}-${arch}-${commit}.tar.gz',
      serverDownloadRedirectHosts: ['cdn.product.invalid'],
    };
    const rules = [];
    for (const [profile, override] of [
      [PROFILE, OVERRIDE],
      [withTemplate, undefined],
    ] as const) {
      const {seen} = await runSteps(channelOf(), {profile, override});
      rules.push(seen.downloads[0]?.redirect);
    }
    deepStrictEqual(rules, [
      {kind: 'any'},
      {
        kind: 'hosts',
        hosts: ['product.invalid', 'cdn.product.invalid'],
        settingKey: 'remote.serverDownloadRedirectHosts',
      },
    ]);
  });

  it('F-0503 BR-14(e): no source at all is noServerSource', async () => {
    const {result} = await runSteps(channelOf(), {override: undefined});
    deepStrictEqual(
      result.kind === 'failed' && [result.failure.kind, result.failure.reason],
      [
        'noServerSource',
        {
          id: 'noServerSource',
          values: ['remote-oss.remote-containers', 'fixture'],
        },
      ],
    );
  });

  it('F-0503 BR-14(d): an override that is not usable is noServerSource too', async () => {
    const {result} = await runSteps(channelOf(), {
      override: {
        value: 'https://x.invalid/${nope}',
        layer: 'defaultProfileUser',
      },
    });
    deepStrictEqual(failureKind(result), 'noServerSource');
  });

  it('F-0503 AC-38: a built-in table archive is kept under its version', async () => {
    const codium: ProductProfile = {...PROFILE, applicationName: 'codium'};
    const {seen} = await runSteps(channelOf(), {
      profile: codium,
      override: undefined,
      downloadFolder: '/cache',
    });
    const folder = clientArchiveFolder(
      '/cache',
      codium,
      archiveKeyOf('builtInTable', codium),
    );
    deepStrictEqual(
      seen.renames.map(([, destination]) => destination.startsWith(folder)),
      [true],
    );
  });

  it('F-0503 §3.2: the cache root is the download folder setting, else the temporary folder’s own folder', async () => {
    const withFolder = await runSteps(channelOf(), {downloadFolder: '/cache'});
    const unset = await runSteps(channelOf());
    const empty = await runSteps(channelOf(), {downloadFolder: ''});
    deepStrictEqual(
      [withFolder, unset, empty].map(({seen}) => seen.renames[0]?.[1]),
      [
        '/cache/fixture/stable/abc123/vscode-server-linux-x64.tar.gz',
        '/tmp/vscode-remote-containers/fixture/stable/abc123/vscode-server-linux-x64.tar.gz',
        '/tmp/vscode-remote-containers/fixture/stable/abc123/vscode-server-linux-x64.tar.gz',
      ].map(expected => expected),
    );
  });

  it('contracts §5.2: with the volume the first probe has no tree and the second has the tree of the first probe’s platform, and every later script has it', async () => {
    const channel = channelOf({volume: true});
    await runSteps(channel, {volume: true});
    deepStrictEqual(treesOf(channel), [
      '',
      TREE,
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      TREE,
    ]);
  });

  it('contracts §5.2: without the volume there is one probe and no script has a tree', async () => {
    const channel = channelOf();
    await runSteps(channel);
    deepStrictEqual(treesOf(channel), [
      '',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      'none',
      '',
      '',
    ]);
  });

  /** The log lines of a run on a container with `libc` that this connect `created` or not, that tell a preview platform. */
  async function previewLines(
    libc: string,
    created: boolean,
  ): Promise<string[]> {
    const {seen} = await runSteps(channelOf({libc}), {created});
    return seen.sink.lines
      .map(line => line.message)
      .filter(message => message.includes('is in preview'));
  }

  it('F-0502 AC-17: a container this connect created on Alpine logs its preview line once', async () => {
    deepStrictEqual(await previewLines('musl', true), [
      'Support for Alpine Linux is in preview.',
    ]);
  });

  it('F-0502 AC-17 (c163-preview-always-part): an attached container logs the preview line whether or not this connect created it, and still none for a glibc one on x64', async () => {
    const musl = await runSteps(channelOf({libc: 'musl'}), {
      previewNoteAlways: true,
    });
    const glibc = await runSteps(channelOf({libc: 'glibc'}), {
      previewNoteAlways: true,
    });
    function lines(seen: Seen): string[] {
      return seen.sink.lines
        .map(line => line.message)
        .filter(message => message.includes('is in preview'));
    }
    deepStrictEqual(
      [lines(musl.seen), lines(glibc.seen)],
      [['Support for Alpine Linux is in preview.'], []],
    );
  });

  it('F-0602 BR-4, F-0505 AC-22 (c163-once-per-user): the default extensions reach the start for a user with no server data yet, and not for one that has it', async () => {
    async function startWith(dataFolderExists: boolean): Promise<string> {
      const channel = channelOf({
        extra: [
          answer(
            script => script.startsWith('[ -e '),
            [],
            dataFolderExists ? 0 : 1,
          ),
        ],
      });
      await runSteps(channel, {
        defaultExtensions: ['a.b'],
        extensionsOncePerUser: true,
      });
      return scriptsOf(channel).find(isStart) ?? '';
    }
    deepStrictEqual(
      [
        (await startWith(false)).includes("'--install-extension' 'a.b'"),
        (await startWith(true)).includes("'--install-extension' 'a.b'"),
      ],
      [true, false],
    );
  });

  it('F-0502 AC-17: a container that ran already, or a glibc one on x64, logs no preview line', async () => {
    deepStrictEqual(
      [await previewLines('musl', false), await previewLines('glibc', true)],
      [[], []],
    );
  });

  it('F-0503 AC-43, BR-5, #4730: the cache file name is the reference’s own, with the update service’s platform token, for every product: Alpine on x64 is linux-alpine, Alpine on arm64 is alpine-arm64 with the quality, and a product that names its server otherwise has the same name', async () => {
    async function archiveNames(
      options: Parameters<typeof runSteps>[1],
      channel: RecordingChannel,
    ): Promise<Array<string | undefined>> {
      return (await runSteps(channel, options)).seen.renames.map(
        ([, destination]) => destination.split('/').at(-1),
      );
    }
    deepStrictEqual(
      [
        await archiveNames({}, channelOf({libc: 'musl'})),
        await archiveNames(
          {profile: {...PROFILE, quality: 'insider'}},
          channelOf({libc: 'musl', architecture: 'arm64'}),
        ),
        await archiveNames(
          {
            profile: {
              ...PROFILE,
              quality: 'insider',
              serverApplicationName: 'codium-server-insiders',
            },
          },
          channelOf(),
        ),
      ],
      [
        ['vscode-server-linux-alpine.tar.gz'],
        ['vscode-server-alpine-arm64-insider.tar.gz'],
        ['vscode-server-linux-x64-insider.tar.gz'],
      ],
    );
  });

  it('contracts §5.2: a musl container’s tree is under alpine', async () => {
    const channel = channelOf({libc: 'musl', volume: true});
    await runSteps(channel, {volume: true});
    deepStrictEqual(
      treesOf(channel)[1],
      TREE.replace('linux-x64', 'alpine-x64'),
    );
  });

  /** The log lines that echo a server-download setting, for a run with `options`. */
  async function settingLines(
    options: Parameters<typeof runSteps>[1],
    channel = channelOf(),
  ): Promise<string[]> {
    const {seen} = await runSteps(channel, options);
    return seen.sink.lines
      .map(line => line.message)
      .filter(message => message.startsWith('remote.serverDownload'));
  }

  it('F-0503 AC-26: with neither setting set, no line echoes a setting', async () => {
    deepStrictEqual(
      await settingLines({override: undefined, downloadFolder: ''}),
      [],
    );
  });

  it('F-0503 AC-26: each setting with a value gets its own line, the base URL as scheme, host and path', async () => {
    deepStrictEqual(
      await settingLines({
        override: {
          value: 'https://downloads.example.invalid/server/base',
          layer: 'defaultProfileUser',
        },
        downloadFolder: '/var/cache/servers',
      }),
      [
        'remote.serverDownloadBaseUrl = https://downloads.example.invalid/server/base',
        'remote.serverDownloadFolder = /var/cache/servers',
      ],
    );
  });

  it('F-0503 AC-26: a base URL with a user, a password, a query and a fragment is logged without them', async () => {
    deepStrictEqual(
      await settingLines({
        override: {
          value:
            'https://user:secret@downloads.example.invalid/base?token=x#top',
          layer: 'defaultProfileUser',
        },
      }),
      ['remote.serverDownloadBaseUrl = https://downloads.example.invalid/base'],
    );
  });

  it('card #3738: the user’s redirect hosts reach the download’s rule with the setting’s key, and a log line names them', async () => {
    const {seen} = await runSteps(channelOf(), {
      profile: TEMPLATED,
      override: undefined,
      redirectHosts: ['Mirror.Example.net', 'mirror.example.net'],
    });
    deepStrictEqual(
      [
        seen.downloads.map(request => request.redirect),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('server download:')),
      ],
      [
        [
          {
            kind: 'hosts',
            hosts: ['product.invalid', 'mirror.example.net'],
            settingKey: 'remote.serverDownloadRedirectHosts',
          },
        ],
        [
          'server download: remote.serverDownloadRedirectHosts also allows redirects to mirror.example.net',
        ],
      ],
    );
  });

  it('card #3738: an entry that is not a host name is dropped from the rule and named once in a warning', async () => {
    const {seen} = await runSteps(channelOf(), {
      profile: TEMPLATED,
      override: undefined,
      redirectHosts: ['https://x.example.net', 'mirror.example.net'],
    });
    deepStrictEqual(
      [
        seen.downloads.map(request =>
          request.redirect.kind === 'hosts' ? request.redirect.hosts : 'any',
        ),
        seen.sink.lines
          .filter(line => line.message.includes('ignores'))
          .map(line => [line.level, line.message]),
      ],
      [
        [['product.invalid', 'mirror.example.net']],
        [
          [
            'warn',
            'remote.serverDownloadRedirectHosts ignores https://x.example.net: not a host name',
          ],
        ],
      ],
    );
  });

  it('card #3738: with no hosts listed no line is logged, and with an override the rule still allows any host', async () => {
    const plain = await runSteps(channelOf(), {
      profile: TEMPLATED,
      override: undefined,
      redirectHosts: [],
    });
    const overridden = await runSteps(channelOf(), {
      redirectHosts: ['mirror.example.net'],
    });
    deepStrictEqual(
      [
        plain.seen.sink.lines.some(line =>
          line.message.startsWith('server download:'),
        ),
        overridden.seen.downloads.map(request => request.redirect.kind),
      ],
      [false, ['any']],
    );
  });

  it('F-0503 AC-26: the lines come on a connect that reuses the server as well', async () => {
    deepStrictEqual(
      await settingLines(
        {
          volume: true,
          override: {
            value: 'https://downloads.example.invalid/server/base',
            layer: 'defaultProfileUser',
          },
          downloadFolder: '/var/cache/servers',
        },
        channelOf({volume: true, treeComplete: true}),
      ),
      [
        'remote.serverDownloadBaseUrl = https://downloads.example.invalid/server/base',
        'remote.serverDownloadFolder = /var/cache/servers',
      ],
    );
  });

  it('F-0503 AC-1: a complete tree is reused: no installing phase, no download, no install', async () => {
    const channel = channelOf({volume: true, treeComplete: true});
    const {result, seen} = await runSteps(channel, {volume: true});
    deepStrictEqual(
      [
        result.kind,
        seen.phases,
        seen.downloads,
        channel.calls.filter(call => call.operation === 'copyToHost'),
      ],
      ['started', ['startingServer'], [], []],
    );
  });

  it('F-0503 AC-12: an installed server is reused with no download', async () => {
    const first = hostFacts('glibc', undefined, true);
    const reusing = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        answer(isProbe, blockOf('Ok', ...first)),
        answer(isRelay, []),
        ...FIRST_START,
        answer(isStart, REUSED),
      ],
    });
    const {seen} = await runSteps(reusing);
    deepStrictEqual([seen.phases, seen.downloads], [[], []]);
  });

  it('F-0503 AC-31, AC-32: F-0503 7.E3: an unsupported machine on Alpine and on glibc is S031 and S359, with the machine named, and a failed first probe runs no second one', async () => {
    const outcomes: unknown[] = [];
    for (const libc of ['musl', 'glibc']) {
      const channel = new RecordingChannel({
        identity: 'c1',
        platformHint: 'linux',
        scripts: [
          answer(
            isProbe,
            blockOf('UnsupportedArch', 'host.arch=armv7l', `host.libc=${libc}`),
          ),
        ],
      });
      const {result} = await runSteps(channel, {volume: true});
      outcomes.push([
        result.kind === 'failed' && result.failure.reason,
        channel.calls.length,
      ]);
    }
    deepStrictEqual(outcomes, [
      [{id: 'S031', values: ['armv7l']}, 1],
      [{id: 'S359', values: ['armv7l']}, 1],
    ]);
  });

  it('contracts §5.2: a second probe that fails ends the connect as serverFailed', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        answer(isFirstProbe, blockOf('Ok', ...hostFacts('glibc', false))),
        answer(isTreeProbe, blockOf('SomethingElse')),
      ],
    });
    const {result} = await runSteps(channel, {volume: true});
    deepStrictEqual(failureKind(result), 'serverFailed');
  });

  it('F-0503 BR-14: the override policy comes from lib-product’s table, and a table without one is a defect', () => {
    deepStrictEqual(
      [
        containersOverridePolicy().settingKey,
        (() => {
          try {
            return containersOverridePolicy({});
          } catch (caught) {
            return String(caught);
          }
        })(),
      ],
      [
        'remote.serverDownloadBaseUrl',
        'Error: lib-product names no override policy for remote-containers',
      ],
    );
  });

  it('F-0503 7.E3: an unsupported platform is S031 and the system is named', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        answer(isProbe, blockOf('UnsupportedPlatform', 'host.os=FreeBSD')),
      ],
    });
    const {result} = await runSteps(channel);
    deepStrictEqual(result.kind === 'failed' && result.failure.reason, {
      id: 'S031',
      values: ['FreeBSD'],
    });
  });

  it('F-0503 7.E1: a probe that reports a failure of its own is serverFailed, and the log names the kind', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [answer(isProbe, blockOf('NoBash'))],
    });
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => !message.startsWith('remote.serverDownload')),
      ],
      ['serverFailed', ['the probe failed: probeFailed']],
    );
  });

  it('F-0503 7.E1: a start that finds the prerequisites missing is requirementsNotMet', async () => {
    const {result} = await runSteps(
      channelOf({start: blockOf('LinuxPrereqs'), startStatus: 0}),
    );
    deepStrictEqual(failureKind(result), 'requirementsNotMet');
  });

  it("F-0503 7.E1: the requirements failure carries the check's output as its text, unread", async () => {
    const {result} = await runSteps(
      channelOf({
        start: blockOf(
          'LinuxPrereqs',
          'server.prerequisites.1=Warning: Missing GLIBC >= 2.28!',
          'server.prerequisites.2=Error: Missing required dependencies.',
        ),
        startStatus: 0,
      }),
    );
    deepStrictEqual(result.kind === 'failed' && result.failure.reason, {
      text: 'Warning: Missing GLIBC >= 2.28!\nError: Missing required dependencies.',
    });
  });

  it('F-0503 5.0 step 6: a server with no requirements helper is logged at warn', async () => {
    const {seen} = await runSteps(
      channelOf({
        start: blockOf(
          'Ok',
          'server.port=4321',
          'server.pid=77',
          'server.token=abcdefghijklmnopqrstuvwxyz012345',
          'server.prerequisitesHelper=missing',
        ),
      }),
    );
    deepStrictEqual(
      seen.sink.lines
        .filter(line => line.level === 'warn')
        .map(line => line.message),
      [
        "the server has no requirements helper; the container's requirements weren't checked",
      ],
    );
  });

  it('F-0503 7.E4: a start that fails otherwise is serverFailed', async () => {
    const {result} = await runSteps(
      channelOf({start: blockOf('ServerFailedToStart')}),
    );
    deepStrictEqual(failureKind(result), 'serverFailed');
  });

  it("containers-130: a start that fails after the archive came from the client's cache removes the cache entry and the server folders, logs both, and is serverFailed", async () => {
    const channel = channelOf({
      volume: true,
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, DROPPED)],
    });
    const {result, seen} = await runSteps(channel, {
      volume: true,
      cached: true,
    });
    const drop = channel.calls.find(
      call => call.operation === 'runScript' && isDrop(call.request.script),
    );
    deepStrictEqual(
      [
        failureKind(result),
        seen.removed.map(file => file.endsWith('.tar.gz')),
        seen.downloads.length,
        drop?.operation === 'runScript'
          ? [
              drop.request.environment.SERVER_FOLDER_1,
              drop.request.environment.SERVER_FOLDER_2,
            ]
          : undefined,
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('removed')),
      ],
      [
        'serverFailed',
        [true],
        0,
        [TREE, '/home/node/.fixture-server/bin/abc123'],
        [
          `the cached server archive ${seen.removed[0] ?? ''} was removed: the server didn't start from it`,
          `the server folders ${TREE}, /home/node/.fixture-server/bin/abc123 were removed: node cannot run from them`,
        ],
      ],
    );
  });

  it('containers-130: a start that fails on a server the volume already held drops the server folders, and the cache entry too when it is there', async () => {
    const channel = channelOf({
      volume: true,
      treeComplete: true,
      installed: true,
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, DROPPED)],
    });
    const {result, seen} = await runSteps(channel, {volume: true});
    deepStrictEqual(
      [
        failureKind(result),
        seen.removed,
        scriptsOf(channel).filter(isDrop).length,
      ],
      ['serverFailed', [], 1],
    );
  });

  it('containers-130: a start that fails on an installed server reused with no download source drops nothing', async () => {
    const channel = channelOf({
      volume: true,
      treeComplete: true,
      installed: true,
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, [])],
    });
    const {result, seen} = await runSteps(channel, {
      volume: true,
      override: undefined,
      cached: true,
    });
    deepStrictEqual(
      [failureKind(result), seen.removed, scriptsOf(channel).filter(isDrop)],
      ['serverFailed', [], []],
    );
  });

  it("containers-130: a start that fails while the folder's own node runs drops the cache entry and keeps the server folders", async () => {
    const channel = channelOf({
      volume: true,
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, ['result=kept'])],
    });
    const {result, seen} = await runSteps(channel, {
      volume: true,
      cached: true,
    });
    deepStrictEqual(
      [
        failureKind(result),
        seen.removed.map(file => file.endsWith('.tar.gz')),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('kept')),
      ],
      [
        'serverFailed',
        [true],
        [`the server folders were kept: node runs from ${TREE}`],
      ],
    );
  });

  it("containers-130: a start that fails after this connect's own download leaves the cache and the folders alone", async () => {
    const channel = channelOf({
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, [])],
    });
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [
        failureKind(result),
        seen.removed.filter(file =>
          file.endsWith('vscode-server-linux-x64.tar.gz'),
        ),
        scriptsOf(channel).filter(isDrop).length,
      ],
      ['serverFailed', [], 0],
    );
  });

  it('containers-130: a drop script that fails is logged and the connect still ends in serverFailed', async () => {
    const channel = channelOf({
      start: blockOf('ServerFailedToStart'),
      extra: [answer(isDrop, [], 1)],
    });
    const {result, seen} = await runSteps(channel, {cached: true});
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('were not all removed')),
      ],
      [
        'serverFailed',
        [
          'the server folders /home/node/.fixture-server/bin/abc123 were not all removed',
        ],
      ],
    );
  });

  it('F-0503 3.5: a server that listens on a socket is serverFailed', async () => {
    const {result} = await runSteps(
      channelOf({
        start: blockOf(
          'Ok',
          'server.socketPath=/tmp/s.sock',
          'server.pid=77',
          'server.token=abcdefghijklmnopqrstuvwxyz012345',
          'server.reused=no',
        ),
      }),
    );
    deepStrictEqual(failureKind(result), 'serverFailed');
  });

  it('F-0503 3.5: a reused server is told in the log', async () => {
    const channel = channelOf({
      start: blockOf(
        'Ok',
        'server.port=4321',
        'server.pid=77',
        'server.token=abcdefghijklmnopqrstuvwxyz012345',
        'server.reused=yes',
      ),
    });
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [
        result.kind === 'started' && result.reused,
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('reusing')),
      ],
      [true, ['reusing the running server']],
    );
  });

  it('containers-107: a devPort reaches the start script as the one-port range, and no devPort leaves the port dynamic', async () => {
    const fixed = channelOf();
    await runSteps(fixed, {devPort: '32100-32100'});
    const dynamic = channelOf();
    await runSteps(dynamic);
    function startScript(channel: ReturnType<typeof channelOf>): string {
      const call = channel.calls.find(
        each => each.operation === 'runScript' && isStart(each.request.script),
      );
      return call?.operation === 'runScript' ? call.request.script : '';
    }
    deepStrictEqual(
      [
        startScript(fixed).includes("'32100-32100'"),
        startScript(dynamic).includes("'32100-32100'"),
        startScript(dynamic).includes("'--port' '0'"),
      ],
      [true, false, true],
    );
  });

  it('containers-107, F-0502 7.E14: a devPort the server refuses as malformed ends the start as the setup failure, with no start script run', async () => {
    const channel = channelOf();
    const {result} = await runSteps(channel, {devPort: '70000-70000'});
    deepStrictEqual(
      [
        result.kind,
        channel.calls.filter(
          call =>
            call.operation === 'runScript' && isStart(call.request.script),
        ).length,
      ],
      ['failed', 0],
    );
  });

  it('server-26: a server that already runs gives no startingServer phase and no Starting VS Code Server line, only the reuse line', async () => {
    const {seen} = await runSteps(channelOf({start: REUSED}));
    const messages = seen.sink.lines.map(line => line.message);
    deepStrictEqual(
      [
        seen.phases,
        messages.includes('Starting VS Code Server'),
        messages.includes('reusing the running server'),
      ],
      [['installing'], false, true],
    );
  });

  it('server-26: a launch gives the phase and the line, in that order, before the ready result', async () => {
    const {seen} = await runSteps(channelOf());
    const messages = seen.sink.lines.map(line => line.message);
    deepStrictEqual(
      [
        seen.phases,
        messages.indexOf('Starting VS Code Server') <
          messages.indexOf('server listening on 127.0.0.1:4321'),
        messages.includes('Starting VS Code Server'),
      ],
      [['installing', 'startingServer'], true, true],
    );
  });

  it('F-0503 3.5: the log says the server starts and where it listens, and never holds the token', async () => {
    const {seen} = await runSteps(channelOf());
    const messages = seen.sink.lines.map(line => line.message);
    deepStrictEqual(
      [
        messages.includes('Starting VS Code Server'),
        messages.includes('server listening on 127.0.0.1:4321'),
        messages.some(message =>
          message.includes('abcdefghijklmnopqrstuvwxyz012345'),
        ),
      ],
      [true, true, false],
    );
  });

  it('F-1402 AC-2, F-0503 AC-50: a licence the user declines ends the connect as cancelled, with no transfer and no start', async () => {
    const licensed: ProductProfile = {...PROFILE, serverLicense: ['terms']};
    const channel = channelOf();
    const {result, seen} = await runSteps(channel, {
      profile: licensed,
      override: {
        value: 'https://update.code.visualstudio.com/x/${os}-${arch}.tar.gz',
        layer: 'defaultProfileUser',
      },
      modal: {askUser: () => Promise.resolve('cancel')},
    });
    deepStrictEqual(
      [
        failureKind(result),
        seen.downloads,
        channel.calls.filter(call => call.operation === 'copyToHost'),
        scriptsOf(channel).some(isStart),
      ],
      ['cancelled', [], [], false],
    );
  });

  it('F-0503 AC-51 (f0503-q2): a licence the user declines on a complete tree on the volume ends the connect as cancelled before any start', async () => {
    const licensed: ProductProfile = {...PROFILE, serverLicense: ['terms']};
    const channel = channelOf({volume: true, treeComplete: true});
    const {result, seen} = await runSteps(channel, {
      volume: true,
      profile: licensed,
      override: {
        value: 'https://update.code.visualstudio.com/x/${os}-${arch}.tar.gz',
        layer: 'defaultProfileUser',
      },
      modal: {askUser: () => Promise.resolve('cancel')},
    });
    deepStrictEqual(
      [failureKind(result), seen.downloads, scriptsOf(channel).some(isStart)],
      ['cancelled', [], false],
    );
  });

  it('R-68: a licence the user accepts is passed to the start', async () => {
    const licensed: ProductProfile = {...PROFILE, serverLicense: ['terms']};
    const channel = channelOf();
    await runSteps(channel, {
      profile: licensed,
      override: {
        value: 'https://update.code.visualstudio.com/x/${os}-${arch}.tar.gz',
        layer: 'defaultProfileUser',
      },
    });
    deepStrictEqual(
      (scriptsOf(channel).find(isStart) ?? '').includes(
        "'--accept-server-license-terms'",
      ),
      true,
    );
  });

  /** A record of acceptances in memory: what a profile remembers. */
  function profileStore(): AcceptanceStore {
    const accepted = new Set<string>();
    return {
      isAccepted: key => accepted.has(key),
      accept: key => {
        accepted.add(key);
        return Promise.resolve();
      },
    };
  }

  const LICENSED_OPTIONS = {
    profile: {...PROFILE, serverLicense: ['terms']},
    override: {
      value: 'https://update.code.visualstudio.com/x/${os}-${arch}.tar.gz',
      layer: 'defaultProfileUser',
    },
  } as const;

  it('F-1402 AC-3: an acceptance is remembered for the profile, so the next connect asks nothing, and another profile is asked again', async () => {
    const store = profileStore();
    const first = await runSteps(channelOf(), {...LICENSED_OPTIONS, store});
    const second = await runSteps(channelOf(), {...LICENSED_OPTIONS, store});
    const other = await runSteps(channelOf(), {
      ...LICENSED_OPTIONS,
      store: profileStore(),
    });
    deepStrictEqual(
      [
        first.seen.asked.length,
        second.seen.asked.length,
        other.seen.asked.length,
      ],
      [1, 0, 1],
    );
  });

  it('F-1402 AC-5: on a volume that holds the server, the licence is asked before any start, an acceptance starts the server that is there without a transfer, and the next connect asks nothing', async () => {
    const store = profileStore();
    const channel = channelOf({volume: true, treeComplete: true});
    const first = await runSteps(channel, {
      ...LICENSED_OPTIONS,
      volume: true,
      store,
    });
    const next = await runSteps(channelOf({volume: true, treeComplete: true}), {
      ...LICENSED_OPTIONS,
      volume: true,
      store,
    });
    deepStrictEqual(
      [
        first.seen.asked.length,
        first.seen.downloads,
        (scriptsOf(channel).find(isStart) ?? '').includes(
          "'--accept-server-license-terms'",
        ),
        next.seen.asked.length,
      ],
      [1, [], true, 0],
    );
  });

  it('F-0503 7.E2: a download that fails once is tried again and the connect goes on, with one line naming what failed', async () => {
    const {result, seen} = await runSteps(channelOf(), {
      downloads: [{kind: 'failed', detail: 'ECONNRESET'}],
    });
    const lines = seen.sink.lines
      .map(line => line.message)
      .filter(message => message.includes('retrying once'));
    deepStrictEqual(
      [result.kind, seen.downloads.length, lines],
      [
        'started',
        2,
        [
          'the server download failed (https://example.invalid/server-linux-x64.tar.gz, /tmp/vscode-remote-containers/fixture/stable/abc123/vscode-server-linux-x64.tar.gz): ECONNRESET; retrying once',
        ],
      ],
    );
  });

  it('server-23: a download answered 401 or 403 is not tried again, and the log carries the text', async () => {
    const outcomes = [];
    for (const status of [401, 403]) {
      const {result, seen} = await runSteps(channelOf(), {
        downloads: [
          {
            kind: 'failed',
            detail: `Server returned ${String(status)}: the source asks for credentials`,
            cause: 'unauthorized',
            status,
          },
        ],
      });
      outcomes.push([
        failureKind(result),
        seen.downloads.length,
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.includes('(unauthorized)')),
      ]);
    }
    deepStrictEqual(outcomes, [
      [
        'serverFailed',
        1,
        [
          'the server was not installed: localDownload (unauthorized): Server returned 401: the source asks for credentials',
        ],
      ],
      [
        'serverFailed',
        1,
        [
          'the server was not installed: localDownload (unauthorized): Server returned 403: the source asks for credentials',
        ],
      ],
    ]);
  });

  it('server-23: a download answered with another HTTP error is still tried again', async () => {
    const {seen} = await runSteps(channelOf(), {
      downloads: [
        {kind: 'failed', detail: 'HTTP 503', cause: 'httpStatus', status: 503},
      ],
    });
    deepStrictEqual(seen.downloads.length, 2);
  });

  it('containers-55: the percents of the server download reach the request as they come, and nothing else of the transfer does', async () => {
    const {seen} = await runSteps(channelOf(), {percents: [0, 40, 100]});
    deepStrictEqual(seen.percents, [0, 40, 100]);
  });

  it('containers-55: a connect that downloads nothing reports no percent', async () => {
    const {seen} = await runSteps(channelOf(), {downloads: []});
    deepStrictEqual(seen.percents, []);
  });

  it('F-0503 7.E2: a download that fails twice is serverFailed, after exactly two tries', async () => {
    const failure: DownloadResult = {
      kind: 'failed',
      detail: 'ECONNRESET',
    };
    const {result, seen} = await runSteps(channelOf(), {
      downloads: [failure, failure],
    });
    deepStrictEqual(
      [failureKind(result), seen.downloads.length],
      ['serverFailed', 2],
    );
  });

  it('F-0503 7.E2: a download the user cancels ends the connect as cancelled, without a second try', async () => {
    const {result, seen} = await runSteps(channelOf(), {
      downloads: [{kind: 'cancelled'}],
    });
    deepStrictEqual(
      [failureKind(result), seen.downloads.length],
      ['cancelled', 1],
    );
  });

  it('F-0503 3.5: an archive of a quality other than stable has the quality in its name', async () => {
    const insiders: ProductProfile = {...PROFILE, quality: 'insider'};
    const {seen} = await runSteps(channelOf(), {profile: insiders});
    deepStrictEqual(
      seen.renames.map(([, destination]) => destination.split('/').at(-1)),
      ['vscode-server-linux-x64-insider.tar.gz'],
    );
  });

  it('contracts §2: a probe whose channel fails some other way than a cancel is serverFailed', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        {
          interpreter: 'posixShell',
          matches: isProbe,
          lines: [],
          ending: {
            kind: 'fail',
            failure: {kind: 'channelClosed', detail: 'container stopped'},
          },
        },
      ],
    });
    const {result} = await runSteps(channel);
    deepStrictEqual(failureKind(result), 'serverFailed');
  });

  it('F-0503 7.E2: a copy that fails is not tried again', async () => {
    const channel = channelOf({
      extra: [answer(isDiscard, blockOf('Ok'))],
      copies: [
        {
          matches: () => true,
          ending: {
            kind: 'fail',
            failure: {kind: 'copyFailed', detail: 'disk full'},
          },
        },
      ],
    });
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [failureKind(result), seen.downloads.length],
      ['serverFailed', 1],
    );
  });

  it('F-0503 7.E2: a channel that closes during the install is serverFailed and is not tried again', async () => {
    const closing = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        answer(isFirstProbe, blockOf('Ok', ...hostFacts('glibc', undefined))),
        answer(isRelay, []),
        ...FIRST_START,
        answer(isStart, STARTED),
        {
          interpreter: 'posixShell',
          matches: isInstall,
          lines: [],
          ending: {
            kind: 'fail',
            failure: {kind: 'channelClosed', detail: 'container stopped'},
          },
        },
        answer(isDiscard, blockOf('Ok')),
      ],
      copies: [COPIED],
    });
    const {result, seen} = await runSteps(closing);
    deepStrictEqual(
      [failureKind(result), seen.downloads.length],
      ['serverFailed', 1],
    );
  });

  it('contracts §2 cancel: a cancellation during the probe is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const {result} = await runSteps(channelOf(), {
      cancellation: controller.signal,
    });
    deepStrictEqual(failureKind(result), 'cancelled');
  });

  it('contracts §1: a relay script that cannot be installed is serverFailed', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [
        answer(isProbe, blockOf('Ok', ...hostFacts('glibc', undefined))),
        answer(isRelay, [], 1),
      ],
    });
    const {result} = await runSteps(channel);
    deepStrictEqual(failureKind(result), 'serverFailed');
  });

  it('contracts §2: a probe that fails in some other way is serverFailed', async () => {
    const channel = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [answer(isProbe, blockOf('SomethingElse'))],
    });
    const {result} = await runSteps(channel);
    deepStrictEqual(failureKind(result), 'serverFailed');
  });
});

describe('the server steps write the machine settings once (card containers-73, #3990)', () => {
  const WRITE: ScriptAnswer = answer(
    script => script.includes('Machine/settings.json.part'),
    [],
  );
  const RECORD: ScriptAnswer = answer(
    script => script.includes('.requireLocalPortPending.part'),
    [],
  );
  const SETTINGS = {'remote.otherPortsAttributes': {label: 'Other'}};

  it('F-1101 BR-23, F-0506 BR-9: the file is read, written and marked after the relay script and before the server starts', async () => {
    const channel = channelOf({extra: [WRITE]});
    const {result} = await runSteps(channel, {machineSettings: SETTINGS});
    const scripts = scriptsOf(channel);
    function positionOf(matches: (script: string) => boolean): number {
      return scripts.findIndex(matches);
    }
    deepStrictEqual(
      [
        result.kind,
        positionOf(isRelay) < positionOf(isSettingsRead),
        positionOf(isSettingsRead) <
          positionOf(script => script.includes('Machine/settings.json.part')),
        positionOf(script => script.includes('Machine/settings.json.part')) <
          positionOf(isSettingsMark),
        positionOf(isSettingsMark) < positionOf(isStart),
      ],
      ['started', true, true, true, true],
    );
  });

  /** The text of the settings file the steps wrote on `channel`. */
  function writtenText(channel: RecordingChannel): string {
    const request = channel.calls.flatMap(call =>
      call.operation === 'runScript' &&
      call.request.script.includes('Machine/settings.json.part')
        ? [call.request]
        : [],
    )[0];
    return request?.input.kind === 'text' ? request.input.text : '';
  }

  /** The texts of every settings file the steps wrote on `channel`, in order. */
  function settingsTexts(channel: RecordingChannel): string[] {
    return channel.calls.flatMap(call =>
      call.operation === 'runScript' &&
      call.request.script.includes('Machine/settings.json.part') &&
      call.request.input.kind === 'text'
        ? [call.request.input.text]
        : [],
    );
  }

  const LATE = {
    'remote.portsAttributes': {'3000': {requireLocalPort: true}},
  };

  /** A reading of the pending record that ends with `status`. */
  function recordRead(status: number): ScriptAnswer {
    return answer(
      script =>
        script.includes("base64 < '") &&
        script.includes('.requireLocalPortPending'),
      [],
      status,
    );
  }

  it('F-1101 AC-7: a first start writes the pending record with the late settings after the settings file and before the marker, and the file itself has no requireLocalPort', async () => {
    const channel = channelOf({extra: [WRITE, RECORD]});
    const {result} = await runSteps(channel, {
      machineSettings: SETTINGS,
      lateMachineSettings: LATE,
    });
    const scripts = scriptsOf(channel);
    const recordAt = scripts.findIndex(script =>
      script.includes('.requireLocalPortPending.part'),
    );
    const record = channel.calls.flatMap(call =>
      call.operation === 'runScript' &&
      call.request.script.includes('.requireLocalPortPending.part') &&
      call.request.input.kind === 'text'
        ? [call.request.input.text]
        : [],
    );
    deepStrictEqual(
      [
        result.kind === 'started'
          ? result.requireLocalPort !== undefined
          : false,
        settingsTexts(channel).some(text => text.includes('requireLocalPort')),
        scripts.findIndex(isSettingsWrite) < recordAt,
        recordAt < scripts.findIndex(isSettingsMark),
        record.map(text => JSON.parse(text) as unknown),
      ],
      [true, false, true, true, [LATE]],
    );
  });

  it('F-1101 AC-7: a pending record that cannot be written fails the connect before the marker, with its detail', async () => {
    const channel = channelOf({
      extra: [
        WRITE,
        answer(
          script => script.includes('.requireLocalPortPending.part'),
          [],
          1,
        ),
      ],
    });
    const {result, seen} = await runSteps(channel, {
      machineSettings: SETTINGS,
      lateMachineSettings: LATE,
    });
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the machine settings')),
        scriptsOf(channel).some(isSettingsMark),
      ],
      [
        'containerSetupFailed',
        [
          'the machine settings were not written: pending record not written (exit 1)',
        ],
        false,
      ],
    );
  });

  it('F-1101 AC-7: a request with no late settings gives no steps around the forwards and no pending record', async () => {
    const channel = channelOf({extra: [WRITE]});
    const {result} = await runSteps(channel, {machineSettings: SETTINGS});
    deepStrictEqual(
      [
        result.kind === 'started' ? result.requireLocalPort : 'failed',
        scriptsOf(channel).some(script =>
          script.includes('.requireLocalPortPending'),
        ),
      ],
      [undefined, false],
    );
  });

  /** The answers to a restoring whose pending record holds `record`, over a settings file that lacks it. */
  function restoringOf(record: unknown): ScriptAnswer[] {
    function text(value: unknown): string[] {
      return [Buffer.from(JSON.stringify(value)).toString('base64')];
    }
    return [
      answer(isSettingsRead, ['marker:present']),
      answer(
        script =>
          script.includes("base64 < '") &&
          script.includes('.requireLocalPortPending'),
        record === undefined ? [] : text(record),
      ),
      answer(
        script =>
          script.includes("base64 < '") &&
          script.includes('Machine/settings.json'),
        text({}),
      ),
      answer(script => script.includes('.part'), []),
      answer(script => script.includes('rm -f'), []),
    ];
  }

  it('F-1101 AC-7: a restoring that writes the entries logs the port keys that hold requireLocalPort, and the restoring that writes nothing logs nothing', async () => {
    const late = {
      'remote.portsAttributes': {
        '3000': {requireLocalPort: true},
        '4000': {label: 'Other'},
      },
      'remote.otherPortsAttributes': {requireLocalPort: true},
    };
    async function logged(record: unknown): Promise<string[]> {
      const {result, seen} = await runSteps(
        channelOf({extra: restoringOf(record)}),
        {lateMachineSettings: late},
      );
      await (result.kind === 'started'
        ? result.requireLocalPort?.restore(NEVER)
        : undefined);
      return seen.sink.lines
        .map(line => line.message)
        .filter(message => message.startsWith('port attributes:'));
    }
    deepStrictEqual(
      [await logged(late), await logged(undefined)],
      [
        [
          'port attributes: requireLocalPort restored for 3000, otherPortsAttributes',
        ],
        [],
      ],
    );
  });

  it('F-1101 AC-7: a clearing or restoring step that fails is logged and does not reject', async () => {
    const channel = channelOf({
      extra: [
        answer(isSettingsRead, ['marker:present']),
        recordRead(4),
        recordRead(4),
      ],
    });
    const {result, seen} = await runSteps(channel, {
      lateMachineSettings: LATE,
    });
    const steps =
      result.kind === 'started' ? result.requireLocalPort : undefined;
    await steps?.clear(NEVER);
    await steps?.restore(NEVER);
    deepStrictEqual(
      seen.sink.lines
        .map(line => line.message)
        .filter(message => message.startsWith('the port attributes')),
      [
        'the port attributes were not cleared: settings file not read (exit 4)',
        'the port attributes were not completed: settings file not read (exit 4)',
      ],
    );
  });

  it('F-0506 BR-7, AC-9: the generated entry names the host’s pretty name and the tools its PATH holds, the release when it names none', async () => {
    const named = channelOf({prettyName: 'Debian GNU/Linux 12 (bookworm)'});
    const unnamed = channelOf();
    await runSteps(named);
    await runSteps(unnamed);
    function entryOf(channel: RecordingChannel): unknown {
      return (JSON.parse(writtenText(channel)) as Record<string, unknown>)[
        'github.copilot.chat.codeGeneration.instructions'
      ];
    }
    deepStrictEqual(
      [entryOf(named), entryOf(unnamed)],
      [
        [
          {
            text: 'This workspace runs in a dev container on Debian GNU/Linux 12 (bookworm). Command-line tools on its PATH: git, node.',
          },
        ],
        [
          {
            text: 'This workspace runs in a dev container on debian. Command-line tools on its PATH: git, node.',
          },
        ],
      ],
    );
  });

  it('F-0506 BR-13, 7.E5: a write that fails logs one line and fails the connect with the setup failure, before the server starts', async () => {
    const channel = channelOf({
      extra: [
        answer(script => script.includes('Machine/settings.json.part'), [], 1),
      ],
    });
    const {result, seen} = await runSteps(channel, {machineSettings: SETTINGS});
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the machine settings')),
        scriptsOf(channel).some(isStart),
        scriptsOf(channel).some(isSettingsMark),
      ],
      [
        'containerSetupFailed',
        [
          'the machine settings were not written: settings file not written (exit 1)',
        ],
        false,
        false,
      ],
    );
  });
});

describe('the server steps write the MCP configuration once (card #4019, F-0506)', () => {
  const CONFIGURATION: Record<string, unknown> = {
    servers: {echo: {type: 'stdio', command: 'cat'}},
  };

  it('F-0506 BR-1, BR-2, BR-9: the MCP file is read, written and marked after the settings marker and before the server starts', async () => {
    const channel = channelOf({
      extra: [answer(script => script.includes('User/mcp.json.part'), [])],
    });
    const {result} = await runSteps(channel, {mcpConfiguration: CONFIGURATION});
    const scripts = scriptsOf(channel);
    function positionOf(matches: (script: string) => boolean): number {
      return scripts.findIndex(matches);
    }
    deepStrictEqual(
      [
        result.kind,
        positionOf(isSettingsMark) < positionOf(isMcpRead),
        positionOf(isMcpRead) <
          positionOf(script => script.includes('User/mcp.json.part')),
        positionOf(script => script.includes('User/mcp.json.part')) <
          positionOf(isMcpMark),
        positionOf(isMcpMark) < positionOf(isStart),
      ],
      ['started', true, true, true, true],
    );
  });

  it('F-0506 BR-13: an MCP failure logs one line and fails the connect with the setup failure, before the server starts', async () => {
    const channel = channelOf({
      extra: [answer(script => script.includes('User/mcp.json.part'), [], 1)],
    });
    const {result, seen} = await runSteps(channel, {
      mcpConfiguration: CONFIGURATION,
    });
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the MCP configuration')),
        scriptsOf(channel).some(isStart),
      ],
      [
        'containerSetupFailed',
        [
          'the MCP configuration was not written: MCP configuration not written (exit 1)',
        ],
        false,
      ],
    );
  });
});

describe("the server steps with the volume's root step (card containers-25)", () => {
  it('contracts §5.2: with the volume, the root step runs after the first probe and before the second', async () => {
    const channel = channelOf({volume: true});
    const userCallsAtRoot: number[] = [];
    const root = rootChannelOf(undefined, undefined, () => {
      userCallsAtRoot.push(channel.calls.length);
    });
    const {result} = await runSteps(channel, {volume: true, root});
    const [call] = root.calls;
    deepStrictEqual(
      [
        result.kind,
        userCallsAtRoot,
        root.calls.map(rootCall => rootCall.operation),
        call?.operation === 'runScript' ? call.request.environment : undefined,
      ],
      [
        'started',
        [1],
        ['runScript', 'copyToHost', 'runScript'],
        {
          SHARED_FOLDER_1: '/vscode/fixture-server',
          SHARED_FOLDER_2: '/vscode/fixture-server/bin',
          SHARED_FOLDER_3: '/vscode/fixture-server/bin/linux-x64',
          SHARED_FOLDER_4: '/vscode/extensionsCache-fixture',
          SHARED_TREE: TREE,
          SHARED_LAUNCHER: 'bin/fixture-server',
          ACCOUNTS_FILE: '/etc/passwd',
          VOLUME_ROOT: '/vscode',
        },
      ],
    );
  });

  it('contracts §5.2: the second probe waits until the root step has ended', async () => {
    const channel = channelOf({volume: true});
    let release: (() => void) | undefined;
    const late = new RecordingChannel({
      identity: 'c1',
      platformHint: 'linux',
      scripts: [],
    });
    const root: RecordingChannel = Object.assign(late, {
      runScript: async () => {
        await new Promise<void>(resolve => {
          release = resolve;
        });
        return {kind: 'exited' as const, status: 0};
      },
    });
    const running = runSteps(channel, {volume: true, root});
    await new Promise(resolve => {
      setImmediate(resolve);
    });
    const callsWhileHeld = channel.calls.length;
    release?.();
    const {result} = await running;
    deepStrictEqual([callsWhileHeld, result.kind], [1, 'started']);
  });

  it('contracts §5.2: without the volume, the root channel is never used', async () => {
    const root = rootChannelOf();
    await runSteps(channelOf(), {root});
    deepStrictEqual(root.calls, []);
  });

  it("contracts §5.2: a root step that fails doesn't fail the connect", async () => {
    const root = rootChannelOf([], {
      kind: 'fail',
      failure: {kind: 'spawnFailed', detail: 'no root'},
    });
    const {result, seen} = await runSteps(channelOf({volume: true}), {
      volume: true,
      root,
    });
    deepStrictEqual(
      [
        result.kind,
        seen.sink.lines.some(
          line =>
            line.message ===
            "the volume's shared folders were not prepared: spawnFailed: no root",
        ),
      ],
      ['started', true],
    );
  });

  it('F-0419 AC-37: an incomplete tree is installed alone over the root channel, and the remote user’s channel installs nothing', async () => {
    const channel = channelOf({volume: true});
    const root = rootChannelOf();
    const {result} = await runSteps(channel, {volume: true, root});
    const [installed] = scriptsOf(root).filter(isInstall);
    deepStrictEqual(
      [
        result.kind,
        installed?.includes('TREE_SEALED=yes'),
        installed?.includes(`INSTALL_TREE='${TREE}'`),
        installed?.includes("LOCK_PREFIX='remote-lock.root'"),
        scriptsOf(channel).filter(isInstall),
      ],
      ['started', true, true, true, []],
    );
  });

  it('#3700: root’s install stages the archive in the settled platform folder, not the user’s temporary folder, and is given its hash', async () => {
    const channel = channelOf({volume: true});
    const root = rootChannelOf();
    await runSteps(channel, {volume: true, root});
    const [installed] = scriptsOf(root).filter(isInstall);
    deepStrictEqual(
      [
        root.calls.flatMap(call =>
          call.operation === 'copyToHost'
            ? [
                call.request.remotePath.startsWith(
                  `${TREE.slice(0, TREE.lastIndexOf('/'))}/server-`,
                ),
              ]
            : [],
        ),
        /ARCHIVE_SHA256='[0-9a-f]+'/.test(installed ?? ''),
      ],
      [[true], true],
    );
  });

  it('F-0419 AC-37: a complete tree is installed by no channel', async () => {
    const channel = channelOf({volume: true, treeComplete: true});
    const root = rootChannelOf();
    await runSteps(channel, {volume: true, root});
    deepStrictEqual(
      [scriptsOf(root).filter(isInstall), scriptsOf(channel).filter(isInstall)],
      [[], []],
    );
  });

  it('ruling-3604-server-tree: a container that runs nothing as root installs the server in the remote user’s own folder, never the volume’s tree, and the log says why', async () => {
    const channel = channelOf({volume: true});
    const root = rootChannelOf(['unable to find user root'], {
      kind: 'exit',
      status: 126,
    });
    const {result, seen} = await runSteps(channel, {volume: true, root});
    deepStrictEqual(
      [
        result.kind,
        scriptsOf(root).filter(isInstall),
        scriptsOf(channel).map(script =>
          script.includes("INSTALL_TREE='/vscode"),
        ),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the server is installed in')),
      ],
      [
        'started',
        [],
        [false, false, false, false, false, false, false, false, false, false],
        [
          "the server is installed in node's own folder, not the volume's shared tree, since the container ran no command as root: the root step gave no result (exit 126: unable to find user root)",
        ],
      ],
    );
  });

  it('ruling-3604-server-tree: a volume the root step could not settle is not used either, even with a complete tree on it', async () => {
    const channel = channelOf({volume: true, treeComplete: true});
    const root = rootChannelOf(
      blockOf(
        'CreateInstallDirFailed',
        'server.writeFailedPath=/vscode/fixture-server',
        'server.writeFailedError=mv: cannot move',
      ),
    );
    const {result, seen} = await runSteps(channel, {volume: true, root});
    deepStrictEqual(
      [
        result.kind,
        scriptsOf(channel).some(script =>
          script.includes("INSTALL_TREE='/vscode"),
        ),
        seen.sink.lines
          .map(line => line.message)
          .filter(message => message.startsWith('the server is installed in')),
      ],
      [
        'started',
        false,
        [
          "the server is installed in node's own folder, not the volume's shared tree, since the root step could not settle the volume: the volume's shared folder /vscode/fixture-server could not be settled: mv: cannot move",
        ],
      ],
    );
  });

  it('ruling-3604-server-tree: a tree that root could not unpack fails the connect, and is not installed as the remote user instead', async () => {
    const channel = channelOf({
      volume: true,
      extra: [answer(isDiscard, blockOf('Ok'))],
    });
    const root = rootChannelOf(undefined, undefined, undefined, [
      ...blockOf('UnpackFailed'),
    ]);
    const {result} = await runSteps(channel, {volume: true, root});
    deepStrictEqual(
      [failureKind(result), scriptsOf(channel).filter(isInstall)],
      ['serverFailed', []],
    );
  });

  it('F-0419 5.0 step 6: the install’s failure logs its status and what it could not write', async () => {
    const channel = channelOf({
      install: blockOf(
        'CreateInstallDirFailed',
        'server.writeFailedPath=/vscode/fixture-server',
        "server.writeFailedError=mkdir: can't create directory '/vscode/fixture-server': Permission denied",
      ),
      extra: [answer(isDiscard, blockOf('Ok'))],
    });
    const {result, seen} = await runSteps(channel);
    deepStrictEqual(
      [
        failureKind(result),
        seen.sink.lines
          .map(line => line.message)
          .filter(message =>
            message.startsWith('the server was not installed'),
          ),
      ],
      [
        'serverFailed',
        [
          "the server was not installed: scriptFailed (CreateInstallDirFailed): cannot write /vscode/fixture-server: mkdir: can't create directory '/vscode/fixture-server': Permission denied",
        ],
      ],
    );
  });

  it('contracts §5.2: each other transfer failure logs what it carries', () => {
    const channelFailure = {kind: 'channelClosed' as const, detail: 'gone'};
    deepStrictEqual(
      [
        transferredDetail({kind: 'scriptFailed', status: 'UnpackFailed'}),
        transferredDetail({kind: 'serverDownload', cause: 'downloadFailed'}),
        transferredDetail({
          kind: 'serverDownload',
          cause: 'downloadFailed',
          status: 404,
        }),
        transferredDetail({
          kind: 'localDownload',
          cause: 'network',
          detail: 'ECONNRESET',
        }),
        transferredDetail({kind: 'downloadTimeout', reason: 'stalled'}),
        transferredDetail({kind: 'verification', mismatch: 'checksum'}),
        transferredDetail({kind: 'copy', failure: channelFailure}),
        transferredDetail({kind: 'channelFailed', failure: channelFailure}),
        transferredDetail({kind: 'retriesExhausted', attempts: 30}),
        transferredDetail({
          kind: 'retriesExhausted',
          attempts: 30,
          lockPath: '/tmp/lock',
        }),
        transferredDetail({kind: 'unpack'}),
        transferredDetail({kind: 'noResultBlock'}),
        transferredDetail({kind: 'cancelled'}),
      ],
      [
        'scriptFailed (UnpackFailed)',
        'serverDownload (downloadFailed)',
        'serverDownload (downloadFailed, HTTP 404)',
        'localDownload (network): ECONNRESET',
        'downloadTimeout (stalled)',
        'verification (checksum)',
        'copy (channelClosed): gone',
        'channelFailed (channelClosed): gone',
        'retriesExhausted (30 attempts)',
        'retriesExhausted (30 attempts): lock /tmp/lock',
        'unpack',
        'noResultBlock',
        'cancelled',
      ],
    );
  });

  it('F-0503 7.E2 (card #4322): each unpack failure logs what the script named', () => {
    deepStrictEqual(
      [
        transferredDetail({kind: 'unpack', missing: 'tar'}),
        transferredDetail({kind: 'unpack', step: 'extract'}),
        transferredDetail({
          kind: 'unpack',
          step: 'extract',
          status: 2,
          freeKilobytes: 18432,
        }),
        transferredDetail({kind: 'unpack', step: 'move', error: 'mv: denied'}),
      ],
      [
        'unpack (missing tar)',
        'unpack (extract)',
        'unpack (extract, exit 2, 18432 KiB free)',
        'unpack (move): mv: denied',
      ],
    );
  });
});

/** A clock whose waits end at once, so a held lock costs a row nothing. */
const INSTANT_CLOCK: Clock = {now: () => 0, wait: () => Promise.resolve()};

/** The lock a busy install names. */
const INSTALL_LOCK = '/home/node/.vscode-server/bin/remote-lock.node.abc123';

describe('the waits for the install lock (card containers-65)', () => {
  /** The lines of a run whose install meets `install` and then the answers of `extra`, that name the lock or a reuse. */
  async function lockLines(
    install: readonly string[],
    extra: ScriptAnswer[],
  ): Promise<string[]> {
    const {seen} = await runSteps(channelOf({install, extra}), {
      clock: INSTANT_CLOCK,
    });
    return seen.sink.lines
      .map(line => line.message)
      .filter(
        message =>
          message.includes('install lock') ||
          message.includes('was installed by another window'),
      );
  }

  it('F-0419 BR-17: an install that waits says so at each attempt, and says when it took the lock', async () => {
    deepStrictEqual(
      await lockLines(blockOf('LockBusy', `server.lockPath=${INSTALL_LOCK}`), [
        answer(
          isInstall,
          blockOf('LockBusy', `server.lockPath=${INSTALL_LOCK}`),
        ),
        answer(isInstall, blockOf('Ok', 'timing.install=5')),
      ]),
      [
        `the server install waits for the install lock ${INSTALL_LOCK} (attempt 1 of 30)`,
        `the server install waits for the install lock ${INSTALL_LOCK} (attempt 2 of 30)`,
        `the server install took the install lock ${INSTALL_LOCK} after 3 attempts`,
      ],
    );
  });

  it('F-0419 BR-17: an install that finds the server installed under the lock says another window installed it', async () => {
    deepStrictEqual(await lockLines(blockOf('Ok'), []), [
      `the server ${PROFILE.commit} was installed by another window; this one reuses it`,
    ]);
  });

  it('F-0419 BR-17: an install that takes the lock at once and unpacks says nothing of the lock', async () => {
    deepStrictEqual(await lockLines(blockOf('Ok', 'timing.install=5'), []), []);
  });

  it('F-0419 BR-17: a start that waits for the lock says so, naming the start', async () => {
    const {seen} = await runSteps(
      channelOf({
        start: blockOf('LockBusy', `server.lockPath=${INSTALL_LOCK}`),
        extra: [answer(isStart, STARTED)],
      }),
      {clock: INSTANT_CLOCK},
    );
    deepStrictEqual(
      seen.sink.lines
        .map(line => line.message)
        .filter(message => message.startsWith('the server start')),
      [
        `the server start waits for the install lock ${INSTALL_LOCK} (attempt 1 of 30)`,
        `the server start took the install lock ${INSTALL_LOCK} after 2 attempts`,
      ],
    );
  });

  it('F-0419 BR-17: the start names its own step, and a lock without a path', () => {
    deepStrictEqual(
      [
        lockWaitLine('start', {kind: 'busy', attempt: 4, attempts: 30}),
        lockWaitLine('start', {kind: 'taken', attempts: 5}),
      ],
      [
        'the server start waits for the install lock (attempt 4 of 30)',
        'the server start took the install lock after 5 attempts',
      ],
    );
  });
});

describe('the server installed for the CLI on an SSH host (ruling-3268-install-root)', () => {
  it('with an install root and no server on the host, the probe and the install are both told the root, and the server’s node and data folder are under it', async () => {
    const channel = channelOf();
    const installed = await installedServerOnHost(dependenciesOf(freshSeen()), {
      channel,
      remoteUser: 'node',
      installRoot: '/opt/vs',
      onPhase: () => undefined,
      onDownloadPercent: () => undefined,
      cancellation: NEVER,
    });
    const bootstrap = scriptsOf(channel).filter(script =>
      script.includes('INSTALL_ROOT='),
    );
    deepStrictEqual(
      [
        installed,
        bootstrap.length,
        bootstrap.every(script => script.includes("INSTALL_ROOT='/opt/vs'")),
      ],
      [
        {
          kind: 'installed',
          nodeFolder: '/opt/vs/.fixture-server/bin/abc123',
          dataFolder: '/opt/vs/.fixture-server',
        },
        2,
        true,
      ],
    );
  });
});
