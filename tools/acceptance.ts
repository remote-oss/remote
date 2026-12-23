/**
 * @fileoverview acceptance: runs the acceptance tests in the editor under test against an SSH host in a container.
 *
 *     node tools/acceptance.ts
 *
 * It builds the host image of tests/acceptance/host, makes a key pair for this run, starts the host with the public
 * key, writes an ssh_config whose `Host harness` reaches it, bundles the tests of tests/acceptance/suite, and starts
 * `@vscode/test-cli` with tests/acceptance/vscode-test.mjs. The editor gets a fresh user-data and extensions folder
 * (each plain launch a user-data folder of its own), the packaged VSIX files of the extensions under test, and the
 * harness variables. The container and the run's
 * folder are removed at the end, whatever the outcome. Run `pnpm package` first; `pnpm test:acceptance` does both.
 */

import {HOSTLESS_VARIABLE, hostlessRun} from './acceptance-hostless.ts';
import {stopHelpersUnder} from './acceptance-helper-stop.ts';
import {
  daemonLock,
  type LaunchLock,
  NO_LOCK,
  nodeProcessAlive,
} from './acceptance-lock.ts';
import {holdClientPorts, type PortHolder} from './acceptance-occupy.ts';
import {
  type RunRegistry,
  startRunRegistry,
  SYSTEM_CLOCK,
} from './acceptance-registry.ts';
import {type RunCluster, startRunCluster} from './acceptance-kubernetes.ts';
import {
  pinnedExtensionFilesOf,
  pinnedExtensionsLine,
} from './acceptance-pinned-extensions.ts';
import {
  MINIROOTFS,
  prepareRunDistros,
  type RunWslDistros,
  UBUNTU_ROOTFS,
} from './acceptance-wsl.ts';
import {pinnedSshClient} from './acceptance-ssh-client.ts';
import {staleRefusal} from './acceptance-stale.ts';
import {
  answerOf,
  ghcrLayer,
  type LayerFetch,
  prepareRunTemplates,
} from './acceptance-templates.ts';
import {spawn} from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {hostname} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import {
  downloadAndUnzipVSCode,
  resolveCliPathFromVSCodeExecutablePath,
} from '@vscode/test-electron';
import {build} from 'esbuild';
import {
  downloadHostArguments,
  CLI_ARCHIVES,
  CLI_ARCHIVES_REPOSITORY,
  cliArchivesFolderOf,
  EARLIER_SERVER_ARCHIVE,
  pinnedFileOf,
  type RunDownloads,
  startRunDownloads,
  UPDATE_SERVICE_NAME,
  updateServicePinCommand,
} from './acceptance-downloads.ts';
import {
  CLI_TEMPLATE_PATH,
  cliSourceEditorOf,
  commitOfEditor,
  FIXTURE_LICENCE_LINES,
  FIXTURE_LICENCE_PATH,
  type FixtureLicence,
  licenceUrlProblem,
  standInNameProblem,
} from './acceptance-cli-editor.ts';
import {
  acceptanceRunId,
  buildDevContainerImage,
  cleanPodmanRun,
  cleanRun,
  connectRunNetwork,
  endRunEditors,
  loadImageIntoPodman,
  requirePodman,
  runFolderBase,
  startHostContainer,
  sweepStaleRunObjects,
} from './acceptance-run.ts';
import {checked, type CommandRunner, runCommand} from './command-runner.ts';
import {
  endAfterGrace,
  PREPARE_STEP_MILLISECONDS,
  timedStep,
} from './prepare-steps.ts';
import {EDITOR_VERSION, GENUINE_VERSIONS} from './editor-floor.ts';
import {type HostBase, HOST_BASE_VARIANTS} from './host-variants.ts';
import {
  agentSocketPath,
  sshConfigPath,
  changedKeyHostsFile,
  CHANGED_KEY_ALIAS,
  controlFolderOf,
  CERTIFIED_PRINCIPAL,
  makeRunKeys,
  passkeyCopies,
  startRunAgent,
} from './acceptance-keys.ts';
import {
  clearCalls,
  rewriteClient,
  writeClients,
  writeSshRecorder,
  writeTildeCopy,
} from './acceptance-clients.ts';
import {
  bundleFolderOf,
  extensionsOf,
  clientCases,
  failureCases,
  hostExtensionFolder,
  failureLabel,
  LAUNCH_EXTENSIONS,
  LAUNCH_GROUPS,
  launchGroupOf,
  settingsOfLaunch,
  type HostSetupEntry,
  type Launch,
  type RunnerLaunch,
  launchesOf,
  needsDevContainerImage,
  HOST_CASE_SUITES,
  hostCaseLabel,
  hostCases,
  runnerLaunches,
  suitesOf,
  WINDOW_PORT_RANGE,
  WINDOW_PORT_RANGE_SETTING,
  windowPortRangeProblem,
  withHarnessBases,
  pathKeysOf,
  runEnvironmentOf,
  UNREACHABLE_GALLERY,
  withRunTokens,
  withoutVariablesOf,
} from './acceptance-launches.ts';
import {
  browserOriginsCommand,
  reducedOrigins,
  browsersStartedIn,
  processListingCommand,
  withBrowserStandIn,
  writeBrowserStandIn,
} from './browser-stand-in.ts';
import {makePathExtra, pathExtraOf, withPathExtra} from './path-extra.ts';
import {
  editorArguments,
  editorLogsEnvironment,
  extensionsFolderOf,
  launchFiles,
  languagePackVsixOf,
  packageLanguagePack,
  packageWindowAgent,
  registerLanguagePack,
  runPlainLaunch,
  startDetached,
  stateFolderOf,
  type Started,
  userDataFolderOf,
  writeStandIns,
} from './acceptance-plain.ts';
import {knownRedsJudge} from './known-reds.ts';
import {LOGS_FOLDER_VARIABLE, reportRunLogs} from './launch-logs.ts';
import {macHostBlock, macHostLogin} from './acceptance-mac-host.ts';
import {windowsHostBlock} from './acceptance-windows-host.ts';
import {
  isMainModule,
  REPOSITORY_ROOT,
  resolveBinary,
  sortedEntries,
} from './repository.ts';
import {scriptTextOf} from './script-file.ts';

/** How many times the run folder's removal tries again on a Windows lock, and the wait between two tries. */
const RUN_FOLDER_REMOVE_RETRIES = 10;
const RUN_FOLDER_REMOVE_DELAY_MILLISECONDS = 500;

/** The port mapping and the real runner, re-exported for the tests. */
export {mappedPort} from './acceptance-run.ts';
export {runCommand} from './command-runner.ts';
export type {CommandResult} from './command-runner.ts';

/**
 * How long the run waits before a launch whose resolve must find no live helper: the extension's helper outlives
 * its last window by HELPER_GRACE_MILLISECONDS (packages/remote-ssh/src/pipeline/bounds.ts), so the run waits the
 * grace out instead of reaching into the run's helpers. A row in acceptance.test.ts keeps this equal to the
 * extension's constant.
 */
export const FRESH_RESOLVE_WAIT_MILLISECONDS = 5000;

/**
 * The script every ports launch answers from: dismiss the connect's dialog and its pick of actions. A connected
 * case never asks them.
 */
const DIALOG_SCRIPT = [
  {surface: 'failureDialog', match: '"', answer: 'dismiss'},
  {surface: 'mitigationPick', match: 'Pick an action', answer: 'dismiss'},
];

/** The editor a run uses: VS Code at the floor of ADR-0007, or the pinned VSCodium Insiders. */
export type EditorChoice = 'vscode' | 'vscodium';

/** The VSCodium build the VSCodium run uses: an exact tag, never "latest". */
export const VSCODIUM_RELEASE = {
  tagName: '1.140.06829-insider',
  repository: 'VSCodium/vscodium-insiders',
  /**
   * The release assets' sha256, by `<os>-<arch>` of the client, as the digests of the assets of the tag's release on
   * GitHub (gh api repos/VSCodium/vscodium-insiders/releases/tags/<tag>; the linux ones re-verified against the
   * downloaded archives).
   */
  sha256: {
    'linux-x64':
      '7d8779cb07f5dd66810a94a45855d0ffbe5c286ffddbb88f8ecdca6b63a6813f',
    'linux-arm64':
      'e0ad855b10ec0928f8f832bbf9d12536918b6ecb8cec4600431654ff27a72c37',
    'darwin-x64':
      'faa2b47908666e22e5a954fb779edbbe399de8c04778c3d57722734f882286f5',
    'darwin-arm64':
      '96ebfe8c654e42a359c60d2141200022dbd82d54842ae9091bd800f24345af8e',
    'win32-x64':
      '5fdd3aa13aa926d735fdf2102b07b0c520a7782ce5fcd06b632c99f2152b926a',
  },
} as const;

/** The release asset of one platform, and the editor's executable it unpacks into, inside the unpack folder. */
export interface VscodiumBuild {
  /** The release asset's file name at the pinned tag. */
  asset: string;
  /** The editor's executable, inside the unpack folder. */
  executable: string;
}

/**
 * The VSCodium builds the harness can start, by the client's `<os>-<arch>`: the tag's release asset for each, and the
 * executable inside what it unpacks to. The macOS binary of the build is named after the product, measured in the
 * bundle; the Windows executable is the build's `VSCodium - Insiders.exe`, measured in the release's central directory.
 */
export const VSCODIUM_PLATFORMS: Readonly<Record<string, VscodiumBuild>> = {
  'linux-x64': {
    asset: `VSCodium-linux-x64-${VSCODIUM_RELEASE.tagName}.tar.gz`,
    executable: 'codium-insiders',
  },
  'linux-arm64': {
    asset: `VSCodium-linux-arm64-${VSCODIUM_RELEASE.tagName}.tar.gz`,
    executable: 'codium-insiders',
  },
  'darwin-x64': {
    asset: `VSCodium-darwin-x64-${VSCODIUM_RELEASE.tagName}.zip`,
    executable: 'VSCodium - Insiders.app/Contents/MacOS/VSCodium - Insiders',
  },
  'darwin-arm64': {
    asset: `VSCodium-darwin-arm64-${VSCODIUM_RELEASE.tagName}.zip`,
    executable: 'VSCodium - Insiders.app/Contents/MacOS/VSCodium - Insiders',
  },
  'win32-x64': {
    asset: `VSCodium-win32-x64-${VSCODIUM_RELEASE.tagName}.zip`,
    executable: 'VSCodium - Insiders.exe',
  },
};

/** The download address of a release asset at the pinned tag. */
export function releaseAssetUrlOf(asset: string): string {
  return `https://github.com/${VSCODIUM_RELEASE.repository}/releases/download/${VSCODIUM_RELEASE.tagName}/${asset}`;
}

/** The packages whose VSIX files are installed into the editor under test, by their extension id. */
const EXTENSIONS_UNDER_TEST = new Map([
  ['remote-oss.remote-ssh', 'remote-ssh'],
  ['remote-oss.remote-ssh-edit', 'remote-ssh-edit'],
]);

/**
 * The variables the harness passes to the extension host. `REMOTE_OSS_ACCEPTANCE` is the one switch with which a
 * package installs its harness adapters (dialogs answered from a script, the log readable by the tests); a user's
 * editor never sets it.
 */
export interface HarnessVariables {
  REMOTE_OSS_ACCEPTANCE: '1';
  /**
   * The launches of a hostless run, joined by commas: the run has no SSH host, so none of the host's variables below
   * (tools/acceptance-hostless.ts's HOST_VARIABLES); a run with a host has none of this (#4465).
   */
  HARNESS_HOSTLESS?: string;
  /** The ssh_config whose `Host harness` reaches the container. */
  HARNESS_SSH_CONFIG?: string;
  /** The container id, for `docker exec` checks on the host. */
  HARNESS_CONTAINER?: string;
  /**
   * The container ids of the run's hosts of other bases, as JSON from base to id: one per base that a launch of the run
   * connects to (`hostBase`), when there is one.
   */
  HARNESS_HOST_CONTAINERS?: string;
  /** The host's address on the run network, which the `routed` alias names; a route cut is scoped to it. */
  HARNESS_ROUTED_ADDRESS?: string;
  /** The run's folder: user data, extensions, keys. */
  HARNESS_RUN_FOLDER: string;
  /** The run's folder of stand-in programs, first on the PATH of every launch and empty until a row writes into it. */
  HARNESS_PATH_EXTRA: string;
  /** The run's id, which every Docker object of the run carries in its run label. */
  HARNESS_RUN_ID: string;
  /** The run's dev container image tag, when a launch of the run installs Dev Containers; VSCodium run only. */
  HARNESS_DEVCONTAINER_IMAGE?: string;
  /** The engine CLI the extension drives instead of `docker`, when a chosen launch names one. */
  HARNESS_ENGINE?: 'podman';
  /** The name that engine lists the run's dev container image under, once loaded into its storage. */
  HARNESS_ENGINE_IMAGE?: string;
  /** The address (`host:port`) of the run's registry, when a chosen launch asks for one; VSCodium run only. */
  HARNESS_REGISTRY?: string;
  /** The `wsl` launch's distros by role (installed, wsl2, wsl1) as JSON, when a chosen launch asks for them. */
  HARNESS_WSL_DISTROS?: string;
  /** The path of the pinned OpenSSH client's `ssh`, for a run with a launch that asks for it. */
  HARNESS_SSH_CLIENT?: string;
  /** The run's registry as its templates' ids name it (`localhost:<port>`), when a chosen launch asks for templates. */
  HARNESS_TEMPLATE_REGISTRY?: string;
  /** The URL of the run's template index on the download host, when a chosen launch asks for templates; harness-only. */
  REMOTE_OSS_TEMPLATE_INDEX?: string;
  /** The URL of the run's control manifest on the download host, when a chosen launch asks for templates; harness-only. */
  REMOTE_OSS_CONTROL_MANIFEST?: string;
  /** The file with the bare password of the host's user `harness-pw`, mode 600: a test puts it in a script entry. */
  HARNESS_PASSWORD_FILE?: string;
  /** The file with the base32 one-time-code secret of the Ubuntu 26.04 host's user `harness-2fa`, mode 600. */
  HARNESS_TOTP_FILE?: string;
  /** The VSIX files to install, separated by the path delimiter; empty when none is packaged yet. */
  HARNESS_VSIX_FILES: string;
  /** The file the scripted adapters read their script from, in the run's folder. */
  REMOTE_OSS_ACCEPTANCE_SCRIPT: string;
  /** The file the scripted adapters append their record to, in the run's folder. */
  REMOTE_OSS_ACCEPTANCE_RECORD: string;
  /** The folder the signal files of held entries live in, one per run: the harness's `signal` creates a file in it. */
  REMOTE_OSS_ACCEPTANCE_SIGNALS: string;
  /** The editor of the run. */
  HARNESS_EDITOR: EditorChoice;
  /** The file the log channel's lines are appended to, in the run's folder. */
  REMOTE_OSS_ACCEPTANCE_LOG: string;
  /** The `DOCKER_HOST` the run itself started with, which a launch may replace for its editor: the run's own engine. */
  HARNESS_ENGINE_HOST?: string;
  /** The VSCodium executable, in the VSCodium run only. */
  HARNESS_VSCODIUM_EXECUTABLE?: string;
  /** The CLI-source copy of VSCodium (`tools/acceptance-cli-editor.ts`), only when a chosen launch starts it. */
  HARNESS_CLI_EDITOR_EXECUTABLE?: string;
  /** The licence copy of VSCodium (`tools/acceptance-cli-editor.ts`), only when a chosen launch starts it. */
  HARNESS_LICENCE_EDITOR_EXECUTABLE?: string;
  /** The commit of the CLI-source copy's `product.json`, which a row compares with the one the client's CLI request names. */
  HARNESS_CLIENT_COMMIT?: string;
  /** The version of the editor the tests run on: the recorded version, or the job's for a genuine launch. */
  HARNESS_EDITOR_VERSION: string;
  /** The VS Code executable of the genuine version, only when a chosen launch starts it. */
  HARNESS_VSCODE_EXECUTABLE?: string;
  /** The version of VS Code the genuine launches run, only when a chosen launch starts it. */
  HARNESS_GENUINE_VERSION?: string;
  /** The base a container of the engine reaches the host at by its address, where one is known. */
  HARNESS_DOWNLOADS_BRIDGE?: string;
  /** The download host's bases and request log (`tools/acceptance-downloads.ts`), in the VSCodium run only. */
  HARNESS_DOWNLOADS_HTTP?: string;
  HARNESS_DOWNLOADS_HTTPS?: string;
  HARNESS_DOWNLOADS_LICENSED?: string;
  HARNESS_DOWNLOADS_LOCAL?: string;
  HARNESS_DOWNLOADS_LOG?: string;
  /** The base a WSL 2 distro reaches the host at over HTTP, on a Windows run only; a WSL 1 distro uses HARNESS_DOWNLOADS_LOCAL. */
  HARNESS_DOWNLOADS_DISTRO_BASE?: string;
  /** The run's download host certificate file, and the address of the fixture Feature tarball it serves on the runner's `localhost`. */
  HARNESS_DOWNLOADS_CERTIFICATE?: string;
  HARNESS_FEATURE_TARBALL_URL?: string;
  /** The run's own ssh-agent, named for every launch's processes, and its socket for the tests; VSCodium run only. */
  SSH_AUTH_SOCK?: string;
  HARNESS_AGENT_SOCKET?: string;
  HARNESS_OTHER_AGENT_SOCKET?: string;
  /** The file with the bare passphrase of the run's passphrase key, mode 600; VSCodium run only. */
  HARNESS_PASSPHRASE_FILE?: string;
}

