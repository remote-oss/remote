/**
 * @fileoverview The fakes of the server steps' tests, shared with the tests of the connect's wiring: a product
 * profile, the settings of the host `devbox`, and the steps' dependencies with a store, a licence modal and a lock
 * loop that answer at once.
 */

import type {DefaultReadEvents} from '../../src/forwarding/default-forwards-timing.ts';
import {RecordingChannel} from 'lib-host/testing/recording-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {BASE_PLACEHOLDERS, type ProductProfile} from 'lib-product';
import {
  type AcceptanceStore,
  type HostLockLoop,
  type LicenceModal,
  type LockWait,
  type ModalAnswer,
  type ProbedHost,
  RESULT_BEGIN,
  RESULT_END,
  SSH_POLICY,
} from 'lib-server';
import {
  hostServerSettings,
  type HostServerSettings,
  type RawServerSettings,
} from '../../src/pipeline/host-settings.ts';
import {RecordingTerminals} from 'lib-ssh/testing/recording-terminal';
import type {ConnectSurfaces} from '../../src/connect-ports.ts';
import type {ServerStepDependencies} from '../../src/pipeline/server-steps.ts';
import type {ConnectionLease} from '../../src/pipeline/steps.ts';
import {SILENT_PROGRESS, SILENT_PROMPTS} from './pipeline.fixture.ts';

/** Events of a trusted window that never change a setting. */
export const QUIET_READ_EVENTS: DefaultReadEvents = {
  isTrusted: () => true,
  onTrustGranted: () => ({dispose: () => undefined}),
  onSettingChanged: () => ({dispose: () => undefined}),
};

/** A product whose server is `fixture-server` at commit `abc123`. */
export const PROFILE: ProductProfile = {
  applicationName: 'fixture',
  version: '1.2.3',
  commit: 'abc123',
  quality: 'stable',
  release: '',
  serverApplicationName: 'fixture-server',
  serverDataFolderName: '.fixture-server',
  dataFolderName: '.fixture',
  tunnelApplicationName: 'fixture-tunnel',
  urlProtocol: 'fixture',
  serverDownloadRedirectHosts: [],
  serverDownloadUrlTemplate: '',
  cliDownloadUrlTemplate: '',
  updateUrl: '',
  downloadUrl: '',
  serverLicense: [],
  serverLicenseUrl: '',
};

/** The user's download override, from the default profile. */
const OVERRIDE = {
  value: 'https://example.invalid/server-${os}-${arch}-${commit}.tar.gz',
  layer: 'defaultProfileUser',
} as const;

/** A lock loop that runs its step once. */
function runOnce(step: Parameters<HostLockLoop>[0]): ReturnType<HostLockLoop> {
  return step();
}

/** A store that says what was asked and answers from a set of accepted keys. */
export function storeOf(accepted: readonly string[] = []): AcceptanceStore {
  return {
    isAccepted: storeKey => accepted.includes(storeKey),
    accept: () => Promise.resolve(),
  };
}

/** A licence modal that gives `answer` and records the terms it was asked about. */
export function modalAnswering(
  answer: ModalAnswer,
  asked: string[],
): LicenceModal {
  return {
    askUser: termsUrl => {
      asked.push(termsUrl);
      return Promise.resolve(answer);
    },
  };
}

/** The settings of the host `devbox`, with the raw values given changed. */
export function settingsWith(
  changes: Partial<RawServerSettings>,
): HostServerSettings {
  return hostServerSettings(
    {
      serverInstallPath: undefined,
      bindHost: undefined,
      serverPickPortsFromRange: undefined,
      httpProxy: '',
      httpsProxy: '',
      reconnectionGraceTime: null,
      defaultExtensions: undefined,
      useFlock: true,
      lockfilesInTmp: false,
      useCurlAndWgetConfigurationFiles: false,
      ...changes,
    },
    'devbox',
  );
}

/** Where the fixture's manual bootstrap reads the user's archive. */
export const BOOTSTRAP_ARCHIVE =
  '/home/me/vscode-remote-ssh-bootstrap/vscode-server.tar.gz';

/** The server steps' dependencies for `devbox`, with `changes` applied. */
export function dependencies(
  changes: Partial<ServerStepDependencies> = {},
): ServerStepDependencies {
  return {
    onHostDownloadRefused: () => undefined,
    onInstallFolderInvalid: () => undefined,
    onInstallFolderRefused: () => undefined,
    onPrerequisitesMissing: () => undefined,
    onCommandMissing: () => undefined,
    onServerStartFailed: () => undefined,
    onLocalDownloadFailed: () => undefined,
    bootstrapArchive: BOOTSTRAP_ARCHIVE,
    onLocalBootstrapFailed: () => undefined,
    copyAvailable: () => Promise.resolve(true),
    profile: PROFILE,
    policy: SSH_POLICY,
    settings: settingsWith({
      serverInstallPath: undefined,
      defaultExtensions: undefined,
    }),
    useExecServer: true,
    override: OVERRIDE,
    redirectHosts: undefined,
    overridePolicy: {
      settingKey: 'remote.SSH.serverDownloadUrlTemplate',
      layers: ['defaultProfileUser'],
      acceptsBaseUrl: false,
      placeholders: BASE_PLACEHOLDERS,
      refusesEmptyValues: false,
    },
    rejectBindHost: () => undefined,
    parseUri: () => undefined,
    onProxyRejected: () => undefined,
    remoteUser: () => 'alex',
    socketMode: () => false,
    clock: () => 1700000000000,
    bounds: {downloadSeconds: 60, readySeconds: 20},
    store: storeOf(),
    modal: modalAnswering('accept', []),
    credentials: {readNetrc: () => Promise.resolve(undefined)},
    download: {
      fetch: () => Promise.reject(new Error('no download in this test')),
    } as unknown as ServerStepDependencies['download'],
    files: {} as unknown as ServerStepDependencies['files'],
    lockLoop: runOnce,
    clientFolder: '/tmp/client',
    archiveCache: {kind: 'none'},
    downloadBounds: {
      deadlineMilliseconds: 60_000,
      stallMilliseconds: 10_000,
      maximumBytes: 500_000_000,
    },
    newTemporaryToken: () => 'token',
    discardDeadlineMilliseconds: 50,
    logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
    ...changes,
  };
}

