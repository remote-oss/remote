import {
  deepStrictEqual,
  notStrictEqual,
  rejects,
  strictEqual,
  throws,
} from 'node:assert';
import type {FixtureLicence} from './acceptance-cli-editor.ts';
import {
  changedKeyHostsFile,
  PASSKEY_VARIANTS,
  passkeyCopies,
  WINDOWS_AGENT_PIPE,
} from './acceptance-keys.ts';
import type {PortHolder} from './acceptance-occupy.ts';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  BROWSER_NAME,
  BROWSER_SETTING,
} from '../tests/acceptance/windows/external-browser.ts';
import {resolveCliPathFromVSCodeExecutablePath} from '@vscode/test-electron';
import {
  acceptanceConfiguration,
  type AttemptResult,
  bundleSuite,
  FRESH_RESOLVE_WAIT_MILLISECONDS,
  type Sleeper,
  downloadWithRetry,
  privateAssetDownload,
  retriedGhcrLayer,
  editorChoiceOf,
  chosenLaunches,
  selectionLine,
  editorExecutableOf,
  genuineVersionIn,
  baseContainersOf,
  publisherDownloadsRefusal,
  GENUINE_JOB,
  hostBaseVariables,
  runArgumentsOf,
  type CommandResult,
  FAILURE_LOG_LINES,
  HOST_STATE_COMMAND,
  failureReport,
  failureText,
  FORWARD_ALIASES,
  harnessSshConfig,
  sshConfigOf,
  type HarnessDependencies,
  type HarnessVariables,
  mappedPort,
  installsOf,
  packagedExtensions,
  pinnedExtensionsOf,
  removeBundles,
  runAcceptance,
  runCommand,
  runLaunches,
  runTestCli,
  engineHostVariable,
  standInEngines,
  archiveKindOf,
  releaseAssetUrlOf,
  tarArgsOf,
  unpackArchive,
  USAGE,
  VSCODIUM_PLATFORMS,
  VSCODIUM_RELEASE,
  vscodiumConfiguration,
  vscodiumConfigurations,
  vscodiumCliOf,
  vscodiumExecutableOf,
  waitForHost,
  withRetries,
  markDownloadRequests,
  writeUserSettings,
} from './acceptance.ts';
import {
  type RunDownloads,
  updateServicePinCommand,
} from './acceptance-downloads.ts';
import type {Started} from './acceptance-plain.ts';
import {
  failureCases,
  launchesOf,
  launchGroupOf,
  launchLabelled,
  settingsOfLaunch,
  type Launch,
  type RunnerLaunch,
  UNREACHABLE_GALLERY,
  WINDOW_PORT_RANGE,
} from './acceptance-launches.ts';
import {
  PARTS_TABLE,
  type PartsTable,
  partsOfTable,
  suiteFilesIn,
} from './acceptance-parts.ts';
import type {RunRegistry} from './acceptance-registry.ts';
import type {RunCluster} from './acceptance-kubernetes.ts';
import {runDistros, type RunWslDistros} from './acceptance-wsl.ts';
import {STOP_PROGRAM} from './acceptance-helper-stop.ts';
import {acceptanceRunId, devContainerImageOf} from './acceptance-run.ts';
import {pathExtraOf} from './path-extra.ts';
import {
  browserOriginsCommand,
  processListingCommand,
} from './browser-stand-in.ts';
import type {CommandRunner} from './command-runner.ts';
import {messageOf, REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

const CONTAINER = 'c0ffee';

/** The host's address on the run network, which the `routed` alias names. */
const ROUTED_ADDRESS = '172.18.0.2';

/** The macOS build's command-line wrapper in its archive (`unzip -Z1` of the pinned darwin release asset). */
const MACOS_CLI = path.join(
  'VSCodium - Insiders.app',
  'Contents',
  'Resources',
  'app',
  'bin',
  'codium-insiders',
);

/** Runs `body` with what it prints on `console.error` collected, and gives what it returned and those lines. */
async function withErrorLines<Result>(
  body: () => Promise<Result>,
): Promise<{result: Result; lines: string[]}> {
  const lines: string[] = [];
  const previousError = console.error;
  console.error = (line: unknown) => lines.push(String(line));
  try {
    return {result: await body(), lines};
  } finally {
    console.error = previousError;
  }
}

/** A harness whose commands succeed, recording each call; `answers` overrides the result of a command line, or of a program and its first argument. */
class FakeHarness implements HarnessDependencies {
  readonly calls: string[] = [];
  readonly sleeps: number[] = [];
  variables: HarnessVariables | undefined;
  runFolder = '';
  sshFailures = 0;
  bundleSuiteError: Error | undefined;
  testResult: AttemptResult = {exitCode: 0, output: ''};
  readonly labelResults = new Map<string, AttemptResult>();
  readonly launched: Array<string | undefined> = [];
  /** How many of the cluster's next deletes fail (#5428). */
  clusterStopFailures = 0;
  /** The files of the run's folder as the first launch found them, by name. */
  readonly firstLaunchFiles = new Map<string, string>();
  /** The files each plain launch leaves in the run's folder, by their path below it, with their text. */
  readonly leftFiles = new Map<string, string>();
  readonly answers = new Map<string, CommandResult>();
  /** What each launch with stand-ins found in its extensions folder when it started, by label: the stand-in's manifest, the list's last entry. */
  readonly standInFound = new Map<string, [unknown, unknown]>();
  /** What a client-search launch found in the run's folder when it started. */
  readonly clientLaunches: Array<{
    label: string;
    fakes: boolean;
    vanishing: boolean;
    tildeCopy: boolean;
    calls: string;
    settings: string;
  }> = [];

  /** The `XDG_STATE_HOME` in effect at each install of an extension. */
  readonly installState: Array<string | undefined> = [];
  readonly installGallery: Array<string | undefined> = [];

  readonly command = (
    program: string,
    programArguments: readonly string[],
  ): CommandResult => {
    this.calls.push([program, ...programArguments].join(' '));
    if (programArguments.includes('--install-extension')) {
      this.installState.push(process.env.XDG_STATE_HOME);
      this.installGallery.push(process.env.VSCODE_GALLERY_SERVICE_URL);
    }
    const answer =
      this.answers.get([program, ...programArguments].join(' ')) ??
      this.answers.get(`${program} ${programArguments[0] ?? ''}`);
    if (answer !== undefined) {
      return answer;
    }
    const extensionsFolder = programArguments
      .find(argument => argument.startsWith('--extensions-dir='))
      ?.slice('--extensions-dir='.length);
    if (extensionsFolder !== undefined) {
      // The editor's install lists what it installed in the folder's extensions.json; a stand-in copies an entry of it.
      mkdirSync(extensionsFolder, {recursive: true});
      writeFileSync(
        path.join(extensionsFolder, 'extensions.json'),
        JSON.stringify([
          {
            identifier: {id: 'remote-oss.installed'},
            version: '1.0.0',
            location: {
              $mid: 1,
              fsPath: path.join(extensionsFolder, 'installed'),
              path: path.join(extensionsFolder, 'installed'),
              scheme: 'file',
            },
            relativeLocation: 'installed',
            metadata: {source: 'vsix'},
          },
        ]),
      );
    }
    // A read-back is the run's check of a passphrase key or the loosened key, which OpenSSH refuses.
    if (program === 'ssh-keygen' && programArguments[0] === '-y') {
      return {status: 255, stdout: '', stderr: 'refused'};
    }
    if (program === 'ssh-keygen' || program === 'env') {
      const keyFile = programArguments.at(-1) ?? '';
      this.runFolder = path.dirname(keyFile);
      writeFileSync(keyFile, 'private key\n');
      writeFileSync(`${keyFile}.pub`, 'ssh-ed25519 AAAA acceptance\n');
    }
    if (program === 'ssh' && this.sshFailures > 0) {
      this.sshFailures -= 1;
      return {status: 255, stdout: '', stderr: 'Connection refused'};
    }
    const stdout =
      programArguments[0] === 'run'
        ? `${CONTAINER}\n`
        : programArguments[0] === 'port'
          ? '127.0.0.1:49153\n'
          : programArguments[0] === 'exec' &&
              programArguments.includes(
                '/proc/sys/net/ipv4/ip_local_port_range',
              )
            ? '47000\t60999\n'
            : programArguments[0] === 'inspect' &&
                programArguments.some(argument =>
                  argument.includes('IPAddress'),
                )
              ? `${ROUTED_ADDRESS}\n`
              : '';
    return {status: 0, stdout, stderr: ''};
  };

  readonly sleep = (milliseconds: number): Promise<void> => {
    this.sleeps.push(milliseconds);
    return Promise.resolve();
  };

  readonly bundleSuite = (): Promise<void> => {
    this.calls.push('bundle suite');
    if (this.bundleSuiteError !== undefined) {
      return Promise.reject(this.bundleSuiteError);
    }
    return Promise.resolve();
  };

  readonly editorCli = (): Promise<string> => Promise.resolve('code');

  readonly startAgent = (socket: string): Started => {
    this.calls.push(`agent started ${socket}`);
    return {
      stop: () => {
        this.calls.push('agent stopped');
        return Promise.resolve();
      },
    };
  };

  readonly startRegistry = (runId: string): Promise<RunRegistry> => {
    this.calls.push(`registry started ${runId}`);
    return Promise.resolve({
      address: '127.0.0.1:5000',
      stop: () => {
        this.calls.push('registry stopped');
        return Promise.resolve();
      },
    });
  };

  readonly startCluster = (
    runId: string,
    runFolder: string,
    image: string | undefined,
  ): Promise<RunCluster> => {
    this.calls.push(
      `cluster started ${runId} ${path.basename(runFolder)} ${String(image)}`,
    );
    return Promise.resolve({
      stop: () => {
        this.calls.push(`cluster stopped after ${this.launched.join(',')}`);
        if (this.clusterStopFailures > 0) {
          this.clusterStopFailures -= 1;
          return Promise.reject(new Error('the cluster delete failed'));
        }
        return Promise.resolve();
      },
    });
  };

  readonly pinnedExtensions = (
    extensionIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> => {
    this.calls.push(`pinned extensions ${extensionIds.join(' ')}`);
    return Promise.resolve(
      new Map(
        extensionIds.map(extensionId => [
          extensionId,
          `/downloads/extensions/${extensionId}.vsix`,
        ]),
      ),
    );
  };

  readonly prepareWslDistros = (
    runId: string,
    runFolder: string,
  ): Promise<RunWslDistros> => {
    this.calls.push(
      `wsl distros prepared ${runId} ${path.basename(runFolder)}`,
    );
    return Promise.resolve({
      distros: runDistros(runId),
      unregister: () => {
        this.calls.push('wsl distros unregistered');
        return Promise.resolve();
      },
    });
  };

  readonly windowsHostBlock = (runFolder: string): Promise<string> => {
    this.calls.push(`windows host block ${path.basename(runFolder)}`);
    return Promise.resolve('\nHost winhost\n  HostName 127.0.0.1\n');
  };

  readonly macHostBlock = (
    environment: unknown,
    platform: unknown,
    knownHosts: string,
  ): Promise<string> => {
    this.calls.push(
      `mac host block ${path.basename(path.dirname(knownHosts))}`,
    );
    return Promise.resolve('\nHost mac-self\n  HostName localhost\n');
  };

  readonly macHostLogin = (configFile: string): void => {
    this.calls.push(`mac host login ${path.basename(configFile)}`);
  };

  readonly pinnedSshClient = (): string => {
    this.calls.push('pinned ssh client built');
    return '/cache/remote-oss/openssh-10.6p2-9ae44872090c/bin/ssh';
  };

  readonly prepareTemplates = (
    root: string,
    runFolder: string,
    address: string,
    devContainerImage: string | undefined,
  ): Promise<string> => {
    this.calls.push(`templates prepared ${address}`);
    if (devContainerImage !== undefined) {
      this.calls.push(`templates named the image ${devContainerImage}`);
    }
    return Promise.resolve('localhost:5000');
  };

  /** Whether each start of the download host was asked for the earlier release's archives. */
  readonly earlierAsked: boolean[] = [];

  /** Whether each start of the download host was asked for the CLI archives. */
  readonly cliAsked: boolean[] = [];

  /** Whether each start of the download host was asked for a stand-in CLI archive. */
  readonly standInAsked: boolean[] = [];

  /** Whether each start of the download host was asked for the macOS server. */
  readonly macHostAsked: boolean[] = [];

  readonly startDownloads = (
    ...asked: [
      root?: string,
      runFolder?: string,
      earlier?: boolean,
      cli?: boolean,
      standIn?: boolean,
      macHost?: boolean,
    ]
  ): Promise<RunDownloads> => {
    this.earlierAsked.push(asked[2] ?? false);
    this.cliAsked.push(asked[3] ?? false);
    this.standInAsked.push(asked[4] ?? false);
    this.macHostAsked.push(asked[5] ?? false);
    this.calls.push('downloads started');
    return Promise.resolve({
      variables: {
        HARNESS_DOWNLOADS_HTTP: 'http://downloads:8080',
        HARNESS_DOWNLOADS_LOCAL: 'http://127.0.0.1:8080',
      },
      containerAddress: 'host-gateway',
      stop: () => {
        this.calls.push('downloads stopped');
        return Promise.resolve();
      },
    });
  };

  readonly windowAgentVsix = (): Promise<string> => {
    this.calls.push('window agent vsix');
    return Promise.resolve('window-agent.vsix');
  };

  readonly languagePackVsix = (
    root: string,
    runFolder: string,
    language: string,
  ): string => {
    this.calls.push(`language pack vsix ${language} of ${root}`);
    return path.join(runFolder, `language-pack-${language}.vsix`);
  };

  readonly runPlain = (
    root: string,
    variables: HarnessVariables,
    launch: Launch,
  ): Promise<AttemptResult> => {
    this.variables = variables;
    this.launched.push(launch.label);
    for (const [file, text] of this.leftFiles) {
      const left = path.join(variables.HARNESS_RUN_FOLDER, file);
      mkdirSync(path.dirname(left), {recursive: true});
      writeFileSync(left, text);
    }
    if (launch.kind === 'plain' && launch.standIns !== undefined) {
      const folder = path.join(
        variables.HARNESS_RUN_FOLDER,
        `extensions-${launch.label}`,
      );
      this.standInFound.set(launch.label, [
        JSON.parse(
          readFileSync(
            path.join(
              folder,
              `${launch.standIns[0] ?? ''}-0.0.0`,
              'package.json',
            ),
            'utf8',
          ),
        ),
        (
          JSON.parse(
            readFileSync(path.join(folder, 'extensions.json'), 'utf8'),
          ) as unknown[]
        ).at(-1),
      ]);
    }
    return Promise.resolve(
      this.labelResults.get(launch.label) ?? this.testResult,
    );
  };

  readonly vscodiumExecutable = (): Promise<string> => {
    this.calls.push('vscodium executable');
    return Promise.resolve('codium-insiders');
  };

  readonly cliEditor = (
    executable: string,
    runFolder: string,
    template: string,
    licence?: FixtureLicence,
  ): string => {
    this.calls.push(
      licence === undefined
        ? `cli editor of ${executable}: ${template}`
        : `licence editor of ${executable}: ${template} (terms ${licence.url})`,
    );
    return path.join(
      runFolder,
      licence === undefined ? 'cli-editor' : 'licence-editor',
      executable,
    );
  };

  readonly vscodeExecutable = (version: string): Promise<string> => {
    this.calls.push(`vscode executable ${version}`);
    return Promise.resolve('/vscode/code');
  };

  readonly runTests = (
    root: string,
    variables: HarnessVariables,
    label?: string,
  ): Promise<AttemptResult> => {
    this.variables = variables;
    const folder = variables.HARNESS_RUN_FOLDER;
    if (label === 'remote') {
      // A call a launch before the client searches made: the run must not hand it on.
      writeFileSync(path.join(folder, 'clients', 'calls.log'), 'stale\n');
    }
    if (label?.startsWith('client-') === true) {
      const vanishing = path.join(folder, 'clients', 'vanishing', 'ssh');
      this.clientLaunches.push({
        label,
        fakes: existsSync(path.join(folder, 'clients', 'path', 'ssh')),
        vanishing: existsSync(vanishing),
        tildeCopy: existsSync(path.join(folder, 'home', 'clients-copy', 'ssh')),
        calls: readFileSync(path.join(folder, 'clients', 'calls.log'), 'utf8'),
        settings: readFileSync(
          path.join(folder, 'user-data', 'User', 'settings.json'),
          'utf8',
        ),
      });
      // The first attempt of the vanishing launch finds the client, and its check deletes it: simulate the
      // launch doing so, so a retried attempt must find it rewritten.
      if (
        label === 'client-vanishing' &&
        this.launched.filter(each => each === label).length === 0 &&
        existsSync(vanishing)
      ) {
        rmSync(vanishing);
      }
    }
    if (this.launched.length === 0) {
      for (const name of readdirSync(variables.HARNESS_RUN_FOLDER).filter(
        entry =>
          statSync(path.join(variables.HARNESS_RUN_FOLDER, entry)).isFile(),
      )) {
        this.firstLaunchFiles.set(
          name,
          readFileSync(path.join(variables.HARNESS_RUN_FOLDER, name), 'utf8'),
        );
      }
    }
    this.launched.push(label);
    return Promise.resolve(
      this.labelResults.get(label ?? '') ?? this.testResult,
    );
  };
}

/** The sleeper and reporter of the retry rows, recording their calls. */
class RetryRecorder {
  readonly sleeps: number[] = [];
  readonly lines: string[] = [];

  readonly sleep = (milliseconds: number): Promise<void> => {
    this.sleeps.push(milliseconds);
    return Promise.resolve();
  };

  readonly report = (line: string): void => {
    this.lines.push(line);
  };
}

/** Steps a list of outcomes one per call, repeating the last, and counts the calls. */
function scriptedStep(outcomes: unknown[]) {
  let calls = 0;

  function step(): Promise<unknown> {
    const outcome = outcomes[Math.min(calls, outcomes.length - 1)];
    calls += 1;
    if (outcome instanceof Error) {
      return Promise.reject(outcome);
    }
    return Promise.resolve(outcome);
  }

  function called(): number {
    return calls;
  }
  return {step, called};
}

const FAILURE = {
  alias: 'refused',
  cite: 'F-2601 AC-1',
  script: [{surface: 'failureDialog', match: 'refused', answer: 'dismiss'}],
  dialog: 'Could not establish connection to "refused".',
};

/** The labels of the run's configurations, in order: every runner launch of the fixture's table. */
const CONFIGURATION_LABELS = [
  'local',
  'remote',
  'reconnect',
  'agent',
  'agent-off',
  'x11',
  'x11-noxauth',
  'failure-refused',
  'terminal',
  'socket-prime',
  'socket',
  'slow',
  'remote-ubuntu',
  'client-unset',
  'ssh-config',
  'ports-probe',
  'install-probe',
  'platform-probe',
];

/** The labels a run launches with the fixture's cases, in order: the ports cases, then containers-view last. */
const LAUNCH_ORDER = [
  'local',
  'remote',
  'reconnect',
  'agent',
  'agent-off',
  'x11',
  'x11-noxauth',
  'failure-refused',
  'terminal',
  'socket',
  'slow',
  'remote-ubuntu',
  'client-unset',
  'terminal-pick',
  'windows',
  'terminal-login',
  'passphrase-input',
  'terminal-odd',
  'passphrase-late',
  'login-shells',
  'login-shells-ubuntu',
  'preconnect',
  'ssh-config',
  'fresh-profile',
  'config-files',
  'secrets',
  'agent-notmp',
  'default-ports',
  'ssh-core',
  'ssh-newclient',
  'ssh-newclient-pickers',
  'ssh-agents',
  'connect-pickers',
  'ssh-askpass',
  'ssh-askpass-env',
  'ssh-askpass-space',
  'ssh-killed-12',
  'ssh-killed-13',
  'ssh-killed-14',
  'ssh-locks',
  'ssh-downloaders',
  'ssh-containers',
  'ssh-containers-engine',
  'no-proposals',
  'ssh-standdown',
  'wsl-linux',
  'wsl-linux-web',
  'wsl-linux-standdown',
  'explorer',
  'explorer-alone',
  'explorer-trust',
  'explorer-trust-pickers',
  'explorer-home',
  'explorer-rows',
  'explorer-folders',
  'explorer-no-proposals',
  'add-host',
  'explorer-standdown',
  'explorer-stand-in',
  'trust',
  'trust-terminal',
  'trust-terminal-drawn',
  'web-ui',
  'web-ui-trust',
  ...[
    'containers-a',
    'containers-b',
    'containers-home',
    'containers-standdown',
  ],
  'containers-no-proposals',
  ...[
    'containers-trust',
    'containers-nodocker',
    'containers-user-cli',
    'containers-user-uninst',
    'containers-user-engine',
    'containers-user-shell',
    'containers-agent',
    'containers-agent-keyboxd',
    'containers-agent-none',
    'containers-agent-dead',
    'containers-a-badname-spaces',
    'containers-a-badname-caps',
    'containers-a-composename',
    'containers-a-composefile',
    'containers-volume',
    'containers-first-clone',
    'containers-first-pr',
    'containers-volume-trust',
    'containers-config',
  ],
  'containers-explorer',
  'containers-single',
  ...[
    'containers-ports',
    'containers-ports-ctx',
    'containers-features',
    'containers-shutdown',
  ],
  ...[
    'containers-index-broken',
    'containers-index-down',
    'containers-index-proxy',
  ],
  ...['containers-killed-23', 'containers-killed-35', 'containers-killed-43'],
  'containers-context',
  'containers-env-host',
  'containers-env-ctx',
  'containers-env-socket',
  'containers-git',
  'containers-creds',
  'containers-display',
  'containers-ssh-engine',
  'containers-ssh-env-host',
  'containers-ssh-noclient',
  'containers-k8s',
  'containers-tools',
  'tools-selection',
  'tools-removed',
  'tools-stopped',
  'tools-restricted',
  'containers-tools-ui',
  'extensionpack',
  'extensionpack-german',
  'extensionpack-partial',
  'extensionpack-lp-de',
  'extensionpack-lp-hu',
  'ports-probe',
  'install-probe',
  'platform-probe',
  'containers-view',
];

const CLIENT_CASE = {
  label: 'client-unset',
  cite: 'F-2101 AC-1',
  setting: null,
  checked: ['path/ssh'],
  used: 'path/ssh',
};

/** The labels of the launches `selected` chooses from `launches`, or the error text alone when it names an unknown one. */
/** The repository's `ci.yml`, and the launch selections of the VSCodium suite's parts. */
function workflowParts(): {workflow: string; parts: string[]} {
  const workflow = readFileSync(
    path.join(REPOSITORY_ROOT, '.github', 'workflows', 'ci.yml'),
    'utf8',
  );
  const table = JSON.parse(readFileSync(PARTS_TABLE, 'utf8')) as PartsTable;
  return {
    workflow,
    parts: partsOfTable(
      launchesOf(REPOSITORY_ROOT),
      table,
      suiteFilesIn(REPOSITORY_ROOT),
    ).map(part => part.launches),
  };
}

function chosenLabels(
  launches: readonly Launch[],
  selected: string[] | undefined,
): string[] {
  const chosen = chosenLaunches(launches, selected);
  return typeof chosen === 'string'
    ? [chosen]
    : chosen.map(launch => launch.label);
}
/**
 * Where a run's editor writes its logs: under its state folder on Linux, and under `logs` of the run's user-data folder
 * on the other platforms, which ignore `XDG_STATE_HOME`.
 */
function editorLogsOf(stateFolder: string): string {
  return process.platform === 'linux'
    ? stateFolder
    : path.join('/run', 'user-data', 'logs');
}

describe('acceptance', () => {
  let workspace: TemporaryWorkspace;
  let harness: FakeHarness;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('acceptance');
    harness = new FakeHarness();
    workspace.write(
      'packages/remote-containers/package.json',
      JSON.stringify({engines: {vscode: '^1.139.0'}}),
    );
    workspace.write(
      'packages/remote-explorer/package.json',
      JSON.stringify({engines: {vscode: '^1.139.0'}}),
    );
    workspace.write(
      'packages/remote-wsl/package.json',
      JSON.stringify({engines: {vscode: '^1.125.0'}}),
    );
    workspace.write(
      'tests/acceptance/fixtures/stand-ins/remote-oss.remote-ssh/package.json',
      JSON.stringify({publisher: 'remote-oss', name: 'remote-ssh'}),
    );
    workspace.write(
      'tests/acceptance/suite-failure/cases.json',
      JSON.stringify({cases: [FAILURE]}),
    );
    workspace.write(
      'tests/acceptance/suite-ports/cases.json',
      JSON.stringify({
        cases: [
          {
            label: 'probe',
            cite: 'F-2409 AC-2 (probe)',
            settings: {},
            outcome: 'connected',
          },
        ],
      }),
    );
    workspace.write(
      'tests/acceptance/suite-platform/cases.json',
      JSON.stringify({
        cases: [
          {
            label: 'probe',
            cite: 'F-2206 AC-1 (platform-probe)',
            settings: {},
            outcome: 'connected',
          },
        ],
      }),
    );
    workspace.write(
      'tests/acceptance/suite-install/cases.json',
      JSON.stringify({
        cases: [
          {
            label: 'probe',
            cite: 'F-2403 AC-1 (probe)',
            settings: {
              'remote.SSH.serverDownloadUrlTemplate':
                '${HARNESS_DOWNLOADS_HTTP}/ok/${commit}',
            },
            outcome: 'connected',
          },
        ],
      }),
    );
    workspace.write(
      'tests/acceptance/suite-client/cases.json',
      JSON.stringify({cases: [CLIENT_CASE]}),
    );
  });

  afterEach(() => {
    workspace.remove();
  });

  describe('mappedPort', () => {
    it('reads the host port of a docker port line', () => {
      strictEqual(mappedPort('127.0.0.1:49153\n'), 49153);
    });

    it('fails when the output names no port', () => {
      throws(() => mappedPort('\n'), {message: "no mapped port in ''"});
    });
  });

  it('writes Host harness with the run key, its own known hosts and no agent', () => {
    strictEqual(
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      ).split('\n\n')[0],
      [
        'Host harness',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  BatchMode yes',
        '  ConnectTimeout 10',
        '  UserKnownHostsFile /run/known_hosts',
      ].join('\n'),
    );
  });

  it('F-2408 AC-10: Host harness-second is a second alias of the same account on the same host, with the run key and the same known hosts', () => {
    const blocks = harnessSshConfig(
      49153,
      '/run',
      '/run/agent.sock',
      ROUTED_ADDRESS,
      '/run',
      'linux',
    ).split('\n\n');
    strictEqual(
      blocks.find(block => block.startsWith('Host harness-second\n')),
      blocks[0]?.replace('Host harness', 'Host harness-second'),
    );
  });

  it('tooling-118: on Windows every path of the ssh_config has forward slashes, and no alias has a ControlMaster', () => {
    const config = harnessSshConfig(
      49153,
      'C:\\Users\\runner\\acceptance-1',
      '\\\\.\\pipe\\openssh-ssh-agent',
      ROUTED_ADDRESS,
      'C:\\Users\\runner\\acceptance-1',
      'win32',
    );
    const lines = config.split('\n');
    deepStrictEqual(
      [
        lines.filter(line => line.includes('\\')),
        lines.filter(line => /Control(Master|Path|Persist)/.test(line)),
        lines.find(line => line.includes('IdentityFile')),
        lines.find(
          line =>
            line.includes('changedkey') && line.includes('UserKnownHostsFile'),
        ),
        lines.find(line => line.includes('ForwardAgent')),
      ],
      [
        [],
        [],
        '  IdentityFile C:/Users/runner/acceptance-1/id_ed25519',
        '  UserKnownHostsFile C:/Users/runner/acceptance-1/known_hosts_changedkey',
        '  ForwardAgent //./pipe/openssh-ssh-agent',
      ],
    );
  });

  it('tooling-118: elsewhere the ssh_config keeps its four ControlMaster aliases', () => {
    const hosts = harnessSshConfig(
      49153,
      '/run',
      '/run/agent.sock',
      ROUTED_ADDRESS,
      '/run',
      'linux',
    )
      .split('\n')
      .filter(line => line.startsWith('Host master'));
    deepStrictEqual(hosts, [
      'Host master',
      'Host master-ask',
      'Host master-yes',
      'Host master-autoask',
    ]);
  });

  it('coverage-13: Host 127.0.0.1 reaches the harness host by the address as typed', () => {
    strictEqual(
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      ).split('\n\n')[1],
      [
        'Host 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  BatchMode yes',
        '  ConnectTimeout 10',
        '  UserKnownHostsFile /run/known_hosts',
      ].join('\n'),
    );
  });

  it('F-2601 AC-1: Host refused points at a closed port of the loopback', () => {
    strictEqual(
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      ).split('\n\n')[2],
      [
        'Host refused',
        '  HostName 127.0.0.1',
        '  Port 9',
        '  BatchMode yes',
      ].join('\n'),
    );
  });

  it('coverage-39: Host blackhole names an address of TEST-NET-1, which is never routed, so a connect waits', () => {
    const blocks = harnessSshConfig(
      49153,
      '/run',
      '/run/agent.sock',
      ROUTED_ADDRESS,
      '/run',
      'linux',
    ).split('\n\n');
    strictEqual(
      blocks.find(block => block.startsWith('Host blackhole'))?.trimEnd(),
      ['Host blackhole', '  HostName 192.0.2.1', '  BatchMode yes'].join('\n'),
    );
  });

  it('F-2601 AC-3: Host nowhere names a host that never resolves', () => {
    strictEqual(
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      ).split('\n\n')[3],
      ['Host nowhere', '  HostName nowhere.invalid', '  BatchMode yes'].join(
        '\n',
      ),
    );
  });

  it('F-2601 AC-6: Host stranger is the harness host with its own empty known hosts, and asks', () => {
    strictEqual(
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      ).split('\n\n')[4],
      [
        'Host stranger',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking ask',
        '  UserKnownHostsFile /run/known_hosts_stranger',
      ].join('\n'),
    );
  });

  /** The alias blocks of the host's other accounts, after the four failure aliases. */
  function accountBlock(name: string): string {
    return (
      harnessSshConfig(
        49153,
        '/run',
        '/run/agent.sock',
        ROUTED_ADDRESS,
        '/run',
        'linux',
      )
        .split('\n\n')
        .find(block => block.startsWith(`Host ${name}\n`))
        ?.trimEnd() ?? ''
    );
  }

  it("tooling-47: the run's ssh_config has the routed alias at the run-network address, with no connect timeout", () => {
    strictEqual(
      accountBlock('routed'),
      [
        'Host routed',
        `  HostName ${ROUTED_ADDRESS}`,
        '  Port 22',
        '  User harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  BatchMode yes',
        '  UserKnownHostsFile /run/known_hosts_routed',
      ].join('\n'),
    );
  });

  it("coverage-100: the run's ssh_config has the jumped alias, the harness account through the harness host as a jump host, with its own known-hosts file", () => {
    strictEqual(
      accountBlock('jumped'),
      [
        'Host jumped',
        '  HostName 127.0.0.1',
        '  Port 22',
        '  User harness',
        '  ProxyJump harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  BatchMode yes',
        '  ConnectTimeout 10',
        '  UserKnownHostsFile /run/known_hosts_jumped',
      ].join('\n'),
    );
  });

  it('coverage-85: Host changedkey is the harness host whose own known-hosts file pins another key, with the check off', () => {
    strictEqual(
      accountBlock('changedkey'),
      [
        'Host changedkey',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_ed25519',
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  HostKeyAlias changedkey',
        '  StrictHostKeyChecking no',
        '  BatchMode yes',
        '  ConnectTimeout 10',
        `  UserKnownHostsFile ${changedKeyHostsFile('/run')}`,
      ].join('\n'),
    );
  });

  it('coverage-85: Host noforward-key is the harness account with the key whose line on the host refuses port forwarding', () => {
    strictEqual(
      accountBlock('noforward-key'),
      [
        'Host noforward-key',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_noportfwd',
        '  IdentitiesOnly yes',
        '  StrictHostKeyChecking accept-new',
        '  ConnectTimeout 10',
        '  UserKnownHostsFile /run/known_hosts',
      ].join('\n'),
    );
  });

  it('coverage-86: Host pty-force, pty-yes and pty-no are the harness account with the run key and the RequestTTY of their name', () => {
    deepStrictEqual(
      ['force', 'yes', 'no'].map(request => accountBlock(`pty-${request}`)),
      ['force', 'yes', 'no'].map(request =>
        [
          `Host pty-${request}`,
          '  HostName 127.0.0.1',
          '  Port 49153',
          '  User harness',
          '  IdentityFile /run/id_ed25519',
          '  IdentitiesOnly yes',
          '  BatchMode yes',
          '  IdentityAgent none',
          `  RequestTTY ${request}`,
          '  StrictHostKeyChecking accept-new',
          '  ConnectTimeout 10',
          '  UserKnownHostsFile /run/known_hosts',
        ].join('\n'),
      ),
    );
  });

  it('coverage-84: Host x11-forbidden logs in to harness-nox11 with the run key and asks for X11 forwarding', () => {
    strictEqual(
      accountBlock('x11-forbidden'),
      [
        ...sharedLines('x11-forbidden', 'harness-nox11'),
        ...KEY_ALIAS_LINES,
        '  ForwardX11 yes',
      ].join('\n'),
    );
  });

  /** The lines every alias of the other accounts shares, with its user and its own known-hosts file. */
  function sharedLines(name: string, user: string): string[] {
    return [
      `Host ${name}`,
      '  HostName 127.0.0.1',
      '  Port 49153',
      `  User ${user}`,
      '  IdentityAgent none',
      '  StrictHostKeyChecking accept-new',
      '  ConnectTimeout 10',
      `  UserKnownHostsFile /run/known_hosts_${name}`,
    ];
  }

  const PASSWORD_ALIAS_LINES = [
    '  PubkeyAuthentication no',
    '  PreferredAuthentications password,keyboard-interactive',
    '  NumberOfPasswordPrompts 1',
  ];

  const KEY_ALIAS_LINES = [
    '  IdentityFile /run/id_ed25519',
    '  IdentitiesOnly yes',
    '  BatchMode yes',
  ];

  it('D-85: Host password logs in to harness-pw by password, without BatchMode', () => {
    strictEqual(
      accountBlock('password'),
      [...sharedLines('password', 'harness-pw'), ...PASSWORD_ALIAS_LINES].join(
        '\n',
      ),
    );
  });

  it('tooling-34, coverage-82: Host twofactor, Host expired and Host ask-odd log in to the keyboard-interactive accounts by keyboard-interactive only, every prompt asked, without BatchMode', () => {
    deepStrictEqual(
      [
        accountBlock('twofactor'),
        accountBlock('expired'),
        accountBlock('ask-odd'),
      ],
      [
        ['twofactor', 'harness-2fa'],
        ['expired', 'harness-expired'],
        ['ask-odd', 'harness-odd'],
      ].map(([name = '', user = '']) =>
        [
          ...sharedLines(name, user),
          '  PubkeyAuthentication no',
          '  PreferredAuthentications keyboard-interactive',
        ].join('\n'),
      ),
    );
  });

  it('connect-108: Host password-retry is the password account that asks three times', () => {
    strictEqual(
      accountBlock('password-retry'),
      [
        ...sharedLines('password-retry', 'harness-pwonly'),
        '  PubkeyAuthentication no',
        '  PreferredAuthentications password',
        '  NumberOfPasswordPrompts 3',
      ].join('\n'),
    );
  });

  it('coverage-82: Host proxy-ask-terminal asks on the terminal it has, before the handshake, and sets no ConnectTimeout', () => {
    strictEqual(
      accountBlock('proxy-ask-terminal'),
      [
        'Host proxy-ask-terminal',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness-pw',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  UserKnownHostsFile /run/known_hosts_proxy-ask-terminal',
        ...PASSWORD_ALIAS_LINES,
        `  ProxyCommand bash -c 'printf "Proceed? " >/dev/tty && read answer </dev/tty && exec 3<>/dev/tcp/127.0.0.1/49153 && { cat <&3 & exec cat >&3; }'`,
      ].join('\n'),
    );
  });

  it('#3856: on a Windows client Host proxy-ask-terminal runs the harness’s Node relay on the console, in place of bash, and proxy-ask keeps the bash form for the local server', () => {
    const windows = harnessSshConfig(
      49153,
      'C:\\run',
      'C:\\run\\agent.sock',
      ROUTED_ADDRESS,
      'C:\\run',
      'win32',
    );
    function proxyOf(alias: string): string {
      return (
        windows
          .split('\n\n')
          .find(block => block.startsWith(`Host ${alias}\n`))
          ?.split('\n')
          .find(line => line.trimStart().startsWith('ProxyCommand')) ?? ''
      );
    }
    deepStrictEqual(
      [
        /^\s+ProxyCommand "[^"]*node[^"]*" "[^"]*\/tools\/proxy-ask-relay\.ts" 49153$/u.test(
          proxyOf('proxy-ask-terminal'),
        ),
        proxyOf('proxy-ask-terminal').includes('bash'),
        proxyOf('proxy-ask').includes('setsid bash -c'),
      ],
      [true, false, true],
    );
  });

  it('coverage-96: the passkey aliases offer the passphrase key alone, under the names passkey-1 to the last copy', () => {
    const aliases = ['passkey', ...passkeyCopies()];
    deepStrictEqual(
      aliases.map(alias =>
        accountBlock(alias)
          .split('\n')
          .filter(
            line =>
              line.includes('IdentityFile') || line.includes('IdentitiesOnly'),
          ),
      ),
      aliases.map(() => [
        '  IdentityFile /run/id_passphrase',
        '  IdentitiesOnly yes',
      ]),
    );
  });

  it('coverage-96: each variant of the passphrase key has a block, and AddKeysToAgent names its value', () => {
    const values = {
      'passkey-add-yes': 'yes',
      'passkey-ask-yes': 'ask',
      'passkey-add-confirm': 'confirm',
    };
    deepStrictEqual(
      {
        missing: PASSKEY_VARIANTS.filter(alias => accountBlock(alias) === ''),
        added: Object.entries(values).map(([alias, value]) =>
          accountBlock(alias).includes(`AddKeysToAgent ${value}`),
        ),
      },
      {missing: [], added: [true, true, true]},
    );
  });

  it('coverage-82: Host proxy-ask is the password account behind a ProxyCommand that asks on the terminal and then reaches the host', () => {
    strictEqual(
      accountBlock('proxy-ask'),
      [
        ...sharedLines('proxy-ask', 'harness-pw'),
        ...PASSWORD_ALIAS_LINES,
        `  ProxyCommand setsid bash -c 'printf "Proceed? " >/dev/tty && read answer </dev/tty && exec 3<>/dev/tcp/127.0.0.1/49153 && { cat <&3 & exec cat >&3; }'`,
      ].join('\n'),
    );
  });

  it('card #3016: Host held is the harness account by key behind a ProxyCommand that never connects', () => {
    deepStrictEqual(
      [
        accountBlock('held').startsWith('Host held\n'),
        accountBlock('held').includes('\n  User harness\n'),
        accountBlock('held').endsWith('\n  ProxyCommand sleep 3600'),
      ],
      [true, true, true],
    );
  });

  it('D-85: Host password-ask is the password account whose host key is asked, against its own known hosts', () => {
    strictEqual(
      accountBlock('password-ask'),
      [
        'Host password-ask',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness-pw',
        '  IdentityAgent none',
        '  StrictHostKeyChecking ask',
        '  ConnectTimeout 10',
        '  UserKnownHostsFile /run/known_hosts_password_ask',
        ...PASSWORD_ALIAS_LINES,
      ].join('\n'),
    );
  });

  it('D-85: Host noforward logs in to harness-nofwd with the run key', () => {
    strictEqual(
      accountBlock('noforward'),
      [...sharedLines('noforward', 'harness-nofwd'), ...KEY_ALIAS_LINES].join(
        '\n',
      ),
    );
  });

  it('connect-97: Host nosocket logs in to harness-nosock with the run key', () => {
    strictEqual(
      accountBlock('nosocket'),
      [...sharedLines('nosocket', 'harness-nosock'), ...KEY_ALIAS_LINES].join(
        '\n',
      ),
    );
  });

  it('connect-97: Host noall logs in to harness-noall with the run key', () => {
    strictEqual(
      accountBlock('noall'),
      [...sharedLines('noall', 'harness-noall'), ...KEY_ALIAS_LINES].join('\n'),
    );
  });

  it('coverage-83: each forwarding alias logs in to its account with the run key and adds its forwards', () => {
    for (const [alias, user, lines] of FORWARD_ALIASES) {
      strictEqual(
        accountBlock(alias),
        [
          ...sharedLines(alias, user),
          ...KEY_ALIAS_LINES,
          ...lines.map(line => `  ${line}`),
        ].join('\n'),
      );
    }
  });

  it('coverage-43: Host harness-fish logs in to harness-fish with the run key', () => {
    strictEqual(
      accountBlock('harness-fish'),
      [...sharedLines('harness-fish', 'harness-fish'), ...KEY_ALIAS_LINES].join(
        '\n',
      ),
    );
  });

  it("connect-39: Hosts agentfwd and agentfwd-off log in to harness with the run key and forward the run's agent by its path", () => {
    deepStrictEqual(
      ['agentfwd', 'agentfwd-off'].map(alias => accountBlock(alias)),
      ['agentfwd', 'agentfwd-off'].map(alias =>
        [
          ...sharedLines(alias, 'harness').map(line =>
            line === '  IdentityAgent none'
              ? '  IdentityAgent /run/agent.sock'
              : line,
          ),
          ...KEY_ALIAS_LINES,
          '  ForwardAgent /run/agent.sock',
        ].join('\n'),
      ),
    );
  });

  it('coverage-99: Host agentfwd-no logs in to harness with the run key and gives ForwardAgent no', () => {
    strictEqual(
      accountBlock('agentfwd-no'),
      [
        ...sharedLines('agentfwd-no', 'harness'),
        ...KEY_ALIAS_LINES,
        '  ForwardAgent no',
      ].join('\n'),
    );
  });

  it("F-2311: Hosts agentfwd-tmpdir and agentfwd-notmp log in to harness-tmpdir and harness-notmp with the run key and forward the run's agent by its path", () => {
    deepStrictEqual(
      ['agentfwd-tmpdir', 'agentfwd-notmp'].map(alias => accountBlock(alias)),
      [
        ['agentfwd-tmpdir', 'harness-tmpdir'],
        ['agentfwd-notmp', 'harness-notmp'],
      ].map(([alias, user]) =>
        [
          ...sharedLines(alias ?? '', user ?? '').map(line =>
            line === '  IdentityAgent none'
              ? '  IdentityAgent /run/agent.sock'
              : line,
          ),
          ...KEY_ALIAS_LINES,
          '  ForwardAgent /run/agent.sock',
        ].join('\n'),
      ),
    );
  });

  it('connect-39: Host x11fwd logs in to harness with the run key and forwards X11 as trusted', () => {
    strictEqual(
      accountBlock('x11fwd'),
      [
        ...sharedLines('x11fwd', 'harness'),
        ...KEY_ALIAS_LINES,
        '  ForwardX11 yes',
        '  ForwardX11Trusted yes',
      ].join('\n'),
    );
  });

  it('coverage-84: Host x11-untrusted forwards X11 and refuses the trusted request in so many words, since Debian’s OpenSSH makes ForwardX11 alone trusted', () => {
    strictEqual(
      accountBlock('x11-untrusted'),
      [
        ...sharedLines('x11-untrusted', 'harness'),
        ...KEY_ALIAS_LINES,
        '  ForwardX11 yes',
        '  ForwardX11Trusted no',
      ].join('\n'),
    );
  });

  it('coverage-84: Host x11-timeout is untrusted with a cookie of one minute, and Host x11-noauth names no xauth', () => {
    strictEqual(
      [accountBlock('x11-timeout'), accountBlock('x11-noauth')].join('\n---\n'),
      [
        [
          ...sharedLines('x11-timeout', 'harness'),
          ...KEY_ALIAS_LINES,
          '  ForwardX11 yes',
          '  ForwardX11Trusted no',
          '  ForwardX11Timeout 60s',
        ].join('\n'),
        [
          ...sharedLines('x11-noauth', 'harness'),
          ...KEY_ALIAS_LINES,
          '  ForwardX11 yes',
          '  ForwardX11Trusted no',
          '  XAuthLocation /nonexistent/xauth',
        ].join('\n'),
      ].join('\n---\n'),
    );
  });

  it('coverage-84: Host x11-match gives ForwardX11 only in a Match block for its name', () => {
    strictEqual(
      accountBlock('x11-match'),
      [
        ...sharedLines('x11-match', 'harness'),
        ...KEY_ALIAS_LINES,
        '  Match originalhost x11-match',
        '  ForwardX11 yes',
        '  ForwardX11Trusted yes',
      ].join('\n'),
    );
  });

  it('coverage-19: Host badkey logs in to the harness host with a key the host does not accept', () => {
    strictEqual(
      accountBlock('badkey'),
      [
        'Host badkey',
        '  HostName 127.0.0.1',
        '  Port 49153',
        '  User harness',
        '  IdentityFile /run/id_unauthorised',
        '  IdentitiesOnly yes',
        '  BatchMode yes',
        '  StrictHostKeyChecking accept-new',
        '  UserKnownHostsFile /run/known_hosts',
      ].join('\n'),
    );
  });

  it('coverage-19: Host 127.0.0.2 reaches the loopback with a refused key and has no user and no port', () => {
    strictEqual(
      accountBlock('127.0.0.2'),
      [
        'Host 127.0.0.2',
        '  HostName 127.0.0.1',
        '  BatchMode yes',
        '  IdentitiesOnly yes',
        '  IdentityFile /run/id_unauthorised',
        '  StrictHostKeyChecking accept-new',
        '  UserKnownHostsFile /run/known_hosts',
      ].join('\n'),
    );
  });

  it('D-85: Host mute logs in to harness-mute with the run key', () => {
    strictEqual(
      accountBlock('mute'),
      [...sharedLines('mute', 'harness-mute'), ...KEY_ALIAS_LINES].join('\n'),
    );
  });

  it('#2854: Host nofetch logs in to harness-nofetch with the run key', () => {
    strictEqual(
      accountBlock('nofetch'),
      [...sharedLines('nofetch', 'harness-nofetch'), ...KEY_ALIAS_LINES].join(
        '\n',
      ),
    );
  });

  it('#670: Host i686 logs in to harness-i686 with the run key', () => {
    strictEqual(
      accountBlock('i686'),
      [...sharedLines('i686', 'harness-i686'), ...KEY_ALIAS_LINES].join('\n'),
    );
  });

  for (const alias of [
    'harness-bash',
    'harness-zsh',
    'harness-dash',
    'harness-ksh',
    'harness-csh',
    'harness-tcsh',
  ]) {
    it(`F-2704: Host ${alias} logs in to ${alias} with the run key`, () => {
      strictEqual(
        accountBlock(alias),
        [...sharedLines(alias, alias), ...KEY_ALIAS_LINES].join('\n'),
      );
    });
  }

  it('#668: Host readonly logs in to harness-ro with the run key', () => {
    strictEqual(
      accountBlock('readonly'),
      [...sharedLines('readonly', 'harness-ro'), ...KEY_ALIAS_LINES].join('\n'),
    );
  });

  it('coverage-16: the control sockets of the master aliases are in the control folder when it is not the run folder', () => {
    deepStrictEqual(
      ['master', 'master-ask', 'master-yes', 'master-autoask'].map(alias =>
        harnessSshConfig(
          49153,
          '/run',
          '/run/agent.sock',
          ROUTED_ADDRESS,
          '/tmp/control-x',
          'linux',
        )
          .split('\n\n')
          .find(block => block.startsWith(`Host ${alias}\n`))
          ?.split('\n')
          .find(line => line.includes('ControlPath')),
      ),
      [
        '  ControlPath /tmp/control-x/cm-%C',
        '  ControlPath /tmp/control-x/cm-ask-%C',
        '  ControlPath /tmp/control-x/cm-yes-%C',
        '  ControlPath /tmp/control-x/cm-autoask-%C',
      ],
    );
  });

  it('D-85: Host master is the password account behind a ControlMaster that starts on demand', () => {
    strictEqual(
      accountBlock('master'),
      [
        ...sharedLines('master', 'harness-pw'),
        ...PASSWORD_ALIAS_LINES,
        '  ControlMaster auto',
        '  ControlPath /run/cm-%C',
        '  ControlPersist 600',
      ].join('\n'),
    );
  });

  it('D-85: Host master-ask is the password account behind a ControlMaster that asks first', () => {
    strictEqual(
      accountBlock('master-ask'),
      [
        ...sharedLines('master-ask', 'harness-pw'),
        ...PASSWORD_ALIAS_LINES,
        '  ControlMaster ask',
        '  ControlPath /run/cm-ask-%C',
        '  ControlPersist 600',
      ].join('\n'),
    );
  });

  for (const [alias, mode] of [
    ['master-yes', 'yes'],
    ['master-autoask', 'autoask'],
  ] as const) {
    it(`coverage-16: Host ${alias} is the password account behind a ControlMaster that is ${mode}`, () => {
      strictEqual(
        accountBlock(alias),
        [
          ...sharedLines(alias, 'harness-pw'),
          ...PASSWORD_ALIAS_LINES,
          `  ControlMaster ${mode}`,
          `  ControlPath /run/cm-${mode}-%C`,
          '  ControlPersist 600',
        ].join('\n'),
      );
    });
  }

  it('#2639: the settings of a launch whose window port range overlaps the machine’s ephemeral range are refused, with the launch named', () => {
    throws(() => {
      writeUserSettings(
        workspace.root,
        '/run/ssh_config',
        {'remote.SSH.preferredLocalPortRange': '20000-20999'},
        launchLabelled(launchesOf(REPOSITORY_ROOT), 'windows'),
        '15000 60999',
      );
    }, /^Error: windows: the window port range 20000-20999 overlaps this machine's ephemeral port range 15000-60999/u);
  });

  it('#2639: the settings of every launch are written on a machine whose ephemeral range is the Linux default, those that keep a range of their own included', () => {
    const failures: string[] = [];
    const launches = launchesOf(REPOSITORY_ROOT);
    for (const launch of launches) {
      try {
        writeUserSettings(
          workspace.root,
          '/run/ssh_config',
          settingsOfLaunch(launch),
          launch,
          '32768\t60999',
        );
      } catch (caught) {
        failures.push(String(caught));
      }
    }
    deepStrictEqual(
      [
        failures,
        launches.some(
          launch =>
            settingsOfLaunch(launch)['remote.SSH.preferredLocalPortRange'] ===
            '41060-41061',
        ),
      ],
      [[], true],
    );
  });

  it("gives the editor's user settings the harness ssh_config as remote.SSH.configFile", () => {
    writeUserSettings(workspace.root, '/run/ssh_config');
    deepStrictEqual(
      JSON.parse(
        readFileSync(
          path.join(workspace.root, 'user-data', 'User', 'settings.json'),
          'utf8',
        ),
      ),
      {'remote.SSH.configFile': '/run/ssh_config'},
    );
  });

  it('coverage-12: a settings tail goes after the last member, with no comma before it, so that the editor reads what comes before it', () => {
    writeUserSettings(
      workspace.root,
      '/run/ssh_config',
      {'remote.SSH.useLocalServer': false},
      {
        label: 'platform-tail',
        runner: 'runner-remote',
        suite: 'suite-platform',
        settingsTail: '"acceptance.broken": 1 "acceptance.brokenToo": 2',
      },
    );
    strictEqual(
      readFileSync(
        path.join(workspace.root, 'user-data', 'User', 'settings.json'),
        'utf8',
      ),
      '{\n  "remote.SSH.configFile": "/run/ssh_config",\n  "remote.SSH.useLocalServer": false\n  "acceptance.broken": 1 "acceptance.brokenToo": 2\n}\n',
    );
  });

  it("tooling-66: a plain launch's settings go into its own profile, and a runner launch's into the run's, each with the launch's copy", () => {
    writeUserSettings(
      workspace.root,
      '/run/ssh_config',
      {'remote.explorerType': 'ssh'},
      {label: 'explorer', kind: 'plain', suite: 'explorer'},
    );
    writeUserSettings(
      workspace.root,
      '/run/ssh_config',
      {},
      {
        label: 'remote',
        runner: 'runner-remote',
        suite: 'suite-remote',
      },
    );
    function settingsOf(...names: string[]): unknown {
      return JSON.parse(
        readFileSync(path.join(workspace.root, ...names), 'utf8'),
      );
    }
    deepStrictEqual(
      [
        settingsOf('user-data-explorer', 'User', 'settings.json'),
        settingsOf('explorer-settings.json'),
        settingsOf('user-data', 'User', 'settings.json'),
        settingsOf('remote-settings.json'),
      ],
      [
        {
          'remote.SSH.configFile': '/run/ssh_config',
          'remote.explorerType': 'ssh',
        },
        {
          'remote.SSH.configFile': '/run/ssh_config',
          'remote.explorerType': 'ssh',
        },
        {'remote.SSH.configFile': '/run/ssh_config'},
        {'remote.SSH.configFile': '/run/ssh_config'},
      ],
    );
  });

  describe('markDownloadRequests (card coverage-17)', () => {
    it('coverage-17: a launch notes how many requests the download host had logged when it began', () => {
      workspace.write('requests.log', 'a GET /ok/x\nb GET /missing/y\n');
      markDownloadRequests(workspace.root, 'install-probe', {
        HARNESS_DOWNLOADS_LOG: path.join(workspace.root, 'requests.log'),
      });
      strictEqual(
        readFileSync(
          path.join(workspace.root, 'install-probe-requests-start'),
          'utf8',
        ),
        '2\n',
      );
    });

    it('coverage-17: a log not written yet counts no request', () => {
      markDownloadRequests(workspace.root, 'install-probe', {
        HARNESS_DOWNLOADS_LOG: path.join(workspace.root, 'none.log'),
      });
      strictEqual(
        readFileSync(
          path.join(workspace.root, 'install-probe-requests-start'),
          'utf8',
        ),
        '0\n',
      );
    });

    it('coverage-17: a run without a download host notes nothing', () => {
      markDownloadRequests(workspace.root, 'install-probe', {});
      strictEqual(
        existsSync(path.join(workspace.root, 'install-probe-requests-start')),
        false,
      );
    });
  });

  describe('packagedExtensions', () => {
    it('finds the VSIX of each extension under test and no other', () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      workspace.write('dist/remote-ssh-edit-0.0.0.vsix', '');
      workspace.write('dist/remote-wsl-0.0.0.vsix', '');
      deepStrictEqual(packagedExtensions(workspace.root), [
        path.join(workspace.root, 'dist', 'remote-ssh-0.0.0.vsix'),
        path.join(workspace.root, 'dist', 'remote-ssh-edit-0.0.0.vsix'),
      ]);
    });

    it('finds none before anything is packaged', () => {
      deepStrictEqual(packagedExtensions(workspace.root), []);
    });

    it('tooling-30: the run-wide set leaves the explorer out', () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      workspace.write('dist/remote-explorer-0.0.0.vsix', '');
      deepStrictEqual(packagedExtensions(workspace.root), [
        path.join(workspace.root, 'dist', 'remote-ssh-0.0.0.vsix'),
      ]);
    });
  });

  describe('installsOf (card tooling-30)', () => {
    it('tooling-30, containers-09, connect-84: the run installs once into its folder, once into each WSL, explorer and containers launch’s folder with its own extension, and once into each genuine launch’s folder', () => {
      workspace.write('dist/remote-explorer-0.0.0.vsix', '');
      workspace.write('dist/remote-wsl-0.0.0.vsix', '');
      workspace.write('dist/remote-containers-0.1.0.vsix', '');
      workspace.write('dist/vscode-remote-extensionpack-0.1.0.vsix', '');
      /** The install of a launch that has the containers extension and nothing else beside the run's. */
      function wslOnly(label: string) {
        return {
          folder: path.join('/run', `extensions-${label}`),
          files: [
            '/dist/remote-ssh.vsix',
            '/run/window-agent.vsix',
            path.join(workspace.root, 'dist', 'remote-wsl-0.0.0.vsix'),
          ],
          client: 'vscodium',
        };
      }
      function containersOnly(label: string) {
        return {
          folder: path.join('/run', `extensions-${label}`),
          files: [
            '/dist/remote-ssh.vsix',
            '/run/window-agent.vsix',
            path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
          ],
          client: 'vscodium',
        };
      }
      /** The install of a launch that has the containers and the explorer extension beside the run's. */
      function containersExplorer(label: string) {
        return {
          folder: path.join('/run', `extensions-${label}`),
          files: [
            '/dist/remote-ssh.vsix',
            '/run/window-agent.vsix',
            path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            path.join(workspace.root, 'dist', 'remote-explorer-0.0.0.vsix'),
          ],
          client: 'vscodium',
        };
      }
      deepStrictEqual(
        installsOf(
          workspace.root,
          '/run',
          ['/dist/remote-ssh.vsix', '/run/window-agent.vsix'],
          launchesOf(REPOSITORY_ROOT),
          new Map([
            [
              'ms-azuretools.vscode-containers',
              '/downloads/container-tools.vsix',
            ],
          ]),
        ),
        [
          {
            folder: path.join('/run', 'extensions'),
            files: ['/dist/remote-ssh.vsix', '/run/window-agent.vsix'],
            client: 'vscodium',
          },
          containersOnly('ssh-containers'),
          containersOnly('ssh-containers-engine'),
          containersOnly('ssh-containers-exec'),
          containersOnly('ssh-first-clone'),
          {
            folder: path.join('/run', 'extensions-ssh-standdown'),
            files: ['/dist/remote-ssh.vsix', '/run/window-agent.vsix'],
            client: 'vscodium',
          },
          ...[
            'wsl-linux',
            'wsl-linux-web',
            'wsl-mac',
            'wsl',
            'wsl-trust',
            'wsl-absent',
            'wsl-nodistro',
          ].map(wslOnly),
          containersOnly('containers-wsl'),
          containersOnly('containers-distro-only'),
          {
            ...containersOnly('containers-wsl-window'),
            files: [
              ...containersOnly('containers-wsl-window').files,
              path.join(workspace.root, 'dist', 'remote-wsl-0.0.0.vsix'),
            ],
          },
          containersOnly('containers-desktop'),
          containersOnly('containers-desktop-tr'),
          {
            ...containersOnly('containers-dwsl'),
            files: [
              ...containersOnly('containers-dwsl').files,
              path.join(workspace.root, 'dist', 'remote-wsl-0.0.0.vsix'),
            ],
          },
          wslOnly('wsl-linux-standdown'),
          ...[
            'explorer',
            'explorer-alone',
            'explorer-trust',
            'explorer-trust-pickers',
            'explorer-home',
            'explorer-rows',
            'explorer-folders',
            'explorer-no-proposals',
            'add-host',
            'explorer-standdown',
            'explorer-stand-in',
          ].map(label => ({
            folder: path.join('/run', `extensions-${label}`),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-explorer-0.0.0.vsix'),
            ],
            client: 'vscodium',
          })),
          ...[
            'containers-a',
            'containers-b',
            'containers-home',
            'containers-standdown',
            'containers-no-proposals',
            'containers-trust',
            'containers-nodocker',
            'containers-user-cli',
            'containers-user-uninst',
            'containers-user-engine',
            'containers-user-shell',
            'containers-agent',
            'containers-agent-keyboxd',
            'containers-agent-none',
            'containers-agent-dead',
            'containers-a-badname-spaces',
            'containers-a-badname-caps',
            'containers-a-composename',
            'containers-a-composefile',
            'containers-volume',
            'containers-first-clone',
            'containers-first-pr',
            'containers-volume-trust',
            'containers-config',
          ].map(containersOnly),
          ...['containers-explorer', 'containers-single'].map(
            containersExplorer,
          ),
          {
            folder: path.join('/run', 'extensions-containers-ports'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-ports-ctx'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-features'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-shutdown'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          ...[
            'containers-index-broken',
            'containers-index-down',
            'containers-index-proxy',
          ].map(label => ({
            folder: path.join('/run', `extensions-${label}`),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          })),
          {
            folder: path.join('/run', 'extensions-containers-killed-23'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-killed-35'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-killed-43'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-podman'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          {
            folder: path.join('/run', 'extensions-containers-podman-machine'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
          ...[
            'containers-context',
            'containers-env-host',
            'containers-env-ctx',
            'containers-env-socket',
            'containers-git',
            'containers-creds',
            'containers-display',
            'containers-ssh-engine',
            'containers-ssh-env-host',
            'containers-ssh-noclient',
            'containers-k8s',
          ].map(containersOnly),
          ...[
            'containers-tools',
            'tools-selection',
            'tools-removed',
            'tools-stopped',
            'tools-restricted',
            'containers-tools-ui',
          ].map(label => ({
            ...containersOnly(label),
            files: [
              ...containersOnly(label).files,
              '/downloads/container-tools.vsix',
            ],
          })),
          ...['extensionpack', 'extensionpack-german'].map(label => ({
            folder: path.join('/run', `extensions-${label}`),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
              path.join(
                workspace.root,
                'dist',
                'vscode-remote-extensionpack-0.1.0.vsix',
              ),
            ],
            client: 'vscodium',
          })),
          {
            folder: path.join('/run', 'extensions-extensionpack-partial'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(
                workspace.root,
                'dist',
                'vscode-remote-extensionpack-0.1.0.vsix',
              ),
            ],
            client: 'vscodium',
          },
          ...['de', 'hu'].map(language => ({
            folder: path.join(
              '/run',
              `extensions-extensionpack-lp-${language}`,
            ),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
              path.join(
                workspace.root,
                'dist',
                'vscode-remote-extensionpack-0.1.0.vsix',
              ),
              path.join('/run', `language-pack-${language}.vsix`),
            ],
            client: 'vscodium',
          })),
          ...['genuine', 'genuine-licensed', 'ssh-no-proposals'].map(label => ({
            folder: path.join('/run', `extensions-${label}`),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-explorer-0.0.0.vsix'),
            ],
            client: 'vscode',
          })),
          ...['genuine-containers', 'genuine-accept-a', 'genuine-accept-b'].map(
            label => ({
              folder: path.join('/run', `extensions-${label}`),
              files: [
                '/dist/remote-ssh.vsix',
                '/run/window-agent.vsix',
                path.join(
                  workspace.root,
                  'dist',
                  'remote-containers-0.1.0.vsix',
                ),
              ],
              client: 'vscode',
            }),
          ),
          {
            folder: path.join('/run', 'extensions-containers-view'),
            files: [
              '/dist/remote-ssh.vsix',
              '/run/window-agent.vsix',
              path.join(workspace.root, 'dist', 'remote-containers-0.1.0.vsix'),
            ],
            client: 'vscodium',
          },
        ],
      );
    });

    it('tooling-30: an explorer that is not packaged yet is skipped, as the run-wide set skips one', () => {
      deepStrictEqual(
        installsOf(
          workspace.root,
          '/run',
          ['/a.vsix'],
          [
            {
              label: 'explorer',
              kind: 'plain',
              suite: 'explorer',
              withExtensions: [
                'remote-oss.remote-explorer',
                'remote-oss.unknown',
              ],
            },
          ],
        )[1]?.files,
        ['/a.vsix'],
      );
    });

    it('#3826: a launch whose pinned extension has no file in the run is refused', () => {
      let message = '';
      try {
        installsOf(
          workspace.root,
          '/run',
          ['/a.vsix'],
          [
            {
              label: 'tools',
              kind: 'plain',
              suite: 'tools',
              pinnedExtensions: ['publisher.tool'],
            },
          ],
        );
      } catch (caught) {
        message = messageOf(caught);
      }
      deepStrictEqual(
        message,
        'launch tools installs publisher.tool, but the run fetched no file for it',
      );
    });

    it('#3826: a launch with pinned extensions alone gets a folder of its own, with the run’s files and the pinned ones', () => {
      deepStrictEqual(
        installsOf(
          workspace.root,
          '/run',
          ['/a.vsix'],
          [
            {
              label: 'tools',
              kind: 'plain',
              suite: 'tools',
              pinnedExtensions: ['publisher.tool'],
            },
          ],
          new Map([['publisher.tool', '/downloads/tool.vsix']]),
        )[1],
        {
          folder: path.join('/run', 'extensions-tools'),
          files: ['/a.vsix', '/downloads/tool.vsix'],
          client: 'vscodium',
        },
      );
    });

    it('#3826: the pinned extensions of the chosen launches are each named once, and a runner launch has none', () => {
      deepStrictEqual(
        pinnedExtensionsOf([
          {label: 'local', runner: 'runner', suite: 'suite-local'},
          {
            kind: 'plain',
            label: 'one',
            suite: 'one',
            pinnedExtensions: ['publisher.tool'],
          },
          {
            kind: 'plain',
            label: 'two',
            suite: 'two',
            pinnedExtensions: ['publisher.tool', 'other.tool'],
          },
          {kind: 'plain', label: 'three', suite: 'three'},
        ]),
        ['publisher.tool', 'other.tool'],
      );
    });
  });

  describe('runAcceptance', () => {
    /** The `docker ps` call of the clean-up that removes the containers of the run, by its label. */
    const RUN_CONTAINERS = `docker ps --all --quiet --filter label=remote-oss.acceptance.run=${acceptanceRunId(process.env, process.pid)}`;

    it('tooling-50: a run given labels makes only those launches, in the run order', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'remote',
        'local',
      ]);
      deepStrictEqual(harness.launched, ['local', 'remote']);
    });

    it('#2652: a run with windows-host asks for the winhost block once, for its ssh_config, and a run without asks for none', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['local']);
      const without = harness.calls.filter(call =>
        call.startsWith('windows host block'),
      );
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'windows-host',
      ]);
      deepStrictEqual(
        [
          without,
          harness.calls.filter(call => call.startsWith('windows host block')),
        ],
        [[], [`windows host block ${path.basename(harness.runFolder)}`]],
      );
    });

    it('#4112: a run with mac-host asks for the mac-self block once, for its ssh_config, a login through that file and the macOS server from the download host; a run without asks for none of them', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['local']);
      const without = [
        harness.calls.filter(call => call.startsWith('mac host ')),
        [...harness.macHostAsked],
      ];
      await runAcceptance(workspace.root, harness, 'vscodium', ['mac-host']);
      deepStrictEqual(
        [
          without,
          harness.calls.filter(call => call.startsWith('mac host ')),
          harness.macHostAsked.slice(1),
        ],
        [
          [[], [false]],
          [
            `mac host block ${path.basename(harness.runFolder)}`,
            'mac host login ssh_config',
          ],
          [true],
        ],
      );
    });

    it('#4465: a run of hostless launches alone makes no docker call, starts no download host and waits for no host, and its variables name its launches in place of a host', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'wsl-absent',
        'wsl-nodistro',
      ]);
      deepStrictEqual(
        [
          harness.calls.filter(
            call =>
              call.startsWith('docker ') ||
              call.startsWith('ssh ') ||
              call === 'downloads started',
          ),
          harness.variables?.HARNESS_HOSTLESS,
          harness.variables?.HARNESS_CONTAINER,
        ],
        [[], 'wsl-absent,wsl-nodistro', undefined],
      );
    });

    it('#4465: a run that mixes a hostless launch with another builds and waits for the host as before, and names no hostless run', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'wsl-absent',
        'local',
      ]);
      deepStrictEqual(
        [
          harness.calls.some(call => call.startsWith('docker build ')),
          harness.calls.some(call => call.startsWith('ssh ')),
          harness.variables?.HARNESS_HOSTLESS,
        ],
        [true, true, undefined],
      );
    });

    it("#5035: with REMOTE_OSS_LOGS_FOLDER set, the run keeps its windows' agent events and its editors' main logs there, and nothing else, before it removes its folder", async () => {
      const kept = path.join(workspace.root, 'kept');
      harness.leftFiles.set(
        path.join('ssh-core', 'agent', 'local.events.jsonl'),
        '{"event":"activated"}\n',
      );
      harness.leftFiles.set(
        path.join('user-data-ssh-core', 'logs', '20261209T1', 'main.log'),
        'main\n',
      );
      harness.leftFiles.set(
        path.join('user-data-ssh-core', 'logs', '20261209T1', 'renderer.log'),
        'renderer\n',
      );
      const before = process.env.REMOTE_OSS_LOGS_FOLDER;
      process.env.REMOTE_OSS_LOGS_FOLDER = kept;
      try {
        await runAcceptance(workspace.root, harness, 'vscodium', ['ssh-core']);
      } finally {
        if (before === undefined) {
          delete process.env.REMOTE_OSS_LOGS_FOLDER;
        } else {
          process.env.REMOTE_OSS_LOGS_FOLDER = before;
        }
      }
      const runFolder = harness.variables?.HARNESS_RUN_FOLDER ?? '';
      deepStrictEqual(
        {
          removed: !existsSync(runFolder),
          kept: readdirSync(path.join(kept, path.basename(runFolder)), {
            recursive: true,
          })
            .map(String)
            .sort(),
        },
        {
          removed: true,
          kept: [
            'ssh-core',
            path.join('ssh-core', 'agent'),
            path.join('ssh-core', 'agent', 'local.events.jsonl'),
            'user-data-ssh-core',
            path.join('user-data-ssh-core', 'logs'),
            path.join('user-data-ssh-core', 'logs', '20261209T1'),
            path.join('user-data-ssh-core', 'logs', '20261209T1', 'main.log'),
          ],
        },
      );
    });

    it('#2600: a run whose chosen launches ask for no pinned OpenSSH client builds none and passes no HARNESS_SSH_CLIENT', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['ssh-core']);
      deepStrictEqual(
        [
          harness.calls.filter(call => call === 'pinned ssh client built'),
          harness.variables?.HARNESS_SSH_CLIENT,
        ],
        [[], undefined],
      );
    });

    it('#2600: a run with ssh-newclient builds the pinned OpenSSH client once and passes its path as HARNESS_SSH_CLIENT', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'ssh-core',
        'ssh-newclient',
      ]);
      deepStrictEqual(
        [
          harness.calls.filter(call => call === 'pinned ssh client built'),
          harness.variables?.HARNESS_SSH_CLIENT,
          harness.launched,
        ],
        [
          ['pinned ssh client built'],
          '/cache/remote-oss/openssh-10.6p2-9ae44872090c/bin/ssh',
          ['ssh-core', 'ssh-newclient'],
        ],
      );
    });

    it('containers-59: a run whose chosen launches ask for no registry starts none', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['local']);
      deepStrictEqual(
        [
          harness.calls.filter(call => call.startsWith('registry')),
          harness.variables?.HARNESS_REGISTRY,
        ],
        [[], undefined],
      );
    });

    it('containers-59: a run with the containers launch starts the registry once, passes its address, and stops it at the end', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['containers']);
      deepStrictEqual(
        [
          harness.calls.filter(call => call.startsWith('registry')),
          harness.variables?.HARNESS_REGISTRY,
        ],
        [
          [
            `registry started ${acceptanceRunId(process.env, process.pid)}`,
            'registry stopped',
          ],
          '127.0.0.1:5000',
        ],
      );
    });

    it('#3773: a run whose chosen launches ask for no Kubernetes cluster starts none', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['containers']);
      deepStrictEqual(
        harness.calls.filter(call => call.startsWith('cluster')),
        [],
      );
    });

    it('#3826: a run with containers-tools fetches Container Tools once and installs its file into that launch’s folder alone', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'containers-tools',
      ]);
      deepStrictEqual(
        {
          fetched: harness.calls.filter(call =>
            call.startsWith('pinned extensions'),
          ),
          installedInto: harness.calls
            .filter(call =>
              call.includes(
                '/downloads/extensions/ms-azuretools.vscode-containers.vsix',
              ),
            )
            .map(call => /--extensions-dir=(\S+)/u.exec(call)?.[1]),
        },
        {
          fetched: ['pinned extensions ms-azuretools.vscode-containers'],
          installedInto: [
            path.join(harness.runFolder, 'extensions-containers-tools'),
          ],
        },
      );
    });

    it('#3826: a run without a launch that pins an extension fetches none, and installs nothing into containers-tools’ folder', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['containers']);
      deepStrictEqual(
        {
          fetched: harness.calls.filter(call =>
            call.startsWith('pinned extensions'),
          ),
          toolsFolder: harness.calls.filter(call =>
            call.includes('extensions-containers-tools'),
          ),
        },
        {fetched: [], toolsFolder: []},
      );
    });

    it("#3773: a run with containers-k8s starts the cluster once on the run's dev container image, and deletes it when the launch ends", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'containers-k8s',
      ]);
      const runId = acceptanceRunId(process.env, process.pid);
      deepStrictEqual(
        harness.calls
          .filter(call => call.startsWith('cluster'))
          .map(call => call.replace(/ acceptance-\S+ /u, ' <run> ')),
        [
          `cluster started ${runId} <run> ${devContainerImageOf(runId)}`,
          'cluster stopped after containers-k8s',
        ],
      );
    });

    /** The cluster's deletions, each with the launches run before it, and the launches, of a run of containers-k8s and then containers-view (#5428). */
    async function clusterAcrossTwoLaunches(): Promise<unknown> {
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'containers-k8s',
        'containers-view',
      ]);
      return [
        harness.calls.filter(call => call.startsWith('cluster stopped')),
        harness.launched,
      ];
    }
    const DELETED_AFTER_K8S = [
      ['cluster stopped after containers-k8s'],
      ['containers-k8s', 'containers-view'],
    ];

    it('#5428: the cluster is deleted once, when containers-k8s ends, so containers-view after it finds none of its nodes', async () => {
      deepStrictEqual(await clusterAcrossTwoLaunches(), DELETED_AFTER_K8S);
    });

    it('#5428: a containers-k8s whose rows fail still deletes the cluster when it ends, and the run goes on', async () => {
      harness.labelResults.set('containers-k8s', {exitCode: 1, output: ''});
      deepStrictEqual(await clusterAcrossTwoLaunches(), DELETED_AFTER_K8S);
    });

    it("#5428: a cluster delete that fails when containers-k8s ends leaves the later launches to run, and the run's end deletes the cluster", async () => {
      harness.clusterStopFailures = 1;
      deepStrictEqual(await clusterAcrossTwoLaunches(), [
        [
          'cluster stopped after containers-k8s',
          'cluster stopped after containers-k8s,containers-view',
        ],
        ['containers-k8s', 'containers-view'],
      ]);
    });

    it('tooling-57: a run with the containers launch publishes its templates into the registry and passes the index and the templates registry', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['containers']);
      deepStrictEqual(
        [
          harness.calls.filter(call => call.startsWith('templates')),
          harness.variables?.REMOTE_OSS_TEMPLATE_INDEX,
          harness.variables?.REMOTE_OSS_CONTROL_MANIFEST,
          harness.variables?.HARNESS_TEMPLATE_REGISTRY,
        ],
        [
          [
            'templates prepared 127.0.0.1:5000',
            `templates named the image remote-oss-acceptance-devcontainer:${acceptanceRunId(process.env, process.pid)}`,
          ],
          'http://127.0.0.1:8080/templates/devcontainer-index.json',
          'http://127.0.0.1:8080/control/devcontainer-control-manifest.json',
          'localhost:5000',
        ],
      );
    });

    it('tooling-57: a run whose chosen launches ask for no templates prepares none and passes no index', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['local']);
      deepStrictEqual(
        [
          harness.calls.filter(call => call.startsWith('templates')),
          harness.variables?.REMOTE_OSS_TEMPLATE_INDEX,
        ],
        [[], undefined],
      );
    });

    it('tooling-51: a run given the genuine label makes it, with VS Code downloaded once and its folder installed with VS Code’s CLI', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['genuine']);
      // The CLI's form is the resolver's on the platform: on Windows the resolved path names the current drive with
      // it, which no fixed text can, so the row reads the form from the resolver itself.
      const vscodeCli = resolveCliPathFromVSCodeExecutablePath('/vscode/code');
      deepStrictEqual(
        [
          harness.launched,
          harness.calls.filter(call => call === 'vscode executable 1.139.1')
            .length,
          harness.calls.filter(
            call =>
              call.startsWith(`${vscodeCli} `) &&
              call.includes(
                `--extensions-dir=${path.join(harness.runFolder, 'extensions-genuine')}`,
              ),
          ).length,
          harness.variables?.HARNESS_VSCODE_EXECUTABLE,
        ],
        [['genuine'], 1, 1, '/vscode/code'],
      );
    });

    it('tooling-69: the genuine launches run the version the job names, the recorded one when it names none, and the rows read it', async () => {
      const seen: Array<[string | undefined, string[], string | undefined]> =
        [];
      for (const named of [undefined, '', '1.125.0']) {
        const before = process.env.HARNESS_GENUINE_VERSION;
        if (named === undefined) {
          delete process.env.HARNESS_GENUINE_VERSION;
        } else {
          process.env.HARNESS_GENUINE_VERSION = named;
        }
        try {
          const fake = new FakeHarness();
          await runAcceptance(workspace.root, fake, 'vscodium', ['genuine']);
          seen.push([
            named,
            fake.calls.filter(call => call.startsWith('vscode executable')),
            fake.variables?.HARNESS_GENUINE_VERSION,
          ]);
        } finally {
          if (before === undefined) {
            delete process.env.HARNESS_GENUINE_VERSION;
          } else {
            process.env.HARNESS_GENUINE_VERSION = before;
          }
        }
      }
      deepStrictEqual(seen, [
        [undefined, ['vscode executable 1.139.1'], '1.139.1'],
        ['', ['vscode executable 1.139.1'], '1.139.1'],
        ['1.125.0', ['vscode executable 1.125.0'], '1.125.0'],
      ]);
    });

    it('tooling-69: ssh-no-proposals selected with the floor version fails the run before anything starts, and runs with the recorded one', async () => {
      const before = process.env.HARNESS_GENUINE_VERSION;
      try {
        const outcomes: Array<[string, number, Array<string | undefined>]> = [];
        for (const named of ['1.125.0', '1.139.1']) {
          process.env.HARNESS_GENUINE_VERSION = named;
          const fake = new FakeHarness();
          const code = await runAcceptance(workspace.root, fake, 'vscodium', [
            'ssh-no-proposals',
          ]);
          outcomes.push([named, code, fake.launched]);
        }
        deepStrictEqual(outcomes, [
          ['1.125.0', 2, []],
          ['1.139.1', 0, ['ssh-no-proposals']],
        ]);
      } finally {
        if (before === undefined) {
          delete process.env.HARNESS_GENUINE_VERSION;
        } else {
          process.env.HARNESS_GENUINE_VERSION = before;
        }
      }
    });

    it('tooling-69: a version the job names that is neither the recorded one nor the floor fails the run before anything starts', () => {
      deepStrictEqual(
        [
          genuineVersionIn({HARNESS_GENUINE_VERSION: '1.130.0'}),
          genuineVersionIn({HARNESS_GENUINE_VERSION: '1.125.0'}),
          genuineVersionIn({}),
        ],
        [
          {
            problem: 'HARNESS_GENUINE_VERSION must be 1.139.1 or 1.125.0',
          },
          '1.125.0',
          '1.139.1',
        ],
      );
    });

    it('tooling-99, D-106: a launch whose server comes from the publisher is refused unless it names the genuine version, on any machine and in any job, and a run without one is never refused', () => {
      const publisher: Launch = {
        label: 'publisher-probe',
        kind: 'plain',
        suite: 'genuine',
        client: 'vscode',
        publisherDownloads: true,
      };
      const plain: Launch = {label: 'local', runner: 'runner', suite: 'suite'};
      const named = {HARNESS_GENUINE_VERSION: '1.125.0'};
      const genuineJob = {
        GITHUB_ACTIONS: 'true',
        GITHUB_JOB: 'acceptance-genuine',
      };
      const refused =
        "publisher-probe: a launch that takes the server from the editor's publisher or accepts its licence names the genuine version it runs (D-106): set HARNESS_GENUINE_VERSION";
      deepStrictEqual(
        [
          publisherDownloadsRefusal([plain, publisher], {
            ...genuineJob,
            ...named,
          }),
          publisherDownloadsRefusal([plain, publisher], named),
          publisherDownloadsRefusal([publisher], {
            ...genuineJob,
            GITHUB_JOB: 'acceptance-vscodium',
            ...named,
          }),
          publisherDownloadsRefusal([plain, publisher], {}),
          publisherDownloadsRefusal([publisher], genuineJob),
          publisherDownloadsRefusal([publisher], {HARNESS_GENUINE_VERSION: ''}),
          publisherDownloadsRefusal([plain], {}),
        ],
        [undefined, undefined, undefined, refused, refused, refused, undefined],
      );
    });

    it('tooling-51: a run that does not name the genuine label never downloads VS Code, installs for it or makes it', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium', ['local']);
      deepStrictEqual(
        [
          harness.launched,
          harness.calls.filter(call => call.startsWith('vscode executable')),
          harness.calls.filter(call => call.includes('extensions-genuine')),
          harness.variables?.HARNESS_VSCODE_EXECUTABLE,
        ],
        [['local'], [], [], undefined],
      );
    });

    it('tooling-51: a run with no labels leaves the genuine launch out', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(harness.launched.includes('genuine'), false);
    });

    it('tooling-50: an unknown label fails with 2 before anything starts', async () => {
      const code = await runAcceptance(workspace.root, harness, 'vscodium', [
        'local',
        'no-such-launch',
      ]);
      deepStrictEqual([code, harness.calls], [2, []]);
    });

    it('tooling-50: no launch reachable makes nothing and passes', async () => {
      const code = await runAcceptance(workspace.root, harness, 'vscodium', []);
      deepStrictEqual([code, harness.calls, harness.launched], [0, [], []]);
    });

    it('#439: the run removes the suite bundles when it ends', async () => {
      workspace.write('tests/acceptance/dist-remote/window.test.cjs', '');
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(
        existsSync(path.join(workspace.root, 'tests/acceptance/dist-remote')),
        false,
      );
    });

    it('#3545: a run in which a web browser started fails and names it, and a run with none does not', async () => {
      const listing = processListingCommand(process.platform);
      harness.answers.set(
        [listing.program, ...listing.programArguments].join(' '),
        {
          status: 0,
          stdout:
            ' 4242       00:03 chrome\n 4300       00:03 codium-insiders\n',
          stderr: '',
        },
      );
      const origins = browserOriginsCommand(process.platform, ['4242 chrome']);
      harness.answers.set(
        [origins.program, ...origins.programArguments].join(' '),
        {
          status: 0,
          stdout:
            process.platform === 'win32'
              ? '4242\t4100\texplorer\t2026-12-05T13:45:19.0000000Z\tchrome https://x.test/a?code=1\n'
              : '4242 4100 Sat Dec  5 13:45:19 2026 chrome https://x.test/a?code=1\n',
          stderr: '',
        },
      );
      const {result, lines} = await withErrorLines(() =>
        runAcceptance(workspace.root, harness),
      );
      deepStrictEqual(
        [
          result,
          lines.filter(
            line => line.includes('real browser') || line.includes('came from'),
          ),
        ],
        [
          1,
          [
            'acceptance: a real browser started during the run, so a link reached it past the recording one: 4242 chrome',
            `acceptance: where they came from (process, parent, start, program, hosts):\n${process.platform === 'win32' ? '4242 parent 4100 explorer 2026-12-05T13:45:19.0000000Z' : '4242 parent 4100 Sat Dec  5 13:45:19 2026'} program chrome address https://x.test`,
          ],
        ],
      );
    });

    it('#4861: the process listing and the browser origins of Windows share a program and a first argument, and the fake harness still answers each with its own', () => {
      const listing = processListingCommand('win32');
      const origins = browserOriginsCommand('win32', ['4242 chrome']);
      function answer(stdout: string): CommandResult {
        return {status: 0, stdout, stderr: ''};
      }
      harness.answers.set(
        [listing.program, ...listing.programArguments].join(' '),
        answer('listing'),
      );
      harness.answers.set(
        [origins.program, ...origins.programArguments].join(' '),
        answer('origins'),
      );
      deepStrictEqual(
        [
          harness.command(listing.program, listing.programArguments).stdout,
          harness.command(origins.program, origins.programArguments).stdout,
        ],
        ['listing', 'origins'],
      );
    });

    it('builds the host, starts it with the run key, waits for SSH, bundles and runs the tests', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        harness.calls.map(call => call.split(' ').slice(0, 2).join(' ')),
        [
          'docker build',
          'ssh-keygen -q',
          'docker run',
          'docker exec',
          'docker port',
          'docker network',
          'docker network',
          'docker network',
          'docker inspect',
          'ssh -F',
          'bundle suite',
          `${processListingCommand(process.platform).program} ${processListingCommand(process.platform).programArguments[0] ?? ''}`,
          `docker rm`,
          // the clean-up of what the run's label holds: containers, its cluster's nodes (#3773), networks, volumes, editors,
          // images, then the check
          'docker ps',
          'docker ps',
          'docker ps',
          'docker network',
          'docker volume',
          'pkill -f',
          'pkill -O',
          'docker image',
          'docker image',
          'docker image',
          'docker image',
          'docker image',
          'docker ps',
          'docker network',
          'docker volume',
        ],
      );
    });

    it("tooling-47: the host joins the run's own network once it runs, and its address there is read from it", async () => {
      await runAcceptance(workspace.root, harness);
      const network = `remote-oss-acceptance-${acceptanceRunId(process.env, process.pid)}`;
      const started = harness.calls.findIndex(call =>
        call.startsWith('docker run'),
      );
      const joined = harness.calls.findIndex(
        call => call === `docker network connect ${network} ${CONTAINER}`,
      );
      const addressed = harness.calls.findIndex(
        call =>
          call.startsWith('docker inspect --format') &&
          call.includes(`Networks "${network}"`) &&
          call.endsWith(CONTAINER),
      );
      deepStrictEqual(
        [started >= 0, joined > started, addressed > joined],
        [true, true, true],
      );
    });

    it("names the run's folder after the run's id, so that a clean-up finds a killed run's editor", async () => {
      await runAcceptance(workspace.root, harness);
      strictEqual(
        path
          .basename(harness.runFolder)
          .startsWith(
            `acceptance-${acceptanceRunId(process.env, process.pid)}-`,
          ),
        true,
      );
    });

    it("passes the harness variables to the tests, the run's id among them (containers-09)", async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(harness.variables, {
        REMOTE_OSS_ACCEPTANCE: '1',
        HARNESS_SSH_CONFIG: path.join(harness.runFolder, 'ssh_config'),
        HARNESS_CONTAINER: CONTAINER,
        HARNESS_ROUTED_ADDRESS: ROUTED_ADDRESS,
        HARNESS_RUN_FOLDER: harness.runFolder,
        HARNESS_RUN_ID: acceptanceRunId(process.env, process.pid),
        HARNESS_PATH_EXTRA: pathExtraOf(harness.runFolder),
        HARNESS_PASSWORD_FILE: path.join(harness.runFolder, 'password'),
        HARNESS_TOTP_FILE: path.join(harness.runFolder, 'totp-secret'),
        REMOTE_OSS_ACCEPTANCE_SCRIPT: path.join(
          harness.runFolder,
          'script.json',
        ),
        REMOTE_OSS_ACCEPTANCE_RECORD: path.join(
          harness.runFolder,
          'record.jsonl',
        ),
        REMOTE_OSS_ACCEPTANCE_SIGNALS: path.join(harness.runFolder, 'signals'),
        HARNESS_VSIX_FILES: '',
        HARNESS_EDITOR: 'vscode',
        HARNESS_EDITOR_VERSION: '1.139.1',
        REMOTE_OSS_ACCEPTANCE_LOG: path.join(harness.runFolder, 'log.txt'),
      });
    });

    it("installs the packaged VSIX into the run's own extensions folder before the tests, with the run's user and shared data", async () => {
      workspace.write('dist/remote-ssh-edit-0.0.0.vsix', '');
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        harness.calls.filter(call => call.startsWith('code ')),
        [
          [
            'code',
            `--extensions-dir=${path.join(harness.runFolder, 'extensions')}`,
            `--user-data-dir=${path.join(harness.runFolder, 'user-data')}`,
            `--shared-data-dir=${path.join(harness.runFolder, 'shared-data')}`,
            '--install-extension',
            path.join(workspace.root, 'dist', 'remote-ssh-edit-0.0.0.vsix'),
          ].join(' '),
        ],
      );
    });

    it("returns the tests' exit code", async () => {
      harness.testResult = {exitCode: 3, output: ''};
      strictEqual(await runAcceptance(workspace.root, harness), 3);
    });

    it('removes the container and the run folder after the tests', async () => {
      await runAcceptance(workspace.root, harness);
      const removed = harness.calls.indexOf(`docker rm --force ${CONTAINER}`);
      deepStrictEqual(
        [
          removed >= 0 && removed < harness.calls.indexOf(RUN_CONTAINERS),
          existsSync(harness.runFolder),
        ],
        [true, false],
      );
    });

    it('tooling-74: a host container the rows already removed is done at the end of the run, and the tests’ exit code stands', async () => {
      harness.answers.set('docker rm', {
        status: 1,
        stdout: '',
        stderr: `Error response from daemon: No such container: ${CONTAINER}`,
      });
      harness.testResult = {exitCode: 0, output: ''};
      deepStrictEqual(
        [
          await runAcceptance(workspace.root, harness),
          existsSync(harness.runFolder),
        ],
        [0, false],
      );
    });

    it('retries SSH half a second apart until the host accepts', async () => {
      harness.sshFailures = 2;
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(harness.sleeps, [500, 500]);
    });

    it('fails when the host never accepts SSH, and still removes the container', async () => {
      harness.sshFailures = 40;
      const status = await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [status, harness.calls.includes(`docker rm --force ${CONTAINER}`)],
        [1, true],
      );
    });

    it('fails when the image does not build, with no container to remove', async () => {
      harness.answers.set('docker build', {
        status: 1,
        stdout: '',
        stderr: 'no daemon',
      });
      const status = await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          status,
          harness.calls[0]?.startsWith('docker build '),
          harness.calls.filter(call => call.startsWith('docker rm ')),
        ],
        [1, true, []],
      );
    });

    it('tooling-76: a run removes the containers under its own label at its end, when it passes, when a launch fails and when it throws', async () => {
      const outcomes: Array<[number, boolean]> = [];
      for (const fail of ['none', 'launch', 'throw']) {
        const fake = new FakeHarness();
        if (fail === 'launch') {
          fake.testResult = {exitCode: 3, output: ''};
        }
        if (fail === 'throw') {
          fake.bundleSuiteError = new Error('bundle failed');
        }
        const previousError = console.error;
        console.error = () => undefined;
        try {
          outcomes.push([
            await runAcceptance(workspace.root, fake),
            fake.calls.includes(RUN_CONTAINERS),
          ]);
        } finally {
          console.error = previousError;
        }
      }
      deepStrictEqual(outcomes, [
        [0, true],
        [3, true],
        [1, true],
      ]);
    });

    it('tooling-76: the clean-up runs while the run folder is still there', async () => {
      const folderThere: boolean[] = [];
      const record = harness.command;
      (harness as unknown as {command: CommandRunner}).command = (
        program,
        programArguments,
      ) => {
        if ([program, ...programArguments].join(' ') === RUN_CONTAINERS) {
          folderThere.push(existsSync(harness.runFolder));
        }
        return record(program, programArguments);
      };
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          folderThere.length > 0 && folderThere.every(Boolean),
          existsSync(harness.runFolder),
        ],
        [true, false],
      );
    });

    it('tooling-76: a clean-up that fails fails the run with its message, and an earlier failure keeps its own code', async () => {
      const outcomes: Array<[number, boolean]> = [];
      for (const earlier of [0, 3]) {
        const fake = new FakeHarness();
        fake.testResult = {exitCode: earlier, output: ''};
        // A container that stays under the run's label after the removal makes cleanRun throw.
        fake.answers.set('docker ps', {
          status: 0,
          stdout: 'c999\n',
          stderr: '',
        });
        const lines: string[] = [];
        const previousError = console.error;
        console.error = (line: unknown) => lines.push(String(line));
        try {
          outcomes.push([
            await runAcceptance(workspace.root, fake),
            lines.some(line =>
              /^acceptance: the run .+ still owns containers/.test(line),
            ),
          ]);
        } finally {
          console.error = previousError;
        }
      }
      deepStrictEqual(outcomes, [
        [1, true],
        [3, true],
      ]);
    });

    /** The name Podman lists the run's loaded dev container image under. */
    const PODMAN_IMAGE = `docker.io/library/remote-oss-acceptance-devcontainer:${acceptanceRunId(process.env, process.pid)}`;

    /** Runs the launch `label` with a Podman that answers as `version` says, and what it printed. */
    async function podmanRun(
      label: string,
      version: string,
    ): Promise<{status: number; lines: string[]}> {
      harness.answers.set('podman version', {
        status: 0,
        stdout: version,
        stderr: '',
      });
      harness.answers.set('podman image', {
        status: 0,
        stdout: `alpine:3\n${PODMAN_IMAGE}\n`,
        stderr: '',
      });
      const {result: status, lines} = await withErrorLines(() =>
        runAcceptance(workspace.root, harness, 'vscodium', [label]),
      );
      return {status, lines};
    }

    it('containers-101: the containers-podman launch with a Podman older than 5 refuses the run before it starts a host, naming what podman printed', async () => {
      const {status, lines} = await podmanRun('containers-podman', '4.9.3\n');
      deepStrictEqual(
        [
          status,
          lines.filter(line => line.startsWith('acceptance: the containers')),
          harness.calls.some(call => call.startsWith('docker run')),
        ],
        [
          1,
          [
            'acceptance: the containers-podman launch needs Podman 5 or later: 4.9.3',
          ],
          false,
        ],
      );
    });

    it('containers-101: the containers-podman launch copies the run’s dev container image into Podman, and its tests get the engine and the name Podman lists the image under', async () => {
      const {status} = await podmanRun('containers-podman', '5.8.9\n');
      const saved = harness.calls.findIndex(call =>
        call.startsWith('docker save --output'),
      );
      const loaded = harness.calls.findIndex(call =>
        call.startsWith('podman load --input'),
      );
      deepStrictEqual(
        [
          status,
          saved >= 0 && saved < loaded,
          harness.variables?.HARNESS_ENGINE,
          harness.variables?.HARNESS_ENGINE_IMAGE,
        ],
        [0, true, 'podman', PODMAN_IMAGE],
      );
    });

    it('containers-101: a run of another launch needs no Podman: it asks nothing of it and sets no engine', async () => {
      const {status} = await podmanRun('containers', '4.9.3\n');
      deepStrictEqual(
        [
          status,
          harness.calls.filter(call => call.startsWith('podman ')),
          harness.variables?.HARNESS_ENGINE,
          harness.variables?.HARNESS_ENGINE_IMAGE,
        ],
        [0, [], undefined, undefined],
      );
    });

    it('containers-101: a containers-podman run removes what it left in Podman after the clean-up of Docker, and a Podman container that stays fails the run', async () => {
      const clean = await podmanRun('containers-podman', '5.8.9\n');
      const docker = harness.calls.indexOf(RUN_CONTAINERS);
      const podman = harness.calls.indexOf(
        RUN_CONTAINERS.replace('docker ps', 'podman ps'),
      );
      harness.calls.length = 0;
      harness.answers.set('podman ps', {
        status: 0,
        stdout: 'c9\n',
        stderr: '',
      });
      const stuck = await podmanRun('containers-podman', '5.8.9\n');
      deepStrictEqual(
        [
          clean.status,
          docker >= 0 && docker < podman,
          stuck.status,
          stuck.lines.some(line =>
            /^acceptance: the run .+ still owns podman containers after the clean-up: c9/.test(
              line,
            ),
          ),
        ],
        [0, true, 1, true],
      );
    });

    it('prints the cause of an empty error and returns 1', async () => {
      harness.bundleSuiteError = new Error('', {cause: 'no space'});
      const {result: status, lines} = await withErrorLines(() =>
        runAcceptance(workspace.root, harness),
      );
      deepStrictEqual([status, lines], [1, ['acceptance: no space']]);
    });
  });

  describe('waitForHost', () => {
    /** A harness for the rows of `waitForHost`: its command and sleep from the row, every other dependency throws. */
    function onlyHostSteps(
      command: CommandRunner,
      sleep: Sleeper,
    ): HarnessDependencies {
      function unreachable(): never {
        throw new Error('waitForHost reached a dependency it does not use');
      }
      return {
        command,
        sleep,
        bundleSuite: unreachable,
        editorCli: unreachable,
        vscodiumExecutable: unreachable,
        cliEditor: unreachable,
        vscodeExecutable: unreachable,
        runTests: unreachable,
        windowAgentVsix: unreachable,
        languagePackVsix: unreachable,
        runPlain: unreachable,
        startDownloads: unreachable,
        startAgent: unreachable,
        startRegistry: unreachable,
        startCluster: unreachable,
        prepareWslDistros: unreachable,
        pinnedSshClient: unreachable,
        windowsHostBlock: unreachable,
        macHostBlock: unreachable,
        macHostLogin: unreachable,
        prepareTemplates: unreachable,
        pinnedExtensions: unreachable,
      };
    }

    it('#4062: every ssh attempt is given the timeout that ends a wait for the host', async () => {
      const timeouts: Array<number | undefined> = [];
      const harness = onlyHostSteps(
        (program, programArguments, timeoutMilliseconds) => {
          timeouts.push(timeoutMilliseconds);
          return {status: 0, stdout: '', stderr: ''};
        },
        () => Promise.resolve(),
      );
      await waitForHost(harness, '/run/ssh_config');
      deepStrictEqual(timeouts, [12_000]);
    });

    it('#4062: an attempt that timed out counts as failed and is retried, half a second apart', async () => {
      const waits: number[] = [];
      let attempts = 0;
      const harness = onlyHostSteps(
        () => {
          attempts += 1;
          return attempts < 3
            ? {status: 1, stdout: '', stderr: 'spawnSync ssh ETIMEDOUT'}
            : {status: 0, stdout: '', stderr: ''};
        },
        milliseconds => {
          waits.push(milliseconds);
          return Promise.resolve();
        },
      );
      await waitForHost(harness, '/run/ssh_config');
      deepStrictEqual([attempts, waits], [3, [500, 500]]);
    });

    it('#4062: a host that never answers fails after the last attempt, naming the timeout', async () => {
      let attempts = 0;
      const harness = onlyHostSteps(
        () => {
          attempts += 1;
          return {status: 1, stdout: '', stderr: 'spawnSync ssh ETIMEDOUT'};
        },
        () => Promise.resolve(),
      );
      const failure = await waitForHost(harness, '/run/ssh_config').catch(
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
      deepStrictEqual(
        [attempts, failure],
        [40, 'the host did not accept SSH: spawnSync ssh ETIMEDOUT'],
      );
    });
  });

  describe('runLaunches', () => {
    /** What the platform of the client adds to a launch's settings: the recording browser, and on Windows the silenced warning about its bundled ssh. */
    const CLIENT_SETTINGS: Record<string, unknown> =
      process.platform === 'linux'
        ? {}
        : {
            [BROWSER_SETTING]: BROWSER_NAME,
            ...(process.platform === 'win32'
              ? {'remote.SSH.suppressWindowsSshWarning': true}
              : {}),
          };
    const BASE = {
      'extensions.autoCheckUpdates': false,
      'extensions.autoUpdate': 'off',
      'remote.SSH.configFile': '/run/ssh_config',
      'remote.SSH.preferredLocalPortRange': WINDOW_PORT_RANGE,
      'terminal.integrated.gpuAcceleration': 'off',
      ...CLIENT_SETTINGS,
    };
    const TERMINAL: Launch = {
      label: 'terminal',
      runner: 'runner-remote',
      suite: 'suite-terminal',
      settings: {'remote.SSH.useLocalServer': false},
    };
    const REMOTE: Launch = {
      label: 'remote',
      runner: 'runner-remote',
      suite: 'suite-remote',
    };

    /** The editor's user settings file of the run. */
    function settingsPath(): string {
      return path.join(workspace.root, 'user-data', 'User', 'settings.json');
    }

    /** The user settings as the editor would read them now. */
    function settingsFile(): unknown {
      return JSON.parse(readFileSync(settingsPath(), 'utf8'));
    }

    /** A command runner that records its calls and succeeds, for the host setup of a launch. */
    function recordingCommand(): {calls: string[]; command: CommandRunner} {
      const calls: string[] = [];
      function command(
        program: string,
        programArguments: readonly string[],
      ): CommandResult {
        calls.push([program, ...programArguments].join(' '));
        return {status: 0, stdout: '', stderr: ''};
      }
      return {calls, command};
    }

    /** A sleeper that records its waits. */
    function recordingSleeper(): {waits: number[]; sleep: Sleeper} {
      const waits: number[] = [];
      function sleep(milliseconds: number): Promise<void> {
        waits.push(milliseconds);
        return Promise.resolve();
      }
      return {waits, sleep};
    }

    /**
     * Runs `launches` over `container` with `runLaunch` for each attempt and no host setup, base hosts or held ports,
     * and adds each line the run reports to `reported`.
     */
    async function runReporting(
      reported: string[],
      launches: Array<Launch | undefined>,
      container: string,
      command: CommandRunner,
      runLaunch: (
        launch?: Launch,
      ) => Promise<{exitCode: number; output: string}>,
    ): Promise<void> {
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        launches,
        command,
        container,
        sleep,
        runLaunch,
        () => Promise.resolve(),
        {},
        () => Promise.resolve({release: () => Promise.resolve()}),
        line => {
          reported.push(line);
        },
      );
    }

    /** The user settings each launch found when it started, by label. */
    async function settingsSeen(
      ...launches: Launch[]
    ): Promise<Map<string, unknown>> {
      const seen = new Map<string, unknown>();
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        launches,
        command,
        '',
        sleep,
        launch => {
          seen.set(launch?.label ?? '', settingsFile());
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      return seen;
    }

    it('qa-01: each launch is announced with its label before it runs, so a log splits at it', async () => {
      const reported: string[] = [];
      const {command} = recordingCommand();
      await runReporting(
        reported,
        [TERMINAL, REMOTE, undefined],
        '',
        command,
        launch => {
          reported.push(`ran ${launch?.label ?? 'the one configuration'}`);
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      deepStrictEqual(reported, [
        'acceptance: launch terminal',
        'ran terminal',
        'acceptance: launch remote',
        'ran remote',
        'ran the one configuration',
      ]);
    });

    it('#3826: right after the line of a launch with pinned extensions, the run names each one’s id, version and sha256', async () => {
      const reported: string[] = [];
      const {command} = recordingCommand();
      await runReporting(
        reported,
        [
          {
            kind: 'plain',
            label: 'tools',
            suite: 'tools',
            pinnedExtensions: ['ms-azuretools.vscode-containers'],
          },
        ],
        '',
        command,
        () => {
          reported.push('ran tools');
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      deepStrictEqual(reported.slice(0, 3), [
        'acceptance: launch tools',
        'acceptance: tools installs ms-azuretools.vscode-containers 2.4.5 (Open VSX, sha256 2682ba725c8017867f8e90d7b7737946fa0bb6a897f9011db690917d7bc449f2)',
        'ran tools',
      ]);
    });

    it("tooling-190: a launch whose rows fail is followed by the tail of its extensions' log and its host's state; one that passes by nothing", async () => {
      const reported: string[] = [];
      const {calls, command} = recordingCommand();
      writeFileSync(
        path.join(workspace.root, 'remote-log.txt'),
        'resolve: ssh exited 255\n',
      );
      await runReporting(
        reported,
        [TERMINAL, REMOTE],
        'host-1',
        command,
        launch =>
          Promise.resolve({
            exitCode: launch?.label === 'remote' ? 1 : 0,
            output: '',
          }),
      );
      deepStrictEqual(
        [
          reported,
          calls.filter(call => call.startsWith('docker exec host-1 sh')),
        ],
        [
          [
            'acceptance: launch terminal',
            'acceptance: launch remote',
            'acceptance: remote failed: the last 1 of the 1 lines of remote-log.txt',
            '  resolve: ssh exited 255',
            "acceptance: remote failed: its host's listeners, processes and server install folders",
            "acceptance: remote failed: the last lines of its host's sshd log",
          ],
          [`docker exec host-1 sh -c ${HOST_STATE_COMMAND}`],
        ],
      );
    });

    it("tooling-190: the report keeps the last lines of a long log, the WSL terminal's copy among them, says when no log was written or no host is known, and notes a host command that failed", () => {
      writeFileSync(
        path.join(workspace.root, 'long-log.txt'),
        [...Array(FAILURE_LOG_LINES + 5).keys()]
          .map(index => `line ${String(index)}`)
          .join('\n'),
      );
      writeFileSync(
        path.join(workspace.root, 'long-containers-log.txt'),
        'built\n',
      );
      writeFileSync(
        path.join(workspace.root, 'long-wsl-terminal.txt'),
        'connected\n',
      );
      /** A host command that fails as a container that went away does. */
      function failing(): ReturnType<CommandRunner> {
        return {status: 1, stdout: '', stderr: 'no such container'};
      }
      const long = failureReport(workspace.root, 'long', 'gone', failing);
      deepStrictEqual(
        [
          long[0],
          long[1],
          long.slice(FAILURE_LOG_LINES + 1, FAILURE_LOG_LINES + 8),
          failureReport(workspace.root, 'none', undefined, failing),
        ],
        [
          `acceptance: long failed: the last ${String(FAILURE_LOG_LINES)} of the ${String(FAILURE_LOG_LINES + 5)} lines of long-log.txt`,
          '  line 5',
          [
            'acceptance: long failed: the last 1 of the 1 lines of long-containers-log.txt',
            '  built',
            'acceptance: long failed: the last 1 of the 1 lines of long-wsl-terminal.txt',
            '  connected',
            "acceptance: long failed: its host's listeners, processes and server install folders",
            '  (exit 1)',
            '  no such container',
          ],
          [
            'acceptance: none failed: its extensions wrote no log',
            'acceptance: none failed: no host container to read',
          ],
        ],
      );
    });

    const CONTAINERS: Launch = {
      label: 'containers',
      kind: 'plain',
      suite: 'containers',
      withExtensions: ['remote-oss.remote-containers'],
    };

    /** Runs `launches` with `runLaunch` under a lock that notes its takes and releases in `events`. */
    function runLocked(
      launches: Launch[],
      runLaunch: (launch?: Launch) => Promise<AttemptResult>,
      events: string[],
    ): Promise<number[]> {
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      return runLaunches(
        workspace.root,
        '/run/ssh_config',
        launches,
        command,
        '',
        sleep,
        runLaunch,
        undefined,
        undefined,
        undefined,
        () => undefined,
        {
          take: () => {
            events.push('take');
            return Promise.resolve();
          },
          release: () => {
            events.push('release');
          },
        },
      );
    }

    it("tooling-58: a launch of dev containers holds the daemon's lock through its attempts; another launch takes none", async () => {
      const events: string[] = [];
      await runLocked(
        [TERMINAL, CONTAINERS],
        launch => {
          events.push(`ran ${launch?.label ?? ''}`);
          return Promise.resolve({exitCode: 0, output: ''});
        },
        events,
      );
      deepStrictEqual(events, [
        'ran terminal',
        'take',
        'ran containers',
        'release',
      ]);
    });

    it("tooling-58: the daemon's lock is released when a launch of dev containers throws", async () => {
      const events: string[] = [];
      const failure = await runLocked(
        [CONTAINERS],
        () => Promise.reject(new Error('the editor did not start')),
        events,
      ).then(
        () => 'resolved',
        (error: unknown) => (error as Error).message,
      );
      deepStrictEqual(
        [failure, events],
        ['the editor did not start', ['take', 'release']],
      );
    });

    it("each launch runs the helper stop program on its user-data folder once it has run, when it holds records: the run's for a runner launch, its own for a plain one", async () => {
      const userDataFolders = ['user-data', 'user-data-containers'].map(name =>
        path.join(workspace.root, name),
      );
      for (const userData of userDataFolders) {
        const namespaceFolder = path.join(
          userData,
          'User',
          'globalStorage',
          'ext.a',
          'registry',
          'watch',
        );
        mkdirSync(namespaceFolder, {recursive: true});
        writeFileSync(
          path.join(
            namespaceFolder,
            `${createHash('sha256').update('one').digest('hex').slice(0, 32)}.json`,
          ),
          JSON.stringify({
            namespace: 'watch',
            recordKey: 'one',
            nonce: 'n1',
            endpoint: '/run/one.sock',
          }),
        );
      }
      const {calls, command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [TERMINAL, CONTAINERS, REMOTE],
        command,
        '',
        sleep,
        launch => {
          calls.push(`ran ${launch?.label ?? ''}`);
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      const [sharedStop, ownStop] = userDataFolders.map(userData =>
        [process.execPath, STOP_PROGRAM, userData].join(' '),
      );
      deepStrictEqual(
        calls.filter(
          call => call.startsWith('ran ') || call.includes(STOP_PROGRAM),
        ),
        [
          'ran terminal',
          sharedStop,
          'ran containers',
          ownStop,
          'ran remote',
          sharedStop,
        ],
      );
    });

    it("tooling-70: a launch on the Ubuntu host is given that host's ssh_config as remote.SSH.configFile, the others the run's", async () => {
      const seen = await settingsSeen(REMOTE, {
        ...REMOTE,
        label: 'remote-ubuntu',
        hostBase: 'ubuntu-26.04',
      });
      deepStrictEqual(
        ['remote', 'remote-ubuntu'].map(
          label =>
            (seen.get(label) as Record<string, unknown> | undefined)?.[
              'remote.SSH.configFile'
            ],
        ),
        [
          '/run/ssh_config',
          path.join(workspace.root, 'ssh_config-ubuntu-26.04'),
        ],
      );
    });

    it('D-85: a launch with settings finds them over the base settings', async () => {
      deepStrictEqual((await settingsSeen(TERMINAL, REMOTE)).get('terminal'), {
        ...BASE,
        'remote.SSH.useLocalServer': false,
      });
    });

    it('D-85: the launch after one with settings finds only the base settings', async () => {
      deepStrictEqual(
        (await settingsSeen(TERMINAL, REMOTE)).get('remote'),
        BASE,
      );
    });

    it("D-85: a launch's own remote.SSH.configFile is the one written", async () => {
      const seen = await settingsSeen({
        ...REMOTE,
        settings: {'remote.SSH.configFile': '/elsewhere'},
      });
      deepStrictEqual(seen.get('remote'), {
        ...BASE,
        'remote.SSH.configFile': '/elsewhere',
      });
    });

    it('D-85: a retried launch finds the base settings again, not what the failed attempt left', async () => {
      const seen: unknown[] = [];
      let attempts = 0;
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [TERMINAL],
        command,
        '',
        sleep,
        () => {
          attempts += 1;
          seen.push(settingsFile());
          writeFileSync(settingsPath(), '{"left": "behind"}');
          return Promise.resolve({
            exitCode: attempts === 1 ? 1 : 0,
            output: attempts === 1 ? 'CodeWindow: detected unresponsive' : '',
          });
        },
      );
      deepStrictEqual(seen[1], seen[0]);
    });

    /** A holder of ports that records what it was asked and what it let go, and fails for a port it is told is taken. */
    function recordingHolder(taken: readonly number[] = []): {
      events: string[];
      holdPorts: PortHolder;
    } {
      const events: string[] = [];
      return {
        events,
        holdPorts: ports => {
          const blocked = ports.find(port => taken.includes(port));
          if (blocked !== undefined) {
            return Promise.reject(
              new Error(
                `the client listener on 127.0.0.1:${String(blocked)} could not start: in use`,
              ),
            );
          }
          events.push(`hold ${ports.join(',')}`);
          return Promise.resolve({
            release: () => {
              events.push('release');
              return Promise.resolve();
            },
          });
        },
      };
    }

    /** Runs `launches` with the recording holder; `during` runs inside each attempt. */
    async function withHolder(
      launches: Launch[],
      holder: ReturnType<typeof recordingHolder>,
      during: () => AttemptResult | Promise<AttemptResult> = () => ({
        exitCode: 0,
        output: '',
      }),
    ): Promise<void> {
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        launches,
        command,
        '',
        sleep,
        () => {
          holder.events.push('attempt');
          return Promise.resolve(during());
        },
        () => Promise.resolve(),
        {},
        holder.holdPorts,
      );
    }

    it('#680: a launch with client listeners holds them during the attempt and lets them go after', async () => {
      const holder = recordingHolder();
      await withHolder([{...REMOTE, clientListeners: [41060, 41061]}], holder);
      deepStrictEqual(holder.events, [
        'hold 41060,41061',
        'attempt',
        'release',
      ]);
    });

    it('#680: an attempt that fails still lets the client listeners go', async () => {
      const holder = recordingHolder();
      await withHolder([{...REMOTE, clientListeners: [41060]}], holder, () => {
        throw new Error('the attempt broke');
      }).catch(() => undefined);
      deepStrictEqual(holder.events, ['hold 41060', 'attempt', 'release']);
    });

    it('#680: a client port that is taken fails the attempt with a message naming it, and starts no editor', async () => {
      const holder = recordingHolder([41061]);
      let message = '';
      await withHolder(
        [{...REMOTE, clientListeners: [41060, 41061]}],
        holder,
      ).catch((caught: unknown) => {
        message = caught instanceof Error ? caught.message : String(caught);
      });
      deepStrictEqual(
        [message, holder.events],
        ['the client listener on 127.0.0.1:41061 could not start: in use', []],
      );
    });

    it('#680: a launch without client listeners opens nothing', async () => {
      const holder = recordingHolder();
      await withHolder([REMOTE], holder);
      deepStrictEqual(holder.events, ['hold ', 'attempt', 'release']);
    });

    it('D-85: the VS Code run starts its one configuration without a label and writes no settings', async () => {
      const labels: Array<string | undefined> = [];
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [undefined],
        command,
        '',
        sleep,
        launch => {
          labels.push(launch?.label);
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      deepStrictEqual(
        [
          labels,
          existsSync(path.join(workspace.root, 'user-data', 'User')),
          readdirSync(workspace.root).filter(name =>
            name.endsWith('-settings.json'),
          ),
        ],
        [[undefined], false, []],
      );
    });

    const PORTS: Launch = {
      label: 'ports-probe',
      runner: 'runner-remote',
      suite: 'suite-ports',
      settings: {
        'remote.SSH.serverPickPortsFromRange': {harness: '45000-45010'},
      },
      hostSetup: [
        {command: "pkill -f 'n[c] -lk -p'; true"},
        {command: 'nc -lk -p 45000 -s 127.0.0.1 -e /bin/true', detach: true},
      ],
    };

    it('coverage-13: a launch with host setup runs it in order, as root, before its window starts', async () => {
      const order: string[] = [];
      function command(
        program: string,
        programArguments: readonly string[],
      ): CommandResult {
        order.push([program, ...programArguments].join(' '));
        return {status: 0, stdout: '', stderr: ''};
      }
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [PORTS, REMOTE],
        command,
        'c0ffee',
        sleep,
        launch => {
          order.push(`launch:${launch?.label ?? ''}`);
          return Promise.resolve({exitCode: 0, output: ''});
        },
      );
      deepStrictEqual(
        [
          order.filter(call => call.startsWith('docker')),
          order.indexOf('launch:ports-probe'),
        ],
        [
          [
            "docker exec --user root c0ffee sh -c pkill -f 'n[c] -lk -p'; true",
            'docker exec -d --user root c0ffee sh -c nc -lk -p 45000 -s 127.0.0.1 -e /bin/true',
          ],
          2,
        ],
      );
    });

    it("coverage-87: a launch's host setup has the run's download port put in", async () => {
      const seen: string[] = [];
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [
          {
            ...PORTS,
            hostSetup: [{command: 'nc -lk -p ${HARNESS_DOWNLOADS_PORT}'}],
          },
        ],
        (program, programArguments) => {
          seen.push([program, ...programArguments].join(' '));
          return {status: 0, stdout: '', stderr: ''};
        },
        'c0ffee',
        sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
        () => Promise.resolve(),
        {HARNESS_DOWNLOADS_PORT: '8080'},
      );
      deepStrictEqual(
        seen.filter(call => call.startsWith('docker')),
        ['docker exec --user root c0ffee sh -c nc -lk -p 8080'],
      );
    });

    const DEBIAN_PORTS: Launch = {
      ...PORTS,
      label: 'ports-debian',
      hostBase: 'debian-12',
    };

    /** Runs `launches` with the run's Debian 12 host started, each attempt passing. */
    function runOnBases(
      launches: readonly Launch[],
      command: CommandRunner,
    ): Promise<number[]> {
      return runLaunches(
        workspace.root,
        '/run/ssh_config',
        launches,
        command,
        'alpine-host',
        recordingSleeper().sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
        () => Promise.resolve(),
        {},
        undefined,
        undefined,
        undefined,
        {'debian-12': 'debian-host'},
      );
    }

    it('tooling-35: a launch on a host of another base runs its host setup on that host, and a launch on the harness host on the harness host', async () => {
      const {calls, command} = recordingCommand();
      await runOnBases([DEBIAN_PORTS, PORTS], command);
      deepStrictEqual(
        calls
          .filter(call => call.startsWith('docker exec'))
          .map(call => /--user root (\S+)/.exec(call)?.[1]),
        ['debian-host', 'debian-host', 'alpine-host', 'alpine-host'],
      );
    });

    it('tooling-35: a launch on a base the run started no host of fails its attempt, naming the base', async () => {
      await rejects(
        runOnBases(
          [{...DEBIAN_PORTS, hostBase: 'ubuntu-18.04'}],
          recordingCommand().command,
        ),
        /ports-debian: the run started no host of base ubuntu-18.04/,
      );
    });

    it('tooling-99: a launch whose server comes from the publisher unpins the update service’s name on the harness host once before it, and the next launch without it pins the name again', async () => {
      const publisher: Launch = {
        label: 'publisher-probe',
        kind: 'plain',
        suite: 'genuine',
        client: 'vscode',
        publisherDownloads: true,
      };
      const {calls: order, command} = recordingCommand();
      const {sleep} = recordingSleeper();
      function noPorts(): ReturnType<PortHolder> {
        return Promise.resolve({release: () => Promise.resolve()});
      }
      function note(line: string): void {
        order.push(line);
      }
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [REMOTE, publisher, {...publisher, label: 'publisher-two'}, REMOTE],
        command,
        'c0ffee',
        sleep,
        launch => {
          note(`launch:${launch?.label ?? ''}`);
          return Promise.resolve({exitCode: 0, output: ''});
        },
        () => Promise.resolve(),
        {},
        noPorts,
        note,
      );
      deepStrictEqual(
        order.filter(
          entry =>
            entry.startsWith('docker exec') ||
            entry.startsWith('launch:') ||
            entry.startsWith('acceptance: the harness host'),
        ),
        [
          'launch:remote',
          `docker exec --user root c0ffee sh -c ${updateServicePinCommand(false)}`,
          'acceptance: the harness host resolves update.code.visualstudio.com through DNS',
          'launch:publisher-probe',
          'launch:publisher-two',
          `docker exec --user root c0ffee sh -c ${updateServicePinCommand(true)}`,
          'acceptance: the harness host resolves update.code.visualstudio.com to the download host',
          'launch:remote',
        ],
      );
    });

    it('coverage-13: a launch with host setup waits the helper grace after the previous launch, and a launch without does not', async () => {
      const {command} = recordingCommand();
      const {waits, sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [REMOTE, PORTS],
        command,
        '',
        sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
      );
      deepStrictEqual(waits, [FRESH_RESOLVE_WAIT_MILLISECONDS]);
    });

    /** Runs the ports launch on a host whose docker commands fail with `failure`, and gives the error of its setup. */
    async function setupFailing(
      failure: Pick<CommandResult, 'stdout' | 'stderr'>,
    ): Promise<unknown> {
      function command(program: string): CommandResult {
        return program === 'docker'
          ? {status: 1, ...failure}
          : {status: 0, stdout: '', stderr: ''};
      }
      const {sleep} = recordingSleeper();
      return runLaunches(
        workspace.root,
        '/run/ssh_config',
        [PORTS],
        command,
        'c0ffee',
        sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
      ).then(
        () => undefined,
        (caught: unknown) => (caught as Error).message,
      );
    }

    it('coverage-13: a failing host setup fails the attempt with its command and its output', async () => {
      deepStrictEqual(
        await setupFailing({stdout: '', stderr: 'setup broke'}),
        "host setup failed: pkill -f 'n[c] -lk -p'; true\nsetup broke",
      );
    });

    it('#2683: a host setup that fails names what it printed on its standard output too, before its standard error', async () => {
      deepStrictEqual(
        await setupFailing({
          stdout: 'port 45002 is still in use',
          stderr: 'netstat broke',
        }),
        "host setup failed: pkill -f 'n[c] -lk -p'; true\nport 45002 is still in use\nnetstat broke",
      );
    });

    it('coverage-13: a launch with a label writes the same bytes to its own settings file', async () => {
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [PORTS],
        command,
        '',
        sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
      );
      strictEqual(
        readFileSync(
          path.join(workspace.root, 'user-data', 'User', 'settings.json'),
          'utf8',
        ),
        readFileSync(
          path.join(workspace.root, 'ports-probe-settings.json'),
          'utf8',
        ),
      );
    });

    it("coverage-17: a launch's settings get the download host's bases, and the product's placeholders stay", async () => {
      const {command} = recordingCommand();
      const {sleep} = recordingSleeper();
      await runLaunches(
        workspace.root,
        '/run/ssh_config',
        [
          {
            ...PORTS,
            label: 'install-probe',
            settings: {
              'remote.SSH.serverDownloadUrlTemplate':
                '${HARNESS_DOWNLOADS_LOCAL}/ok/${os}-${arch}/${commit}',
            },
          },
        ],
        command,
        '',
        sleep,
        () => Promise.resolve({exitCode: 0, output: ''}),
        () => Promise.resolve(),
        {HARNESS_DOWNLOADS_LOCAL: 'http://127.0.0.1:9'},
      );
      strictEqual(
        (
          JSON.parse(
            readFileSync(
              path.join(workspace.root, 'install-probe-settings.json'),
              'utf8',
            ),
          ) as Record<string, string>
        )['remote.SSH.serverDownloadUrlTemplate'],
        'http://127.0.0.1:9/ok/${os}-${arch}/${commit}',
      );
    });

    it('coverage-13: the fresh-resolve wait is the extension helper grace', () => {
      const bounds = readFileSync(
        path.join(
          REPOSITORY_ROOT,
          'packages',
          'remote-ssh',
          'src',
          'pipeline',
          'bounds.ts',
        ),
        'utf8',
      );
      strictEqual(
        FRESH_RESOLVE_WAIT_MILLISECONDS,
        Number(/HELPER_GRACE_MILLISECONDS = (\d+)/.exec(bounds)?.[1]),
      );
    });
  });

  describe('withRetries (card tooling-179)', () => {
    it('returns the step result without sleeping or reporting when the step resolves', async () => {
      const recorder = new RetryRecorder();
      const {step} = scriptedStep(['ok']);
      const result = await withRetries(step, recorder.sleep, recorder.report);
      deepStrictEqual(
        [result, recorder.sleeps, recorder.lines],
        ['ok', [], []],
      );
    });

    it('tooling-179, #3197: after three failures the fourth try returns, each retry after its pause of 5, 15 and 180 s, each failure reported', async () => {
      const recorder = new RetryRecorder();
      const {step, called} = scriptedStep([
        new Error('504'),
        new Error('504'),
        new Error('busy'),
        'ok',
      ]);
      const result = await withRetries(step, recorder.sleep, recorder.report);
      deepStrictEqual(
        [result, called(), recorder.sleeps, recorder.lines],
        [
          'ok',
          4,
          [5000, 15_000, 180_000],
          [
            'acceptance: 504; try 2 in 5 s',
            'acceptance: 504; try 3 in 15 s',
            'acceptance: busy; try 4 in 180 s',
          ],
        ],
      );
    });

    it("tooling-179: when every try fails it rejects with every try's error, and tries no more", async () => {
      const recorder = new RetryRecorder();
      const {step, called} = scriptedStep([
        new Error('504'),
        new Error('504'),
        new Error('504'),
        new Error('down'),
        'never',
      ]);
      let message = '';
      try {
        await withRetries(step, recorder.sleep, recorder.report);
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      deepStrictEqual(
        [message, called()],
        ['try 1: 504; try 2: 504; try 3: 504; try 4: down', 4],
      );
    });

    it('takes its pauses from the caller: none is one try', async () => {
      const recorder = new RetryRecorder();
      const {step, called} = scriptedStep([new Error('busy'), 'ok']);
      let message = '';
      try {
        await withRetries(step, recorder.sleep, recorder.report, []);
      } catch (error) {
        message = error instanceof Error ? error.message : '';
      }
      deepStrictEqual(
        [message, called(), recorder.sleeps],
        ['try 1: busy', 1, []],
      );
    });
  });

  describe('failureText', () => {
    it('returns the message of an error that has one', () => {
      strictEqual(failureText(new Error('boom')), 'boom');
    });

    it('returns the cause message when the message is empty and the cause is an error', () => {
      strictEqual(
        failureText(new Error('', {cause: new Error('ECONNRESET')})),
        'ECONNRESET',
      );
    });

    it('returns the cause text when the message is empty and the cause is not an error', () => {
      strictEqual(
        failureText(new Error('', {cause: 'socket hang up'})),
        'socket hang up',
      );
    });

    it('returns the first two stack lines, trimmed and joined, for an empty message without a cause', () => {
      const error = new Error('');
      error.stack =
        'Error\n    at a (x.js:1:1)\n    at b (y.js:2:2)\n    at c (z.js:3:3)';
      strictEqual(failureText(error), 'Error at a (x.js:1:1)');
    });

    it('returns the error name when the message is empty and there is no cause or stack', () => {
      const error = new Error('');
      delete error.stack;
      strictEqual(failureText(error), 'Error');
    });

    it('returns the string of a non-error', () => {
      strictEqual(failureText(42), '42');
    });
  });

  describe('acceptanceConfiguration', () => {
    it('runs the floor editor with a fresh profile and the proposed API of the extensions under test', () => {
      const configuration = acceptanceConfiguration('/repo', {
        HARNESS_RUN_FOLDER: '/run',
        HARNESS_VSIX_FILES: '',
      });
      deepStrictEqual(
        [configuration.version, configuration.launchArgs],
        [
          '1.139.1',
          [
            `--user-data-dir=${path.join('/run', 'user-data')}`,
            `--shared-data-dir=${path.join('/run', 'shared-data')}`,
            `--extensions-dir=${path.join('/run', 'extensions')}`,
            '--enable-proposed-api=remote-oss.remote-ssh',
            '--enable-proposed-api=remote-oss.acceptance-window-agent',
            '--disable-workspace-trust',
            '--disable-crash-reporter',
          ],
        ],
      );
    });

    it('passes the harness variables to the extension host', () => {
      strictEqual(
        acceptanceConfiguration('/repo', {HARNESS_CONTAINER: CONTAINER}).env
          .HARNESS_CONTAINER,
        CONTAINER,
      );
    });

    it("tooling-79: the floor editor keeps its state, logs included, in the folder runner/state of the run's", () => {
      const {XDG_STATE_HOME, HARNESS_EDITOR_LOGS} = acceptanceConfiguration(
        '/repo',
        {HARNESS_RUN_FOLDER: '/run'},
      ).env;
      deepStrictEqual(
        [XDG_STATE_HOME, HARNESS_EDITOR_LOGS],
        [
          path.join('/run', 'runner', 'state'),
          editorLogsOf(path.join('/run', 'runner', 'state')),
        ],
      );
    });

    it("tooling-66: tells the extension host the run's user-data folder, the one its editor starts on", () => {
      strictEqual(
        acceptanceConfiguration('/repo', {HARNESS_RUN_FOLDER: '/run'}).env
          .HARNESS_USER_DATA,
        path.join('/run', 'user-data'),
      );
    });
  });

  describe('the VSCodium run', () => {
    const EXECUTABLE = '/vscodium/codium-insiders';
    const LAUNCH: RunnerLaunch = {
      label: 'extra',
      runner: 'runner',
      suite: 'suite-extra',
    };
    const CONFIGURATION_ENVIRONMENT = {HARNESS_RUN_FOLDER: '/run'};

    /** The configurations of the run, from the workspace's failure cases. */
    function configurations() {
      return vscodiumConfigurations(
        workspace.root,
        CONFIGURATION_ENVIRONMENT,
        EXECUTABLE,
      );
    }

    it('#5233: both configurations make mocha refuse a test left exclusive with .only', () => {
      deepStrictEqual(
        [
          acceptanceConfiguration('/repo', {}).mocha.forbidOnly,
          vscodiumConfiguration(
            workspace.root,
            CONFIGURATION_ENVIRONMENT,
            EXECUTABLE,
            LAUNCH,
          ).mocha.forbidOnly,
        ],
        [true, true],
      );
    });

    it('#253 Q14: with no editor the VSCodium executable is not asked for, and the VS Code CLI installs the VSIX files', async () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          harness.calls.includes('vscodium executable'),
          harness.calls.some(call => call.startsWith('code ')),
        ],
        [false, true],
      );
    });

    it('coverage-31: an attempt after one that deleted the vanishing client finds it rewritten', async () => {
      workspace.write(
        'tests/acceptance/suite-client/cases.json',
        JSON.stringify({
          cases: [
            {
              label: 'client-vanishing',
              cite: 'F-2101 AC-19',
              setting: '<run>/clients/vanishing/ssh',
              checked: ['vanishing/ssh'],
              used: null,
            },
          ],
        }),
      );
      harness.labelResults.set('client-vanishing', {
        exitCode: 1,
        output: 'CodeWindow: detected unresponsive',
      });
      const status = await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          status,
          harness.clientLaunches
            .filter(each => each.label === 'client-vanishing')
            .map(each => each.vanishing),
        ],
        [1, [true, true]],
      );
    });

    it('tooling-27: the VSCodium run starts the download host before the harness host, which gets its names', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const started = harness.calls.indexOf('downloads started');
      const containerRun = harness.calls.findIndex(call =>
        call.startsWith('docker run'),
      );
      deepStrictEqual(
        [
          started >= 0 && started < containerRun,
          harness.calls[containerRun]?.includes(
            '--add-host downloads:host-gateway --add-host update.code.visualstudio.com:host-gateway',
          ),
        ],
        [true, true],
      );
    });

    it('tooling-108: the download host is asked for the earlier release only when a chosen launch asks, and only cli-path asks', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          harness.earlierAsked,
          launchesOf(workspace.root)
            .filter(launch => launch.earlierServerArchive === true)
            .map(launch => launch.label),
        ],
        [[false], ['cli-path']],
      );
    });

    it('tooling-111: only a run that chooses cli-path asks for the CLI archives and makes the CLI-source editor, whose template is on the download host', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const plainRun = harness.calls.filter(call =>
        call.startsWith('cli editor'),
      );
      harness.calls.length = 0;
      await runAcceptance(workspace.root, harness, 'vscodium', ['cli-path']);
      deepStrictEqual(
        [
          harness.cliAsked,
          plainRun,
          harness.calls.filter(call => call.startsWith('cli editor')),
        ],
        [
          [false, true],
          [],
          [
            'cli editor of codium-insiders: http://downloads:8080/cli/${os}-${arch}/${commit}/cli-${os}-${arch}.tar.gz',
          ],
        ],
      );
    });

    it('#3902 AC-23: only a run that chooses cli-licence makes the licence editor, with its template and its terms on the client’s loopback base, asks for no CLI archive and gives the launch the copy', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const plainRun = harness.calls.filter(call => call.includes('editor of'));
      harness.calls.length = 0;
      await runAcceptance(workspace.root, harness, 'vscodium', ['cli-licence']);
      deepStrictEqual(
        [
          plainRun,
          harness.cliAsked,
          harness.standInAsked,
          harness.calls.filter(call => call.includes('editor of')),
          harness.variables?.HARNESS_LICENCE_EDITOR_EXECUTABLE,
          harness.variables?.HARNESS_CLI_EDITOR_EXECUTABLE,
        ],
        [
          [],
          [false, false],
          [false, false],
          [
            'licence editor of codium-insiders: http://127.0.0.1:8080/cli/${os}-${arch}/${commit}/cli-${os}-${arch}.tar.gz (terms http://127.0.0.1:8080/licence/terms)',
          ],
          path.join(
            harness.variables?.HARNESS_RUN_FOLDER ?? '',
            'licence-editor',
            'codium-insiders',
          ),
          undefined,
        ],
      );
    });

    /** Makes the workspace's install cases one, `standin`, whose launch starts the CLI-source copy against a stand-in CLI. */
    function writeStandInCase(): void {
      workspace.write(
        'tests/acceptance/suite-install/cases.json',
        JSON.stringify({
          cases: [
            {
              label: 'standin',
              cite: 'F-2405 AC-8 (standin)',
              cliStandIn: true,
              settings: {},
              outcome: 'any',
            },
          ],
        }),
      );
    }

    it('#2735: a run that chooses an install case with a stand-in CLI asks for the stand-in archives, not the pinned ones, and makes the CLI-source editor with the client’s loopback base, which the client can resolve', async () => {
      writeStandInCase();
      await runAcceptance(workspace.root, harness, 'vscodium', [
        'install-standin',
      ]);
      deepStrictEqual(
        [
          harness.cliAsked,
          harness.standInAsked,
          harness.calls.filter(call => call.startsWith('cli editor')),
        ],
        [
          [false],
          [true],
          [
            'cli editor of codium-insiders: http://127.0.0.1:8080/cli/${os}-${arch}/${commit}/cli-${os}-${arch}.tar.gz',
          ],
        ],
      );
    });

    it('#2735: a run that names cli-path and an install case with a stand-in CLI fails before anything starts, naming both', async () => {
      writeStandInCase();
      const {result, lines} = await withErrorLines(() =>
        runAcceptance(workspace.root, harness, 'vscodium', [
          'cli-path',
          'install-standin',
        ]),
      );
      deepStrictEqual(
        [result, lines, harness.calls],
        [
          2,
          [
            'acceptance: the run names a launch with real CLI archives (cli-path) and one with a stand-in CLI (install-standin): the CLI-source copy has one template, so name them in separate runs',
          ],
          [],
        ],
      );
    });

    it('#2735: a run that chooses no stand-in case asks for no stand-in archive, and the launch of a stand-in case starts the CLI-source copy where the run made one', () => {
      writeStandInCase();
      function started(environment: Record<string, string>): string[] {
        return vscodiumConfigurations(
          workspace.root,
          {...CONFIGURATION_ENVIRONMENT, ...environment},
          EXECUTABLE,
        )
          .filter(configuration => configuration.label === 'install-standin')
          .map(configuration => configuration.useInstallation.fromPath);
      }
      deepStrictEqual(
        [
          started({HARNESS_CLI_EDITOR_EXECUTABLE: '/run/cli-editor/codium'}),
          started({}),
        ],
        [['/run/cli-editor/codium'], [EXECUTABLE]],
      );
    });

    it("containers-09, tooling-76: the VSCodium run sweeps other runs' stale containers, then builds the run's dev container image, and passes its tag", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const sweep = harness.calls.indexOf(
        'docker ps --all --quiet --filter label=remote-oss.acceptance.run',
      );
      const build = harness.calls.findIndex(
        call =>
          call.startsWith('docker build') &&
          call.endsWith(
            path.join(
              workspace.root,
              'tests',
              'acceptance',
              'devcontainer-image',
            ),
          ),
      );
      deepStrictEqual(
        [
          sweep >= 0 && sweep < build,
          harness.variables?.HARNESS_DEVCONTAINER_IMAGE,
        ],
        [
          true,
          `remote-oss-acceptance-devcontainer:${acceptanceRunId(process.env, process.pid)}`,
        ],
      );
    });

    it('containers-09: the VS Code run builds no dev container image and puts no stand-in in', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          harness.calls.some(
            call =>
              call.startsWith('docker build') && call.includes('devcontainer'),
          ),
          harness.variables?.HARNESS_DEVCONTAINER_IMAGE,
        ],
        [false, undefined],
      );
    });

    it("containers-09: the stand-in of containers-standdown goes into that launch's own extensions folder, a manifest with the other extension's id, listed after the editor's own entry", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const location = path.join(
        harness.runFolder,
        'extensions-containers-standdown',
        'ms-vscode-remote.remote-containers-0.0.0',
      );
      deepStrictEqual(harness.standInFound.get('containers-standdown'), [
        {
          publisher: 'ms-vscode-remote',
          name: 'remote-containers',
          version: '0.0.0',
          engines: {vscode: '^1.139.0'},
          displayName: 'Acceptance stand-in (not the reference)',
        },
        {
          identifier: {id: 'ms-vscode-remote.remote-containers'},
          version: '0.0.0',
          location: {$mid: 1, path: location, scheme: 'file'},
          relativeLocation: 'ms-vscode-remote.remote-containers-0.0.0',
          metadata: {source: 'vsix'},
        },
      ]);
    });

    it("containers-09: a stand-in's engines are those of the launch's own extension, and none for a launch without one or a manifest without them", () => {
      workspace.write(
        'packages/remote-explorer/package.json',
        JSON.stringify({}),
      );
      deepStrictEqual(
        [
          standInEngines(workspace.root, {
            label: 'a',
            kind: 'plain',
            suite: 'a',
            withExtensions: ['remote-oss.remote-containers'],
          }),
          standInEngines(workspace.root, {
            label: 'b',
            kind: 'plain',
            suite: 'b',
            withExtensions: ['remote-oss.remote-explorer'],
          }),
          standInEngines(workspace.root, {
            label: 'c',
            kind: 'plain',
            suite: 'c',
          }),
          standInEngines(workspace.root, {
            label: 'd',
            kind: 'plain',
            suite: 'd',
            withExtensions: ['remote-oss.unknown'],
          }),
          standInEngines(workspace.root, {
            label: 'e',
            runner: 'runner',
            suite: 'e',
          }),
        ],
        ['^1.139.0', '', '', '', ''],
      );
    });

    it("tooling-27: the download host's variables reach the launches", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(
        harness.variables?.HARNESS_DOWNLOADS_HTTP,
        'http://downloads:8080',
      );
    });

    it('tooling-27: the download host is stopped when the run ends, also after a failure', async () => {
      harness.bundleSuiteError = new Error('bundle failed');
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(harness.calls.includes('downloads stopped'), true);
    });

    /** Whether `socket` is where the client's run agent listens: the agent service's pipe on Windows, `agent.sock` elsewhere. */
    function isAgentSocket(socket: string | undefined): boolean {
      return process.platform === 'win32'
        ? socket === WINDOWS_AGENT_PIPE
        : path.basename(socket ?? '') === 'agent.sock';
    }

    it("tooling-29: the VSCodium run gives the host the further keys and the authority, and starts the run's agent", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      const containerRun =
        harness.calls.find(call => call.startsWith('docker run')) ?? '';
      deepStrictEqual(
        [
          containerRun.includes('AUTHORIZED_KEYS_FURTHER='),
          containerRun.includes('CA_PUBLIC_KEY='),
          harness.calls.some(
            call =>
              call.startsWith('agent started ') &&
              isAgentSocket(call.slice('agent started '.length)),
          ),
        ],
        [true, true, true],
      );
    });

    it("tooling-29: the agent's socket and the passphrase file reach the launches", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          isAgentSocket(harness.variables?.SSH_AUTH_SOCK),
          harness.variables?.HARNESS_AGENT_SOCKET ===
            harness.variables?.SSH_AUTH_SOCK,
          path.basename(harness.variables?.HARNESS_PASSPHRASE_FILE ?? '') ===
            'passphrase',
        ],
        [true, true, true],
      );
    });

    it("tooling-29: the run's agent is stopped when the run ends, also after a failure", async () => {
      harness.bundleSuiteError = new Error('bundle failed');
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(harness.calls.includes('agent stopped'), true);
    });

    it('tooling-29: the VS Code run makes no further keys and starts no agent', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          harness.calls.some(call => call.startsWith('agent started')),
          harness.variables?.SSH_AUTH_SOCK,
        ],
        [false, undefined],
      );
    });

    it('tooling-27: the VS Code run starts no download host and gives the harness host no names', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        [
          harness.calls.includes('downloads started'),
          harness.calls.some(call => call.includes('--add-host')),
        ],
        [false, false],
      );
    });

    it('D-85: the window agent is packaged for the VSCodium run', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(harness.calls.includes('window agent vsix'), true);
    });

    it('D-85: the window agent is not packaged for the VS Code run', async () => {
      await runAcceptance(workspace.root, harness);
      strictEqual(harness.calls.includes('window agent vsix'), false);
    });

    it('D-85: the window agent is installed with the extensions under test', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      strictEqual(
        harness.calls.some(
          call =>
            call.includes('--install-extension') &&
            call.includes('window-agent.vsix'),
        ),
        true,
      );
    });

    it('D-85: the plain launch is not a test-cli configuration', () => {
      deepStrictEqual(
        configurations().filter(
          configuration => configuration.label === 'windows',
        ),
        [],
      );
    });

    it("tooling-79: the installs run with the editor's state in a folder of the run's, and the variable is back as it was after", async () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      const before = process.env.XDG_STATE_HOME;
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          [...new Set(harness.installState)],
          process.env.XDG_STATE_HOME === before,
        ],
        [[path.join(harness.runFolder, 'install', 'state')], true],
      );
    });

    it('#3444: no install of the harness reaches the network for an extension: every one runs with the gallery unreachable, and the variable is back to the value it had before', async () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      const saved = process.env.VSCODE_GALLERY_SERVICE_URL;
      process.env.VSCODE_GALLERY_SERVICE_URL = 'http://gallery.example';
      try {
        await runAcceptance(workspace.root, harness, 'vscodium');
        deepStrictEqual(
          [
            harness.installGallery.length ===
              harness.calls.filter(call => call.includes('--install-extension'))
                .length,
            [...new Set(harness.installGallery)],
            process.env.VSCODE_GALLERY_SERVICE_URL,
          ],
          [
            true,
            [UNREACHABLE_GALLERY.VSCODE_GALLERY_SERVICE_URL],
            'http://gallery.example',
          ],
        );
      } finally {
        if (saved === undefined) {
          Reflect.deleteProperty(process.env, 'VSCODE_GALLERY_SERVICE_URL');
        } else {
          process.env.VSCODE_GALLERY_SERVICE_URL = saved;
        }
      }
    });

    it("#3961: every VSCodium window launch's settings turn the editor's own update check off, so that no newer editor replaces the run's pinned one", () => {
      deepStrictEqual(
        launchesOf(REPOSITORY_ROOT)
          .filter(
            launch =>
              launch.kind === 'plain' &&
              launch.client !== 'vscode' &&
              settingsOfLaunch(launch)['update.mode'] !== 'none',
          )
          .map(launch => launch.label),
        [],
      );
    });

    it("#3444: every VSCodium window launch's settings turn the extension update check off, unless the launch's own settings say otherwise, and a genuine launch's own settings are not changed", () => {
      const windows = launchesOf(REPOSITORY_ROOT).filter(
        launch => launch.kind === 'plain' && launch.client !== 'vscode',
      );
      deepStrictEqual(
        [
          windows.length > 0,
          windows.filter(launch => {
            const settings = settingsOfLaunch(launch, 'linux');
            return settings['extensions.autoCheckUpdates'] !== false;
          }),
          settingsOfLaunch(
            {
              kind: 'plain',
              label: 'own',
              suite: 'own',
              settings: {'extensions.autoCheckUpdates': true},
            },
            'linux',
          )['extensions.autoCheckUpdates'],
          settingsOfLaunch(
            {
              kind: 'plain',
              label: 'genuine-own',
              suite: 'own',
              client: 'vscode',
            },
            'linux',
          ),
        ],
        [
          true,
          [],
          true,
          {
            'extensions.autoCheckUpdates': false,
            'extensions.autoUpdate': 'off',
            'terminal.integrated.gpuAcceleration': 'off',
          },
        ],
      );
    });

    it('#253 Q14: the VSIX files are installed with the command-line wrapper in the bin folder beside the executable', async () => {
      workspace.write('dist/remote-ssh-0.0.0.vsix', '');
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          ...new Set(
            harness.calls
              .filter(call => call.includes('--install-extension'))
              .map(call => call.split(' ')[0]),
          ),
        ],
        [
          path.join(
            'bin',
            process.platform === 'win32'
              ? 'codium-insiders.cmd'
              : 'codium-insiders',
          ),
        ],
      );
    });

    it('#253 Q14, rulings 1 and 2: test-cli ran the local label, the remote one, the reconnection, each failing connect and the ports case, the ports case last', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(harness.launched, LAUNCH_ORDER);
    });

    it('coverage-13: a ports case answers from its own script, written before the first launch', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        JSON.parse(
          harness.firstLaunchFiles.get('ports-probe-script.json') ?? '',
        ),
        {
          entries: [
            {surface: 'failureDialog', match: '"', answer: 'dismiss'},
            {
              surface: 'mitigationPick',
              match: 'Pick an action',
              answer: 'dismiss',
            },
          ],
        },
      );
    });

    it("ruling 1: a failing connect's script is written before the first launch", async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        JSON.parse(
          harness.firstLaunchFiles.get('failure-refused-script.json') ?? '',
        ),
        {
          entries: FAILURE.script,
        },
      );
    });

    it('coverage-10: a labeled failing connect gets its script under its label', async () => {
      workspace.write(
        'tests/acceptance/suite-failure/cases.json',
        JSON.stringify({cases: [{...FAILURE, label: 'refused-shown'}]}),
      );
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        JSON.parse(
          harness.firstLaunchFiles.get('failure-refused-shown-script.json') ??
            '',
        ),
        {
          entries: FAILURE.script,
        },
      );
    });

    it('ruling 1: a failing connect opens a window on its alias', () => {
      deepStrictEqual(configurations()[7]?.launchArgs.slice(0, 2), [
        '--folder-uri',
        'vscode-remote://ssh-remote+refused/home/harness',
      ]);
    });

    it('ruling 1: a failing connect answers from its own script and record', () => {
      deepStrictEqual(
        [
          configurations()[7]?.env.REMOTE_OSS_ACCEPTANCE_SCRIPT,
          configurations()[7]?.env.REMOTE_OSS_ACCEPTANCE_RECORD,
        ],
        [
          path.join('/run', 'failure-refused-script.json'),
          path.join('/run', 'failure-refused-record.jsonl'),
        ],
      );
    });

    it("ruling 1: the other launches keep the run's script", () => {
      deepStrictEqual(
        configurations()
          .slice(0, 3)
          .map(configuration => configuration.env.REMOTE_OSS_ACCEPTANCE_SCRIPT),
        [undefined, undefined, undefined],
      );
    });

    it('ruling 1: the failing connects come from the cases file', () => {
      deepStrictEqual(failureCases(workspace.root), [FAILURE]);
    });

    it('triton on #439: an alias with a character outside its form is refused', () => {
      workspace.write(
        'tests/acceptance/suite-failure/cases.json',
        JSON.stringify({cases: [{...FAILURE, alias: '../x'}]}),
      );
      throws(() => failureCases(workspace.root), /alias must match/);
    });

    it('triton on #439: an alias that starts with a digit is refused', () => {
      workspace.write(
        'tests/acceptance/suite-failure/cases.json',
        JSON.stringify({cases: [{...FAILURE, alias: '9x'}]}),
      );
      throws(() => failureCases(workspace.root), /alias must match/);
    });

    it('coverage-11: the fake clients are written before the first client-search launch', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.clientLaunches.map(launch => launch.fakes),
        [true],
      );
    });

    it('coverage-11: the tilde copy is written before the first client-search launch', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.clientLaunches.map(launch => launch.tildeCopy),
        [true],
      );
    });

    it('coverage-11: a client-search launch finds the log of calls empty, whatever an earlier launch left', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.clientLaunches.map(launch => launch.calls),
        [''],
      );
    });

    it('coverage-11, tooling-34: the run waits for the helper of the launch before to end: the grace before the agent-off and slow launches, the secrets and agent-notmp launches and each host-case launch, 7 s before a client-search launch', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.sleeps,
        [5000, 5000, 7000, 5000, 5000, 5000, 5000, 5000],
      );
    });

    it("coverage-11: a client-search launch finds its settings with the run's folder in place of the token", async () => {
      const cases = [{...CLIENT_CASE, setting: '<run>/clients/configured/ssh'}];
      workspace.write(
        'tests/acceptance/suite-client/cases.json',
        JSON.stringify({cases}),
      );
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.clientLaunches.map(launch =>
          (JSON.parse(launch.settings) as Record<string, string>)[
            'remote.SSH.path'
          ]?.endsWith('/clients/configured/ssh'),
        ),
        [true],
      );
    });

    it('coverage-11: the VS Code run writes no fake clients', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(harness.clientLaunches, []);
    });

    it('#253 Q14: the harness variables name the editor and its executable', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        [
          harness.variables?.HARNESS_EDITOR,
          harness.variables?.HARNESS_VSCODIUM_EXECUTABLE,
        ],
        ['vscodium', 'codium-insiders'],
      );
    });

    it('#253 Q14: with the local run failing the exit code is non-zero', async () => {
      harness.labelResults.set('local', {exitCode: 3, output: ''});
      strictEqual(await runAcceptance(workspace.root, harness, 'vscodium'), 3);
    });

    it('#253 Q14: with the local run failing the remote ones still ran', async () => {
      harness.labelResults.set('local', {exitCode: 3, output: ''});
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(harness.launched, LAUNCH_ORDER);
    });

    it('#253 Q14: with the remote run failing the exit code is non-zero', async () => {
      harness.labelResults.set('remote', {exitCode: 4, output: ''});
      strictEqual(await runAcceptance(workspace.root, harness, 'vscodium'), 4);
    });

    it('#253 Q14: the remote configuration opens the folder on ssh-remote+harness', () => {
      deepStrictEqual(configurations()[1]?.launchArgs.slice(0, 2), [
        '--folder-uri',
        'vscode-remote://ssh-remote+harness/home/harness',
      ]);
    });

    it('#253 Q14: the local configuration opens no folder', () => {
      strictEqual(
        configurations()[0]?.launchArgs.includes('--folder-uri'),
        false,
      );
    });

    it('#253 Q14: every configuration uses the executable', () => {
      deepStrictEqual(
        configurations().map(
          configuration => configuration.useInstallation.fromPath,
        ),
        Array.from({length: 18}, () => EXECUTABLE),
      );
    });

    it('#253 Q14: every configuration enables the proposed API of remote-ssh', () => {
      deepStrictEqual(
        configurations().map(configuration =>
          configuration.launchArgs.includes(
            '--enable-proposed-api=remote-oss.remote-ssh',
          ),
        ),
        Array.from({length: 18}, () => true),
      );
    });

    it('#253 Q14: the configurations are labelled and read their own bundles', () => {
      deepStrictEqual(
        configurations().map(configuration => [
          configuration.label,
          configuration.files,
        ]),
        [
          ['local', 'dist-local/**/*.test.cjs'],
          ['remote', 'dist-remote/**/*.test.cjs'],
          ['reconnect', 'dist-reconnect/**/*.test.cjs'],
          ['agent', 'dist-forwarding/**/*.test.cjs'],
          ['agent-off', 'dist-forwarding/**/*.test.cjs'],
          ['x11', 'dist-forwarding/**/*.test.cjs'],
          ['x11-noxauth', 'dist-forwarding/**/*.test.cjs'],
          ['failure-refused', 'dist-failure/**/*.test.cjs'],
          ['terminal', 'dist-terminal/**/*.test.cjs'],
          ['socket-prime', 'dist-socket-prime/**/*.test.cjs'],
          ['socket', 'dist-socket/**/*.test.cjs'],
          ['slow', 'dist-slow/**/*.test.cjs'],
          ['remote-ubuntu', 'dist-remote/**/*.test.cjs'],
          ['client-unset', 'dist-client/**/*.test.cjs'],
          ['ssh-config', 'dist-ssh-config/**/*.test.cjs'],
          ['ports-probe', 'dist-ports/**/*.test.cjs'],
          ['install-probe', 'dist-install/**/*.test.cjs'],
          ['platform-probe', 'dist-platform/**/*.test.cjs'],
        ],
      );
    });

    it('D-85: the terminal launch opens the folder on ssh-remote+harness', () => {
      deepStrictEqual(configurations()[8]?.launchArgs.slice(0, 2), [
        '--folder-uri',
        'vscode-remote://ssh-remote+harness/home/harness',
      ]);
    });

    it('D-85: a launch with an environment adds it to the extension host', () => {
      strictEqual(
        vscodiumConfiguration(
          workspace.root,
          CONFIGURATION_ENVIRONMENT,
          EXECUTABLE,
          {...LAUNCH, environment: {EXTRA: '1'}},
        ).env.EXTRA,
        '1',
      );
    });

    it('#4217: a launch that drops a variable gives its editor none of it, and a launch that drops none keeps the run’s', () => {
      const environment = {
        ...CONFIGURATION_ENVIRONMENT,
        DOCKER_HOST: 'tcp://127.0.0.1:2375',
      };
      const dropped = vscodiumConfiguration(
        workspace.root,
        environment,
        EXECUTABLE,
        {...LAUNCH, withoutVariables: ['DOCKER_HOST']},
      ).env;
      const kept = vscodiumConfiguration(
        workspace.root,
        environment,
        EXECUTABLE,
        LAUNCH,
      ).env;
      deepStrictEqual(
        ['DOCKER_HOST' in dropped, dropped.DOCKER_HOST, kept.DOCKER_HOST],
        [true, undefined, 'tcp://127.0.0.1:2375'],
      );
    });

    it('#4217: a launch that drops a variable drops the spelling of its name the run carries, as Windows writes names', () => {
      const dropped = vscodiumConfiguration(
        workspace.root,
        {...CONFIGURATION_ENVIRONMENT, Docker_Host: 'tcp://127.0.0.1:2375'},
        EXECUTABLE,
        {...LAUNCH, withoutVariables: ['DOCKER_HOST']},
      ).env;
      deepStrictEqual(
        [dropped.Docker_Host, dropped.DOCKER_HOST],
        [undefined, undefined],
      );
    });

    it("D-85: a launch's environment wins over the harness variable of the same name", () => {
      strictEqual(
        vscodiumConfiguration(
          workspace.root,
          {...CONFIGURATION_ENVIRONMENT, REMOTE_OSS_ACCEPTANCE_RECORD: 'run'},
          EXECUTABLE,
          {
            ...LAUNCH,
            ownScript: true,
            environment: {REMOTE_OSS_ACCEPTANCE_RECORD: 'launch'},
          },
        ).env.REMOTE_OSS_ACCEPTANCE_RECORD,
        'launch',
      );
    });

    it("tooling-79: a runner launch's editor keeps its state in a folder of its own in the run's, which is the folder the rows read for its logs; its own XDG_STATE_HOME wins", () => {
      function state(
        environment: Record<string, string>,
      ): Array<string | undefined> {
        const {XDG_STATE_HOME, HARNESS_EDITOR_LOGS} = vscodiumConfiguration(
          workspace.root,
          CONFIGURATION_ENVIRONMENT,
          EXECUTABLE,
          {...LAUNCH, environment},
        ).env;
        return [XDG_STATE_HOME, HARNESS_EDITOR_LOGS];
      }
      deepStrictEqual(
        [state({}), state({XDG_STATE_HOME: '<run>/xdg/state'})],
        [
          [
            path.join('/run', LAUNCH.label, 'state'),
            editorLogsOf(path.join('/run', LAUNCH.label, 'state')),
          ],
          ['/run/xdg/state', editorLogsOf('/run/xdg/state')],
        ],
      );
    });

    it('D-85: a launch with further extensions loads them after the runner', () => {
      deepStrictEqual(
        vscodiumConfiguration(
          workspace.root,
          CONFIGURATION_ENVIRONMENT,
          EXECUTABLE,
          {...LAUNCH, extraExtensions: ['slow-remote']},
        ).extensionDevelopmentPath,
        [
          path.join(workspace.root, 'tests', 'acceptance', 'runner'),
          path.join(workspace.root, 'tests', 'acceptance', 'slow-remote'),
        ],
      );
    });

    it('F-3903 §5 rule 4: a runner launch with proposedApi false starts the editor without the proposed API', () => {
      deepStrictEqual(
        vscodiumConfiguration(
          workspace.root,
          CONFIGURATION_ENVIRONMENT,
          EXECUTABLE,
          {...LAUNCH, proposedApi: false},
        ).launchArgs.filter(argument =>
          argument.startsWith('--enable-proposed-api'),
        ),
        [],
      );
    });

    it("D-85, tooling-66, tooling-79: a launch with no environment adds its log file, its windows folder, the run's user-data folder and its state folder to the harness variables", () => {
      deepStrictEqual(
        vscodiumConfiguration(
          workspace.root,
          CONFIGURATION_ENVIRONMENT,
          EXECUTABLE,
          LAUNCH,
        ).env,
        {
          ...CONFIGURATION_ENVIRONMENT,
          REMOTE_OSS_ACCEPTANCE_LOG: path.join('/run', 'extra-log.txt'),
          REMOTE_OSS_ACCEPTANCE_WINDOWS: path.join(
            '/run',
            'extra',
            'agent',
            'pids',
          ),
          HARNESS_USER_DATA: path.join('/run', 'user-data'),
          XDG_STATE_HOME: path.join('/run', 'extra', 'state'),
          HARNESS_EDITOR_LOGS: editorLogsOf(
            path.join('/run', 'extra', 'state'),
          ),
          PATH: [
            path.join('/run', 'path-extra'),
            path.join('/run', 'browser-bin'),
          ].join(path.delimiter),
        },
      );
    });

    it("tooling-70, tooling-75, tooling-35: a launch on a host of another base checks that host: its container and its ssh_config stand for the run's, and its rows know its base", () => {
      const environment = {
        ...CONFIGURATION_ENVIRONMENT,
        HARNESS_CONTAINER: 'alpine-host',
        HARNESS_SSH_CONFIG: '/run/ssh_config',
        HARNESS_HOST_CONTAINERS: JSON.stringify({
          'ubuntu-26.04': 'ubuntu-host',
          'debian-12': 'debian-host',
        }),
      };
      deepStrictEqual(
        (['ubuntu-26.04', 'debian-12'] as const).map(hostBase => {
          const {env} = vscodiumConfiguration(
            workspace.root,
            environment,
            EXECUTABLE,
            {...LAUNCH, hostBase},
          );
          return [
            env.HARNESS_CONTAINER,
            env.HARNESS_SSH_CONFIG,
            env.HARNESS_HOST_BASE,
          ];
        }),
        [
          [
            'ubuntu-host',
            path.join('/run', 'ssh_config-ubuntu-26.04'),
            'ubuntu-26.04',
          ],
          [
            'debian-host',
            path.join('/run', 'ssh_config-debian-12'),
            'debian-12',
          ],
        ],
      );
    });

    it('tooling-34: the rows of a launch on a host of another base, plain or not, see that host’s container and ssh_config and its base, and a launch on the harness host sees nothing new', () => {
      const environment = {
        HARNESS_HOST_CONTAINERS: JSON.stringify({
          'ubuntu-26.04': 'ubuntu-host',
        }),
      };
      deepStrictEqual(
        [
          hostBaseVariables(
            {
              label: 'secrets',
              kind: 'plain',
              suite: 'secrets',
              hostBase: 'ubuntu-26.04',
            },
            environment,
            '/run',
          ),
          hostBaseVariables(
            {label: 'windows', kind: 'plain', suite: 'windows'},
            environment,
            '/run',
          ),
        ],
        [
          {
            HARNESS_CONTAINER: 'ubuntu-host',
            HARNESS_SSH_CONFIG: path.join('/run', 'ssh_config-ubuntu-26.04'),
            HARNESS_HOST_BASE: 'ubuntu-26.04',
          },
          {},
        ],
      );
    });

    it('tooling-35: the containers of the hosts of other bases are none when the run started none, else the map it names', () => {
      deepStrictEqual(
        [
          baseContainersOf({}),
          baseContainersOf({
            HARNESS_HOST_CONTAINERS: '{"ubuntu-18.04":"c18"}',
          }),
        ],
        [{}, {'ubuntu-18.04': 'c18'}],
      );
    });

    it("tooling-70: the run's own ssh_config is ssh_config, and another base's sits beside it", () => {
      deepStrictEqual(
        [sshConfigOf('/run'), sshConfigOf('/run', 'ubuntu-26.04')],
        [
          path.join('/run', 'ssh_config'),
          path.join('/run', 'ssh_config-ubuntu-26.04'),
        ],
      );
    });

    it('D-85: the slow launch loads the slow extension from the host, by its remote address', () => {
      deepStrictEqual(
        configurations()[11]?.launchArgs.filter(argument =>
          argument.startsWith('--extensionDevelopmentPath='),
        ),
        [
          '--extensionDevelopmentPath=vscode-remote://ssh-remote+harness/home/harness/slow-remote',
        ],
      );
    });

    it('D-85: the run copies the slow extension into the host before the launches', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.calls.filter(call => call.startsWith('docker cp ')),
        [
          `docker cp ${path.join(workspace.root, 'tests', 'acceptance', 'slow-remote')} ${CONTAINER}:/home/harness/slow-remote`,
        ],
      );
    });

    it('D-85: the copy of the slow extension belongs to the user harness', async () => {
      await runAcceptance(workspace.root, harness, 'vscodium');
      deepStrictEqual(
        harness.calls.filter(call => call.includes(' chown ')),
        [
          `docker exec --user root ${CONTAINER} chown -R harness:harness /home/harness/slow-remote`,
        ],
      );
    });

    it('D-85: the VS Code run copies no extension', async () => {
      await runAcceptance(workspace.root, harness);
      deepStrictEqual(
        harness.calls.filter(call => call.startsWith('docker cp ')),
        [],
      );
    });

    it('D-85: each launch writes the connection log to a file of its own', () => {
      deepStrictEqual(
        configurations().map(
          configuration => configuration.env.REMOTE_OSS_ACCEPTANCE_LOG,
        ),
        CONFIGURATION_LABELS.map(label =>
          path.join('/run', `${label}-log.txt`),
        ),
      );
    });

    it('D-85: each launch points its windows at the agent folder of its own label', () => {
      deepStrictEqual(
        configurations().map(
          configuration => configuration.env.REMOTE_OSS_ACCEPTANCE_WINDOWS,
        ),
        CONFIGURATION_LABELS.map(label =>
          path.join('/run', label, 'agent', 'pids'),
        ),
      );
    });

    it('#253 Q14: every remote launch uses the workspace-kind runner', () => {
      deepStrictEqual(
        configurations()
          .filter(
            configuration =>
              configuration.label !== 'local' &&
              configuration.label !== 'ssh-config',
          )
          .map(
            configuration => [configuration.extensionDevelopmentPath].flat()[0],
          ),
        Array.from({length: 16}, () =>
          path.join(workspace.root, 'tests', 'acceptance', 'runner-remote'),
        ),
      );
    });

    it('#253 ruling 2: the reconnection opens the same folder as the remote launch', () => {
      deepStrictEqual(
        configurations()
          .slice(1, 3)
          .map(configuration => configuration.launchArgs.slice(0, 2)),
        [
          ['--folder-uri', 'vscode-remote://ssh-remote+harness/home/harness'],
          ['--folder-uri', 'vscode-remote://ssh-remote+harness/home/harness'],
        ],
      );
    });

    it('ADR-0007: the pinned release is at or above the engines floor', () => {
      const floor = /(\d+)\.(\d+)/.exec(
        (
          JSON.parse(
            readFileSync(
              path.join(
                REPOSITORY_ROOT,
                'packages',
                'remote-ssh',
                'package.json',
              ),
              'utf8',
            ),
          ) as {engines: {vscode: string}}
        ).engines.vscode,
      );
      const pinned = /^(\d+)\.(\d+)/.exec(
        VSCODIUM_RELEASE.tagName.split('-')[0] ?? '',
      );
      deepStrictEqual(
        Number(pinned?.[1]) * 1000 + Number(pinned?.[2]) >=
          Number(floor?.[1]) * 1000 + Number(floor?.[2]),
        true,
      );
    });

    it('#253 Q14: a download that does not match its checksum throws', async () => {
      await rejects(
        vscodiumExecutableOf(workspace.root, 'linux', 'x64', {
          download: () => Promise.resolve(new Uint8Array([1, 2, 3])),
          writeFile: writeFileSync,
          unpack: () => undefined,
        }),
        {message: 'the VSCodium download does not match its checksum'},
      );
    });

    /** The linux-x64 build fetched by a download whose checksum is pinned: the executable and the folders unpacked into. */
    async function fetchedForLinuxX64(): Promise<{
      executable: string;
      unpacked: string[];
    }> {
      const archive = new Uint8Array([1, 2, 3]);
      const unpacked: string[] = [];
      const executable = await vscodiumExecutableOf(
        workspace.root,
        'linux',
        'x64',
        {
          download: () => Promise.resolve(archive),
          writeFile: writeFileSync,
          unpack: (bytes, folder) => {
            unpacked.push(folder);
          },
        },
        {
          ...VSCODIUM_RELEASE.sha256,
          'linux-x64': createHash('sha256').update(archive).digest('hex'),
        },
      );
      return {executable, unpacked};
    }

    it('#253 Q14: a checked download is unpacked and the executable returned', async () => {
      const {executable, unpacked} = await fetchedForLinuxX64();
      deepStrictEqual(
        [executable, unpacked.length],
        [
          path.join(
            workspace.root,
            '.vscode-test',
            `vscodium-${VSCODIUM_RELEASE.tagName}-linux-x64`,
            'codium-insiders',
          ),
          1,
        ],
      );
    });

    it('#253 Q14: a build that is already there is not downloaded again', async () => {
      workspace.write(
        `.vscode-test/vscodium-${VSCODIUM_RELEASE.tagName}-linux-x64/codium-insiders`,
        '',
      );
      let downloads = 0;
      await vscodiumExecutableOf(workspace.root, 'linux', 'x64', {
        download: () => {
          downloads += 1;
          return Promise.resolve(new Uint8Array());
        },
        writeFile: writeFileSync,
        unpack: () => undefined,
      });
      strictEqual(downloads, 0);
    });

    /** The pinned linux-x64 asset's path in the run's download cache. */
    function cachedAsset(): string {
      return path.join(
        workspace.root,
        '.vscode-test',
        'downloads',
        VSCODIUM_PLATFORMS['linux-x64']?.asset ?? '',
      );
    }

    /**
     * The linux-x64 build from a download cache holding `cached`, with the pinned sha256 that of [1, 2, 3]: the
     * addresses downloaded, the bytes unpacked and the cache's asset after.
     */
    async function fromCache(cached: Uint8Array): Promise<unknown[]> {
      mkdirSync(path.dirname(cachedAsset()), {recursive: true});
      writeFileSync(cachedAsset(), cached);
      const pinned = new Uint8Array([1, 2, 3]);
      const downloaded: string[] = [];
      const unpacked: number[][] = [];
      await vscodiumExecutableOf(
        workspace.root,
        'linux',
        'x64',
        {
          download: url => {
            downloaded.push(url);
            return Promise.resolve(pinned);
          },
          writeFile: writeFileSync,
          unpack: bytes => {
            unpacked.push([...bytes]);
          },
        },
        {'linux-x64': createHash('sha256').update(pinned).digest('hex')},
      );
      return [downloaded, unpacked, [...readFileSync(cachedAsset())]];
    }

    it('#3197: a release asset in the download cache with the pinned sha256 is unpacked with no download', async () => {
      deepStrictEqual(await fromCache(new Uint8Array([1, 2, 3])), [
        [],
        [[1, 2, 3]],
        [1, 2, 3],
      ]);
    });

    it('#3197: an asset in the download cache with other bytes is downloaded again, replaced, and the download unpacked', async () => {
      deepStrictEqual(await fromCache(new Uint8Array([9])), [
        [releaseAssetUrlOf(VSCODIUM_PLATFORMS['linux-x64']?.asset ?? '')],
        [[1, 2, 3]],
        [1, 2, 3],
      ]);
    });

    it('#3197: a checked download is kept in the download cache under its asset name, where CI caches it', async () => {
      await fetchedForLinuxX64();
      deepStrictEqual([...readFileSync(cachedAsset())], [1, 2, 3]);
    });

    it('#3197: a download that does not match leaves nothing in the download cache', async () => {
      const failure = await vscodiumExecutableOf(
        workspace.root,
        'linux',
        'x64',
        {
          download: () => Promise.resolve(new Uint8Array([4])),
          writeFile: writeFileSync,
          unpack: () => undefined,
        },
      ).then(
        () => 'resolved',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
      deepStrictEqual(
        [failure, existsSync(cachedAsset())],
        ['the VSCodium download does not match its checksum', false],
      );
    });

    it('#657: a build of another architecture is not taken for this one', async () => {
      workspace.write(
        `.vscode-test/vscodium-${VSCODIUM_RELEASE.tagName}-linux-arm64/codium-insiders`,
        '',
      );
      deepStrictEqual((await fetchedForLinuxX64()).unpacked, [
        path.join(
          workspace.root,
          '.vscode-test',
          `vscodium-${VSCODIUM_RELEASE.tagName}-linux-x64`,
        ),
      ]);
    });

    it("#2350: each pinned build's command-line wrapper is where its release archive puts it", () => {
      const folder = path.join(workspace.root, 'unpacked');
      deepStrictEqual(
        Object.fromEntries(
          Object.entries(VSCODIUM_PLATFORMS).map(([key, build]) => [
            key,
            path.relative(
              folder,
              vscodiumCliOf(
                path.join(folder, build.executable),
                key.slice(0, key.lastIndexOf('-')) as NodeJS.Platform,
              ),
            ),
          ]),
        ),
        {
          'linux-x64': path.join('bin', 'codium-insiders'),
          'linux-arm64': path.join('bin', 'codium-insiders'),
          'darwin-x64': MACOS_CLI,
          'darwin-arm64': MACOS_CLI,
          'win32-x64': path.join('bin', 'codium-insiders.cmd'),
        },
      );
    });

    it('#253 Q14: a platform with no pinned build throws', async () => {
      await rejects(
        vscodiumExecutableOf(workspace.root, 'win32', 'arm64', {
          download: () => Promise.resolve(new Uint8Array()),
          writeFile: writeFileSync,
          unpack: () => undefined,
        }),
        {message: 'no VSCodium build is pinned for win32-arm64'},
      );
    });

    it('platform-01: every pinned platform gives its asset URL and its executable path', async () => {
      for (const [key, build] of Object.entries(VSCODIUM_PLATFORMS)) {
        const dash = key.lastIndexOf('-');
        const platform = key.slice(0, dash);
        const architecture = key.slice(dash + 1);
        const archive = new Uint8Array([1, 2, 3]);
        let url = '';
        let unpacks = 0;
        const executable = await vscodiumExecutableOf(
          workspace.root,
          platform,
          architecture,
          {
            download: target => {
              url = target;
              return Promise.resolve(archive);
            },
            writeFile: writeFileSync,
            unpack: () => {
              unpacks += 1;
            },
          },
          {[key]: createHash('sha256').update(archive).digest('hex')},
        );
        deepStrictEqual(
          [executable, url, unpacks],
          [
            path.join(
              workspace.root,
              '.vscode-test',
              `vscodium-${VSCODIUM_RELEASE.tagName}-${key}`,
              build.executable,
            ),
            releaseAssetUrlOf(build.asset),
            1,
          ],
        );
      }
    });

    it('platform-01: the archive kind comes from its first bytes', () => {
      deepStrictEqual(
        [
          archiveKindOf(new Uint8Array([0x1f, 0x8b])),
          archiveKindOf(new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
          archiveKindOf(new Uint8Array([0x50, 0x4b])),
          archiveKindOf(new Uint8Array([0x1f])),
          archiveKindOf(new Uint8Array([0x1f, 0x00])),
        ],
        ['tar.gz', 'zip', 'zip', 'zip', 'zip'],
      );
    });

    it('platform-01: tar unpacks a zip with -xf and a gzipped tar with -xzf', () => {
      deepStrictEqual(
        [
          tarArgsOf('zip', 'archive.zip', 'out'),
          tarArgsOf('tar.gz', 'archive.tar.gz', 'out'),
        ],
        [
          ['-xf', 'archive.zip', '-C', 'out'],
          ['-xzf', 'archive.tar.gz', '-C', 'out'],
        ],
      );
    });

    it('#253 Q14, tooling-179: a download that answers with an error status throws after its four tries, with each one', async () => {
      const failure = 'https://example.invalid/a: 404';
      await rejects(
        downloadWithRetry(
          'https://example.invalid/a',
          () => Promise.resolve(new Response('', {status: 404})),
          () => Promise.resolve(),
        ),
        {
          message: `try 1: ${failure}; try 2: ${failure}; try 3: ${failure}; try 4: ${failure}`,
        },
      );
    });

    it('#2927: a template layer whose token request is dropped once is read on the next try, after the first pause', async () => {
      const pauses: number[] = [];
      let calls = 0;
      function fakeFetch(): Promise<Response> {
        calls += 1;
        // The first token request is dropped; the second answers with a token and the layer request with the layer.
        if (calls === 1) {
          return Promise.reject(
            new TypeError('fetch failed', {
              cause: new Error('read ECONNRESET'),
            }),
          );
        }
        return Promise.resolve(
          calls === 2
            ? Response.json({token: 'pull-token'})
            : new Response(new Uint8Array([5, 6])),
        );
      }
      const layer = await retriedGhcrLayer(fakeFetch, milliseconds => {
        pauses.push(milliseconds);
        return Promise.resolve();
      })({name: 'tiny', version: '1.2.3', layerDigest: 'sha256:00'});
      deepStrictEqual(
        [layer, pauses, calls],
        [new Uint8Array([5, 6]), [5000], 3],
      );
    });

    it('#2927: a template layer that ghcr.io never gives fails after its four tries, each naming the address and the reason', async () => {
      const failure =
        'https://ghcr.io/token?scope=repository:devcontainers/templates/tiny:pull: fetch failed (read ECONNRESET)';
      await rejects(
        retriedGhcrLayer(
          () =>
            Promise.reject(
              new TypeError('fetch failed', {
                cause: new Error('read ECONNRESET'),
              }),
            ),
          () => Promise.resolve(),
        )({name: 'tiny', version: '1.2.3', layerDigest: 'sha256:00'}),
        {
          message: `try 1: ${failure}; try 2: ${failure}; try 3: ${failure}; try 4: ${failure}`,
        },
      );
    });

    it('#253 Q14, #3197: a download returns the bytes the server sent, and reports its address once, before its first try', async () => {
      const lines: string[] = [];
      const bytes = await downloadWithRetry(
        'https://example.invalid/a',
        () => Promise.resolve(new Response(new Uint8Array([7, 8]))),
        () => Promise.resolve(),
        line => lines.push(line),
      );
      deepStrictEqual(
        [bytes, lines],
        [
          new Uint8Array([7, 8]),
          ['acceptance: downloading https://example.invalid/a'],
        ],
      );
    });

    it('#3197: a download that fails once reports its address, then the retry, through the same report', async () => {
      const lines: string[] = [];
      let calls = 0;
      await downloadWithRetry(
        'https://example.invalid/a',
        () => {
          calls += 1;
          return Promise.resolve(
            calls === 1
              ? new Response('', {status: 403})
              : new Response(new Uint8Array([7])),
          );
        },
        () => Promise.resolve(),
        line => lines.push(line),
      );
      deepStrictEqual(lines, [
        'acceptance: downloading https://example.invalid/a',
        'acceptance: https://example.invalid/a: 403; try 2 in 5 s',
      ]);
    });

    /** How a private asset download with `token` over `fetcher` ends: its failure's message, or `resolved`. */
    function assetFailureOf(
      token: string | undefined,
      fetcher: typeof fetch,
    ): Promise<string> {
      return privateAssetDownload(
        'https://api.example.invalid/assets/41',
        token,
        fetcher,
        () => Promise.resolve(),
      ).then(
        () => 'resolved',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
    }

    /** A rejection as undici's `fetch` gives it for a request with no answer. */
    function droppedRequest(): Promise<Response> {
      return Promise.reject(
        new TypeError('fetch failed', {cause: new Error('read ECONNRESET')}),
      );
    }

    it('#2927: a download whose requests get no answer fails after its four tries, each naming the address and the reason', async () => {
      const failure =
        'https://example.invalid/a: fetch failed (read ECONNRESET)';
      await rejects(
        downloadWithRetry('https://example.invalid/a', droppedRequest, () =>
          Promise.resolve(),
        ),
        {
          message: `try 1: ${failure}; try 2: ${failure}; try 3: ${failure}; try 4: ${failure}`,
        },
      );
    });

    it("#2927: a private asset whose signed address gets no answer names the asset's address, never the signed one", async () => {
      const failure = await assetFailureOf('secret', (address, init) =>
        init === undefined
          ? droppedRequest()
          : Promise.resolve(
              new Response(null, {
                status: 302,
                headers: {location: 'https://signed.example.invalid/x?sig=1'},
              }),
            ),
      );
      const each =
        'https://api.example.invalid/assets/41 (its signed address): fetch failed (read ECONNRESET)';
      deepStrictEqual(
        [failure, failure.includes('signed.example.invalid')],
        [
          `try 1: ${each}; try 2: ${each}; try 3: ${each}; try 4: ${each}`,
          false,
        ],
      );
    });

    it('tooling-111: a private asset is asked for with the token, and its signed address is fetched without it', async () => {
      const asked: unknown[] = [];
      const bytes = await privateAssetDownload(
        'https://api.example.invalid/assets/41',
        'secret',
        (address, init) => {
          asked.push([
            address instanceof Request ? address.url : address.toString(),
            init?.headers,
            init?.redirect,
          ]);
          return Promise.resolve(
            init === undefined
              ? new Response(new Uint8Array([9]))
              : new Response(null, {
                  status: 302,
                  headers: {location: 'https://signed.example.invalid/x'},
                }),
          );
        },
        () => Promise.resolve(),
      );
      deepStrictEqual(
        [bytes, asked],
        [
          new Uint8Array([9]),
          [
            [
              'https://api.example.invalid/assets/41',
              {
                Authorization: 'Bearer secret',
                Accept: 'application/octet-stream',
              },
              'manual',
            ],
            ['https://signed.example.invalid/x', undefined, undefined],
          ],
        ],
      );
    });

    it('tooling-111: an asset served without a redirect is taken as it is', async () => {
      deepStrictEqual(
        await privateAssetDownload(
          'https://api.example.invalid/assets/41',
          'secret',
          () => Promise.resolve(new Response(new Uint8Array([4]))),
          () => Promise.resolve(),
        ),
        new Uint8Array([4]),
      );
    });

    it('tooling-111, tooling-179: an asset the token may not read throws after its four tries, and a redirect with no address is an error', async () => {
      const outcomes = await Promise.all(
        [
          new Response(null, {status: 404}),
          new Response(null, {status: 302}),
        ].map(answer =>
          assetFailureOf('secret', () => Promise.resolve(answer.clone())),
        ),
      );
      deepStrictEqual(
        outcomes,
        ['404', '302'].map(status =>
          [1, 2, 3, 4]
            .map(
              tries =>
                `try ${String(tries)}: https://api.example.invalid/assets/41: ${status}`,
            )
            .join('; '),
        ),
      );
    });

    it('tooling-111: with no token the download fails at once and names the variable', async () => {
      const outcomes = await Promise.all(
        [undefined, ''].map(token =>
          assetFailureOf(token, () =>
            Promise.reject(new Error('no fetch expected')),
          ),
        ),
      );
      deepStrictEqual(outcomes, [
        'https://api.example.invalid/assets/41: the CLI archives need REMOTE_OSS_CLI_ARCHIVES_TOKEN, a token that may read remote-oss/cli-archives',
        'https://api.example.invalid/assets/41: the CLI archives need REMOTE_OSS_CLI_ARCHIVES_TOKEN, a token that may read remote-oss/cli-archives',
      ]);
    });

    it('#253 Q14: an archive is unpacked into the folder and its own file removed', () => {
      workspace.write('source/codium-insiders', 'binary');
      const archive = path.join(workspace.root, 'source.tar.gz');
      runCommand('tar', [
        '-czf',
        archive,
        '-C',
        path.join(workspace.root, 'source'),
        '.',
      ]);
      unpackArchive(
        readFileSync(archive),
        path.join(workspace.root, 'unpacked'),
      );
      deepStrictEqual(
        [
          readFileSync(
            path.join(workspace.root, 'unpacked', 'codium-insiders'),
            'utf8',
          ),
          existsSync(path.join(workspace.root, 'unpacked', 'archive.tar.gz')),
        ],
        ['binary', false],
      );
    });

    it('#253 Q14: --editor vs is not understood', () => {
      strictEqual(editorChoiceOf(['--editor', 'vs']), undefined);
    });

    it('#253 Q14: --editor vscodium picks VSCodium', () => {
      strictEqual(editorChoiceOf(['--editor', 'vscodium']), 'vscodium');
    });

    it('#253 Q14: no arguments pick VS Code', () => {
      strictEqual(editorChoiceOf([]), 'vscode');
    });

    it('#253 Q14: an extra argument is not understood', () => {
      strictEqual(editorChoiceOf(['--editor', 'vscode', 'more']), undefined);
    });

    it('tooling-50: --launches takes a comma list, none or all, with VSCodium only', () => {
      deepStrictEqual(
        [
          runArgumentsOf(['--editor', 'vscodium', '--launches', 'a,b']),
          runArgumentsOf(['--editor', 'vscodium', '--launches', 'none']),
          runArgumentsOf(['--launches', 'all', '--editor', 'vscodium']),
          runArgumentsOf(['--editor', 'vscode', '--launches', 'a']),
          runArgumentsOf(['--editor', 'vscodium', '--launches']),
          runArgumentsOf(['--editor', 'vscodium']),
        ],
        [
          {editor: 'vscodium', launches: ['a', 'b']},
          {editor: 'vscodium', launches: []},
          {editor: 'vscodium'},
          undefined,
          undefined,
          {editor: 'vscodium'},
        ],
      );
    });

    it('tooling-51: no selection leaves the launches that are named only out, a selection that names one keeps it, in table order', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      function labels(selected: string[] | undefined): string[] {
        return chosenLabels(launches, selected);
      }
      deepStrictEqual(
        [
          labels(undefined).includes('genuine'),
          labels(['genuine']),
          labels(['genuine', 'remote']),
        ],
        [false, ['genuine'], ['remote', 'genuine']],
      );
    });

    it('tooling-51, connect-84, tooling-74: the genuine-client launches are the last of the table but one, and containers-view is the last, because its rows empty the run’s daemon', () => {
      deepStrictEqual(
        launchesOf(REPOSITORY_ROOT)
          .slice(-5)
          .map(launch => launch.label),
        [
          'ssh-no-proposals',
          'genuine-containers',
          'genuine-accept-a',
          'genuine-accept-b',
          'containers-view',
        ],
      );
    });

    it('tooling-99, D-104: the VSCodium job’s parts make no genuine launch, and the genuine job’s lists make only genuine launches, each run naming the genuine version', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      const {workflow, parts} = workflowParts();
      const genuineJob =
        new RegExp(`\\n {2}${GENUINE_JOB}:\\n(?:(?: {4}.*)?\\n)*`).exec(
          workflow,
        )?.[0] ?? '';
      const lists = [...genuineJob.matchAll(/^ +launches: (\S+)$/gm)].map(
        match => match[1] ?? '',
      );
      /** The groups of the launches a selection makes, each once. */
      function groupsOf(selection: string): string[] {
        const chosen = chosenLaunches(launches, selection.split(','));
        return typeof chosen === 'string'
          ? [chosen]
          : [...new Set(chosen.map(launch => launchGroupOf(launch)))];
      }
      deepStrictEqual(
        [
          parts.length > 0,
          parts.flatMap(groupsOf).includes('genuine'),
          lists.length,
          lists.map(groupsOf),
          genuineJob.includes('HARNESS_GENUINE_VERSION: ${{ matrix.version }}'),
        ],
        [true, false, 2, [['genuine'], ['genuine']], true],
      );
    });

    it('#1430, tooling-159: the parts make every launch of `all` but the genuine group’s', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      const {parts} = workflowParts();
      const made = parts.flatMap(part =>
        chosenLabels(launches, part.split(',')),
      );
      const wanted = chosenLabels(launches, ['all', '!@genuine']);
      // a group also makes its named-only launches (containers-podman), which `all` leaves out
      // a launch run as parts by its files is in each of them; acceptance-parts.test.ts checks each file once
      deepStrictEqual(
        wanted.filter(label => !made.includes(label)),
        [],
      );
    });

    it('tooling-74: every selection that names containers-view runs it last, the groups, the dispatch lists and the scheduled split’s parts included, and only one part of the split has it', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      const {parts} = workflowParts();
      const selections = [
        ['@containers'],
        ['containers-view', 'containers'],
        ['@ssh', 'containers-view', '@explorer'],
        ...parts.map(part => part.split(',')),
      ];
      deepStrictEqual(
        [
          parts.length > 0,
          selections.map(selected => {
            const labels = chosenLabels(launches, selected);
            return labels.includes('containers-view')
              ? labels.at(-1)
              : 'containers-view';
          }),
          parts.filter(part =>
            chosenLabels(launches, part.split(',')).includes('containers-view'),
          ).length,
        ],
        [true, selections.map(() => 'containers-view'), 1],
      );
    });

    it('tooling-51, tooling-111: the executable of a launch is VS Code’s for a launch of that client, the CLI-source copy’s for cli-path, the licence copy’s for cli-licence and VSCodium’s for any other', () => {
      const variables: Partial<HarnessVariables> = {
        HARNESS_VSCODE_EXECUTABLE: '/vscode/code',
        HARNESS_VSCODIUM_EXECUTABLE: '/vscodium/codium',
        HARNESS_CLI_EDITOR_EXECUTABLE: '/run/cli-editor/codium',
        HARNESS_LICENCE_EDITOR_EXECUTABLE: '/run/licence-editor/codium',
      };
      const launches = launchesOf(REPOSITORY_ROOT);
      deepStrictEqual(
        ['genuine', 'cli-path', 'cli-licence', 'windows', 'local'].map(label =>
          editorExecutableOf(
            variables as HarnessVariables,
            launchLabelled(launches, label),
          ),
        ),
        [
          '/vscode/code',
          '/run/cli-editor/codium',
          '/run/licence-editor/codium',
          '/vscodium/codium',
          '/vscodium/codium',
        ],
      );
    });

    it('tooling-51, tooling-111: a launch whose editor the run did not make gets no executable', () => {
      const none: Partial<HarnessVariables> = {};
      const launches = launchesOf(REPOSITORY_ROOT);
      deepStrictEqual(
        ['genuine', 'cli-path', 'local'].map(label =>
          editorExecutableOf(
            none as HarnessVariables,
            launchLabelled(launches, label),
          ),
        ),
        ['', '', ''],
      );
    });

    it('tooling-50: an unknown label names the known ones', () => {
      strictEqual(
        chosenLaunches(
          [
            {label: 'local', runner: 'runner', suite: 'suite-local'},
            {label: 'remote', runner: 'runner-remote', suite: 'suite-remote'},
          ],
          ['remote', 'nope'],
        ),
        'unknown launch label(s): nope; the known ones: local, remote; the groups: @ssh, @hosts, @explorer, @containers, @genuine',
      );
    });

    it('tooling-53: a group names its launches in table order, ! takes out what came before, and all,!genuine is all', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      function labels(selected: string[] | undefined): string[] {
        return chosenLabels(launches, selected);
      }
      function ofGroup(group: string): string[] {
        return launches
          .filter(launch => launchGroupOf(launch) === group)
          .map(launch => launch.label);
      }
      deepStrictEqual(
        [
          labels(['@containers']),
          labels(['all', '!genuine']),
          labels(['@ssh', '!terminal']).includes('terminal'),
          labels(['@ssh', '!terminal']).length,
          labels(['@hosts', '@explorer']),
          labels(['!remote']),
          labels(['@genuine']),
          labels(['@containers', '!@containers', 'containers']),
        ],
        [
          ofGroup('containers'),
          labels(undefined),
          false,
          ofGroup('ssh').length - 1,
          launches
            .filter(launch =>
              ['explorer', 'hosts'].includes(launchGroupOf(launch)),
            )
            .map(launch => launch.label),
          [],
          [
            'genuine',
            'genuine-licensed',
            'ssh-no-proposals',
            'genuine-containers',
            'genuine-accept-a',
            'genuine-accept-b',
          ],
          [
            'containers-a',
            'containers-b',
            'containers-home',
            'containers-creds',
          ],
        ],
      );
    });

    it('tooling-96: containers names both parts of the containers launch, alone or among others, and !containers takes both out', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      /** The labels a selection makes from the repository's table. */
      function labels(selected: string[]): string[] {
        return chosenLabels(launches, selected);
      }
      deepStrictEqual(
        [
          labels(['containers']),
          labels(['containers-view', 'containers']).slice(0, 2),
          labels(['@containers', '!containers']).filter(label =>
            label.startsWith('containers-'),
          ).length,
          labels(['@containers', '!containers']).some(label =>
            [
              'containers-a',
              'containers-b',
              'containers-home',
              'containers-creds',
            ].includes(label),
          ),
          labels(['containers-b']),
        ],
        [
          [
            'containers-a',
            'containers-b',
            'containers-home',
            'containers-creds',
          ],
          ['containers-a', 'containers-b'],
          launches.filter(
            launch =>
              launchGroupOf(launch) === 'containers' &&
              launch.label.startsWith('containers-') &&
              launch.kind === 'plain' &&
              launch.partOf === undefined,
          ).length,
          false,
          ['containers-b'],
        ],
      );
    });

    it('tooling-168: socket makes its primer right before it, the default selection makes neither primer nor the primer alone, and !socket takes both out', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      /** The labels a selection makes from the repository's table. */
      function labels(selected: string[]): string[] {
        return chosenLabels(launches, selected);
      }
      deepStrictEqual(
        [
          labels(['socket']),
          labels(['socket-prime']),
          labels(['terminal', 'socket']),
          labels(['terminal', 'socket', '!socket']),
          chosenLabels(launches, undefined).includes('socket-prime'),
        ],
        [
          ['socket-prime', 'socket'],
          ['socket-prime'],
          ['terminal', 'socket-prime', 'socket'],
          ['terminal'],
          false,
        ],
      );
    });

    it('tooling-159: <label>:<file>+… makes the plain launch that runs those files with only them, in its own order', () => {
      /** A suite run in two parts by its files, a suite run whole, and a runner launch. */
      const table: Launch[] = [
        {label: 'local', runner: 'runner', suite: 'suite-local'},
        {
          label: 'wide-a',
          kind: 'plain',
          suite: 'wide',
          files: ['a.test.ts', 'b.test.ts'],
          partOf: 'wide',
        },
        {
          label: 'wide-b',
          kind: 'plain',
          suite: 'wide',
          files: ['c.test.ts'],
          partOf: 'wide',
        },
        {label: 'entire', kind: 'plain', suite: 'entire'},
      ];
      /** The label and files of each launch a selection makes, or its error text. */
      function made(...selected: string[]): unknown {
        const chosen = chosenLaunches(table, selected);
        return typeof chosen === 'string'
          ? chosen
          : chosen.map(launch => [
              launch.label,
              launch.kind === 'plain' ? launch.files : undefined,
            ]);
      }
      deepStrictEqual(
        [
          made('wide:c.test.ts+a.test.ts'),
          made('wide-a:b.test.ts', 'wide-a:a.test.ts'),
          made('entire:y.test.ts+x.test.ts', 'local'),
          made('wide-a:a.test.ts', 'wide-a'),
          made('wide-b:a.test.ts'),
          made('local:one.test.ts'),
          made('entire:../x.test.ts'),
        ],
        [
          [
            ['wide-a', ['a.test.ts']],
            ['wide-b', ['c.test.ts']],
          ],
          [['wide-a', ['a.test.ts', 'b.test.ts']]],
          [
            ['local', undefined],
            ['entire', ['x.test.ts', 'y.test.ts']],
          ],
          [['wide-a', ['a.test.ts', 'b.test.ts']]],
          'unknown launch label(s): wide-b:a.test.ts; the known ones: local, wide-a, wide-b, entire; the groups: @ssh, @hosts, @explorer, @containers, @genuine',
          'unknown launch label(s): local:one.test.ts; the known ones: local, wide-a, wide-b, entire; the groups: @ssh, @hosts, @explorer, @containers, @genuine',
          'unknown launch label(s): entire:../x.test.ts; the known ones: local, wide-a, wide-b, entire; the groups: @ssh, @hosts, @explorer, @containers, @genuine',
        ],
      );
    });

    it("tooling-159: a part of the repository's containers launch is named by a file it lists", () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      const chosen = chosenLaunches(launches, ['containers:reuse.test.ts']);
      deepStrictEqual(
        typeof chosen === 'string'
          ? chosen
          : chosen.map(launch => [
              launch.label,
              launch.kind === 'plain' ? launch.files : undefined,
            ]),
        [['containers-b', ['reuse.test.ts']]],
      );
    });

    it('tooling-53: an unknown group fails like an unknown label, listing the groups', () => {
      deepStrictEqual(
        [
          chosenLaunches(
            [{label: 'local', runner: 'runner', suite: 'suite-local'}],
            ['@nope', '!@nada'],
          ),
          runArgumentsOf([
            '--editor',
            'vscodium',
            '--launches',
            'all,!genuine',
          ]),
        ],
        [
          'unknown launch label(s): @nope, !@nada; the known ones: local; the groups: @ssh, @hosts, @explorer, @containers, @genuine',
          {editor: 'vscodium', launches: ['all', '!genuine']},
        ],
      );
    });

    it('tooling-53: the selection line names the groups of the launches it makes', () => {
      const launches = launchesOf(REPOSITORY_ROOT);
      const chosen = chosenLaunches(launches, ['explorer', 'genuine']);
      deepStrictEqual(
        [
          typeof chosen === 'string'
            ? chosen
            : selectionLine(launches, chosen).split(':')[0],
          selectionLine(launches, []).startsWith('no launch reachable'),
        ],
        ['launches made (2, groups @explorer, @genuine)', true],
      );
    });

    it('#253 Q14: the tool exits 2 with the usage line for an unknown editor', () => {
      const result = runCommand(process.execPath, [
        path.join(REPOSITORY_ROOT, 'tools', 'acceptance.ts'),
        '--editor',
        'vs',
      ]);
      deepStrictEqual([result.status, result.stderr.trim()], [2, USAGE]);
    });
  });

  describe('bundleSuite', () => {
    beforeEach(() => {
      workspace.write(
        'tests/acceptance/suite/host.test.ts',
        "import {helper} from './helper.ts';\nhelper();\n",
      );
      workspace.write(
        'tests/acceptance/suite/helper.ts',
        'export function helper(): void {}\n',
      );
      workspace.write(
        'tests/acceptance/suite/settle.ts',
        readFileSync(
          path.join(REPOSITORY_ROOT, 'tests/acceptance/suite/settle.ts'),
          'utf8',
        ),
      );
      workspace.write('tests/acceptance/suite-local/window.test.ts', '');
      workspace.write('tests/acceptance/suite-remote/window.test.ts', '');
      workspace.write('tests/acceptance/suite-reconnect/window.test.ts', '');
      workspace.write('tests/acceptance/suite-forwarding/window.test.ts', '');
      workspace.write('tests/acceptance/suite-failure/window.test.ts', '');
      workspace.write('tests/acceptance/suite-terminal/window.test.ts', '');
      workspace.write('tests/acceptance/suite-socket/window.test.ts', '');
      workspace.write('tests/acceptance/suite-socket-prime/window.test.ts', '');
      workspace.write('tests/acceptance/suite-ssh-config/window.test.ts', '');
      workspace.write('tests/acceptance/suite-slow/window.test.ts', '');
      workspace.write('tests/acceptance/suite-ports/window.test.ts', '');
      workspace.write('tests/acceptance/suite-platform/window.test.ts', '');
      workspace.write(
        'tests/acceptance/slow-remote/src/extension.ts',
        'export function activate(): void {}\n',
      );
    });

    it('bundles each suite test file into one CommonJS file', async () => {
      await bundleSuite(workspace.root);
      deepStrictEqual(
        [
          existsSync(
            path.join(workspace.root, 'tests/acceptance/dist/host.test.cjs'),
          ),
          existsSync(
            path.join(workspace.root, 'tests/acceptance/dist/helper.cjs'),
          ),
        ],
        [true, false],
      );
    });

    it('tooling-32: each output folder holds the settle bundle beside the suites own', async () => {
      await bundleSuite(workspace.root);
      deepStrictEqual(
        ['dist', 'dist-local', 'dist-remote'].map(folder =>
          existsSync(
            path.join(
              workspace.root,
              'tests/acceptance',
              folder,
              'settle.test.cjs',
            ),
          ),
        ),
        [true, true, true],
      );
    });

    it('tooling-32: the settle bundle holds a plain mocha run open for 2000 ms after its last test, and the run passes', async () => {
      await bundleSuite(workspace.root);
      const folder = path.join(workspace.root, 'tests/acceptance/dist-local');
      const stamp = path.join(workspace.root, 'last-row.txt');
      writeFileSync(
        path.join(folder, 'row.test.cjs'),
        `it('row', () => { require('node:fs').writeFileSync(${JSON.stringify(stamp)}, String(Date.now())); });\n`,
      );
      const result = runCommand(process.execPath, [
        path.join(REPOSITORY_ROOT, 'node_modules/mocha/bin/mocha.js'),
        '--no-config',
        '--timeout',
        '10000',
        path.join(folder, 'row.test.cjs'),
        path.join(folder, 'settle.test.cjs'),
      ]);
      deepStrictEqual(
        [
          result.status,
          Date.now() - Number(readFileSync(stamp, 'utf8')) >= 2000,
        ],
        [0, true],
      );
    });

    it('tooling-32: the suite-client source defines no hold of its own', () => {
      strictEqual(
        readFileSync(
          path.join(
            REPOSITORY_ROOT,
            'tests/acceptance/suite-client/client.test.ts',
          ),
          'utf8',
        ).includes('SETTLE_MILLISECONDS'),
        false,
      );
    });

    it('#439: a bundle a former run left in an output folder is gone after bundling', async () => {
      workspace.write('tests/acceptance/dist-failure/stale.test.cjs', '');
      await bundleSuite(workspace.root);
      strictEqual(
        existsSync(
          path.join(
            workspace.root,
            'tests/acceptance/dist-failure/stale.test.cjs',
          ),
        ),
        false,
      );
    });

    it('#439: removeBundles leaves no output folder', async () => {
      await bundleSuite(workspace.root);
      removeBundles(workspace.root);
      deepStrictEqual(
        [
          'dist',
          'dist-local',
          'dist-remote',
          'dist-reconnect',
          'dist-failure',
          'dist-terminal',
          'dist-socket-prime',
          'dist-socket',
          'dist-slow',
          'dist-ports',
          'dist-platform',
        ].map(folder =>
          existsSync(path.join(workspace.root, 'tests/acceptance', folder)),
        ),
        [
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
          false,
        ],
      );
    });

    it('D-85: bundles the slow extension into the extension.cjs beside its package.json', async () => {
      await bundleSuite(workspace.root);
      strictEqual(
        existsSync(
          path.join(
            workspace.root,
            'tests/acceptance/slow-remote/extension.cjs',
          ),
        ),
        true,
      );
    });

    it('D-85: removeBundles removes the extension bundle too', async () => {
      await bundleSuite(workspace.root);
      removeBundles(workspace.root);
      strictEqual(
        existsSync(
          path.join(
            workspace.root,
            'tests/acceptance/slow-remote/extension.cjs',
          ),
        ),
        false,
      );
    });

    it('bundles the suite of each launch into its own folder', async () => {
      await bundleSuite(workspace.root);
      deepStrictEqual(
        [
          'dist-local',
          'dist-remote',
          'dist-reconnect',
          'dist-failure',
          'dist-terminal',
          'dist-socket-prime',
          'dist-socket',
          'dist-slow',
          'dist-ports',
          'dist-platform',
        ].map(folder =>
          existsSync(
            path.join(
              workspace.root,
              'tests/acceptance',
              folder,
              'window.test.cjs',
            ),
          ),
        ),
        [true, true, true, true, true, true, true, true, true, true],
      );
    });
  });

  it('collects the exit status and output of a command', () => {
    deepStrictEqual(
      runCommand(process.execPath, [
        '-e',
        'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 4',
      ]),
      {status: 4, stdout: 'out', stderr: 'err'},
    );
  });

  it("returns test-cli's failure when it cannot load the configuration", async () => {
    notStrictEqual(
      (
        await runTestCli(workspace.root, {
          REMOTE_OSS_ACCEPTANCE: '1',
          HARNESS_EDITOR_VERSION: '',
          HARNESS_SSH_CONFIG: '',
          HARNESS_CONTAINER: '',
          HARNESS_ROUTED_ADDRESS: '',
          HARNESS_RUN_FOLDER: '',
          HARNESS_PATH_EXTRA: '',
          HARNESS_RUN_ID: '',
          HARNESS_PASSWORD_FILE: '',
          HARNESS_TOTP_FILE: '',
          REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
          REMOTE_OSS_ACCEPTANCE_RECORD: '',
          REMOTE_OSS_ACCEPTANCE_SIGNALS: '',
          HARNESS_VSIX_FILES: '',
          HARNESS_EDITOR: 'vscode',
          REMOTE_OSS_ACCEPTANCE_LOG: '',
        })
      ).exitCode,
      0,
    );
  });
});