/** The variables of the run's SSH host, or those of a hostless run, which name its launches instead (#4465). */
type HostVariables = Pick<
  HarnessVariables,
  | 'HARNESS_HOSTLESS'
  | 'HARNESS_SSH_CONFIG'
  | 'HARNESS_CONTAINER'
  | 'HARNESS_HOST_CONTAINERS'
  | 'HARNESS_ROUTED_ADDRESS'
  | 'HARNESS_PASSWORD_FILE'
  | 'HARNESS_TOTP_FILE'
>;

/** Waits the given number of milliseconds. */
export type Sleeper = (milliseconds: number) => Promise<void>;

/** The steps of a run that touch more than the run's folder: what a test replaces. */
export interface HarnessDependencies {
  command: CommandRunner;
  sleep: Sleeper;
  bundleSuite: (root: string) => Promise<void>;
  /** The command line of the editor's CLI at the version under test, downloading the editor when it is missing. */
  editorCli: () => Promise<string>;
  /** The VSCodium executable at the pinned release, downloading and unpacking it when it is missing. */
  vscodiumExecutable: () => Promise<string>;
  /**
   * Makes the run's CLI-source copy of the VSCodium at `executable` in `runFolder`, its `product.json` naming
   * `template`, and gives the copy's executable; with a `licence`, the licence copy, which lists it too.
   */
  cliEditor: (
    executable: string,
    runFolder: string,
    template: string,
    licence?: FixtureLicence,
  ) => string;
  /** The VS Code executable of `version`, downloading the editor when it is missing. */
  vscodeExecutable: (version: string) => Promise<string>;
  /**
   * Starts test-cli with the harness variables and returns its exit code and its output; `label` picks one of the
   * configurations, and none runs the only one.
   */
  runTests: (
    root: string,
    variables: HarnessVariables,
    label?: string,
  ) => Promise<AttemptResult>;
  /** Packages the window agent into a VSIX in the run's folder and returns the file. */
  windowAgentVsix: (root: string, runFolder: string) => Promise<string>;
  /** Packages the fixture language pack for a language and gives its VSIX file. */
  languagePackVsix: (
    root: string,
    runFolder: string,
    language: string,
  ) => string;
  /** Runs a launch with no runner: the editor started plainly, and the Node tests against it. */
  runPlain: (
    root: string,
    variables: HarnessVariables,
    launch: Launch,
  ) => Promise<AttemptResult>;
  /** Starts the run's download host in the run's folder; the VSCodium run only. */
  /**
   * Starts the download host; `earlier` says whether a launch of the run asks for the earlier release's archives, and
   * `cliArchives` whether one starts the CLI-source editor, which needs the pinned CLI archives.
   */
  startDownloads: (
    root: string,
    runFolder: string,
    earlier: boolean,
    cliArchives: boolean,
    cliStandIn: boolean,
    macHost: boolean,
  ) => Promise<RunDownloads>;
  /** Starts the run's own ssh-agent on `socket`, with no askpass of its own; the VSCodium run only. */
  startAgent: (socket: string) => Started;
  /** Starts the run's registry for a launch that asks for one; the VSCodium run only. */
  startRegistry: (runId: string) => Promise<RunRegistry>;
  /** Starts the run's Kubernetes cluster for a launch that asks for one, its pod on the run's dev container image. */
  startCluster: (
    runId: string,
    runFolder: string,
    image: string | undefined,
  ) => Promise<RunCluster>;
  /** The VSIX file of each pinned extension of `extensionIds`, by id, from the run's download cache (tools/acceptance-pinned-extensions.ts). */
  pinnedExtensions: (
    extensionIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** Imports the run's own WSL distros for a launch that asks for them, on a Windows client only. */
  prepareWslDistros: (
    runId: string,
    runFolder: string,
  ) => Promise<RunWslDistros>;
  /** The pinned OpenSSH client's path, built once (tools/install-openssh), for a launch with `sshClient: 'pinned'`. */
  pinnedSshClient: () => string;
  /** The `winhost` block of the run's ssh_config for the Windows SSH host of the platform workflow, on a Windows client only. */
  windowsHostBlock: (runFolder: string) => Promise<string>;
  /** The `mac-self` block of the run's ssh_config for the client's own sshd, on a macOS client only. */
  macHostBlock: typeof macHostBlock;
  /** Logs in to `mac-self` through the run's ssh_config at `configFile`, and throws with ssh's verbose lines when it is refused. */
  macHostLogin: typeof macHostLogin;
  /** Publishes the run's templates into the registry at `address` and writes the run's index; the run's dev container image names its `mini` template; gives the templates' registry. */
  prepareTemplates: (
    root: string,
    runFolder: string,
    address: string,
    devContainerImage: string | undefined,
  ) => Promise<string>;
}

/** How long the run waits for sshd to accept the first connection, in attempts half a second apart. */
const READY_ATTEMPTS = 40;

const READY_INTERVAL = 500;

/** How long one ssh attempt may take before it counts as failed. */
const READY_ATTEMPT_MILLISECONDS = 12_000;

/** The password account behind an OpenSSH ControlMaster of the given mode, its socket `socket` in `controlFolder`. */
function masterAlias(
  name: string,
  mode: string,
  socket: string,
  port: number,
  runFolder: string,
  controlFolder: string,
): string[] {
  return accountAlias(name, 'harness-pw', port, runFolder, [
    ...PASSWORD_LINES,
    `ControlMaster ${mode}`,
    `ControlPath ${path.posix.join(controlFolder, socket)}`,
    'ControlPersist 600',
  ]);
}

/** The run's ControlMaster aliases, each with its mode and the name of its socket. */
const MASTER_ALIASES = [
  ['master', 'auto', 'cm-%C'],
  ['master-ask', 'ask', 'cm-ask-%C'],
  ['master-yes', 'yes', 'cm-yes-%C'],
  ['master-autoask', 'autoask', 'cm-autoask-%C'],
] as const;

/** The run's ControlMaster aliases, none on Windows, whose OpenSSH has no ControlMaster. */
function masterAliases(
  port: number,
  runFolder: string,
  controlFolder: string,
  platform: NodeJS.Platform,
): string[] {
  return platform === 'win32'
    ? []
    : MASTER_ALIASES.flatMap(([name, mode, socket]) =>
        masterAlias(name, mode, socket, port, runFolder, controlFolder),
      );
}

/**
 * The container ids of the run's hosts of other bases, by base, from `HARNESS_HOST_CONTAINERS`; none when it is unset.
 */
export function baseContainersOf(
  environment: Readonly<Record<string, string | undefined>>,
): Partial<Record<HostBase, string>> {
  const named = environment.HARNESS_HOST_CONTAINERS;
  return named === undefined
    ? {}
    : (JSON.parse(named) as Partial<Record<HostBase, string>>);
}

/**
 * What the rows of a launch on a host of another base see in place of the run's own host: that host's container and
 * ssh_config, and its base; nothing for a launch on the harness host.
 */
export function hostBaseVariables(
  launch: Launch,
  environment: Readonly<Record<string, string | undefined>>,
  runFolder: string,
): Record<string, string> {
  return launch.hostBase === undefined
    ? {}
    : {
        HARNESS_CONTAINER: baseContainersOf(environment)[launch.hostBase] ?? '',
        HARNESS_SSH_CONFIG: sshConfigOf(runFolder, launch.hostBase),
        HARNESS_HOST_BASE: launch.hostBase,
      };
}

/**
 * The ProxyCommand of `proxy-ask-terminal`, which asks `Proceed? ` on the terminal ssh runs in before the handshake and
 * then relays to the host's port: a `bash` over `/dev/tty` and `/dev/tcp`; on a Windows client, which has none of them,
 * the Node program of the harness on the console.
 */
function askingProxy(port: number, platform: NodeJS.Platform): string {
  if (platform === 'win32') {
    return `"${sshConfigPath(process.execPath, platform)}" "${sshConfigPath(path.join(import.meta.dirname, 'proxy-ask-relay.ts'), platform)}" ${String(port)}`;
  }
  return `bash -c 'printf "Proceed? " >/dev/tty && read answer </dev/tty && exec 3<>/dev/tcp/127.0.0.1/${String(port)} && { cat <&3 & exec cat >&3; }'`;
}

/** The ssh_config of the run's host of `base`: the run's own for Alpine's host, `ssh_config-<base>` beside it otherwise. */
export function sshConfigOf(
  runFolder: string,
  base: HostBase = 'alpine',
): string {
  return path.join(
    runFolder,
    base === 'alpine' ? 'ssh_config' : `ssh_config-${base}`,
  );
}

/**
 * The ssh_config of the run: `Host harness` with the run's key, its own known-hosts file and no agent; three
 * aliases that fail for the failure rows: `refused` (a closed port), `nowhere` (a name that never resolves, RFC 6761)
 * and `stranger` (the harness host with an empty known-hosts file, so its key is unknown); `harness-second` (a second alias of the harness account on the same host, for two windows of two aliases); `jumped` (the harness account through the harness host as a `ProxyJump`); `routed` (the harness
 * account at the host's own address on the run network, which a route cut makes unreachable or silent); `changedkey` (the
 * harness host whose known-hosts file pins another key, so ssh finds the key changed); `noforward-key` (the harness account
 * with a key whose authorized_keys line carries `no-port-forwarding`); and the aliases of the
 * host's other accounts: `password` (login by password only), `password-retry` (the password-only account that asks again after a wrong password, three prompts, so that ssh's refusal names `password`) and `proxy-ask-terminal` (the same for a login terminal, which answers it) and `proxy-ask` (the password account behind a ProxyCommand that asks on the terminal), `held` (the harness account behind a ProxyCommand that never connects, so a connect stays in flight), `password-ask` (the same account whose host key is
 * asked, against its own known-hosts file a test deletes to make the key unknown again), `noforward` (TCP
 * forwarding refused), `nosocket` (stream-local forwarding refused), `noall` (all forwarding refused), `mute` (a login shell that does not answer), `harness-fish` (a login shell that is fish), `readonly` (a server data folder that exists
 * and cannot be written) and `master` and `master-ask` (the password account behind a ControlMaster); and `agentfwd`,
 * `agentfwd-off` and `x11fwd`, the harness account forwarding the run's agent at `agentSocket` and X11, and
 * `agentfwd-tmpdir` and `agentfwd-notmp`, forwarding it for an account whose login shell sets TMPDIR (the Alpine host's)
 * and for one that may not create links in /tmp (the Ubuntu 26.04 host's); three for the
 * authority rows: `badkey` (a key the host does not accept), `blackhole` (an address that is never routed) and
 * `127.0.0.2` (the loopback name that reaches the host with a refused key, the port coming from the authority). The
 * sockets of the ControlMaster aliases are in `controlFolder`. On Windows (`platform`) its paths have forward slashes
 * and it has no ControlMaster alias.
 */
export function harnessSshConfig(
  port: number,
  runFolder: string,
  agentSocket: string,
  routedAddress: string,
  controlFolder = runFolder,
  platform: NodeJS.Platform = process.platform,
): string {
  const folder = sshConfigPath(runFolder, platform);
  const agent = sshConfigPath(agentSocket, platform);
  const harnessLines = [
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  StrictHostKeyChecking accept-new',
    '  BatchMode yes',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts')}`,
  ];
  return [
    'Host harness',
    ...harnessLines,
    '',
    'Host 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  StrictHostKeyChecking accept-new',
    '  BatchMode yes',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts')}`,
    '',
    'Host refused',
    '  HostName 127.0.0.1',
    '  Port 9',
    '  BatchMode yes',
    '',
    'Host nowhere',
    '  HostName nowhere.invalid',
    '  BatchMode yes',
    '',
    'Host stranger',
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  StrictHostKeyChecking ask',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts_stranger')}`,
    '',
    'Host harness-second',
    ...harnessLines,
    '',
    'Host routed',
    `  HostName ${routedAddress}`,
    '  Port 22',
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  StrictHostKeyChecking accept-new',
    '  BatchMode yes',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts_routed')}`,
    '',
    // The harness account reached through the harness host as a jump host: the target is the host's own sshd, at the port it listens on inside.
    'Host jumped',
    '  HostName 127.0.0.1',
    '  Port 22',
    '  User harness',
    '  ProxyJump harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    '  StrictHostKeyChecking accept-new',
    '  BatchMode yes',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts_jumped')}`,
    '',
    // The run's key against a known-hosts file that pins another key for the host: ssh finds the host key changed and,
    // as StrictHostKeyChecking is off, connects with password and keyboard-interactive login and every forward disabled.
    `Host ${CHANGED_KEY_ALIAS}`,
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
    '  IdentitiesOnly yes',
    '  IdentityAgent none',
    `  HostKeyAlias ${CHANGED_KEY_ALIAS}`,
    '  StrictHostKeyChecking no',
    '  BatchMode yes',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${sshConfigPath(changedKeyHostsFile(runFolder), platform)}`,
    '',
    ...accountAlias('password', 'harness-pw', port, folder, PASSWORD_LINES),
    // The Ubuntu 26.04 host's keyboard-interactive accounts: a password and a one-time code, a forced change, and a
    // question the extension doesn't recognise before the password.
    ...accountAlias('twofactor', 'harness-2fa', port, folder, KBD_LINES),
    ...accountAlias('expired', 'harness-expired', port, folder, KBD_LINES),
    ...accountAlias('ask-odd', 'harness-odd', port, folder, KBD_LINES),
    // The password account with ssh's default of three password prompts, so that a wrong password is asked again.
    ...accountAlias('password-retry', 'harness-pwonly', port, folder, [
      'PubkeyAuthentication no',
      'PreferredAuthentications password',
      'NumberOfPasswordPrompts 3',
    ]),
    // The same ProxyCommand for a login terminal, which a user answers there; it asks before the handshake, and the host sets no ConnectTimeout, so the setting's is the wait.
    'Host proxy-ask-terminal',
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness-pw',
    '  IdentityAgent none',
    '  StrictHostKeyChecking accept-new',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts_proxy-ask-terminal')}`,
    ...PASSWORD_LINES.map(line => `  ${line}`),
    `  ProxyCommand ${askingProxy(port, platform)}`,
    '',
    // The password account behind a ProxyCommand that asks on the terminal, which a window without one cannot answer.
    ...accountAlias('proxy-ask', 'harness-pw', port, folder, [
      ...PASSWORD_LINES,
      `ProxyCommand setsid bash -c 'printf "Proceed? " >/dev/tty && read answer </dev/tty && exec 3<>/dev/tcp/127.0.0.1/${String(port)} && { cat <&3 & exec cat >&3; }'`,
    ]),
    // The harness account behind a ProxyCommand that never connects, so a window on it stays at its resolve until the row ends it.
    ...accountAlias('held', 'harness', port, folder, [
      ...keyLines(folder),
      'ProxyCommand sleep 3600',
    ]),
    'Host password-ask',
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness-pw',
    '  IdentityAgent none',
    '  StrictHostKeyChecking ask',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts_password_ask')}`,
    ...PASSWORD_LINES.map(line => `  ${line}`),
    '',
    ...accountAlias(
      'noforward',
      'harness-nofwd',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias('x11-forbidden', 'harness-nox11', port, folder, [
      ...keyLines(folder),
      'ForwardX11 yes',
    ]),
    ...accountAlias(
      'nosocket',
      'harness-nosock',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias('noall', 'harness-noall', port, folder, keyLines(folder)),
    ...FORWARD_ALIASES.flatMap(([alias, user, lines]) =>
      accountAlias(alias, user, port, folder, [...keyLines(folder), ...lines]),
    ),
    ...accountAlias('mute', 'harness-mute', port, folder, keyLines(folder)),
    ...accountAlias('i686', 'harness-i686', port, folder, keyLines(folder)),
    ...accountAlias(
      'nofetch',
      'harness-nofetch',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-fish',
      'harness-fish',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-bash',
      'harness-bash',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-zsh',
      'harness-zsh',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-dash',
      'harness-dash',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-ksh',
      'harness-ksh',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-csh',
      'harness-csh',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias(
      'harness-tcsh',
      'harness-tcsh',
      port,
      folder,
      keyLines(folder),
    ),
    ...accountAlias('readonly', 'harness-ro', port, folder, keyLines(folder)),
    ...masterAliases(port, folder, controlFolder, platform),
    ...keyAlias('passkey', 'harness', port, folder, ['id_passphrase']),
    // The same alias again under other names, so that a row finds no shared connection a row before it left.
    ...passkeyCopies().flatMap(alias =>
      keyAlias(alias, 'harness', port, folder, ['id_passphrase']),
    ),
    // The passphrase key with each AddKeysToAgent value.
    ...keyAlias(
      'passkey-add-yes',
      'harness',
      port,
      folder,
      ['id_passphrase'],
      ['AddKeysToAgent yes'],
    ),
    ...keyAlias(
      'passkey-ask-yes',
      'harness',
      port,
      folder,
      ['id_passphrase'],
      ['AddKeysToAgent ask'],
    ),
    ...keyAlias(
      'passkey-ask-no',
      'harness',
      port,
      folder,
      ['id_passphrase'],
      ['AddKeysToAgent ask'],
    ),
    ...keyAlias(
      'passkey-ask-escape',
      'harness',
      port,
      folder,
      ['id_passphrase'],
      ['AddKeysToAgent ask'],
    ),
    ...keyAlias(
      'passkey-add-confirm',
      'harness',
      port,
      folder,
      ['id_passphrase'],
      ['AddKeysToAgent confirm'],
    ),
    // No usable key, each in its own way.
    ...keyAlias('nokey-missing', 'harness', port, folder, ['id_missing']),
    ...keyAlias(
      'nokey-none',
      'harness',
      port,
      folder,
      [],
      ['IdentityFile none'],
    ),
    ...keyAlias(
      'nokey-nopubkey',
      'harness',
      port,
      folder,
      ['id_second'],
      ['PubkeyAuthentication no'],
    ),
    ...keyAlias('nokey-agent-only', 'harness', port, folder, [], []),
    ...keyAlias(
      'nokey-agent-none',
      'harness',
      port,
      folder,
      [],
      ['IdentityAgent none'],
      false,
    ),
    // Several identity files and the agent.
    ...keyAlias(
      'agent-other-file',
      'harness',
      port,
      folder,
      ['id_unauthorised'],
      [],
      false,
    ),
    // The harness account with a key whose line on the host carries no-port-forwarding, though sshd allows forwarding.
    ...keyAlias('noforward-key', 'harness', port, folder, ['id_noportfwd']),
    // The harness account with a RequestTTY of its own.
    ...['force', 'yes', 'no'].flatMap(request =>
      keyAlias(
        `pty-${request}`,
        'harness',
        port,
        folder,
        ['id_ed25519'],
        ['BatchMode yes', 'IdentityAgent none', `RequestTTY ${request}`],
      ),
    ),
    ...keyAlias('several-files', 'harness', port, folder, [
      'id_missing',
      'id_passphrase_stranger',
      'id_second',
    ]),
    ...keyAlias('passkey-then-second', 'harness', port, folder, [
      'id_passphrase',
      'id_second',
    ]),
    ...keyAlias('loosekey', 'harness', port, folder, ['id_loose']),
    ...keyAlias('certonly', CERTIFIED_PRINCIPAL, port, folder, [
      'id_certified',
    ]),
    ...keyAlias('certpass', CERTIFIED_PRINCIPAL, port, folder, ['id_certpass']),
    // The agent named by a variable of the editor's environment, set or not (no key file of its own).
    ...keyAlias(
      'agent-var-set',
      'harness',
      port,
      folder,
      [],
      ['IdentityAgent $HARNESS_AGENT_SOCKET'],
      false,
    ),
    ...keyAlias(
      'agent-var-unset',
      'harness',
      port,
      folder,
      [],
      ['IdentityAgent $HARNESS_NO_SUCH_VARIABLE'],
      false,
    ),
    ...keyAlias('certonly-nocert', CERTIFIED_PRINCIPAL, port, folder, [
      'id_second',
    ]),
    // Two aliases, so the window with the setting off finds no connection, and no stored plan, of the other.
    ...['agentfwd', 'agentfwd-off'].flatMap(alias =>
      accountAlias(
        alias,
        'harness',
        port,
        folder,
        [...keyLines(folder), `ForwardAgent ${agent}`],
        agent,
      ),
    ),
    // ForwardAgent given as no, which forwards nothing, as unset does.
    ...accountAlias('agentfwd-no', 'harness', port, folder, [
      ...keyLines(folder),
      'ForwardAgent no',
    ]),
    // The agent forwarded for an account whose login shell sets TMPDIR to a folder of its own (the Alpine host's), and
    // for one that may not create links in /tmp (the Ubuntu 26.04 host's).
    ...[
      ['agentfwd-tmpdir', 'harness-tmpdir'],
      ['agentfwd-notmp', 'harness-notmp'],
    ].flatMap(([alias, user]) =>
      accountAlias(
        alias ?? '',
        user ?? '',
        port,
        folder,
        [...keyLines(folder), `ForwardAgent ${agent}`],
        agent,
      ),
    ),
    ...accountAlias('x11fwd', 'harness', port, folder, [
      ...keyLines(folder),
      'ForwardX11 yes',
      'ForwardX11Trusted yes',
    ]),
    // The same without the trusted request, so the server's X11 extensions are the untrusted client's. The trusted
    // request is refused in so many words: Debian's and Ubuntu's OpenSSH make `ForwardX11 yes` alone trusted.
    ...accountAlias('x11-untrusted', 'harness', port, folder, [
      ...keyLines(folder),
      'ForwardX11 yes',
      'ForwardX11Trusted no',
    ]),
    // Untrusted forwarding whose cookie expires after a minute.
    ...accountAlias('x11-timeout', 'harness', port, folder, [
      ...keyLines(folder),
      'ForwardX11 yes',
      'ForwardX11Trusted no',
      'ForwardX11Timeout 60s',
    ]),
    // A client that cannot find its xauth, so ssh forwards nothing.
    ...accountAlias('x11-noauth', 'harness', port, folder, [
      ...keyLines(folder),
      'ForwardX11 yes',
      'ForwardX11Trusted no',
      'XAuthLocation /nonexistent/xauth',
    ]),
    // ForwardX11 given only in a Match block that applies to the alias.
    ...accountAlias('x11-match', 'harness', port, folder, [
      ...keyLines(folder),
      'Match originalhost x11-match',
      'ForwardX11 yes',
      'ForwardX11Trusted yes',
    ]),
    'Host badkey',
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    '  User harness',
    `  IdentityFile ${path.posix.join(folder, 'id_unauthorised')}`,
    '  IdentitiesOnly yes',
    '  BatchMode yes',
    '  StrictHostKeyChecking accept-new',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts')}`,
    '',
    'Host blackhole',
    '  HostName 192.0.2.1',
    '  BatchMode yes',
    '',
    'Host 127.0.0.2',
    '  HostName 127.0.0.1',
    '  BatchMode yes',
    '  IdentitiesOnly yes',
    `  IdentityFile ${path.posix.join(folder, 'id_unauthorised')}`,
    '  StrictHostKeyChecking accept-new',
    `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts')}`,
    '',
  ].join('\n');
}

/**
 * One alias of the run's further keys: the named key files of the run's folder, offered alone, with the run's agent
 * left to the environment and no `BatchMode`, so that ssh may ask for a passphrase. `certonly`'s key brings its
 * `-cert.pub` beside it, which ssh offers by itself.
 */
function keyAlias(
  alias: string,
  user: string,
  port: number,
  runFolder: string,
  keyFiles: readonly string[],
  further: readonly string[] = [],
  identitiesOnly = true,
): string[] {
  return [
    `Host ${alias}`,
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    `  User ${user}`,
    ...keyFiles.map(
      file =>
        `  IdentityFile ${file.startsWith('/') ? file : path.posix.join(runFolder, file)}`,
    ),
    `  IdentitiesOnly ${identitiesOnly ? 'yes' : 'no'}`,
    ...further.map(line => `  ${line}`),
    '  StrictHostKeyChecking accept-new',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(runFolder, 'known_hosts')}`,
    '',
  ];
}

/** The lines of an alias that logs in with the account's password; `BatchMode` would refuse the prompt. */
const PASSWORD_LINES = [
  'PubkeyAuthentication no',
  'PreferredAuthentications password,keyboard-interactive',
  'NumberOfPasswordPrompts 1',
];

/** The lines of an alias whose account logs in by keyboard-interactive only, every prompt asked of the user. */
const KBD_LINES = [
  'PubkeyAuthentication no',
  'PreferredAuthentications keyboard-interactive',
];

/** The lines of an alias that logs in with the run's key and never prompts. */
function keyLines(runFolder: string): string[] {
  return [
    `IdentityFile ${path.posix.join(runFolder, 'id_ed25519')}`,
    'IdentitiesOnly yes',
    'BatchMode yes',
  ];
}

/**
 * The aliases whose configuration forwards ports: `fwd-busy` and `fwd-busy-exit` (a `LocalForward` for a port the row
 * holds, without and with `ExitOnForwardFailure`), `fwd-static` (a `LocalForward` for the host's port 8657),
 * `fwd-gateway` (`GatewayPorts yes` with a `LocalForward`), `fwd-remote` (a `RemoteForward` to a port of the client),
 * `fwd-dynamic` (a `DynamicForward`), `fwd-open` and `fwd-noopen` (a dynamic `RemoteForward` with `PermitRemoteOpen`
 * `any` and `none`, an option of the client's configuration), `fwd-clearall` (`ClearAllForwardings yes`), `fwd-exit`
 * (`ExitOnForwardFailure yes` alone), `fwd-dynamic-exit` (a `DynamicForward` for a port the row holds, with
 * `ExitOnForwardFailure yes`), and `fwd-bind-wait` and `fwd-bind-host` (no lines: the account under names no other row
 * opens, so a row reads a first connect's label). Each is the alias's name, its account and its lines.
 */
export const FORWARD_ALIASES: ReadonlyArray<
  readonly [string, string, readonly string[]]
> = [
  ['fwd-busy', 'harness', ['LocalForward 13020 127.0.0.1:8660']],
  [
    'fwd-busy-exit',
    'harness',
    ['LocalForward 13020 127.0.0.1:8660', 'ExitOnForwardFailure yes'],
  ],
  ['fwd-static', 'harness', ['LocalForward 13010 127.0.0.1:8657']],
  [
    'fwd-gateway',
    'harness',
    ['GatewayPorts yes', 'LocalForward 13001 127.0.0.1:8661'],
  ],
  ['fwd-remote', 'harness', ['RemoteForward 19000 127.0.0.1:19101']],
  ['fwd-dynamic', 'harness', ['DynamicForward 11080']],
  ['fwd-open', 'harness', ['RemoteForward 19201', 'PermitRemoteOpen any']],
  ['fwd-noopen', 'harness', ['RemoteForward 19200', 'PermitRemoteOpen none']],
  ['fwd-clearall', 'harness', ['ClearAllForwardings yes']],
  ['fwd-exit', 'harness', ['ExitOnForwardFailure yes']],
  [
    'fwd-dynamic-exit',
    'harness',
    ['DynamicForward 13030', 'ExitOnForwardFailure yes'],
  ],
  ['fwd-bind-wait', 'harness', []],
  ['fwd-bind-host', 'harness', []],
];

/**
 * One alias of the host's other accounts: the lines every one shares, its own known-hosts file, then `further`. Its
 * agent is `identityAgent`, none by default; ssh forwards no agent from an alias whose `IdentityAgent` is none.
 */
function accountAlias(
  alias: string,
  user: string,
  port: number,
  runFolder: string,
  further: readonly string[],
  identityAgent = 'none',
): string[] {
  return [
    `Host ${alias}`,
    '  HostName 127.0.0.1',
    `  Port ${String(port)}`,
    `  User ${user}`,
    `  IdentityAgent ${identityAgent}`,
    '  StrictHostKeyChecking accept-new',
    '  ConnectTimeout 10',
    `  UserKnownHostsFile ${path.posix.join(runFolder, `known_hosts_${alias}`)}`,
    ...further.map(line => `  ${line}`),
    '',
  ];
}

/**
 * The packaged VSIX files that exist under `<root>/dist` of the named packages: by default, the extensions under test.
 */
export function packagedExtensions(
  root: string,
  packages: Iterable<string> = EXTENSIONS_UNDER_TEST.values(),
): string[] {
  const folder = path.join(root, 'dist');
  if (!existsSync(folder)) {
    return [];
  }
  const packageNames = new Set(packages);
  return sortedEntries(folder)
    .filter(entry => {
      const packageName = /^(.+)-\d+\.\d+\.\d+\.vsix$/.exec(entry.name)?.[1];
      return packageName !== undefined && packageNames.has(packageName);
    })
    .map(entry => path.join(folder, entry.name));
}

/** The kernel's ephemeral port range as Linux prints it, read once per run; none where the machine has no such file. */
let ephemeralRangeText: {value: string | undefined} | undefined = undefined;

/** The text of `/proc/sys/net/ipv4/ip_local_port_range`, or undefined on a machine without it. */
function kernelEphemeralRange(): string | undefined {
  ephemeralRangeText ??= {
    value: existsSync(EPHEMERAL_RANGE_FILE)
      ? readFileSync(EPHEMERAL_RANGE_FILE, 'utf8')
      : undefined,
  };
  return ephemeralRangeText.value;
}

/** The file where Linux keeps the range of the ports it gives to outgoing connections. */
const EPHEMERAL_RANGE_FILE = '/proc/sys/net/ipv4/ip_local_port_range';

/**
 * The editor's user settings of a launch, in its user-data folder: the extensions under test read the harness's
 * ssh_config, which a hostless run has none of (#4465), and `extra` is the launch's own settings. With a launch, the
 * same bytes go to `<run folder>/<label>-settings.json`, so a row compares the file the editor read with the one its
 * launch got. The launch's `settingsTail` is text put after the last member with no comma before it: a syntax error,
 * after members the editor still reads.
 */
export function writeUserSettings(
  runFolder: string,
  configFile: string | undefined,
  extra: Readonly<Record<string, unknown>> = {},
  launch?: Launch,
  ephemeral: string | undefined = kernelEphemeralRange(),
): void {
  // Only the harness's own range is checked: a launch that sets a range of its own does it to test the setting.
  const problem =
    extra[WINDOW_PORT_RANGE_SETTING] === WINDOW_PORT_RANGE &&
    ephemeral !== undefined
      ? windowPortRangeProblem(WINDOW_PORT_RANGE, ephemeral)
      : undefined;
  if (problem !== undefined) {
    throw new Error(`${launch?.label ?? 'the run'}: ${problem}`);
  }
  const tail = launch?.settingsTail;
  const written = JSON.stringify(
    {
      ...(configFile === undefined
        ? {}
        : {'remote.SSH.configFile': configFile}),
      ...extra,
    },
    null,
    2,
  );
  const bytes =
    tail === undefined
      ? `${written}\n`
      : `${written.slice(0, -2)}\n  ${tail}\n}\n`;
  const folder = path.join(userDataFolderOf(runFolder, launch), 'User');
  mkdirSync(folder, {recursive: true});
  writeFileSync(path.join(folder, 'settings.json'), bytes);
  if (launch !== undefined) {
    writeFileSync(path.join(runFolder, `${launch.label}-settings.json`), bytes);
  }
}

/**
 * Waits until the host accepts SSH: each attempt is ended by its own timeout and counts as failed, and after the last
 * attempt the host's own error is thrown.
 */
export async function waitForHost(
  dependencies: HarnessDependencies,
  configFile: string,
): Promise<void> {
  for (let attempt = 1; attempt <= READY_ATTEMPTS; attempt++) {
    const result = dependencies.command(
      'ssh',
      ['-F', configFile, 'harness', 'true'],
      READY_ATTEMPT_MILLISECONDS,
    );
    if (result.status === 0) {
      return;
    }
    if (attempt === READY_ATTEMPTS) {
      throw new Error(`the host did not accept SSH: ${result.stderr.trim()}`);
    }
    await dependencies.sleep(READY_INTERVAL);
  }
}

/**
 * Prepares the host and the run's folder and returns the harness variables. The caller removes the container and
 * the folder through `tearDown`, also when this throws after the container started.
 */
/** One install of a run: the files put into a folder with the CLI of the editor the folder's launches start. */
export interface Install {
  folder: string;
  files: string[];
  client: 'vscodium' | 'vscode';
}

/**
 * The installs of a run: the run's VSIX files into the run's extensions folder, and for each launch with extensions of
 * its own, the same files, the packaged VSIX of each of its own extensions and the file of each of its pinned ones
 * (`pinnedFiles`, by id) into the launch's folder. A launch that starts VS Code has its folder installed with VS Code's
 * CLI. A pinned extension without a file is refused.
 */
export function installsOf(
  root: string,
  runFolder: string,
  vsixFiles: readonly string[],
  launches: readonly Launch[],
  pinnedFiles: ReadonlyMap<string, string> = new Map(),
): Install[] {
  return [
    {
      folder: extensionsFolderOf(runFolder),
      files: [...vsixFiles],
      client: 'vscodium',
    },
    ...launches.flatMap((launch): Install[] => {
      if (launch.kind !== 'plain') {
        return [];
      }
      if (
        launch.client === undefined &&
        launch.withExtensions === undefined &&
        launch.pinnedExtensions === undefined
      ) {
        return [];
      }
      return [
        {
          folder: extensionsFolderOf(runFolder, launch),
          files: [
            ...vsixFiles,
            ...packagedExtensions(
              root,
              (launch.withExtensions ?? []).flatMap(
                extensionId => LAUNCH_EXTENSIONS.get(extensionId) ?? [],
              ),
            ),
            ...(launch.languagePack === undefined
              ? []
              : [languagePackVsixOf(runFolder, launch.languagePack)]),
            ...(launch.pinnedExtensions ?? []).map(extensionId =>
              pinnedFileIn(pinnedFiles, extensionId, launch.label),
            ),
          ],
          client: launch.client ?? 'vscodium',
        },
      ];
    }),
  ];
}

/** The file of the pinned extension `extensionId` in `pinnedFiles`, which the launch `label` installs; one the run has none of is refused. */
function pinnedFileIn(
  pinnedFiles: ReadonlyMap<string, string>,
  extensionId: string,
  label: string,
): string {
  const file = pinnedFiles.get(extensionId);
  if (file === undefined) {
    throw new Error(
      `launch ${label} installs ${extensionId}, but the run fetched no file for it`,
    );
  }
  return file;
}

/** The pinned extensions the launches of `chosen` install, each id once. */
export function pinnedExtensionsOf(chosen: readonly Launch[]): string[] {
  return [
    ...new Set(
      chosen.flatMap(launch =>
        launch.kind === 'plain' ? (launch.pinnedExtensions ?? []) : [],
      ),
    ),
  ];
}

async function prepare(
  root: string,
  dependencies: HarnessDependencies,
  runFolder: string,
  started: string[],
  editor: EditorChoice,
  stops: Array<() => Promise<void>>,
  launchEnds: Array<(launch: Launch) => Promise<void>>,
  chosen: readonly Launch[],
  genuineVersion: string,
): Promise<HarnessVariables> {
  const {command} = dependencies;
  function step<Value>(
    name: string,
    work: () => Promise<Value> | Value,
  ): Promise<Value> {
    return timedStep(name, PREPARE_STEP_MILLISECONDS, work);
  }
  const runId = acceptanceRunId(process.env, process.pid);
  console.log(
    `acceptance: the environment names the search path ${pathKeysOf(process.env).join(', ') || '(nothing)'}`,
  );
  const podman = chosen.some(launch => launch.engine === 'podman');
  if (podman) {
    requirePodman(command);
  }
  // A run made only of hostless launches reaches no host: it starts none, nor the download host that serves one and the
  // engine's containers, nor the dev container image (#4465).
  const hostless = hostlessRun(chosen);
  const downloads =
    editor === 'vscodium' && !hostless
      ? await step('the download servers', () =>
          dependencies.startDownloads(
            root,
            runFolder,
            chosen.some(launch => launch.earlierServerArchive === true),
            chosen.some(startsPinnedCliEditor),
            chosen.some(startsStandInCliEditor),
            chosen.some(launch => launch.macHost === true),
          ),
        )
      : undefined;
  if (downloads !== undefined) {
    stops.push(() => downloads.stop());
  }
  const keys =
    editor === 'vscodium' ? makeRunKeys(command, runFolder) : undefined;
  const agentSocket = agentSocketPath(runFolder);
  if (editor === 'vscodium') {
    const agent = dependencies.startAgent(agentSocket);
    stops.push(() => agent.stop());
  }
  // Its variables name its launches in place of a host, and its settings name no ssh_config.
  const hostVariables = hostless
    ? {[HOSTLESS_VARIABLE]: chosen.map(launch => launch.label).join(',')}
    : await startRunHost();
  if (hostless) {
    writeUserSettings(runFolder, undefined);
  }

  /** Starts the run's SSH host and a host of each other base its launches connect to, and gives their variables. */
  async function startRunHost(): Promise<HostVariables> {
    const host = startHostContainer(command, root, runId, runFolder, [
      ...(downloads === undefined
        ? []
        : downloadHostArguments(downloads.containerAddress)),
      ...(keys?.hostArguments ?? []),
    ]);
    started.push(host.container);
    const port = host.port;
    const routedAddress = connectRunNetwork(command, runId, host.container);
    const configFile = sshConfigOf(runFolder);
    writeFileSync(
      configFile,
      harnessSshConfig(
        port,
        runFolder,
        agentSocket,
        routedAddress,
        controlFolderOf(runFolder),
      ),
    );
    if (chosen.some(launch => launch.windowsHost === true)) {
      appendFileSync(
        configFile,
        await dependencies.windowsHostBlock(runFolder),
      );
    }
    if (chosen.some(launch => launch.macHost === true)) {
      appendFileSync(
        configFile,
        await dependencies.macHostBlock(
          process.env,
          process.platform,
          path.join(runFolder, 'known_hosts'),
        ),
      );
      dependencies.macHostLogin(configFile);
    }
    writeUserSettings(runFolder, configFile);
    await step('the host answering', () =>
      waitForHost(dependencies, configFile),
    );
    // A launch whose window connects to a host of another base gets that host beside the run's, one per base, with the
    // same key and password, the same download names and its own ssh_config.
    const baseHosts: Partial<Record<HostBase, string>> = {};
    for (const base of HOST_BASE_VARIANTS.filter(variant =>
      chosen.some(launch => launch.hostBase === variant),
    )) {
      const baseHost = startHostContainer(
        command,
        root,
        runId,
        runFolder,
        [
          ...(downloads === undefined
            ? []
            : downloadHostArguments(downloads.containerAddress)),
          ...(keys?.hostArguments ?? []),
        ],
        base,
      );
      started.push(baseHost.container);
      for (const line of baseHost.aptFetchLines) {
        console.log(`acceptance: host ${base}: ${line}`);
      }
      baseHosts[base] = baseHost.container;
      const baseConfig = sshConfigOf(runFolder, base);
      writeFileSync(
        baseConfig,
        harnessSshConfig(
          baseHost.port,
          runFolder,
          agentSocket,
          connectRunNetwork(command, runId, baseHost.container),
          controlFolderOf(runFolder),
        ),
      );
      await step(`the ${base} host answering`, () =>
        waitForHost(dependencies, baseConfig),
      );
    }
    return {
      HARNESS_SSH_CONFIG: configFile,
      HARNESS_CONTAINER: host.container,
      ...(Object.keys(baseHosts).length === 0
        ? {}
        : {HARNESS_HOST_CONTAINERS: JSON.stringify(baseHosts)}),
      HARNESS_ROUTED_ADDRESS: routedAddress,
      HARNESS_PASSWORD_FILE: host.passwordFile,
      HARNESS_TOTP_FILE: host.totpFile,
    };
  }
  await step('the suite bundle', () => dependencies.bundleSuite(root));
  const vscodium =
    editor === 'vscodium'
      ? await step('the VSCodium executable', () =>
          dependencies.vscodiumExecutable(),
        )
      : undefined;
  const cliEditor =
    vscodium === undefined ||
    downloads === undefined ||
    !chosen.some(startsCliEditor)
      ? undefined
      : dependencies.cliEditor(
          vscodium,
          runFolder,
          `${cliBaseOf(downloads.variables, chosen)}${CLI_TEMPLATE_PATH}`,
        );
  // The licence copy names the client's loopback, where the client itself reaches the download host, for its template
  // and its terms alike; no CLI archive is ever fetched from it.
  const licenceBase =
    downloads === undefined
      ? ''
      : (downloads.variables.HARNESS_DOWNLOADS_LOCAL ??
        downloads.variables.HARNESS_DOWNLOADS_HTTP ??
        '');
  const licenceUrl = `${licenceBase}${FIXTURE_LICENCE_PATH}`;
  const licenceProblem = licenceUrlProblem(licenceUrl, licenceBase);
  if (chosen.some(startsLicenceEditor) && licenceProblem !== undefined) {
    throw new Error(licenceProblem);
  }
  const licenceEditor =
    vscodium === undefined ||
    downloads === undefined ||
    !chosen.some(startsLicenceEditor)
      ? undefined
      : dependencies.cliEditor(
          vscodium,
          runFolder,
          `${licenceBase}${CLI_TEMPLATE_PATH}`,
          {lines: FIXTURE_LICENCE_LINES, url: licenceUrl},
        );
  const nameProblem =
    cliEditor === undefined || !chosen.some(startsStandInCliEditor)
      ? undefined
      : standInNameProblem(cliEditor);
  if (nameProblem !== undefined) {
    throw new Error(nameProblem);
  }
  // The CLI-source copy's commit, or the editor's own for a VSCodium run: the window's rows and the cases' host
  // setup name it as the commit the server installs under.
  const clientCommit =
    cliEditor !== undefined
      ? commitOfEditor(cliEditor)
      : licenceEditor !== undefined
        ? commitOfEditor(licenceEditor)
        : vscodium !== undefined
          ? commitOfEditor(vscodium)
          : undefined;
  const vsixFiles = packagedExtensions(root);
  if (
    editor === 'vscodium' &&
    launchesOf(root).some(launch => launch.kind === 'plain')
  ) {
    vsixFiles.push(
      await step('the window agent package', () =>
        dependencies.windowAgentVsix(root, runFolder),
      ),
    );
  }
  // Every launch of the table gets its installs, chosen or not, so every language pack file has to exist.
  for (const launch of editor === 'vscodium' ? launchesOf(root) : []) {
    if (launch.kind === 'plain' && launch.languagePack !== undefined) {
      dependencies.languagePackVsix(root, runFolder, launch.languagePack);
    }
  }
  const vscode = chosen.some(
    launch => launch.kind === 'plain' && launch.client === 'vscode',
  )
    ? await step('the VS Code executable', () =>
        dependencies.vscodeExecutable(genuineVersion),
      )
    : undefined;
  const pinned = pinnedExtensionsOf(chosen);
  const pinnedFiles =
    pinned.length === 0
      ? new Map<string, string>()
      : await step('the pinned extensions', () =>
          dependencies.pinnedExtensions(pinned),
        );
  // A launch that starts VS Code, or installs pinned extensions, gets its install only when the run makes it.
  const installs = installsOf(
    root,
    runFolder,
    vsixFiles,
    editor === 'vscodium'
      ? launchesOf(root).filter(
          launch =>
            launch.kind !== 'plain' ||
            (launch.client === undefined &&
              launch.pinnedExtensions === undefined) ||
            chosen.some(each => each.label === launch.label),
        )
      : [],
    pinnedFiles,
  ).filter(install => install.files.length > 0);
  if (installs.length > 0) {
    const editorCommands = {
      vscodium:
        vscodium === undefined
          ? await step('the editor command line', () =>
              dependencies.editorCli(),
            )
          : vscodiumCliOf(vscodium),
      vscode:
        vscode === undefined
          ? ''
          : resolveCliPathFromVSCodeExecutablePath(vscode),
    };
    // The editor's command line writes a log session as the editor does: into the run's folder, not the user's.
    const stateBefore = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = stateFolderOf(runFolder, 'install');
    const galleryBefore = Object.keys(UNREACHABLE_GALLERY).map(
      name => [name, process.env[name]] as const,
    );
    Object.assign(process.env, UNREACHABLE_GALLERY);
    try {
      await step(
        `installing the extensions into ${String(installs.length)} folders`,
        () => {
          for (const {folder, files, client} of installs) {
            checked(
              command,
              editorCommands[client],
              [
                `--extensions-dir=${folder}`,
                `--user-data-dir=${userDataFolderOf(runFolder)}`,
                `--shared-data-dir=${path.join(runFolder, 'shared-data')}`,
                ...files.flatMap(file => ['--install-extension', file]),
              ],
              PREPARE_STEP_MILLISECONDS,
            );
          }
        },
      );
    } finally {
      if (stateBefore === undefined) {
        delete process.env.XDG_STATE_HOME;
      } else {
        process.env.XDG_STATE_HOME = stateBefore;
      }
      for (const [name, value] of galleryBefore) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, name);
        } else {
          process.env[name] = value;
        }
      }
    }
  }
  const launches = editor === 'vscodium' ? launchesOf(root) : [];
  for (const launch of launches) {
    if (launch.kind === 'plain' && launch.languagePack !== undefined) {
      registerLanguagePack(runFolder, launch, launch.languagePack);
    }
    if (
      launch.kind === 'plain' &&
      (launch.standIns !== undefined || launch.codeStandIns !== undefined)
    ) {
      writeStandIns(runFolder, launch, standInEngines(root, launch), root);
    }
  }
  const devContainerImage =
    !hostless && launches.some(needsDevContainerImage)
      ? devContainerImageFor(command, root, runId)
      : undefined;
  const registry = chosen.some(
    launch => launch.registry === true || launch.templates === true,
  )
    ? await step('the registry', () => dependencies.startRegistry(runId))
    : undefined;
  if (registry !== undefined) {
    stops.push(() => registry.stop());
  }
  const cluster = chosen.some(launch => launch.kubernetes === true)
    ? await step('the Kubernetes cluster', () =>
        dependencies.startCluster(runId, runFolder, devContainerImage),
      )
    : undefined;
  if (cluster !== undefined) {
    // The cluster's nodes are containers of the run's engine named after the cluster, without the run's label, so a
    // later launch that lists every container would list them too: the cluster goes when the last launch that asks
    // for it ends, and at the run's end only when it is still there (#5428). A delete that failed is tried again
    // there, and the launches after it still run.
    const lastLabel = chosen.findLast(
      launch => launch.kubernetes === true,
    )?.label;
    const startedCluster = cluster;
    let deleted: Promise<void> | undefined;
    function deleteCluster(): Promise<void> {
      deleted ??= startedCluster.stop().catch((error: unknown) => {
        deleted = undefined;
        throw error;
      });
      return deleted;
    }
    stops.push(deleteCluster);
    launchEnds.push(async launch => {
      if (launch.label !== lastLabel) {
        return;
      }
      try {
        await deleteCluster();
        console.log(
          `acceptance: the Kubernetes cluster is deleted after ${launch.label}, the last launch that asks for it`,
        );
      } catch (error) {
        console.error(
          `acceptance: the Kubernetes cluster could not be deleted after ${launch.label}; the run's end tries again: ${failureText(error)}`,
        );
      }
    });
  }
  const wslDistros = chosen.some(launch => launch.wslDistros === true)
    ? await step('the WSL distributions', () =>
        dependencies.prepareWslDistros(runId, runFolder),
      )
    : undefined;
  if (wslDistros !== undefined) {
    stops.push(() => wslDistros.unregister());
  }
  const sshClient = chosen.some(launch => launch.sshClient === 'pinned')
    ? dependencies.pinnedSshClient()
    : undefined;
  const templateRegistry =
    registry !== undefined && chosen.some(launch => launch.templates === true)
      ? await step('the templates', () =>
          dependencies.prepareTemplates(
            root,
            runFolder,
            registry.address,
            devContainerImage,
          ),
        )
      : undefined;
  const templateIndex = downloads?.variables.HARNESS_DOWNLOADS_LOCAL;
  const engineImage =
    podman && devContainerImage !== undefined
      ? loadImageIntoPodman(command, runId, runFolder)
      : undefined;
  return {
    REMOTE_OSS_ACCEPTANCE: '1',
    ...hostVariables,
    HARNESS_RUN_FOLDER: runFolder,
    HARNESS_PATH_EXTRA: pathExtraOf(runFolder),
    HARNESS_RUN_ID: runId,
    ...(devContainerImage === undefined
      ? {}
      : {HARNESS_DEVCONTAINER_IMAGE: devContainerImage}),
    ...(podman ? {HARNESS_ENGINE: 'podman' as const} : {}),
    ...(engineImage === undefined ? {} : {HARNESS_ENGINE_IMAGE: engineImage}),
    ...(registry === undefined ? {} : {HARNESS_REGISTRY: registry.address}),
    ...(wslDistros === undefined
      ? {}
      : {HARNESS_WSL_DISTROS: JSON.stringify(wslDistros.distros)}),
    ...(sshClient === undefined ? {} : {HARNESS_SSH_CLIENT: sshClient}),
    ...(templateRegistry === undefined || templateIndex === undefined
      ? {}
      : {
          HARNESS_TEMPLATE_REGISTRY: templateRegistry,
          REMOTE_OSS_TEMPLATE_INDEX: `${templateIndex}/templates/devcontainer-index.json`,
          REMOTE_OSS_CONTROL_MANIFEST: `${templateIndex}/control/devcontainer-control-manifest.json`,
        }),
    REMOTE_OSS_ACCEPTANCE_SCRIPT: path.join(runFolder, 'script.json'),
    REMOTE_OSS_ACCEPTANCE_RECORD: path.join(runFolder, 'record.jsonl'),
    REMOTE_OSS_ACCEPTANCE_SIGNALS: path.join(runFolder, 'signals'),
    HARNESS_VSIX_FILES: vsixFiles.join(path.delimiter),
    HARNESS_EDITOR: editor,
    REMOTE_OSS_ACCEPTANCE_LOG: path.join(runFolder, 'log.txt'),
    ...engineHostVariable(process.env),
    ...(vscodium === undefined ? {} : {HARNESS_VSCODIUM_EXECUTABLE: vscodium}),
    ...(cliEditor === undefined
      ? {}
      : {HARNESS_CLI_EDITOR_EXECUTABLE: cliEditor}),
    ...(licenceEditor === undefined
      ? {}
      : {HARNESS_LICENCE_EDITOR_EXECUTABLE: licenceEditor}),
    ...(clientCommit === undefined
      ? {}
      : {HARNESS_CLIENT_COMMIT: clientCommit}),
    HARNESS_EDITOR_VERSION: EDITOR_VERSION,
    ...(vscode === undefined
      ? {}
      : {
          HARNESS_VSCODE_EXECUTABLE: vscode,
          HARNESS_GENUINE_VERSION: genuineVersion,
        }),
    ...downloads?.variables,
    ...(keys === undefined
      ? {}
      : {
          SSH_AUTH_SOCK: agentSocket,
          HARNESS_AGENT_SOCKET: agentSocket,
          HARNESS_OTHER_AGENT_SOCKET: path.join(
            path.dirname(agentSocket),
            'other.sock',
          ),
          HARNESS_PASSPHRASE_FILE: keys.passphraseFile,
        }),
  };
}