/** The lines of a result block with the given status and facts. */
export function lines(status: string, ...facts: string[]): string[] {
  return [RESULT_BEGIN, `status=${status}`, ...facts, RESULT_END];
}

/** A channel whose one script prints `output` and exits cleanly. */
export function channelAnswering(
  output: readonly string[],
  lockMethod: 'link' | 'flock' = 'link',
): RecordingChannel {
  return new RecordingChannel({
    identity: 'devbox',
    platformHint: 'linux',
    scripts: [
      {
        // The host names the lock's place to a start; it has no `flock`, so no session lock follows.
        interpreter: 'posixShell',
        matches: script => script.includes('lock-path='),
        lines: [`lock-method=${lockMethod}`, 'lock-path=/lock'],
        ending: {kind: 'exit', status: 0},
      },
      {
        interpreter: 'posixShell',
        matches: script => !script.includes('lock-path=') && script !== ':',
        lines: output,
        ending: {kind: 'exit', status: 0},
      },
      {
        // The release of the session's hold on the lock.
        interpreter: 'posixShell',
        matches: script => script === ':',
        lines: [],
        ending: {kind: 'exit', status: 0},
      },
    ],
  });
}

/** A connection lease over `channel` that answers every other call at once. */
export function leaseOn(channel: RecordingChannel): ConnectionLease {
  return {
    channel,
    waits: undefined,
    socksPort: 1080,
    startedLogin: true,
    storedRecord: undefined,
    startedHelper: true,
    storeSharedRecord: () => Promise.resolve(true),
    storeSharedCli: () => Promise.resolve({kind: 'stored'}),
    onNotice: () => () => undefined,
    answer: () => Promise.resolve(false),
    refuse: () => Promise.resolve(false),
    checkSession: () => Promise.resolve('alive'),
    release: () => undefined,
  };
}

/** A Linux host of user `alex` with no server installed, as the probe reports it. */
export const HOST: ProbedHost = {
  operatingSystem: 'linux',
  architecture: 'x64',
  libc: 'glibc',
  release: 'debian',
  prettyName: 'Debian GNU/Linux 12 (bookworm)',
  home: '/home/alex',
  temporaryFolder: '/tmp',
  loginShell: '/bin/sh',
  tools: ['wget', 'tar'],
  busyboxWget: false,
  sshAuthSock: '',
  display: '',
  installed: false,
  installFolder: '/home/alex/.fixture-server/bin/abc123',
  treeComplete: false,
};

/** The connect's surfaces over `settings`, showing nothing and answering every question with no; `revealLog` counts. */
export function surfacesOf(
  settings: ConnectSurfaces['settings'],
  translate: ConnectSurfaces['translate'],
  revealLog: () => void,
): ConnectSurfaces {
  return {
    settings,
    configuredHosts: () => ({hosts: []}),
    writeUserSetting: () => Promise.resolve(),
    translate,
    prompts: SILENT_PROMPTS,
    terminals: new RecordingTerminals(),
    pickPlatform: () => Promise.resolve(undefined),
    writePlatform: () => Promise.resolve(),
    notice: {
      showInformation: () => Promise.resolve(undefined),
      showWarning: () => Promise.resolve(undefined),
      showError: () => Promise.resolve(undefined),
    },
    noticeState: {get: () => undefined, update: () => Promise.resolve()},
    hints: {
      begin: () => undefined,
      record: () => undefined,
      end: () => undefined,
      errors: () => [],
    },
    troubleshooting: {check: () => undefined},
    licenceModal: modalAnswering('accept', []),
    acceptances: storeOf(),
    preconnectDialog: {askUser: () => Promise.resolve('skip')},
    preconnectApprovals: {
      hashFor: () => undefined,
      remember: () => Promise.resolve(),
    },
    presenter: {present: () => Promise.resolve('handled')},
    downloadProgress: SILENT_PROGRESS,
    revealLog,
    writeWindowStart: () => undefined,
    rejectBindHost: () => undefined,
    parseUri: () => undefined,
    linkTerminals: {runProgram: () => Promise.resolve()},
    applyTerminalEnvironment: () => undefined,
    tunnels: {openTunnel: () => Promise.resolve({})},
    defaultReadEvents: QUIET_READ_EVENTS,
  };
}

/** The server ports of the wiring, over `dependencies(changes)`: the loop `lockLoopFor` makes, or `dependencies`' own. */
export function wiringServerPorts(
  changes: Partial<ServerStepDependencies> = {},
  lockLoopFor?: (onWait: (wait: LockWait) => void) => HostLockLoop,
): Omit<ServerStepDependencies, 'lockLoop'> & {
  lockLoopFor: (onWait: (wait: LockWait) => void) => HostLockLoop;
} {
  const {lockLoop, ...rest} = dependencies(changes);
  return {...rest, lockLoopFor: lockLoopFor ?? (() => lockLoop)};
}