describe('the harness of the windows suites, bundled for the editor', () => {
  it("coverage-19: the harness bundle loads with an argv[1] set and no import.meta.url, as in the editor's extension host", async () => {
    const {build} = await import('esbuild');
    const folder = mkdtempSync(path.join(tmpdir(), 'harness-bundle-'));
    try {
      const bundle = path.join(folder, 'harness.cjs');
      await build({
        entryPoints: [
          path.join(REPOSITORY_ROOT, 'tests/acceptance/windows/harness.ts'),
        ],
        outfile: bundle,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        external: ['vscode'],
        logLevel: 'silent',
      });
      const loaded = spawnSync(process.execPath, [bundle], {encoding: 'utf8'});
      deepStrictEqual([loaded.status, loaded.stderr], [0, '']);
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});

describe('the run’s own engine (card #2830)', () => {
  it('#2830: the run names the DOCKER_HOST it started with, which a launch may replace for its editor, and none when it has none', () => {
    deepStrictEqual(
      [
        engineHostVariable({DOCKER_HOST: 'tcp://127.0.0.1:2375'}),
        engineHostVariable({DOCKER_HOST: ''}),
        engineHostVariable({}),
      ],
      [{HARNESS_ENGINE_HOST: 'tcp://127.0.0.1:2375'}, {}, {}],
    );
  });
});