/** The variable that names the run's own engine, from the `DOCKER_HOST` the run started with; none when it has none. */
export function engineHostVariable(environment: NodeJS.ProcessEnv): {
  HARNESS_ENGINE_HOST?: string;
} {
  const host = environment.DOCKER_HOST;
  return host === undefined || host === '' ? {} : {HARNESS_ENGINE_HOST: host};
}

/**
 * The run's dev container image: other runs' stale dev containers and images swept first, then the image built with the
 * run's labels.
 */
function devContainerImageFor(
  command: CommandRunner,
  root: string,
  runId: string,
): string {
  sweepStaleRunObjects(command, runId, Date.now() / 1000);
  return buildDevContainerImage(command, root, runId);
}

/** The `engines.vscode` of a launch's stand-ins: the one of the first extension the launch installs of its own. */
export function standInEngines(root: string, launch: Launch): string {
  const own = launch.kind === 'plain' ? launch.withExtensions?.[0] : undefined;
  const folder = own === undefined ? undefined : LAUNCH_EXTENSIONS.get(own);
  if (folder === undefined) {
    return '';
  }
  const manifest = JSON.parse(
    readFileSync(path.join(root, 'packages', folder, 'package.json'), 'utf8'),
  ) as {engines?: {vscode?: string}};
  return manifest.engines?.vscode ?? '';
}

/**
 * Copies the host extensions of the launches into the host's home folder of the user harness; a hostless run has no
 * host, so it throws on any (#4465).
 */
function prepareHost(
  command: CommandRunner,
  root: string,
  container: string | undefined,
  launches: readonly Launch[],
): void {
  for (const extension of new Set(
    runnerLaunches(launches).flatMap(launch => launch.hostExtensions ?? []),
  )) {
    if (container === undefined) {
      throw new Error(
        `the run is hostless, so it has no host for the host extension ${extension}`,
      );
    }
    const folder = hostExtensionFolder(extension);
    checked(command, 'docker', [
      'cp',
      path.join(root, 'tests', 'acceptance', extension),
      `${container}:${folder}`,
    ]);
    checked(command, 'docker', [
      'exec',
      '--user',
      'root',
      container,
      'chown',
      '-R',
      'harness:harness',
      folder,
    ]);
  }
}

/**
 * Runs a launch's host setup in order, as root, in the host container. A command that exits non-zero fails the
 * attempt with its command and its output.
 */
function runHostSetup(
  command: CommandRunner,
  container: string,
  entries: readonly HostSetupEntry[],
): void {
  for (const entry of entries) {
    const result = command('docker', [
      'exec',
      ...(entry.detach === true ? ['-d'] : []),
      '--user',
      'root',
      container,
      'sh',
      '-c',
      entry.command,
    ]);
    if (result.status !== 0) {
      // What the command printed on either stream: its own account of what it found, as portFreeCommand's is.
      const output = [result.stdout, result.stderr]
        .map(text => text.trim())
        .filter(text => text !== '')
        .join('\n');
      throw new Error(`host setup failed: ${entry.command}\n${output}`);
    }
  }
}

/**
 * Runs each launch in order and returns their exit codes. The VS Code run has one configuration and needs no label;
 * each attempt of a VSCodium launch finds the run's base settings plus the launch's own, so none inherits another's.
 * A launch with host setup runs it on its own host before each attempt (the harness host, or the host of its
 * `hostBase` in `baseContainers`), and waits the helper's grace after the launch before it, so its resolve finds no
 * live helper of the run. A launch whose rows fail is followed in the report by its failureReport. A hostless run has
 * no `configFile` and no `container`, and a launch that needs the harness host throws in it (#4465). After each
 * launch, `afterLaunch` ends what the run held for it alone, such as its Kubernetes cluster.
 */
export async function runLaunches(
  runFolder: string,
  configFile: string | undefined,
  launches: ReadonlyArray<Launch | undefined>,
  command: CommandRunner,
  container: string | undefined,
  sleep: Sleeper,
  runLaunch: (launch?: Launch) => Promise<AttemptResult>,
  beforeAttempt: (launch: Launch) => Promise<void> = () => Promise.resolve(),
  bases: Readonly<Record<string, string | undefined>> = {},
  holdPorts: PortHolder = holdClientPorts,
  report: (line: string) => void = line => {
    console.log(line);
  },
  lock: LaunchLock = NO_LOCK,
  baseContainers: Readonly<Partial<Record<HostBase, string>>> = {},
  judge: (exitCode: number, launch: Launch) => number = exitCode => exitCode,
  afterLaunch: (launch: Launch) => Promise<void> = () => Promise.resolve(),
): Promise<number[]> {
  const exitCodes: number[] = [];
  // The harness host starts with the update service's name pinned to the download host.
  let pinned = true;
  for (const launch of launches) {
    if (launch !== undefined) {
      // The line a log reader splits the run's output at: tools/flake-ledger.ts reads each launch's rows after it.
      report(`acceptance: launch ${launch.label}`);
      if (launch.kind === 'plain' && launch.pinnedExtensions !== undefined) {
        report(pinnedExtensionsLine(launch.label, launch.pinnedExtensions));
      }
    }
    if (launch?.hostSetup !== undefined) {
      // The helper of the previous launch ends HELPER_GRACE_MILLISECONDS after its window; a live one would be
      // reused by this resolve without any check, so the run waits the grace out.
      await sleep(FRESH_RESOLVE_WAIT_MILLISECONDS);
    }
    // A launch of dev containers holds the daemon's lock through all its attempts: see acceptance-lock.ts.
    const locked =
      launch !== undefined && launchGroupOf(launch) === 'containers';
    if (locked) {
      await lock.take();
    }
    try {
      const exitCode = await runAttempts(launch);
      const judged = launch === undefined ? exitCode : judge(exitCode, launch);
      exitCodes.push(judged);
      if (judged !== 0 && launch !== undefined) {
        for (const line of failureReport(
          runFolder,
          launch.label,
          launch.hostBase === undefined
            ? container
            : baseContainers[launch.hostBase],
          command,
        )) {
          report(line);
        }
      }
      if (launch !== undefined) {
        await afterLaunch(launch);
      }
    } finally {
      if (locked) {
        lock.release();
      }
    }
  }
  return exitCodes;

  /** The container of the host the launch's window connects to: the harness host, or the run's host of its base. */
  function hostContainerOf(launch: Launch): string {
    if (launch.hostBase === undefined) {
      return harnessHostOf(launch);
    }
    const based = baseContainers[launch.hostBase];
    if (based === undefined) {
      throw new Error(
        `${launch.label}: the run started no host of base ${launch.hostBase}`,
      );
    }
    return based;
  }

  /** The harness host's container, for a launch that reaches it; a hostless run has none, and its launch throws. */
  function harnessHostOf(launch: Launch): string {
    if (container === undefined) {
      throw new Error(
        `${launch.label}: the run is hostless, so it has no harness host`,
      );
    }
    return container;
  }

  /** The launch's attempts (one, or two after a hung window). */
  function runAttempts(launch: Launch | undefined): Promise<number> {
    return runWithRetry(async () => {
      // Each attempt starts from the base settings plus the launch's own, not from what a failed attempt left.
      if (launch !== undefined) {
        const wanted = launch.publisherDownloads !== true;
        if (wanted !== pinned) {
          runHostSetup(command, harnessHostOf(launch), [
            {command: updateServicePinCommand(wanted)},
          ]);
          pinned = wanted;
          report(
            `acceptance: the harness host resolves ${UPDATE_SERVICE_NAME} ${wanted ? 'to the download host' : 'through DNS'}`,
          );
        }
        if (launch.hostSetup !== undefined) {
          runHostSetup(
            command,
            hostContainerOf(launch),
            withHarnessBases(launch.hostSetup, bases),
          );
        }
        writeUserSettings(
          runFolder,
          launch.hostBase === undefined
            ? configFile
            : sshConfigOf(runFolder, launch.hostBase),
          withRunTokens(
            withHarnessBases(settingsOfLaunch(launch), bases),
            runFolder,
            runEnvironmentOf(process.env, {}).PATH ?? '',
          ),
          launch,
        );
        await beforeAttempt(launch);
      }
      const held = await holdPorts(launch?.clientListeners ?? []);
      try {
        return await runLaunch(launch);
      } finally {
        await held.release();
        // A helper that left the editor's process tree outlives the editor: the attempt stops what it started.
        stopHelpersUnder(userDataFolderOf(runFolder, launch), command);
      }
    }, report);
  }
}

/**
 * What a failed launch reads of its host in one call: its listeners and processes, then the install folder of the
 * server (`bin/<commit>`) of every account, each entry with the time it was last changed in seconds since the epoch next
 * to the time now, so that a server that was removed and one that was never installed read differently, and how old the
 * install in progress is.
 */
export const HOST_STATE_COMMAND =
  'netstat -ltn 2>&1; ps -o pid,user,args 2>&1; echo "the servers\' install folders, seconds since the epoch now: $(date +%s)"; for folder in /home/*/.*server*/bin; do [ -d "$folder" ] && echo "$folder" && { ls -la --time-style=+%s "$folder" 2>&1 || ls -la "$folder" 2>&1; }; done; true';

/** How many of the last lines of a failed launch's logs the run prints. */
export const FAILURE_LOG_LINES = 150;

/** The lines of `text` without an empty one at the end, of which the last FAILURE_LOG_LINES, each indented. */
function tailOf(text: string): {lines: string[]; count: number} {
  const all = text.split('\n').filter(line => line !== '');
  return {
    lines: all.slice(-FAILURE_LOG_LINES).map(line => `  ${line}`),
    count: all.length,
  };
}

/** The output of one command, its standard output and error, indented; what failed when it could not run. */
function stateOf(
  command: CommandRunner,
  program: string,
  programArguments: readonly string[],
): string[] {
  const result = command(program, programArguments);
  const text = `${result.stdout}${result.stderr}`;
  return [
    ...(result.status === 0 ? [] : [`  (exit ${String(result.status)})`]),
    ...tailOf(text).lines,
  ];
}

/**
 * What a launch whose rows failed leaves for the job's log, so that a connect the resolver gave up on can be read
 * there: the last lines of the log its extensions wrote (the Remote - SSH channel, the Dev Containers one and the WSL
 * terminal's copy, each when there is one), then its host's listeners, processes and server install folders and the last lines of the host's sshd log.
 */
export function failureReport(
  runFolder: string,
  label: string,
  hostContainer: string | undefined,
  command: CommandRunner,
): string[] {
  const files = launchFiles(runFolder, label);
  const logs = [
    files.logFile,
    files.containersLogFile,
    files.wslTerminalFile,
  ].flatMap(file => {
    if (!existsSync(file)) {
      return [];
    }
    const {lines, count} = tailOf(readFileSync(file, 'utf8'));
    return [
      `acceptance: ${label} failed: the last ${String(lines.length)} of the ${String(count)} lines of ${path.basename(file)}`,
      ...lines,
    ];
  });
  const host =
    hostContainer === undefined || hostContainer === ''
      ? [`acceptance: ${label} failed: no host container to read`]
      : [
          `acceptance: ${label} failed: its host's listeners, processes and server install folders`,
          ...stateOf(command, 'docker', [
            'exec',
            hostContainer,
            'sh',
            '-c',
            HOST_STATE_COMMAND,
          ]),
          `acceptance: ${label} failed: the last lines of its host's sshd log`,
          ...stateOf(command, 'docker', [
            'logs',
            '--tail',
            '30',
            hostContainer,
          ]),
        ];
  return [
    ...(logs.length === 0
      ? [`acceptance: ${label} failed: its extensions wrote no log`]
      : logs),
    ...host,
  ];
}

/**
 * Notes, for a launch, how many requests the download host had logged when it began, in
 * `<run folder>/<label>-requests-start`, so that its rows read only the requests of their own case. A run without a
 * download host notes nothing.
 */
export function markDownloadRequests(
  runFolder: string,
  label: string,
  variables: Pick<HarnessVariables, 'HARNESS_DOWNLOADS_LOG'>,
): void {
  const requestLog = variables.HARNESS_DOWNLOADS_LOG;
  if (requestLog === undefined) {
    return;
  }
  const logged = existsSync(requestLog)
    ? readFileSync(requestLog, 'utf8')
        .split('\n')
        .filter(line => line !== '').length
    : 0;
  writeFileSync(
    path.join(runFolder, `${label}-requests-start`),
    `${String(logged)}\n`,
  );
}

/**
 * How long the run waits before a client-search launch, in milliseconds: the connection helper of the launch before it
 * ends when its grace after the last window has passed (5 s, with 2 s to spare), and a live helper would be reused
 * without a check.
 */
const HELPER_GONE_MILLISECONDS = 7000;

/**
 * Runs the acceptance tests and returns the exit code for the process: the first failing run's test-cli code, or 1
 * when the harness could not be prepared. Every label runs, also after a failure.
 */
export async function runAcceptance(
  root: string,
  dependencies: HarnessDependencies,
  editor: EditorChoice = 'vscode',
  selected?: readonly string[],
): Promise<number> {
  const chosen =
    editor === 'vscodium' ? chosenLaunches(launchesOf(root), selected) : [];
  if (typeof chosen === 'string') {
    console.error(`acceptance: ${chosen}`);
    return 2;
  }
  if (editor === 'vscodium' && selected !== undefined) {
    reportSelection(launchesOf(root), chosen);
    if (chosen.length === 0) {
      return 0;
    }
  }
  const conflict = cliTemplateConflict(chosen);
  if (conflict !== undefined) {
    console.error(`acceptance: ${conflict}`);
    return 2;
  }
  const genuine = genuineVersionIn(process.env);
  if (typeof genuine === 'object') {
    console.error(`acceptance: ${genuine.problem}`);
    return 2;
  }
  const genuineVersion = genuine;
  if (
    genuineVersion !== EDITOR_VERSION &&
    chosen.some(launch => launch.label === 'ssh-no-proposals')
  ) {
    console.error(
      'acceptance: ssh-no-proposals runs at the recorded version only',
    );
    return 2;
  }
  const refusal = publisherDownloadsRefusal(chosen, process.env);
  if (refusal !== undefined) {
    console.error(`acceptance: ${refusal}`);
    return 2;
  }
  const runId = acceptanceRunId(process.env, process.pid);
  // The run id in the name lets the clean-up find the editor of a run that was killed.
  const runFolder = mkdtempSync(
    path.join(runFolderBase(), `acceptance-${runId}-`),
  );
  // No launch may reach the runner's real browser: its PATH starts with the recording one (#3545).
  writeBrowserStandIn(runFolder);
  makePathExtra(runFolder);
  const started: string[] = [];
  const stops: Array<() => Promise<void>> = [];
  const launchEnds: Array<(launch: Launch) => Promise<void>> = [];
  const startedSeconds = Date.now() / 1000;
  let exitCode = 1;
  try {
    const variables = await prepare(
      root,
      dependencies,
      runFolder,
      started,
      editor,
      stops,
      launchEnds,
      chosen,
      genuineVersion,
    );
    const exitCodes: number[] = [];
    for (const failure of editor === 'vscodium' ? failureCases(root) : []) {
      writeFileSync(
        launchFiles(runFolder, failureLabel(failure.label ?? failure.alias))
          .script,
        scriptTextOf(failure.script),
      );
    }
    for (const suite of editor === 'vscodium' ? HOST_CASE_SUITES : []) {
      for (const hostCase of hostCases(root, suite.suite)) {
        // A connected case leaves the script unused, which is no failure; a failed one is answered from it.
        writeFileSync(
          launchFiles(runFolder, hostCaseLabel(suite, hostCase)).script,
          scriptTextOf(hostCase.script ?? DIALOG_SCRIPT),
        );
      }
    }
    for (const client of editor === 'vscodium' ? clientCases(root) : []) {
      // A connected case leaves the script unused, which is no failure; a failed one is answered from it.
      writeFileSync(
        launchFiles(runFolder, client.label).script,
        scriptTextOf(client.script ?? []),
      );
    }
    const launches = chosen;
    if (editor === 'vscodium') {
      writeClients(runFolder);
      writeTildeCopy(runFolder);
      writeSshRecorder(runFolder);
    }
    prepareHost(
      dependencies.command,
      root,
      variables.HARNESS_CONTAINER,
      launches,
    );
    exitCodes.push(
      ...(await runLaunches(
        runFolder,
        variables.HARNESS_SSH_CONFIG,
        editor === 'vscodium' ? launches : [undefined],
        dependencies.command,
        variables.HARNESS_CONTAINER,
        dependencies.sleep,
        launch =>
          launch?.kind === 'plain'
            ? dependencies.runPlain(
                root,
                {
                  ...variables,
                  ...hostBaseVariables(
                    launch,
                    {...variables},
                    variables.HARNESS_RUN_FOLDER,
                  ),
                },
                launch,
              )
            : dependencies.runTests(root, variables, launch?.label),
        async launch => {
          if (launch.label.startsWith('client-')) {
            await dependencies.sleep(HELPER_GONE_MILLISECONDS);
            clearCalls(runFolder);
          }
          // The vanishing client's check deletes itself, so an attempt after a hung one must find it again.
          if (launch.label === 'client-vanishing') {
            rewriteClient(runFolder, 'vanishing');
          }
          markDownloadRequests(runFolder, launch.label, variables);
        },
        {...variables},
        undefined,
        undefined,
        daemonLock(
          dependencies.command,
          variables.HARNESS_RUN_ID,
          {
            now: Date.now,
            sleep: dependencies.sleep,
            hostName: hostname(),
            processAlive: nodeProcessAlive,
          },
          line => {
            console.log(line);
          },
        ),
        baseContainersOf({...variables}),
        knownRedsJudge(root, runFolder, process.env),
        async launch => {
          for (const end of launchEnds) {
            await end(launch);
          }
        },
      )),
    );
    const listing = processListingCommand(process.platform);
    const browsers = browsersStartedIn(
      dependencies.command(listing.program, listing.programArguments).stdout,
      Date.now() / 1000 - startedSeconds,
    );
    if (browsers.length > 0) {
      console.error(
        `acceptance: a real browser started during the run, so a link reached it past the recording one: ${browsers.join(', ')}`,
      );
      const origins = browserOriginsCommand(process.platform, browsers);
      console.error(
        `acceptance: where they came from (process, parent, start, program, hosts):\n${reducedOrigins(process.platform, dependencies.command(origins.program, origins.programArguments).stdout)}`,
      );
    }
    exitCode =
      exitCodes.find(code => code !== 0) ?? (browsers.length > 0 ? 1 : 0);
  } catch (error) {
    console.error(`acceptance: ${failureText(error)}`);
    exitCode = 1;
  } finally {
    for (const container of started) {
      dependencies.command('docker', ['rm', '--force', container]);
    }
    for (const stop of stops) {
      await stop();
    }
    // What the rows made under the run's label goes too, before the run folder, since it also ends an editor still on
    // one of the run's user-data folders. A failed clean-up fails the run, and an earlier failure keeps its code.
    // A hostless run made nothing in the engine, so its clean-up ends the run's editors and calls no engine (#4465).
    const cleanUps = [
      () => {
        if (hostlessRun(chosen)) {
          endRunEditors(dependencies.command, runId);
        } else {
          cleanRun(dependencies.command, runId);
        }
      },
      ...(chosen.some(launch => launch.engine === 'podman')
        ? [
            () => {
              cleanPodmanRun(dependencies.command, runId, startedSeconds);
            },
          ]
        : []),
    ];
    for (const cleanUp of cleanUps) {
      try {
        cleanUp();
      } catch (error) {
        console.error(`acceptance: ${failureText(error)}`);
        exitCode = exitCode === 0 ? 1 : exitCode;
      }
    }
    // The windows' agent events and the editors' main logs outlive the folder when the job keeps them (#5035).
    reportRunLogs(runFolder, process.env[LOGS_FOLDER_VARIABLE]);
    // On a Windows client a file of the run folder can be held for a moment after its last user ends (a container's
    // bind through WSL letting go), and rmSync then fails with EPERM or EBUSY at once unless it may try again.
    rmSync(runFolder, {
      recursive: true,
      force: true,
      maxRetries: RUN_FOLDER_REMOVE_RETRIES,
      retryDelay: RUN_FOLDER_REMOVE_DELAY_MILLISECONDS,
    });
    removeBundles(root);
  }
  return exitCode;
}

/**
 * The version of VS Code the genuine launches run: the job's `HARNESS_GENUINE_VERSION`, the recorded version when it
 * is unset, or the problem when it names a version the run does not take.
 */
export function genuineVersionIn(
  environment: Readonly<Record<string, string | undefined>>,
): string | {problem: string} {
  const named = environment.HARNESS_GENUINE_VERSION;
  const version = named === undefined || named === '' ? EDITOR_VERSION : named;
  return GENUINE_VERSIONS.includes(version)
    ? version
    : {
        problem: `HARNESS_GENUINE_VERSION must be ${GENUINE_VERSIONS.join(' or ')}`,
      };
}

/** The id of the workflow job that alone makes a launch with `publisherDownloads`, as Actions gives it in `GITHUB_JOB`. */
export const GENUINE_JOB = 'acceptance-genuine';

/**
 * Why the run refuses its launches, when one of them takes its server from the editor's publisher or accepts its
 * licence without naming the genuine version it runs: such a launch runs wherever the version is named, on any machine
 * or job. Anyone can set the variable, so this guards against an accident, not against intent.
 */
export function publisherDownloadsRefusal(
  launches: readonly Launch[],
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const named = environment.HARNESS_GENUINE_VERSION;
  const labels = launches
    .filter(launch => launch.publisherDownloads === true)
    .map(launch => launch.label);
  return labels.length === 0 || (named !== undefined && named !== '')
    ? undefined
    : `${labels.join(', ')}: a launch that takes the server from the editor's publisher or accepts its licence names the genuine version it runs (D-106): set HARNESS_GENUINE_VERSION`;
}

/** The `@vscode/test-cli` configuration of a run, from the harness variables in `environment`. */
export function acceptanceConfiguration(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
): {
  label: string;
  version: string;
  extensionDevelopmentPath: string;
  files: string;
  launchArgs: string[];
  env: Record<string, string | undefined>;
  mocha: {ui: 'bdd'; timeout: number; forbidOnly: true};
} {
  const runFolder = environment.HARNESS_RUN_FOLDER ?? '';
  return {
    label: 'acceptance',
    version: EDITOR_VERSION,
    extensionDevelopmentPath: path.join(root, 'tests', 'acceptance', 'runner'),
    // test-cli expands a glob relative to its configuration file, tests/acceptance/vscode-test.mjs.
    files: 'dist/**/*.test.cjs',
    launchArgs: editorArguments(runFolder),
    env: {
      ...environment,
      ...editorLogsEnvironment(
        stateFolderOf(runFolder, 'runner'),
        undefined,
        userDataFolderOf(runFolder),
      ),
      HARNESS_USER_DATA: userDataFolderOf(runFolder),
    },
    mocha: {ui: 'bdd', timeout: 60_000, forbidOnly: true},
  };
}

/** The test-cli configuration of one VSCodium window; the window's folder, when it has one, comes first on the editor's command line. */
export function vscodiumConfiguration(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  executable: string,
  launch: RunnerLaunch,
) {
  const runFolder = environment.HARNESS_RUN_FOLDER ?? '';
  const files = launchFiles(runFolder, launch.label);
  const acceptance = path.join(root, 'tests', 'acceptance');
  const runner = path.join(acceptance, launch.runner);
  const launchEnvironment = withPathExtra(
    withBrowserStandIn(
      withRunTokens(launch.environment, runFolder, environment.PATH ?? ''),
      runFolder,
      environment.PATH ?? '',
    ),
    runFolder,
    environment.PATH ?? '',
  );
  const env: Record<string, string | undefined> = {
    ...environment,
    ...editorLogsEnvironment(
      stateFolderOf(runFolder, launch.label),
      launchEnvironment,
      userDataFolderOf(runFolder, launch),
    ),
    REMOTE_OSS_ACCEPTANCE_LOG: files.logFile,
    REMOTE_OSS_ACCEPTANCE_WINDOWS: path.join(
      runFolder,
      launch.label,
      'agent',
      'pids',
    ),
    HARNESS_USER_DATA: userDataFolderOf(runFolder),
    ...hostBaseVariables(launch, environment, runFolder),
    ...(launch.ownScript === true
      ? {
          REMOTE_OSS_ACCEPTANCE_SCRIPT: files.script,
          REMOTE_OSS_ACCEPTANCE_RECORD: files.record,
        }
      : {}),
    ...launchEnvironment,
  };
  withoutVariablesOf(env, launch.withoutVariables);
  // PROOF ONLY (#3612, #5741): the engine variables of the editor this launch starts.
  process.stderr.write(
    `TRITON3612 ${launch.label}: editor DOCKER_HOST=${JSON.stringify(env.DOCKER_HOST)} DOCKER_CONTEXT=${JSON.stringify(env.DOCKER_CONTEXT)} DOCKER_CONFIG=${JSON.stringify(env.DOCKER_CONFIG)}\n`,
  );
  return {
    label: launch.label,
    // A launch of a case with a stand-in CLI starts the run's CLI-source copy; the run makes the copy only when it chose
    // such a launch, and the configuration of one it did not choose is never started.
    useInstallation: {
      fromPath:
        launch.cliStandIn === true
          ? (environment.HARNESS_CLI_EDITOR_EXECUTABLE ?? executable)
          : executable,
    },
    extensionDevelopmentPath:
      launch.extraExtensions === undefined
        ? runner
        : [
            runner,
            ...launch.extraExtensions.map(extension =>
              path.join(acceptance, extension),
            ),
          ],
    files: `${bundleFolderOf(launch.suite)}/**/*.test.cjs`,
    launchArgs: [
      ...(launch.folderUri === undefined
        ? []
        : ['--folder-uri', launch.folderUri]),
      ...(launch.hostExtensions ?? []).map(
        extension =>
          `--extensionDevelopmentPath=vscode-remote://ssh-remote+harness${hostExtensionFolder(extension)}`,
      ),
      ...editorArguments(runFolder, launch.proposedApi !== false),
    ],
    env,
    mocha: {ui: 'bdd' as const, timeout: 120_000, forbidOnly: true},
  };
}

/** The VSCodium configurations, one per launch of the table in acceptance-launches.ts. */
export function vscodiumConfigurations(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  executable: string,
) {
  return runnerLaunches(launchesOf(root)).map(launch =>
    vscodiumConfiguration(root, environment, executable, launch),
  );
}

/** The suites that are bundled: the shared helpers and the suite of each launch. */
function suitesOfRun(root: string): string[] {
  return suitesOf(launchesOf(root));
}

/** The bundle of a further development extension: the `extension.cjs` beside its package.json. */
function extensionBundleOf(root: string, extension: string): string {
  return path.join(root, 'tests', 'acceptance', extension, 'extension.cjs');
}

/** Removes every suite's bundle folder and extension bundle, so that no run leaves bundles in a checkout. */
export function removeBundles(root: string): void {
  for (const suite of suitesOfRun(root)) {
    rmSync(path.join(root, 'tests', 'acceptance', bundleFolderOf(suite)), {
      recursive: true,
      force: true,
    });
  }
  for (const extension of extensionsOf(launchesOf(root))) {
    rmSync(extensionBundleOf(root, extension), {force: true});
  }
}

/**
 * Bundles every `*.test.ts` of each suite folder of tests/acceptance into its output folder, one `.cjs` file each,
 * and the `src/extension.ts` of each further development extension into its `extension.cjs`.
 */
export async function bundleSuite(root: string): Promise<void> {
  for (const suite of suitesOfRun(root)) {
    await bundleFolder(root, suite, bundleFolderOf(suite));
  }
  for (const extension of extensionsOf(launchesOf(root))) {
    await build({
      entryPoints: [
        path.join(
          root,
          'tests',
          'acceptance',
          extension,
          'src',
          'extension.ts',
        ),
      ],
      outfile: extensionBundleOf(root, extension),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['vscode'],
      logLevel: 'warning',
    });
  }
}

/** Where the hold that every suite's bundle folder gets is written, relative to the repository. */
const SETTLE_ENTRY = 'tests/acceptance/suite/settle.ts';

/** Bundles every `*.test.ts` of tests/acceptance/`source` into tests/acceptance/`output`, and the hold beside them. */
async function bundleFolder(
  root: string,
  source: string,
  output: string,
): Promise<void> {
  const suite = path.join(root, 'tests', 'acceptance', source);
  const outputFolder = path.join(root, 'tests', 'acceptance', output);
  // A bundle a former run left behind would run with these; a shared runner keeps its checkout between jobs.
  rmSync(outputFolder, {recursive: true, force: true});
  await build({
    entryPoints: [
      ...sortedEntries(suite)
        .filter(entry => entry.name.endsWith('.test.ts'))
        .map(entry => path.join(suite, entry.name)),
      // The hold after a window's last row, which every suite's run loads beside its own files.
      // eslint-disable-next-line id-length -- esbuild's entry point fields
      {in: path.join(root, SETTLE_ENTRY), out: 'settle.test'},
    ],
    outdir: outputFolder,
    bundle: true,
    platform: 'node',
    // The repository's package.json says "type": "module", so a CommonJS bundle needs the .cjs extension.
    format: 'cjs',
    outExtension: {'.js': '.cjs'},
    external: ['vscode'],
    logLevel: 'warning',
  });
}

/**
 * The editor's CLI at the version under test. The harness installs the VSIX files with it into the run's own
 * extensions folder, the one the editor is started with; test-cli's own install would use its default folder.
 */
async function editorCli(): Promise<string> {
  return resolveCliPathFromVSCodeExecutablePath(
    await vscodeExecutable(EDITOR_VERSION),
  );
}

/** The VS Code executable at the version under test, downloaded when it is missing, with retries. */
async function vscodeExecutable(version: string): Promise<string> {
  return await withRetries(
    () => downloadAndUnzipVSCode(version),
    delay,
    console.log.bind(console),
  );
}

/** What the VSCodium download needs from outside: the network, the archive's write and the unpacking. */
export interface VscodiumTransfer {
  download: (url: string) => Promise<Uint8Array>;
  writeFile: (file: string, bytes: Uint8Array) => void;
  unpack: (archive: Uint8Array, folder: string) => void;
}

/**
 * Where a VSCodium build's command-line wrapper is, from its executable's folder, by the client's platform, as the
 * pinned release's archives lay it out: `bin/codium-insiders` beside the executable on Linux, the batch file
 * `bin\codium-insiders.cmd` on Windows (its extensionless sibling is a shell script), and the bundle's
 * `Contents/Resources/app/bin` on macOS.
 */
const VSCODIUM_CLI_PATHS: Readonly<
  Partial<Record<NodeJS.Platform, readonly string[]>>
> = {
  darwin: ['..', 'Resources', 'app', 'bin', 'codium-insiders'],
  win32: ['bin', 'codium-insiders.cmd'],
};

/** The command-line wrapper of the VSCodium executable; the editor itself, started through it, does not run tests. */
export function vscodiumCliOf(
  executable: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(
    path.dirname(executable),
    ...(VSCODIUM_CLI_PATHS[platform] ?? ['bin', 'codium-insiders']),
  );
}

/**
 * The VSCodium executable of the pinned release under `<root>/.vscode-test`, in a folder of the release and the
 * client's platform, so a build of another architecture is never taken for it. A missing build is unpacked from its
 * release asset in the run's download cache, `<root>/.vscode-test/downloads`, which CI restores by the pins: an asset
 * there with the release's sha256 is taken as it is, any other is downloaded, checked and written there first. A build
 * already unpacked is used as it is.
 */
export async function vscodiumExecutableOf(
  root: string,
  platform: string,
  architecture: string,
  transfer: VscodiumTransfer,
  checksums: Readonly<Record<string, string>> = VSCODIUM_RELEASE.sha256,
): Promise<string> {
  const key = `${platform}-${architecture}`;
  const build = VSCODIUM_PLATFORMS[key];
  if (build === undefined) {
    throw new Error(`no VSCodium build is pinned for ${key}`);
  }
  const folder = path.join(
    root,
    '.vscode-test',
    `vscodium-${VSCODIUM_RELEASE.tagName}-${key}`,
  );
  const executable = path.join(folder, build.executable);
  if (existsSync(executable)) {
    return executable;
  }
  const expected = checksums[key];
  if (expected === undefined) {
    throw new Error(`no VSCodium build is pinned for ${key}`);
  }
  const archive = await pinnedFileOf(
    path.join(root, '.vscode-test', 'downloads', build.asset),
    releaseAssetUrlOf(build.asset),
    expected,
    transfer,
    'the VSCodium download does not match its checksum',
  );
  transfer.unpack(readFileSync(archive), folder);
  return executable;
}

/** The lines in the editor's output that report a hung window; the run is retried once on them. */
const HANG_MARKERS: readonly string[] = ['CodeWindow: detected unresponsive'];

/** The result of one attempt of the acceptance run: the process's exit code and its output. */
export interface AttemptResult {
  exitCode: number;
  output: string;
}

/** Whether the first attempt is retried once: a failing first attempt whose output names a hung window. */
export function shouldRetry(
  attempt: number,
  exitCode: number,
  output: string,
): boolean {
  return (
    attempt === 1 &&
    exitCode !== 0 &&
    HANG_MARKERS.some(marker => output.includes(marker))
  );
}

/** Runs the attempt; on a retriable result it logs the retry and runs once more; it returns the last exit code. */
export async function runWithRetry(
  attempt: () => Promise<AttemptResult>,
  report: (line: string) => void,
): Promise<number> {
  const first = await attempt();
  if (!shouldRetry(1, first.exitCode, first.output)) {
    return first.exitCode;
  }
  report('acceptance: editor window unresponsive on attempt 1; retrying once');
  const second = await attempt();
  return second.exitCode;
}

/**
 * The pauses, in milliseconds, before each retry of a download that failed: four tries in all, the pauses growing, so
 * that a burst of the release network's errors (504s that last a minute) passes before the third try, and the last
 * waits three minutes, as long as github.com has been seen refusing a runner (connect timeouts, 403s: #3197).
 */
const DOWNLOAD_PAUSES_MILLISECONDS: readonly number[] = [5000, 15_000, 180_000];

/**
 * The text of a failure for the harness's line: an Error's message; when that is empty, its cause's text; when it
 * has none, the first two lines of its stack, trimmed and joined with a space, or its name when it has no stack.
 * Anything else as `String(caught)`.
 */
export function failureText(caught: unknown): string {
  if (!(caught instanceof Error)) {
    return String(caught);
  }
  if (caught.message !== '') {
    return caught.message;
  }
  const cause = caught.cause;
  if (cause instanceof Error) {
    return cause.message;
  }
  if (typeof cause === 'string') {
    return cause;
  }
  if (caught.stack !== undefined) {
    return caught.stack
      .split('\n')
      .slice(0, 2)
      .map(line => line.trim())
      .join(' ');
  }
  return caught.name;
}

/**
 * Runs `step`; each time it throws while a pause of `pauses` is left, reports the failure through `report`, waits that
 * pause and runs it again. When the last try throws too, it rejects with every try's error, in order (`errors` holds
 * the ones before).
 */
export async function withRetries<Value>(
  step: () => Promise<Value>,
  sleep: (milliseconds: number) => Promise<void>,
  report: (line: string) => void,
  pauses: readonly number[] = DOWNLOAD_PAUSES_MILLISECONDS,
  errors: readonly string[] = [],
): Promise<Value> {
  try {
    return await step();
  } catch (error) {
    const failed = [...errors, failureText(error)];
    const [pause, ...later] = pauses;
    if (pause === undefined) {
      throw new Error(
        failed
          .map((text, index) => `try ${String(index + 1)}: ${text}`)
          .join('; '),
        {cause: error},
      );
    }
    report(
      `acceptance: ${failureText(error)}; try ${String(failed.length + 1)} in ${String(pause / 1000)} s`,
    );
    await sleep(pause);
    return await withRetries(step, sleep, report, later, failed);
  }
}

/**
 * Runs a program and returns its exit code and its output. Each output chunk is handed to `echo` as it
 * arrives, so a run that hangs until the job's own timeout still shows its output in the job's log.
 */
export function runAndCollect(
  program: string,
  programArguments: readonly string[],
  options: {cwd?: string; env?: NodeJS.ProcessEnv} = {},
  echo: (chunk: string) => void = chunk => process.stdout.write(chunk),
  limits?: LaunchLimits,
): Promise<AttemptResult> {
  return new Promise<AttemptResult>((resolve, reject) => {
    const child = spawn(program, [...programArguments], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let lastOutput = Date.now();
    let resultsAt: number | undefined;
    let tail = '';
    let ended: string | undefined;
    let resultsStand = false;
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        const text = chunk.toString('utf8');
        echo(text);
        lastOutput = Date.now();
        tail = (tail + text).slice(-RESULTS_TAIL_LENGTH);
        if (resultsAt === undefined && RESULTS_LINE.test(tail)) {
          resultsAt = lastOutput;
        }
      });
    }
    const watch =
      limits === undefined
        ? undefined
        : setInterval(() => {
            const reason = boundReached(
              limits,
              Date.now(),
              lastOutput,
              resultsAt,
            );
            if (reason === undefined) {
              return;
            }
            clearInterval(watch);
            // Past its results, the rows have run: a slow quit ends the processes, and the rows' result stands.
            resultsStand = resultsAt !== undefined;
            ended = `acceptance: ${reason}; the launch's processes were ended${resultsStand ? ", and its rows' result stands" : ''}\n`;
            echo(ended);
            child.kill('SIGKILL');
            limits.endLeftovers();
          }, limits.checkMilliseconds);
    child.on('close', (code: number | null) => {
      clearInterval(watch);
      const output = Buffer.concat(chunks).toString('utf8');
      resolve(
        ended === undefined
          ? {exitCode: code ?? 1, output}
          : {
              exitCode: resultsStand && !FAILING_LINE.test(output) ? 0 : 1,
              output: output + ended,
            },
      );
    });
    child.on('error', reject);
  });
}

/** How long a launch may go on: past its results, and with nothing printed; and what ends what it left running. */
export interface LaunchLimits {
  /** How long the editor may take to end after mocha's results line ("N passing (…)"). */
  afterResultsMilliseconds: number;
  /** How long the launch may print nothing at all. */
  quietMilliseconds: number;
  /** How often the limits are checked. */
  checkMilliseconds: number;
  /** Ends what the launch's process leaves behind once it is killed: an editor still on one of the run's profiles. */
  endLeftovers: () => void;
}

/** Mocha's results line, which a launch prints once all its rows have run. */
const RESULTS_LINE = /^\s*\d+ passing \(/m;

/** Mocha's line for the rows that failed, which follows its results line when any did. */
const FAILING_LINE = /^\s*\d+ failing$/m;

/** How much of the output's end is kept to find the results line across two chunks. */
const RESULTS_TAIL_LENGTH = 400;

/**
 * Why a launch is over its limits at `now`, or undefined: its editor has not ended `afterResultsMilliseconds` after
 * its results line, or it has printed nothing for `quietMilliseconds`.
 */
export function boundReached(
  limits: Pick<LaunchLimits, 'afterResultsMilliseconds' | 'quietMilliseconds'>,
  now: number,
  lastOutput: number,
  resultsAt: number | undefined,
): string | undefined {
  if (
    resultsAt !== undefined &&
    now - resultsAt >= limits.afterResultsMilliseconds
  ) {
    return `the editor had not ended ${String(limits.afterResultsMilliseconds / 1000)} s after its results`;
  }
  if (now - lastOutput >= limits.quietMilliseconds) {
    return `nothing was printed for ${String(limits.quietMilliseconds / 1000)} s`;
  }
  return undefined;
}

/**
 * A launch's limits on a run: a minute for the editor to end after its results (it ends within seconds once no row
 * leaves a timer running), twenty minutes of silence (a row's own limit is at most ten), checked every five
 * seconds. What is left is any editor on one of the run's profile folders, the runner launches' shared one or a plain
 * launch's own (`user-data-<label>`, labels being lower-case letters, digits and hyphens).
 */
export function launchLimits(
  runFolder: string,
  command: CommandRunner,
): LaunchLimits {
  return {
    afterResultsMilliseconds: 60_000,
    quietMilliseconds: 20 * 60_000,
    checkMilliseconds: 5000,
    endLeftovers: () => {
      command('pkill', [
        '-KILL',
        '-f',
        '--',
        `${path.join(runFolder, 'user-data')}(-[a-z0-9-]+)?( |$)`,
      ]);
    },
  };
}

/**
 * Starts test-cli with the acceptance configuration and the harness variables, and returns its result: the
 * editor's output streams to the job's log as it arrives, and is kept whole for the retry decision, so both
 * attempts show there.
 */
export function runTestCli(
  root: string,
  variables: HarnessVariables,
  label?: string,
): Promise<AttemptResult> {
  return runAndCollect(
    process.execPath,
    [
      path.join(path.dirname(resolveBinary('@vscode/test-cli')), 'bin.mjs'),
      '--config',
      path.join(root, 'tests', 'acceptance', 'vscode-test.mjs'),
      ...(label === undefined ? [] : ['--label', label]),
    ],
    {cwd: root, env: runEnvironmentOf(process.env, variables)},
    undefined,
    launchLimits(variables.HARNESS_RUN_FOLDER, runCommand),
  );
}

/**
 * Why a selection cannot run, when it names a launch with real CLI archives and a launch with a stand-in CLI: the
 * CLI-source copy has one template, which the host's downloader and the client reach by different bases. Nothing when it
 * names at most one of them.
 */
function cliTemplateConflict(chosen: readonly Launch[]): string | undefined {
  const pinned = chosen.filter(startsPinnedCliEditor);
  const standIn = chosen.filter(startsStandInCliEditor);
  return pinned.length === 0 || standIn.length === 0
    ? undefined
    : `the run names a launch with real CLI archives (${pinned
        .map(launch => launch.label)
        .join(', ')}) and one with a stand-in CLI (${standIn
        .map(launch => launch.label)
        .join(
          ', ',
        )}): the CLI-source copy has one template, so name them in separate runs`;
}

/**
 * The download host's base that the CLI-source copy's template names: the host's own (`downloads`), where a chosen
 * launch (`cli-path`) has the host's downloader fetch real CLI archives, else the client's loopback, where the client
 * itself downloads the stand-in archive of a chosen install case, since the client cannot resolve `downloads`. A run
 * that chooses both is refused at its selection (`cliTemplateConflict`).
 */
function cliBaseOf(
  variables: Readonly<Record<string, string | undefined>>,
  chosen: readonly Launch[],
): string {
  return (
    (chosen.some(startsPinnedCliEditor)
      ? variables.HARNESS_DOWNLOADS_HTTP
      : (variables.HARNESS_DOWNLOADS_LOCAL ??
        variables.HARNESS_DOWNLOADS_HTTP)) ?? ''
  );
}

/** Whether a launch starts the run's CLI-source copy of VSCodium, which needs the CLI archives' token. */
export function startsPinnedCliEditor(launch: Launch): boolean {
  return launch.kind === 'plain' && launch.cliSource === true;
}

/** Whether a launch starts the run's CLI-source copy of VSCodium, against a stand-in CLI archive that needs no token. */
function startsStandInCliEditor(launch: Launch): boolean {
  return launch.kind === undefined && launch.cliStandIn === true;
}

/** Whether a launch starts the run's licence copy of VSCodium, which lists licence lines of the run's own. */
function startsLicenceEditor(launch: Launch): boolean {
  return launch.kind === 'plain' && launch.fixtureLicence === true;
}

/** Whether a launch starts the run's CLI-source copy of VSCodium. */
function startsCliEditor(launch: Launch): boolean {
  return startsPinnedCliEditor(launch) || startsStandInCliEditor(launch);
}

/**
 * The executable a plain launch starts: VS Code for a launch that names it as its client, the licence copy or the
 * CLI-source copy for a launch that asks for one, the run's VSCodium otherwise.
 */
export function editorExecutableOf(
  variables: HarnessVariables,
  launch: Launch,
): string {
  if (launch.kind === 'plain' && launch.client === 'vscode') {
    return variables.HARNESS_VSCODE_EXECUTABLE ?? '';
  }
  if (startsLicenceEditor(launch)) {
    return variables.HARNESS_LICENCE_EDITOR_EXECUTABLE ?? '';
  }
  return (
    (startsCliEditor(launch)
      ? variables.HARNESS_CLI_EDITOR_EXECUTABLE
      : variables.HARNESS_VSCODIUM_EXECUTABLE) ?? ''
  );
}

/** What a run prints when its arguments are not understood. */
export const USAGE =
  'usage: node tools/acceptance.ts [--editor vscode|vscodium [--launches all|none|<entry>,...]], an entry being a ' +
  'label, all, @<group>, !<label>|!@<group> or <label>:<file>[+<file>...]';

/**
 * An entry that names some test files of a plain launch, `<label>:<file>[+<file>...]`: the launch runs those files
 * alone, a pull request's part of one test-only change.
 */
const FILES_ENTRY =
  /^([a-z][a-z0-9-]*):([\w.-]+\.test\.ts(?:\+[\w.-]+\.test\.ts)*)$/;

/** The launches one entry of a selection names: a label, `all`, or `@<group>`; none for an unknown name. */
function launchesNamed(
  launches: readonly Launch[],
  name: string,
): Launch[] | undefined {
  if (name === 'all') {
    return launches.filter(launch => launch.namedOnly !== true);
  }
  if (name.startsWith('@')) {
    const group = LAUNCH_GROUPS.find(each => `@${each}` === name);
    return group === undefined
      ? undefined
      : launches.filter(launch => launchGroupOf(launch) === group);
  }
  // A launch run in parts is named by the launch it is a part of.
  const named = launches.filter(
    launch => launch.label === name || launch.partOf === name,
  );
  return named.length === 0 ? undefined : named;
}

/**
 * The plain launches `label` names that run `file`: the launch of that label, or the parts of the launch of that name,
 * whose own files list it, or that run every file of their suite.
 */
function launchesRunning(
  launches: readonly Launch[],
  label: string,
  file: string,
): Launch[] {
  return (launchesNamed(launches, label) ?? []).filter(
    launch =>
      launch.kind === 'plain' &&
      (launch.files === undefined || launch.files.includes(file)),
  );
}

/**
 * The launches a run makes, in the run's order: every one that is not `namedOnly` when `selected` is undefined, else
 * what its entries name, each in turn. An entry is a label, `all`, or `@<group>` (every launch of the group, a
 * `namedOnly` one included), and `!` before one takes out what the entries before it put in. `<label>:<file>+…` makes
 * the plain launch that runs those files with only them, in its own order, unless an entry names the whole launch. An
 * entry that names nothing known gives an error text naming the known labels and groups.
 */
export function chosenLaunches(
  launches: readonly Launch[],
  selected: readonly string[] | undefined,
): Launch[] | string {
  if (selected === undefined) {
    return launches.filter(launch => launch.namedOnly !== true);
  }
  const chosen = new Set<Launch>();
  const someFiles = new Map<Launch, Set<string>>();
  const unknown: string[] = [];
  for (const entry of selected) {
    const filesEntry = FILES_ENTRY.exec(entry);
    if (filesEntry !== null) {
      const [, label, names] = filesEntry;
      const running = String(names)
        .split('+')
        .map(
          file =>
            [file, launchesRunning(launches, String(label), file)] as const,
        );
      if (running.some(([, found]) => found.length === 0)) {
        unknown.push(entry);
      }
      for (const [file, found] of running) {
        for (const launch of found) {
          someFiles.set(launch, (someFiles.get(launch) ?? new Set()).add(file));
        }
      }
      continue;
    }
    const removing = entry.startsWith('!');
    const name = removing ? entry.slice(1) : entry;
    const named = launchesNamed(launches, name);
    if (named === undefined) {
      unknown.push(entry);
      continue;
    }
    for (const launch of named) {
      if (removing) {
        chosen.delete(launch);
      } else {
        chosen.add(launch);
      }
    }
  }
  if (unknown.length > 0) {
    const known = launches.map(launch => launch.label);
    const groups = LAUNCH_GROUPS.map(group => `@${group}`);
    return `unknown launch label(s): ${unknown.join(', ')}; the known ones: ${known.join(', ')}; the groups: ${groups.join(', ')}`;
  }
  return launches.flatMap((launch): Launch[] => {
    const files = someFiles.get(launch);
    if (chosen.has(launch) || files === undefined || launch.kind !== 'plain') {
      return chosen.has(launch) ? [launch] : [];
    }
    return [
      {
        ...launch,
        files: (launch.files ?? [...files].sort()).filter(file =>
          files.has(file),
        ),
      },
    ];
  });
}

/** The line a selected run prints: the launches it makes, with their groups, and the ones it skips. */
export function selectionLine(
  launches: readonly Launch[],
  chosen: readonly Launch[],
): string {
  const made = chosen.map(launch => launch.label);
  const skipped = launches
    .map(launch => launch.label)
    .filter(label => !made.includes(label));
  const groups = LAUNCH_GROUPS.filter(group =>
    chosen.some(launch => launchGroupOf(launch) === group),
  ).map(group => `@${group}`);
  return made.length === 0
    ? `no launch reachable: none made, ${String(skipped.length)} skipped`
    : `launches made (${String(made.length)}, groups ${groups.join(', ')}): ${made.join(', ')}; skipped (${String(skipped.length)}): ${skipped.join(', ') || '-'}`;
}

/** Prints the launches a selected run makes and skips, and adds them to the job's summary when there is one. */
function reportSelection(
  launches: readonly Launch[],
  chosen: readonly Launch[],
): void {
  const text = selectionLine(launches, chosen);
  console.log(`acceptance: ${text}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined && summary !== '') {
    appendFileSync(summary, `**VSCodium launches:** ${text}\n`);
  }
}

/** The run's editor and launch selection from its arguments, or undefined when they are not understood. */
export function runArgumentsOf(
  commandArguments: readonly string[],
): {editor: EditorChoice; launches?: string[]} | undefined {
  const flagIndex = commandArguments.indexOf('--launches');
  if (flagIndex === -1) {
    const editor = editorChoiceOf(commandArguments);
    return editor === undefined ? undefined : {editor};
  }
  const value = commandArguments[flagIndex + 1];
  const rest = [
    ...commandArguments.slice(0, flagIndex),
    ...commandArguments.slice(flagIndex + 2),
  ];
  if (
    value === undefined ||
    value === '' ||
    editorChoiceOf(rest) !== 'vscodium'
  ) {
    return undefined;
  }
  if (value === 'all') {
    return {editor: 'vscodium'};
  }
  return {
    editor: 'vscodium',
    launches: value === 'none' ? [] : value.split(','),
  };
}

/** The editor the arguments choose (VS Code when they name none), or undefined when they are not understood. */
export function editorChoiceOf(
  commandArguments: readonly string[],
): EditorChoice | undefined {
  if (commandArguments.length === 0) {
    return 'vscode';
  }
  const [flag, value, ...rest] = commandArguments;
  return flag === '--editor' &&
    rest.length === 0 &&
    (value === 'vscode' || value === 'vscodium')
    ? value
    : undefined;
}

/**
 * The layer of a mirrored template from `ghcr.io` through `fetcher`, with the downloads' retries: a request the network
 * drops, or one ghcr.io refuses, is tried again after each of their pauses before the run's preparation fails (#2927).
 */
export function retriedGhcrLayer(
  fetcher: typeof fetch = fetch,
  pause: Sleeper = delay,
): LayerFetch {
  return template =>
    withRetries(
      () => ghcrLayer(template, fetcher),
      pause,
      console.log.bind(console),
    );
}

/** Downloads `url` into memory through `fetcher`, with retries, and reports the download on its first try. */
export async function downloadWithRetry(
  url: string,
  fetcher: typeof fetch = fetch,
  pause: Sleeper = delay,
  report: (line: string) => void = console.log.bind(console),
): Promise<Uint8Array> {
  report(`acceptance: downloading ${url}`);
  return withRetries(
    async () => {
      const response = await answerOf(fetcher, url);
      if (!response.ok) {
        throw new Error(`${url}: ${String(response.status)}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    pause,
    report,
  );
}

/** The statuses of a redirect, which a release asset answers with its signed address. */
const REDIRECTS: readonly number[] = [301, 302, 303, 307, 308];

/**
 * Downloads a private release asset from its API `address` with `token`, with retries. The API answers with a
 * redirect to a signed address, which is fetched without the token. With no token, the download fails and names the
 * variable that holds it. Each failed try is reported through `report`, which writes to the output by default.
 */
export async function privateAssetDownload(
  address: string,
  token: string | undefined,
  fetcher: typeof fetch = fetch,
  pause: Sleeper = delay,
  report: (line: string) => void = console.log.bind(console),
): Promise<Uint8Array> {
  if (token === undefined || token === '') {
    throw new Error(
      `${address}: the CLI archives need REMOTE_OSS_CLI_ARCHIVES_TOKEN, a token that may read ${CLI_ARCHIVES_REPOSITORY}`,
    );
  }
  return withRetries(
    async () => {
      const answer = await answerOf(fetcher, address, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/octet-stream',
        },
        redirect: 'manual',
      });
      const signed = answer.headers.get('location');
      // The signed address carries its own credential in its query, so a failure names the asset's address.
      const response =
        REDIRECTS.includes(answer.status) && signed !== null
          ? await answerOf(
              fetcher,
              signed,
              undefined,
              `${address} (its signed address)`,
            )
          : answer;
      if (!response.ok) {
        throw new Error(`${address}: ${String(response.status)}`);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    pause,
    report,
  );
}

/** The kind of a release archive, by its first bytes: a gzip's `1f 8b` mark, or a zip (which the checksum has already proven to be the release's). */
export function archiveKindOf(archive: Uint8Array): 'zip' | 'tar.gz' {
  return archive.length >= 2 && archive[0] === 0x1f && archive[1] === 0x8b
    ? 'tar.gz'
    : 'zip';
}

/** The `tar` arguments that unpack `archiveFile` into `folder`: `-xzf` for a gzipped tar, `-xf` for a zip, whose `tar` is bsdtar on the platforms the zip arrives on. */
export function tarArgsOf(
  kind: 'zip' | 'tar.gz',
  archiveFile: string,
  folder: string,
): string[] {
  return kind === 'zip'
    ? ['-xf', archiveFile, '-C', folder]
    : ['-xzf', archiveFile, '-C', folder];
}

/** Unpacks a release archive into `folder`, by its kind: a gzipped tar or a zip, the platform's `tar` reading both where a zip arrives. */
export function unpackArchive(archive: Uint8Array, folder: string): void {
  mkdirSync(folder, {recursive: true});
  const kind = archiveKindOf(archive);
  const archiveFile = path.join(
    folder,
    kind === 'zip' ? 'archive.zip' : 'archive.tar.gz',
  );
  writeFileSync(archiveFile, archive);
  checked(runCommand, 'tar', tarArgsOf(kind, archiveFile, folder));
  rmSync(archiveFile);
}

if (isMainModule(import.meta.url)) {
  const parsed = runArgumentsOf(process.argv.slice(2));
  const stale =
    parsed === undefined
      ? undefined
      : staleRefusal(REPOSITORY_ROOT, packagedExtensions(REPOSITORY_ROOT));
  if (parsed === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
  } else if (stale !== undefined) {
    console.error(`acceptance: refused: ${stale}`);
    process.exitCode = 2;
  } else {
    process.exitCode = await runAcceptance(
      REPOSITORY_ROOT,
      {
        command: runCommand,
        sleep: delay,
        bundleSuite,
        editorCli,
        vscodeExecutable,
        vscodiumExecutable: vscodiumExecutableOf.bind(
          undefined,
          REPOSITORY_ROOT,
          process.platform,
          process.arch,
          {
            download: downloadWithRetry,
            writeFile: writeFileSync,
            unpack: unpackArchive,
          },
        ),
        cliEditor: cliSourceEditorOf.bind(undefined, runCommand),
        runTests: runTestCli,
        windowAgentVsix: packageWindowAgent,
        languagePackVsix: packageLanguagePack,
        startAgent: startRunAgent,
        prepareWslDistros: (runId, runFolder) =>
          prepareRunDistros(
            runCommand,
            process.platform,
            runFolder,
            runId,
            {alpine: MINIROOTFS, ubuntu: UBUNTU_ROOTFS},
            url => downloadWithRetry(url),
            console.error.bind(console),
          ),
        windowsHostBlock: runFolder =>
          windowsHostBlock(
            process.env,
            process.platform,
            path.join(runFolder, 'known_hosts'),
          ),
        macHostBlock,
        macHostLogin,
        pinnedSshClient: () =>
          pinnedSshClient(
            runCommand,
            REPOSITORY_ROOT,
            console.error.bind(console),
          ),
        startRegistry: runId =>
          startRunRegistry(runCommand, SYSTEM_CLOCK, runId),
        startCluster: (runId, runFolder, image) =>
          startRunCluster(runCommand, downloadWithRetry, {
            runId,
            runFolder,
            cacheFolder: path.join(
              REPOSITORY_ROOT,
              '.vscode-test',
              'downloads',
              'kubernetes',
            ),
            image,
            machine: `${process.platform}-${process.arch}`,
          }),
        pinnedExtensions: extensionIds =>
          pinnedExtensionFilesOf(
            path.join(
              REPOSITORY_ROOT,
              '.vscode-test',
              'downloads',
              'extensions',
            ),
            extensionIds,
            downloadWithRetry,
          ),
        prepareTemplates: (root, runFolder, address, devContainerImage) =>
          prepareRunTemplates(
            runCommand,
            root,
            runFolder,
            address,
            retriedGhcrLayer(),
            undefined,
            devContainerImage,
          ),
        startDownloads: (
          root,
          runFolder,
          earlier,
          cliArchives,
          cliStandIn,
          macHost,
        ) =>
          startRunDownloads(
            runCommand,
            downloadWithRetry,
            root,
            runFolder,
            undefined,
            undefined,
            earlier ? EARLIER_SERVER_ARCHIVE : undefined,
            cliArchives
              ? {
                  pins: CLI_ARCHIVES,
                  download: address =>
                    privateAssetDownload(
                      address,
                      process.env.REMOTE_OSS_CLI_ARCHIVES_TOKEN,
                    ),
                  archivesFolder: cliArchivesFolderOf(process.env),
                }
              : undefined,
            undefined,
            cliStandIn,
            macHost,
          ),
        runPlain: (root, variables, launch) =>
          runPlainLaunch(
            root,
            {
              runFolder: variables.HARNESS_RUN_FOLDER,
              executable: editorExecutableOf(variables, launch),
              environment: runEnvironmentOf(process.env, variables),
            },
            launch,
            {
              start: startDetached,
              runTests: program =>
                runAndCollect(
                  program.file,
                  program.programArguments,
                  {cwd: root, env: program.environment},
                  undefined,
                  launchLimits(variables.HARNESS_RUN_FOLDER, runCommand),
                ),
            },
          ),
      },
      parsed.editor,
      parsed.launches,
    );
    // A step that outlived its limit leaves its work running, which would hold the process to the job's own limit.
    endAfterGrace();
  }
}
