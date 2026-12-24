/**
 * @fileoverview acceptance-launches: the table of launches of the VSCodium run, in the order the run makes them. A
 * launch that needs its own settings, environment or extensions says so here, and nowhere else.
 */

import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {type PathProbes, withoutDocker} from './docker-folder.ts';
import {withoutGit} from './git-folder.ts';
import {PASSKEY_VARIANTS, passkeyCopies} from './acceptance-keys.ts';
import type {HostBase} from './host-variants.ts';
import {
  BROWSER_NAME,
  BROWSER_SETTING,
} from '../tests/acceptance/windows/external-browser.ts';

/** The window the remote launches open: the harness host's home folder over `ssh-remote`. */
const REMOTE_FOLDER_URI = 'vscode-remote://ssh-remote+harness/home/harness';

/** What every launch of the VSCodium run has. */
interface LaunchCommon {
  /** The label: lower-case letters, digits and hyphens. */
  label: string;
  /** The window's folder; none for a local window. */
  folderUri?: string;
  /** Settings merged over the run's base settings for this launch only. */
  settings?: Readonly<Record<string, unknown>>;
  /** Text written after the last member of the user settings file with no comma before it: a syntax error after the members. */
  settingsTail?: string;
  /** Whether the run fetches the earlier VSCodium release's server archives and serves them under `/earlier/`; only the launch that connects to another commit's server asks. */
  earlierServerArchive?: boolean;
  /** Variables added to the extension host's environment for this launch only. */
  environment?: Readonly<Record<string, string>>;
  /** Variables of the run's own environment that this launch's editor does not get. */
  withoutVariables?: readonly string[];
  /** Whether the editor is started with the proposed API enabled for the extensions under test; true when absent. */
  proposedApi?: boolean;
  /**
   * Commands the run runs on the launch's own host container (the harness host's, or its `hostBase`'s), as root, before
   * each attempt of the launch, in order.
   */
  hostSetup?: readonly HostSetupEntry[];
  /** Ports of the client's loopback the run listens on while each attempt of the launch runs, to make a configured range busy. */
  clientListeners?: readonly number[];
  /** Whether the run starts its registry for this launch; its address is HARNESS_REGISTRY. */
  registry?: true;
  /**
   * Whether the run starts its Kubernetes cluster for this launch (tools/acceptance-kubernetes.ts): a kind cluster in the
   * run's Docker with the pod of {@link K8S_POD}, whose kubeconfig and pinned `kubectl` are in the run's
   * {@link KUBERNETES_FOLDER}.
   */
  kubernetes?: true;
  /**
   * Whether the run imports its own WSL distros for this launch, one at WSL 2 and one at WSL 1, beside the installed
   * one; their names are HARNESS_WSL_DISTROS. Only a Windows client can, and another refuses the launch.
   */
  wslDistros?: true;
  /** Whether the launch needs a Windows client: left out of the Linux parts, named by platform.yml's Windows job. */
  windowsClient?: true;
  /**
   * Whether the launch's rows reach no SSH host; only a plain launch's counts, since a runner launch's suite bundle
   * reads the host. A run made only of hostless plain launches starts no host, no download host and no dev container
   * image, and the window agent's helpers throw on a host variable in it (tools/acceptance-hostless.ts); a run that
   * mixes one with any other launch makes them all as before.
   */
  hostless?: true;
  /**
   * Whether the launch's windows open the run's Windows SSH host, the alias `winhost`: Windows' OpenSSH Server on
   * 127.0.0.1, which the platform workflow's Windows job starts and passes as HARNESS_WINHOST_*. Only a Windows client
   * has it, and another refuses the launch.
   */
  windowsHost?: true;
  /**
   * Whether the launch's windows open the client's own machine as a macOS SSH host, the alias `mac-self`: the sshd of the
   * hosted macOS machine, which the platform workflow's macOS job gives a key and passes as HARNESS_MACHOST_*, and the
   * run serves the macOS server. Only a macOS client has it, and another refuses the launch.
   */
  macHost?: true;
  /**
   * Whether the launch's Remote - SSH runs the pinned OpenSSH client (`tools/install-openssh`) through
   * `remote.SSH.path`, which its settings name as `${HARNESS_SSH_CLIENT}`: the run builds the client once and passes its
   * path as HARNESS_SSH_CLIENT, and a run that cannot build it refuses the launch.
   */
  sshClient?: 'pinned';
  /**
   * Whether the run publishes its templates into its registry and serves its template index for this launch; it starts
   * the registry too. The index is REMOTE_OSS_TEMPLATE_INDEX, and the registry as the templates name it
   * HARNESS_TEMPLATE_REGISTRY.
   */
  templates?: true;
  /** Whether the run makes the launch only when `--launches` names it. */
  namedOnly?: true;
  /**
   * The name of the launch that this one is a part of, which runs the same suite in parts: a selection that names it
   * makes every part, and `!<name>` takes every part out.
   */
  partOf?: string;
  /**
   * The engine the launch's extension drives instead of Docker: it sets `dev.containers.dockerPath`, and the run
   * prepares that engine's storage. The run's own infrastructure (the SSH host, the registry, the download host) stays
   * on Docker.
   */
  engine?: 'podman';
  /**
   * The base of the SSH host the launch's window connects to, when it is not Alpine's: the run starts a host of that
   * base beside its own, and the launch's ssh_config, settings and harness variables name it.
   */
  hostBase?: Exclude<HostBase, 'alpine'>;
  /**
   * Whether the launch's server comes from the editor's publisher rather than from the run's download host, or its rows
   * accept the publisher's licence: while it runs, the harness host resolves the update service's name through DNS, not
   * to the download host. Only a launch of the genuine client has it, and the run makes it only in the genuine job.
   */
  publisherDownloads?: true;
}

/** One command of a launch's host setup, run on the host container through `docker exec`, in order. */
export interface HostSetupEntry {
  /** The command the host's `sh` runs with `-c`. */
  command: string;
  /** When true, the command is started with `docker exec -d` and the setup does not wait for it. */
  detach?: boolean;
}

/** A launch whose tests run in a window of the editor, started by test-cli. */
export interface RunnerLaunch extends LaunchCommon {
  kind?: undefined;
  /** The development extension the tests run in: `runner` (a local window) or `runner-remote` (a remote one). */
  runner: 'runner' | 'runner-remote';
  /**
   * Whether the launch starts the run's CLI-source copy of VSCodium (`tools/acceptance-cli-editor.ts`) and the download
   * host serves a stand-in archive of the editor's CLI under `/cli/<platform>/`, made by the run, with no pin and no
   * token: for a host case that only needs the client to fetch the CLI and the host to receive it.
   */
  cliStandIn?: true;
  /** The suite folder under tests/acceptance, bundled into `dist-<suite without "suite-">`. */
  suite: string;
  /** Whether the launch answers from its own script and record files (`<label>-script.json`, `<label>-record.jsonl`). */
  ownScript?: boolean;
  /** Further development extensions, folders under tests/acceptance, loaded after the runner. */
  extraExtensions?: readonly string[];
  /**
   * Development extensions that run in the remote extension host: folders under tests/acceptance, copied into the
   * host's home folder before the launch and loaded from there. A development extension named by a local path never
   * runs on the host.
   */
  hostExtensions?: readonly string[];
}

/**
 * A launch with no test run in the editor: the editor starts plainly, as a user starts it, and a Node mocha run of the
 * tests in `suite`, a folder under tests/acceptance, drives and observes it through the window agent.
 */
export interface PlainLaunch extends LaunchCommon {
  kind: 'plain';
  suite: string;
  /**
   * The launch's user-data folder as a path below the run's folder, when it is not `user-data-<label>`: for a launch
   * whose rows read a path under its home folder, which the user-data folder must then be in.
   */
  userDataFolder?: string;
  /** The editor the launch starts: VS Code at the floor of ADR-0007 instead of the run's VSCodium. */
  client?: 'vscode';
  /**
   * Whether the launch starts the run's CLI-source copy of VSCodium, whose `product.json` names a
   * `cliDownloadUrlTemplate` on the download host (`tools/acceptance-cli-editor.ts`), instead of the run's VSCodium.
   */
  cliSource?: true;
  /**
   * Whether the launch starts the run's licence copy of VSCodium (`tools/acceptance-cli-editor.ts`): the CLI-source
   * copy that also lists licence lines of the run's own and names their terms on the download host, with a stand-in CLI
   * archive that needs no token. Its rows answer the licence dialog with Accept and Continue against the run's own server
   * fixture, never a publisher's host: the one launch outside the genuine group that may.
   */
  fixtureLicence?: true;
  /**
   * The base names of the suite's test files this launch runs, when it runs only some of them; every `*.test.ts` of the
   * suite when absent.
   */
  files?: readonly string[];
  /**
   * Extensions of `LAUNCH_EXTENSIONS`, by id, that this launch alone installs, with their proposed API: the launch
   * gets an extensions folder of its own, `<run>/extensions-<label>`, so the other launches never see them.
   */
  withExtensions?: readonly string[];
  /**
   * Extensions of other publishers, by their ids in `PINNED_EXTENSIONS` (tools/acceptance-pinned-extensions.ts), that
   * this launch alone installs from their pinned Open VSX files. The launch gets an extensions folder of its own, and
   * the run fetches the files only when it makes the launch.
   */
  pinnedExtensions?: readonly string[];
  /** Whether the editor opens a debugging port for the run's renderer helpers. */
  debuggingPort?: boolean;
  /** Extensions, by id, that the editor starts disabled. */
  disabledExtensions?: readonly string[];
  /** Whether the editor starts with workspace trust on, so a folder opens untrusted until the user trusts it. */
  workspaceTrust?: boolean;
  /**
   * Ids of stand-ins the run puts into this launch's own extensions folder before it starts: a manifest only, with no
   * code and no contribution, carrying the id it stands for.
   */
  standIns?: readonly string[];
  /**
   * Ids of stand-ins with code: each is copied from `tests/acceptance/fixtures/stand-ins/<id>/` into this launch's own
   * extensions folder before it starts, in place of an extension of the same id that the run installed.
   */
  codeStandIns?: readonly string[];
  /** The display language the editor starts in, as its `--locale` switch takes it. */
  locale?: string;
  /**
   * The language id of a fixture language pack the launch installs, packaged from the language suite's fixtures: an
   * extension that contributes a display language and translates nothing.
   */
  languagePack?: string;
}

/** One launch of the VSCodium run, in the order the run makes them. */
export type Launch = RunnerLaunch | PlainLaunch;

/** One failing connect of the VSCodium run: its own launch on `alias`, the script its window answers from. */
export interface FailureCase {
  alias: string;
  /** The name of the launch, `failure-<label>`; without it the launch is `failure-<alias>`, so one alias can run twice. */
  label?: string;
  cite: string;
  script: unknown[];
  dialog: string;
  /** Settings merged over the run's base settings for the connect's launch. */
  settings?: Record<string, unknown>;
  /** Ports of the client's loopback the run listens on while each attempt of the case's launch runs. */
  clientListeners?: readonly number[];
  /** The bound the dialog's time is checked against: at most `milliseconds` after the first record line whose surface is `from`. */
  bound?: {from: string; milliseconds: number; cite: string};
}

/** The extensions only some launches install, by id, with their package names, the ones their VSIX files carry. */
export const LAUNCH_EXTENSIONS: ReadonlyMap<string, string> = new Map([
  ['remote-oss.remote-explorer', 'remote-explorer'],
  ['remote-oss.remote-containers', 'remote-containers'],
  ['remote-oss.vscode-remote-extensionpack', 'vscode-remote-extensionpack'],
  ['remote-oss.remote-wsl', 'remote-wsl'],
]);

/** What a launch the renderer helpers read needs: the debugging port, and window titles they can find a window by. */
/**
 * The window's local ports for every launch of the `ssh` group but those of `WINDOW_PORT_DEFAULT_LAUNCHES` (#2585, #2586,
 * #2616, #2639): below the client's ephemeral port range, which on Linux starts at 32768, so no outgoing connection of the
 * client holds a port the search judges free by connecting. Without a range the search picks from 49152 up, inside it.
 * The harness refuses a run on a machine whose ephemeral range overlaps it (`windowPortRangeProblem`).
 */
export const WINDOW_PORT_RANGE = '20000-20999';

/** The lowest port of the client's ephemeral range on Linux by default: the ports a row names for the client to hold or search stay below it. */
export const CLIENT_EPHEMERAL_LOWEST = 32_768;

/** The setting that holds the window's port range. */
export const WINDOW_PORT_RANGE_SETTING = 'remote.SSH.preferredLocalPortRange';

/** The launches of the `ssh` group that keep the search's default window port, each with what needs it; a launch gets the range and its rows that need the default opt out for themselves, as `ssh-core`'s session-hints rows do. */
export const WINDOW_PORT_DEFAULT_LAUNCHES: Readonly<Record<string, string>> = {
  'ssh-agents':
    "its rows read the settings with core's agent-host keys at their defaults",
  'config-files':
    'its rows compare the settings file the editor read with the one the launch was given',
};

/** What is wrong with the window port range `range` on a machine whose kernel's ephemeral range reads `ephemeral`, if anything. */
export function windowPortRangeProblem(
  range: string,
  ephemeral: string,
): string | undefined {
  const [first, last] = range.split('-').map(Number);
  const [lowest, highest] = ephemeral.trim().split(/\s+/u).map(Number);
  if (
    first === undefined ||
    last === undefined ||
    lowest === undefined ||
    highest === undefined ||
    [first, last, lowest, highest].some(Number.isNaN)
  ) {
    return `the window port range ${range} or the ephemeral range "${ephemeral.trim()}" cannot be read`;
  }
  return first <= highest && last >= lowest
    ? `the window port range ${range} overlaps this machine's ephemeral port range ${String(lowest)}-${String(highest)}: an outgoing connection of the client can hold a port the search finds free, so the launch's rows would fail at random; set the range outside ${String(lowest)}-${String(highest)}`
    : undefined;
}

/**
 * The setting that switches off the palette's history of commands run from it ([oss]
 * `src/vs/workbench/browser/workbench.contribution.ts`: "Set to 0 to disable command history"): a launch whose rows read
 * the order of the palette's list has it from the start, so no earlier row's command leads the alphabetical list.
 */
const PALETTE_HISTORY_OFF = {'workbench.commandPalette.history': 0} as const;

const RENDERER_LAUNCH = {
  kind: 'plain',
  debuggingPort: true,
  // The renderer helpers find a window by its title: its folder name in brackets, `[]` for a window with none. Core's
  // dialogs are drawn in the window, where a row reads and answers them: a native one is out of the page's sight.
  settings: {'window.title': '[${rootName}]', 'window.dialogStyle': 'custom'},
} as const;

/** The environment of the launches that run the files of `tests/acceptance/windows`, and of the fresh-profile launch that splits one of them off. */
const WINDOWS_ENVIRONMENT = {REMOTE_OSS_SENTINEL: 'sent1nel-<run>'};

/** What the explorer's launches share: the explorer and its proposed API, read by the renderer helpers. */
const EXPLORER_LAUNCH = {
  ...RENDERER_LAUNCH,
  withExtensions: ['remote-oss.remote-explorer'],
  // The remote name after the folder, as core's own label gives it, so a claimed window's page is found by its state.
  settings: {
    ...RENDERER_LAUNCH.settings,
    'window.title': '[${rootName}]${remoteName}',
  },
  // The explorer appends each push its inbox receives from Remote - SSH to this file, which `companionCalls` reads.
  environment: {
    REMOTE_OSS_ACCEPTANCE_COMPANION_RECORD: '<run>/companion-record.jsonl',
    // The file the stand-in companion reads, at each call, for how that call ends (`setStandInModes`).
    REMOTE_OSS_ACCEPTANCE_STAND_IN_MODE: '<run>/stand-in-mode.json',
  },
} as const;

/**
 * The editor's gallery variables pointed at a closed port, so that the Extensions view has no gallery data, and so that
 * the install of a VSIX, which also installs the members its `extensionPack` names, finds them only among the files
 * the run gives it and never in the public gallery (#3444).
 */
export const UNREACHABLE_GALLERY = {
  VSCODE_GALLERY_SERVICE_URL: 'http://127.0.0.1:1',
  VSCODE_GALLERY_ITEM_URL: 'http://127.0.0.1:1',
  VSCODE_GALLERY_CONTROL_URL: 'http://127.0.0.1:1',
  VSCODE_GALLERY_RESOURCE_URL_TEMPLATE:
    'http://127.0.0.1:1/{publisher}/{name}/{version}/{path}',
} as const;

/** What the trust launches share: workspace trust on, read by the renderer helpers. */
const TRUST_LAUNCH = {...RENDERER_LAUNCH, workspaceTrust: true} as const;

/**
 * What the containers launches share: Dev Containers and its proposed API, the renderer, core's dialogs drawn in the
 * window where the renderer reads them, and the server downloaded from the run's download host.
 */
/** The address the rows of `containers-env-host` publish their daemon on, which the editor of that launch has as `DOCKER_HOST`. */
export const ENGINE_HOST_ADDRESS = 'tcp://127.0.0.1:23760';

/** The endpoint of the engine's own socket, which the editor of `containers-env-socket` has as `DOCKER_HOST`. */
export const ENGINE_OWN_SOCKET = 'unix:///var/run/docker.sock';

/** The context that the editor of `containers-env-host` has as `DOCKER_CONTEXT`, which its rows make. */
export const ENGINE_HOST_CONTEXT = 'c133-env-conflict';

/** The address that the editor of `containers-ssh-env-host` has as `DOCKER_HOST`: the SSH Docker host its row publishes there. */
export const SSH_ENGINE_HOST_ADDRESS = 'ssh://engine@127.0.0.1:23722';

/** The context that the editor of `containers-env-ctx` has as `DOCKER_CONTEXT`, which its row makes. */
export const ENGINE_CONTEXT_NAME = 'c133-env-dead';

/**
 * The Docker configuration folder of the account that runs the acceptance, which the editor of `containers-git` keeps
 * as its own: that editor's `HOME` is the run's, and an engine reached through a context of the account (macOS) would
 * otherwise be lost with it.
 */
export function hostDockerConfig(
  environment: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return environment.DOCKER_CONFIG ?? path.join(home, '.docker');
}

const CONTAINERS_LAUNCH = {
  ...RENDERER_LAUNCH,
  withExtensions: ['remote-oss.remote-containers'],
  settings: {
    ...RENDERER_LAUNCH.settings,
    // The folder dialog is the in-window one, which the renderer helpers can type into.
    'files.simpleDialog.enable': true,
    'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
    // A new window opens no Welcome page of its own, which would replace the preview tab of a file a row reads, later on a
    // slower machine.
    'workbench.startupEditor': 'none',
  },
} as const;

// Container Tools at its pinned release, for the rows of #3826. It gets launches of its own because its activity-bar entry
// and views would change what the other containers launches observe. It carries a telemetry client, so the launch sets
// the editor's telemetry off whatever the editor's default is.
const CONTAINERS_TOOLS_LAUNCH = {
  ...CONTAINERS_LAUNCH,
  pinnedExtensions: ['ms-azuretools.vscode-containers'],
  settings: {
    ...CONTAINERS_LAUNCH.settings,
    'telemetry.telemetryLevel': 'off',
  },
} as const;

/**
 * The genuine VS Code launch: VS Code at the floor of ADR-0007 runs the extensions with their real dialogs, which the
 * rows read and answer in the window. The run makes it only when `--launches` names it, and it is the table's last.
 */
const GENUINE_LAUNCH: PlainLaunch = {
  ...RENDERER_LAUNCH,
  label: 'genuine',
  suite: 'genuine',
  client: 'vscode',
  namedOnly: true,
  withExtensions: ['remote-oss.remote-explorer'],
  settings: {
    ...RENDERER_LAUNCH.settings,
    'remote.SSH.localServerDownload': 'off',
    // Genuine VS Code makes its own requests from the runner; none of them is wanted.
    'telemetry.telemetryLevel': 'off',
    'update.mode': 'none',
    'extensions.autoCheckUpdates': false,
    'extensions.autoUpdate': false,
    'workbench.enableExperiments': false,
    'workbench.settings.enableNaturalLanguageSearch': false,
    'chat.disableAIFeatures': true,
  },
  // The empty script makes the extension show its real dialogs.
  environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
};

/**
 * The genuine client with our Dev Containers and Docker: the server comes from the run's stand-in licensed host, so the
 * licence question of a server under terms of its own is asked and nothing reaches the editor's publisher. The other
 * Dev Containers extension is never installed.
 */
const GENUINE_CONTAINERS_LAUNCH: PlainLaunch = {
  ...GENUINE_LAUNCH,
  label: 'genuine-containers',
  suite: 'genuine-containers',
  withExtensions: ['remote-oss.remote-containers'],
  environment: {
    ...GENUINE_LAUNCH.environment,
    // The pull request lookup of Clone GitHub Pull Request in Container Volume goes to the download host's stand-in.
    REMOTE_OSS_GITHUB_API: '${HARNESS_DOWNLOADS_LOCAL}/github',
  },
  settings: {
    ...GENUINE_LAUNCH.settings,
    // The folder dialog is the in-window one, which the renderer helpers can type into.
    'files.simpleDialog.enable': true,
    'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LICENSED}',
  },
};

/**
 * The genuine client with our Dev Containers and Docker and the editor's publisher as the server's address, so the licence
 * question is asked and an acceptance downloads the server from there, which the genuine job allows for these launches
 * only. Profile A accepts and installs into the run's `vscode` volume.
 */
const GENUINE_CONTAINERS_ACCEPT_A_LAUNCH: PlainLaunch = {
  ...GENUINE_CONTAINERS_LAUNCH,
  label: 'genuine-accept-a',
  suite: 'genuine-accept-a',
  publisherDownloads: true,
  settings: {
    ...GENUINE_CONTAINERS_LAUNCH.settings,
    'remote.serverDownloadBaseUrl': 'https://update.code.visualstudio.com',
  },
};

/** The same in a fresh profile (a launch has a user-data folder of its own), which meets profile A's volume. */
const GENUINE_CONTAINERS_ACCEPT_B_LAUNCH: PlainLaunch = {
  ...GENUINE_CONTAINERS_ACCEPT_A_LAUNCH,
  label: 'genuine-accept-b',
  suite: 'genuine-accept-b',
};

/**
 * The genuine client with Remote - SSH and the editor's publisher as the server's source: the licence question is asked
 * in a profile of its own, and Accept and Continue takes the server of the client's commit from the publisher, which
 * the genuine job allows for this launch alone. The template names the update service's Alpine server, since the
 * run's SSH host is Alpine.
 */
const GENUINE_LICENSED_LAUNCH: PlainLaunch = {
  ...GENUINE_LAUNCH,
  label: 'genuine-licensed',
  suite: 'genuine-licensed',
  publisherDownloads: true,
  settings: {
    ...GENUINE_LAUNCH.settings,
    'remote.SSH.serverDownloadUrlTemplate':
      'https://update.code.visualstudio.com/commit:${commit}/server-linux-alpine/${quality}',
  },
};

/** The genuine client with the proposed API not enabled: what a user of VS Code sees before the family's setup. */
const SSH_NO_PROPOSALS_LAUNCH: PlainLaunch = {
  ...GENUINE_LAUNCH,
  label: 'ssh-no-proposals',
  suite: 'ssh-no-proposals',
  proposedApi: false,
};

/**
 * The host setup of the secrets launch: both keyboard-interactive accounts get the run's password again, and
 * harness-expired's is marked expired again. `docker exec` sees the container's `HOST_PASSWORD`, which `start-sshd` only
 * unsets in its own shell.
 */
const SECRETS_ACCOUNTS_RESET =
  'printf "%s:%s\\n" harness-2fa "$HOST_PASSWORD" harness-expired "$HOST_PASSWORD" | chpasswd && chage -d 0 harness-expired';

/**
 * The command that ends the servers of the harness account and waits, up to ten seconds, until none is left, failing
 * when one is: a connect that starts at once would otherwise find the old server's pid file and reuse its process.
 */
const END_SERVERS =
  "pkill -f '/home/harness/[.]vscodium-server-insiders/bin/'; " +
  'for i in $(seq 1 20); do ' +
  "pgrep -f '/home/harness/[.]vscodium-server-insiders/bin/' >/dev/null || exit 0; " +
  'sleep 0.5; done; exit 1';

/**
 * The host setup of a launch whose connect must start the server itself: the servers of the harness account are ended
 * and gone, and the agent links of earlier launches removed, so the window's session is the one that starts the server.
 */
const NO_RUNNING_SERVER: readonly HostSetupEntry[] = [
  {command: END_SERVERS},
  {command: 'rm -f /tmp/vscode-ssh-auth-sock-*'},
];

/** The host setup of the agent-notmp launch: the ACL entry that keeps harness-notmp from creating links in /tmp, put back. */
const AGENT_NOTMP_ACL = 'setfacl -m u:harness-notmp:r-x /tmp';

/** The login-shells suite's test files that run on the Alpine host. */
const LOGIN_SHELLS_ALPINE_FILES: readonly string[] = [
  'accounts.test.ts',
  'fish.test.ts',
  'more-shells.test.ts',
  'profile-environment.test.ts',
  'startup-files.test.ts',
  'window-modes.test.ts',
  'zz-state.test.ts',
];

/** The login-shells suite's test files about what a startup file does to the connect, which run on the Ubuntu 26.04 host. */
const LOGIN_SHELLS_UBUNTU_FILES: readonly string[] = [
  'install-tools.test.ts',
  'profile-handoff.test.ts',
  'timeouts.test.ts',
];

/** The first part of the containers suite's test files: about half its time, from the start of the alphabet. */
const CONTAINERS_A_FILES: readonly string[] = [
  'apple-command.test.ts',
  'attach-command.test.ts',
  'attach-container-apple.test.ts',
  'attach-machine-settings.test.ts',
  'attach-rows.test.ts',
  'attached-features.test.ts',
  'authoring-compose.test.ts',
  'authoring-container.test.ts',
  'authoring-feature-options.test.ts',
  'authoring-features.test.ts',
  'authoring-flows.test.ts',
  'authoring-optional.test.ts',
  'authoring-options.test.ts',
  'authoring-pick.test.ts',
  'authoring-reuse.test.ts',
  'authoring-sweep.test.ts',
  'authoring-templates.test.ts',
  'authoring-where.test.ts',
  'authoring.test.ts',
  'cache-volume.test.ts',
  'compose-checks.test.ts',
  'compose-commands.test.ts',
  'compose-dialog-actions.test.ts',
  'compose-empty-lists.test.ts',
  'compose-engine.test.ts',
  'compose-foreign.test.ts',
  'compose-images.test.ts',
  'compose-lifecycle.test.ts',
  'compose-names.test.ts',
  'compose-override.test.ts',
  'compose-start.test.ts',
  'compose-view.test.ts',
  'compose-volume.test.ts',
  'config-watch-compose.test.ts',
  'config-watch.test.ts',
  'configuration-errors.test.ts',
  'configuration-open.test.ts',
  'configuration-picker.test.ts',
  'configure-features-after.test.ts',
  'configure-features-mirrored.test.ts',
  'configure-features-pick.test.ts',
  'configure-features-states.test.ts',
  'configure-features.test.ts',
  'connect-progress.test.ts',
  'connect-reading.test.ts',
  'containers-log.test.ts',
  'created-container.test.ts',
  'creation-options.test.ts',
  'details.test.ts',
  'dev-port.test.ts',
  'dev-volumes.test.ts',
  'docker-answers.test.ts',
  'docker-availability.test.ts',
  'docker-context.test.ts',
  'docker-down-surfaces.test.ts',
  'dockerfile.test.ts',
  'dotfiles-block.test.ts',
  'dotfiles-commands.test.ts',
  'dotfiles-edge.test.ts',
  'dotfiles-entry.test.ts',
  'dotfiles-lifecycle.test.ts',
  'dotfiles-long.test.ts',
  'dotless-configuration.test.ts',
  'edit-session-dormant.test.ts',
  'engine-dialogs.test.ts',
  'extensions.test.ts',
  'gate.test.ts',
  'glibc-server.test.ts',
  'help.test.ts',
  'host-compose.test.ts',
  'host-dialog-lines.test.ts',
  'host-gpu.test.ts',
  'host-image-labels.test.ts',
  'host-registry.test.ts',
  'host-requirements.test.ts',
  'image-build.test.ts',
  'initialize-input.test.ts',
  'launch.test.ts',
  'lifecycle-commands.test.ts',
  'lifecycle-markers.test.ts',
  'lifecycle-more.test.ts',
  'lifecycle-order.test.ts',
  'log-files.test.ts',
  'log-terminal.test.ts',
  'machine-settings.test.ts',
  'mount-settings.test.ts',
  'multi-root.test.ts',
  'open-folder-arguments.test.ts',
  'open-folder-attached.test.ts',
  'open-folder-dialog.test.ts',
  'open-folder-failure.test.ts',
  'open-folder-virtual.test.ts',
  'open-folder.test.ts',
  'progress-bar.test.ts',
  'rebuild-close.test.ts',
  'rebuild-config.test.ts',
  'rebuild-images.test.ts',
  'rebuild-virtual.test.ts',
];

/**
 * The containers suite's test files whose rows read the user's home folder as the product writes it (`~`): they run in
 * a launch whose home folder is the run's folder, which holds the run's user data, so that a path of the user data
 * folder is under the home folder on every client.
 */
const CONTAINERS_HOME_FILES: readonly string[] = [
  'authoring-user-data.test.ts',
];

/** The second part of the containers suite's test files: the rest, from recent-entry on. */
const CONTAINERS_B_FILES: readonly string[] = [
  'recent-entry.test.ts',
  'reconnect-give-up.test.ts',
  'reconnect.test.ts',
  'recovery.test.ts',
  'relaunch.test.ts',
  'remote-environment.test.ts',
  'reopen-command.test.ts',
  'reopen-notification.test.ts',
  'repository-configurations.test.ts',
  'resolve-reload.test.ts',
  'reuse-more.test.ts',
  'reuse-sweep.test.ts',
  'reuse.test.ts',
  'server-install.test.ts',
  'server-rows.test.ts',
  'setup-failure-actions.test.ts',
  'setup-failure-state.test.ts',
  'startup-surface.test.ts',
  'switch-container.test.ts',
  'targets-menus.test.ts',
  'template-catalogue.test.ts',
  'test-connection.test.ts',
  'transport-token.test.ts',
  'ubuntu-base.test.ts',
  'user-env.test.ts',
  'users.test.ts',
  'workspace-mount.test.ts',
  'workspace-window.test.ts',
  'wsl-settings-linux.test.ts',
];

/** The form of a launch's label and of a failing connect's alias: lower-case letters, digits and hyphens, starting with a letter. */
export const LABEL_FORM = /^[a-z][a-z0-9-]*$/;

/**
 * The launches that may set `remote.SSH.configFile` themselves, by label: `ssh-agents`, `connect-pickers` and the three `ssh-askpass` launches, whose rows name their own files. Every other launch uses the run's
 * ssh_config, which the harness hosts reach.
 */
export const CONFIG_FILE_LAUNCHES: readonly string[] = [
  'ssh-agents',
  'connect-pickers',
  'ssh-askpass',
  'ssh-askpass-env',
  'ssh-askpass-space',
];

/**
 * The environment of a run: `base` with its search path under the one key `PATH` and `variables` over it. A Windows
 * process names the variable `Path`, and a copy of its environment keeps that key, so a `<path>` read from `PATH` would
 * be empty, and a launch's own `PATH` would stand beside the key `Path`, of which Node passes the first in sorted order
 * to a child: when both casings are present, `PATH` is the one that is kept.
 */
export function runEnvironmentOf(
  base: Readonly<Record<string, string | undefined>>,
  variables: object,
): Record<string, string | undefined> {
  const keys = pathKeysOf(base);
  const [first] = keys;
  return {
    ...Object.fromEntries(
      Object.entries(base).filter(([key]) => !keys.includes(key)),
    ),
    ...(first === undefined ? {} : {PATH: base[first]}),
    ...variables,
  };
}

/** The keys of `base` that name the search path, in sorted order, as the Windows job's log records them. */
export function pathKeysOf(
  base: Readonly<Record<string, string | undefined>>,
): string[] {
  return Object.keys(base)
    .filter(key => key.toUpperCase() === 'PATH')
    .sort();
}

/** The token for the run's folder, which a launch's settings and environment may name. */
const RUN_FOLDER_TOKEN = '<run>';

/** The folder of the run's Kubernetes cluster in the run's folder: its `kubeconfig`, and `bin` with its `kubectl`. */
export const KUBERNETES_FOLDER = 'kubernetes';

/** The pod of the run's Kubernetes cluster: its namespace, the kubeconfig's current one, and its one container. */
export const K8S_POD = {
  namespace: 'acceptance',
  name: 'pod-window',
  container: 'main',
} as const;

/** The token for the run's `PATH`. */
const RUN_PATH_TOKEN = '<path>';

/** The token for the separator of the entries of a `PATH`: a colon, and a semicolon on Windows, whose drive letters hold colons. */
const PATH_SEPARATOR_TOKEN = '<pathsep>';

/** The environment of the Install devcontainer CLI launches: a home of the run's own, the two folders first on the PATH, and the editor keeping that PATH. */
const USER_CLI_ENVIRONMENT = {
  HOME: `${RUN_FOLDER_TOKEN}/home`,
  PATH: `${RUN_FOLDER_TOKEN}/home/bin${PATH_SEPARATOR_TOKEN}${RUN_FOLDER_TOKEN}/home/.local/bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
  HARNESS_RUN_PATH: RUN_PATH_TOKEN,
  XDG_CACHE_HOME: `${RUN_FOLDER_TOKEN}/xdg/cache`,
  XDG_CONFIG_HOME: `${RUN_FOLDER_TOKEN}/xdg/config`,
  XDG_DATA_HOME: `${RUN_FOLDER_TOKEN}/xdg/data`,
  XDG_STATE_HOME: `${RUN_FOLDER_TOKEN}/xdg/state`,
  VSCODE_CLI: '1',
} as const;

/**
 * The token for what a `PATH` adds on Windows so that the login terminal's `powershell.exe` is found there: the
 * separator and the folder of Windows PowerShell; nothing elsewhere. It holds no `docker`.
 */
const POWERSHELL_PATH_TOKEN = '<powershell-path>';

/** The launches of an SSH host that is also an engine, with an editor that has no engine of its own: the PATH is the run's ssh-only folder. */
const SSH_ENGINE_LAUNCH: Omit<PlainLaunch, 'label' | 'suite'> = {
  ...RENDERER_LAUNCH,
  withExtensions: ['remote-oss.remote-containers'],
  registry: true,
  templates: true,
  settings: {
    ...RENDERER_LAUNCH.settings,
    'remote.SSH.remotePlatform': {harness: 'linux', 'engine-host': 'linux'},
  },
  // VSCODE_CLI: the editor keeps this PATH and does not put the login shell's back (as `containers-nodocker`). The
  // rows' own process has this PATH too, so the run's own is named as HARNESS_RUN_PATH for them to put back. On Windows
  // the PATH also names the folder of PowerShell, which the login terminal runs ssh through by its bare name.
  environment: {
    PATH: `${RUN_FOLDER_TOKEN}/ssh-only-bin${POWERSHELL_PATH_TOKEN}`,
    HARNESS_RUN_PATH: RUN_PATH_TOKEN,
    // Empty, which the Docker CLI reads as unset: a run that starts with a DOCKER_HOST (the engine stand-in of a Windows
    // runner) does not hand it to this editor, which has no engine.
    DOCKER_HOST: '',
    VSCODE_CLI: '1',
  },
};

/** The token for the run's `PATH` without the folder that holds docker, and the one for that folder. */
const PATH_WITHOUT_DOCKER_TOKEN = '<path-without-docker>';

const DOCKER_FOLDER_TOKEN = '<docker-folder>';

/** The token for the run's `PATH` without the entries under Git for Windows' folder (a Windows client). */
const PATH_WITHOUT_GIT_TOKEN = '<path-without-git>';

/** A value with `replace` applied to each string in it, at any depth; every other value is kept. */
function withStrings<Value>(
  value: Value,
  replace: (text: string) => string,
): Value {
  if (typeof value === 'string') {
    return replace(value) as Value;
  }
  if (Array.isArray(value)) {
    return value.map(item => withStrings(item as unknown, replace)) as Value;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        withStrings(item as unknown, replace),
      ]),
    ) as Value;
  }
  return value;
}

/**
 * A value with the run's tokens put in: each string in it, at any depth, with the run's folder in place of `<run>`, the
 * run's `PATH` in place of `<path>`, the separator of a `PATH` (a colon, a semicolon on Windows) in place of `<pathsep>`, that `PATH` without the folder that holds docker in place of `<path-without-docker>`
 * and that folder in place of `<docker-folder>` (none when the `PATH` holds no docker), and, on Windows, that `PATH`
 * without the entries under Git for Windows' folder in `programFiles` in place of `<path-without-git>`.
 */
export function withRunTokens<Value>(
  value: Value,
  runFolder: string,
  searchPath: string,
  platform: string = process.platform,
  probes?: PathProbes,
  programFiles: string = process.env.ProgramFiles ?? '',
  systemRoot: string = process.env.SystemRoot ?? 'C:\\Windows',
): Value {
  const without = withoutDocker(searchPath, platform, probes);
  return withStrings(value, text =>
    text
      .replaceAll(RUN_FOLDER_TOKEN, runFolder)
      .replaceAll(PATH_WITHOUT_DOCKER_TOKEN, without.searchPath)
      .replaceAll(
        PATH_WITHOUT_GIT_TOKEN,
        withoutGit(searchPath, platform, programFiles),
      )
      .replaceAll(DOCKER_FOLDER_TOKEN, without.folder)
      .replaceAll(
        POWERSHELL_PATH_TOKEN,
        platform === 'win32'
          ? `;${systemRoot}\\System32\\WindowsPowerShell\\v1.0`
          : '',
      )
      .replaceAll(PATH_SEPARATOR_TOKEN, platform === 'win32' ? ';' : ':')
      .replaceAll(RUN_PATH_TOKEN, searchPath),
  );
}

/**
 * The harness variables a launch's settings and host setup may name, as `${<name>}`: the download host's bases (a WSL
 * distro's too), its port and its certificate file, the pinned OpenSSH client's path, and the client's commit.
 */
const HARNESS_BASE_NAMES: readonly string[] = [
  'HARNESS_CLIENT_COMMIT',
  'HARNESS_DOWNLOADS_BRIDGE',
  'HARNESS_DOWNLOADS_HTTP',
  'HARNESS_DOWNLOADS_HTTPS',
  'HARNESS_DOWNLOADS_LICENSED',
  'HARNESS_DOWNLOADS_LOCAL',
  'HARNESS_DOWNLOADS_PORT',
  'HARNESS_DOWNLOADS_CERTIFICATE',
  'HARNESS_DOWNLOADS_DISTRO_BASE',
  'HARNESS_EARLIER_SERVER_URL',
  'HARNESS_SSH_CLIENT',
];

/**
 * A value with the run's download bases put in: each string in it, at any depth, with `${<name>}` replaced by the
 * value of each name of `HARNESS_BASE_NAMES` that `bases` holds. Every other `${…}` stays as written, so the product's
 * own placeholders reach the product.
 */
export function withHarnessBases<Value>(
  value: Value,
  bases: Readonly<Record<string, string | undefined>>,
): Value {
  return withStrings(value, text =>
    HARNESS_BASE_NAMES.reduce((replaced, name) => {
      const base = bases[name];
      return base === undefined
        ? replaced
        : replaced.replaceAll(`\${${name}}`, base);
    }, text),
  );
}

/** One launch of the client search: the `remote.SSH.path` it sets, what it extra sets, the calls it must make, and, for a case that fails, its dialog and its answers. */
export interface ClientCase {
  label: string;
  /** The criteria the case proves. */
  cite: string;
  /** The value of `remote.SSH.path`; null leaves the setting unset. */
  setting: string | null;
  settings?: Readonly<Record<string, unknown>>;
  environment?: Readonly<Record<string, string>>;
  /** The programs checked, in order, by their name under `clients/`. */
  checked: readonly string[];
  /** The program the lookup and the connection run; null when no program was used for either. */
  used: string | null;
  /** The failure dialog's text, for a case that fails. */
  dialog?: string;
  /** The case's answers, as `FailureCase.script` holds them. */
  script?: unknown[];
}

/** The client-search launches, from tests/acceptance/suite-client/cases.json, which the client suite also reads. */
export function clientCases(root: string): ClientCase[] {
  const {cases} = JSON.parse(
    readFileSync(
      path.join(root, 'tests', 'acceptance', 'suite-client', 'cases.json'),
      'utf8',
    ),
  ) as {cases: ClientCase[]};
  for (const each of cases) {
    if (!LABEL_FORM.test(each.label)) {
      throw new Error(
        `a client case's label must match ${String(LABEL_FORM)}: "${each.label}"`,
      );
    }
  }
  return cases;
}

/** The failing connects, from tests/acceptance/suite-failure/cases.json, which the failure suite also reads. */
export function failureCases(root: string): FailureCase[] {
  const {cases} = JSON.parse(
    readFileSync(
      path.join(root, 'tests', 'acceptance', 'suite-failure', 'cases.json'),
      'utf8',
    ),
  ) as {cases: FailureCase[]};
  const labels: string[] = [];
  for (const failure of cases) {
    // The alias becomes part of a file name, a test-cli label and a URI authority.
    if (!LABEL_FORM.test(failure.alias)) {
      throw new Error(
        `a failing connect's alias must match ${String(LABEL_FORM)}: "${failure.alias}"`,
      );
    }
    const label = failure.label ?? failure.alias;
    if (failure.label !== undefined && !LABEL_FORM.test(failure.label)) {
      throw new Error(
        `a failing connect's label must match ${String(LABEL_FORM)}: "${failure.label}"`,
      );
    }
    if (labels.includes(label)) {
      throw new Error(`two failing connects share the label "${label}"`);
    }
    labels.push(label);
  }
  return cases;
}

/** The label of the launch of a failing connect. */
export function failureLabel(alias: string): string {
  return `failure-${alias}`;
}

/**
 * One case of a host-case suite: one launch per case, with its host setup, its settings and its script. The suite's
 * own rows read the rest of the case's fields from the same cases file.
 */
export interface HostCase {
  /** The name of the case; the launch is `<suite prefix>-<label>`. */
  label: string;
  /** The cite of the case's rows: the criterion of the case and its label, in parentheses. */
  cite: string;
  /** The authority the window opens, default `harness`. */
  authority?: string;
  /** Settings merged over the run's base settings for the case's launch. */
  settings: Record<string, unknown>;
  /** Text written after the last member of the settings file with no comma before it: a syntax error. */
  settingsTail?: string;
  /** The base of the host the case's window connects to, when it is not the Alpine host the run starts with. */
  hostBase?: Exclude<HostBase, 'alpine'>;
  /** Whether the case names the earlier release's server archive (`${HARNESS_EARLIER_SERVER_URL}`), which the run then fetches and serves. */
  earlierServerArchive?: true;
  /** The ports a non-product listener holds on the host before the connect. */
  holders?: number[];
  /** The port the case expects the server to listen on: a number, or `random` for any port outside the ranges. */
  port?: number | 'random';
  /** Keeps the previous launch's server, running, and its files on the host, so the case reuses them. */
  keepServer?: boolean;
  /** Keeps the previous launch's files on the host but stops its server. */
  keepFiles?: boolean;
  /** The label of the primer case, listed right before this one, that makes the state this case keeps. */
  needs?: string;
  /**
   * Whether this case only makes the state of the case that needs it: its launch is a part of that case's launch, and
   * a run makes it only when the case is named.
   */
  primer?: true;
  /** Whether the case's launch starts the CLI-source editor, with a stand-in CLI archive on the download host. */
  cliStandIn?: true;
  /** Further commands the host's `sh` runs, in order, after the suite's own setup. */
  setup?: string[];
  /** The script the case's window answers from; the suite's dialog script when absent. */
  script?: unknown[];
}

/** A suite of host cases: its folder, the prefix of its launches' labels, and what its setup removes. */
export interface HostCaseSuite {
  /** The folder under tests/acceptance; its `cases.json` lists the cases. */
  suite: string;
  /** The prefix of the launches' labels. */
  prefix: string;
  /** The variable that names the case to the window's rows. */
  caseVariable: string;
  /** The folders the setup removes before a case that keeps nothing. */
  removed: readonly string[];
}

/**
 * The cases of the template catalogue (tooling-57): an index on the download host that does not parse, an address on it
 * whose connection is dropped, and an address no resolver knows, which only the `http.proxy` setting can reach. Each is a
 * launch of `containers-index`, whose index address is that case's.
 */
const INDEX_CASES = [
  {
    label: 'broken',
    address: '${HARNESS_DOWNLOADS_LOCAL}/templates/broken-index.json',
  },
  {label: 'down', address: '${HARNESS_DOWNLOADS_LOCAL}/templates/unreachable'},
  {
    label: 'proxy',
    address: 'http://catalogue.invalid/templates/devcontainer-index.json',
  },
] as const;

/** The host-case suites, in the order the run makes their launches. */
export const HOST_CASE_SUITES: readonly HostCaseSuite[] = [
  {
    suite: 'suite-ports',
    prefix: 'ports',
    caseVariable: 'HARNESS_PORTS_CASE',
    removed: [],
  },
  {
    suite: 'suite-install',
    prefix: 'install',
    caseVariable: 'HARNESS_INSTALL_CASE',
    removed: [
      '/home/harness/.vscodium-server-insiders',
      '/mnt/small/data',
      '/tmp/srv',
      '/home/harness/inst',
    ],
  },
  {
    suite: 'suite-platform',
    prefix: 'platform',
    caseVariable: 'HARNESS_PLATFORM_CASE',
    removed: [],
  },
];

/** The cases of a host-case suite, in the order the run makes their launches, from its cases.json. */
export function hostCases(root: string, suite: string): HostCase[] {
  const {cases} = JSON.parse(
    readFileSync(
      path.join(root, 'tests', 'acceptance', suite, 'cases.json'),
      'utf8',
    ),
  ) as {cases: HostCase[]};
  const labels: string[] = [];
  for (const entry of cases) {
    // The label becomes part of file names, a test-cli label and an extension-host variable.
    if (!LABEL_FORM.test(entry.label)) {
      throw new Error(
        `a ${suite} case's label must match ${String(LABEL_FORM)}: "${entry.label}"`,
      );
    }
    if (labels.includes(entry.label)) {
      throw new Error(`two ${suite} cases share the label "${entry.label}"`);
    }
    labels.push(entry.label);
  }
  cases.forEach((entry, position) => {
    const primer = cases[position - 1];
    if (
      entry.needs !== undefined &&
      !(primer?.primer === true && primer.label === entry.needs)
    ) {
      throw new Error(
        `the ${suite} case "${entry.label}" needs "${entry.needs}", which must be the primer case listed right before it`,
      );
    }
    if (entry.primer === true && cases[position + 1]?.needs !== entry.label) {
      throw new Error(
        `the ${suite} primer "${entry.label}" must be listed right before the case that needs it`,
      );
    }
  });
  return cases;
}

/** The label of a host case's launch. */
export function hostCaseLabel(
  suite: HostCaseSuite,
  hostCase: HostCase,
): string {
  return `${suite.prefix}-${hostCase.label}`;
}

/**
 * The command that waits, up to thirty seconds, until no socket of the host has `port` as its local port in a state
 * that keeps a server from binding it (TIME_WAIT does not: a server sets SO_REUSEADDR), and, when one still does, prints
 * the sockets that hold it and fails: a precondition of the case that the host does not meet is a fact of the host, not
 * a red row (#2563).
 */
export function portFreeCommand(port: number): string {
  const local = `netstat -tan | awk '$4 ~ /:${String(port)}$/ && $6 != "TIME_WAIT"'`;
  return (
    'for i in $(seq 1 120); do ' +
    `${local} | grep -q . || exit 0; ` +
    'sleep 0.25; done; ' +
    `echo "port ${String(port)} is still in use on the host:"; ` +
    `netstat -tanp | awk '$4 ~ /:${String(port)}$/'; exit 1`
  );
}

/**
 * The command that waits, up to five seconds, until a listener of the host has `port` on 127.0.0.1, and, when none has,
 * prints the sockets that have `port` as their local port and the holders that run, and fails: a holder that could not
 * bind its port leaves nothing else to read.
 */
export function holderListeningCommand(port: number): string {
  return (
    'for i in $(seq 1 20); do ' +
    `netstat -ltn | grep -q ' 127.0.0.1:${String(port)} ' && exit 0; ` +
    'sleep 0.25; done; ' +
    `echo "nothing listens on 127.0.0.1:${String(port)} after 5 s; the sockets with that local port:"; ` +
    `netstat -tanp | awk '$4 ~ /:${String(port)}$/'; ` +
    'echo "the holders that run:"; ' +
    "ps | grep '[n]c -lk'; exit 1"
  );
}

/**
 * The host setup of a host case, in the order the run runs it: free the held ports; stop the server unless the case
 * keeps it; remove the suite's folders unless the case keeps the server or its files; hold the case's ports, each
 * waited on to be free of other sockets as it starts (a client socket of the host that holds the port as its local port
 * keeps the holder from binding it); then wait for each holder to listen; then the case's own commands. The brackets
 * keep `pkill` from matching the `sh -c` that runs it.
 */
export function hostSetupOf(
  hostCase: HostCase,
  suite: HostCaseSuite,
): HostSetupEntry[] {
  const entries: HostSetupEntry[] = [{command: "pkill -f 'n[c] -lk -p'; true"}];
  if (hostCase.keepServer !== true) {
    entries.push({command: END_SERVERS});
  }
  if (
    hostCase.keepServer !== true &&
    hostCase.keepFiles !== true &&
    suite.removed.length > 0
  ) {
    entries.push({command: `rm -rf ${suite.removed.join(' ')}`});
  }
  const holders = hostCase.holders ?? [];
  if (
    typeof hostCase.port === 'number' &&
    hostCase.keepServer !== true &&
    !holders.includes(hostCase.port)
  ) {
    entries.push({command: portFreeCommand(hostCase.port)});
  }
  for (const holder of holders) {
    entries.push({command: portFreeCommand(holder)});
    entries.push({
      command: `nc -lk -p ${String(holder)} -s 127.0.0.1 -e /bin/true`,
      detach: true,
    });
  }
  for (const holder of holders) {
    entries.push({command: holderListeningCommand(holder)});
  }
  for (const command of hostCase.setup ?? []) {
    entries.push({command});
  }
  return entries;
}

/**
 * A launch of suite-forwarding: a window on `alias`, an alias of the harness account that forwards the agent or X11,
 * whose connect finds the server an earlier launch's session started, with the case named for the suite.
 */
function forwardingLaunch(
  label: string,
  alias: string,
  settings?: Readonly<Record<string, unknown>>,
  hostSetup?: readonly HostSetupEntry[],
): Launch {
  return {
    label,
    runner: 'runner-remote',
    suite: 'suite-forwarding',
    folderUri: `vscode-remote://ssh-remote+${alias}/home/harness`,
    environment: {HARNESS_FORWARDING_CASE: label},
    ...(settings === undefined ? {} : {settings}),
    ...(hostSetup === undefined ? {} : {hostSetup}),
  };
}

/** Makes the variables `names` of `environment` undefined, whatever the case of their spelling: Windows names a variable without regard to case. */
export function withoutVariablesOf(
  environment: Record<string, string | undefined>,
  names: readonly string[] | undefined,
): void {
  for (const name of names ?? []) {
    for (const present of Object.keys(environment)) {
      if (present.toUpperCase() === name.toUpperCase()) {
        environment[present] = undefined;
      }
    }
    environment[name] = undefined;
  }
}

/**
 * What the launches of the remote suite give the editor: the host's platform. A Windows client asks for it in a pick that
 * nothing answers, and the connect is cancelled before ssh starts (#5324); the other launches that connect name it too.
 */
const REMOTE_SUITE_SETTINGS = {
  'remote.SSH.remotePlatform': {harness: 'linux'},
} as const;

/**
 * The launches of the VSCodium run: `local` runs suite-local in a plain window; `remote` runs suite-remote in a
 * window on `ssh-remote+harness`, where the runner is an extension of the workspace kind; `reconnect` runs
 * suite-reconnect in a second launch on the same folder, which finds the first launch's server (ruling 2); `agent`,
 * `agent-off` and `x11` run suite-forwarding on the aliases that forward the agent (the second with
 * `remote.SSH.enableAgentForwarding` false) and X11, on that same server; `x11-noxauth` runs it on the `x11fwd` alias of the Debian 12 host, which has no `xauth`; each failing connect runs suite-failure in a window on its alias, answered from its own script; `terminal` runs
 * suite-terminal with `remote.SSH.useLocalServer` off; `socket` runs suite-socket with
 * `remote.SSH.remoteServerListenOnSocket` on, after its primer `socket-prime`, a terminal-mode connect that leaves the port-kind server its AC-9 row is about (a part of `socket`, made only when `socket` is named); `slow` runs suite-slow with an extension that takes 15 s to
 * activate in the remote extension host, which the harness copies to the host first; each `client-…` launch runs
 * suite-client with a `remote.SSH.path` of its own and fake clients on the run's `PATH`; `windows` starts the editor plainly, with no
 * runner and no folder, and drives its windows through the window agent from a Node run; `no-proposals` does the
 * same without enabling the proposed API; `explorer`, `explorer-alone`, `explorer-no-proposals` and
 * `explorer-standdown` do the same with Remote Explorer installed and a debugging port, the second with Remote -
 * SSH disabled, the third without the proposed API, and the fourth with a stand-in carrying the other Remote
 * Explorer extension's id; `trust` and `trust-terminal` do the same with workspace trust on and no extension of their own, the
 * first with core's startup trust prompt on, the second with core's defaults and `remote.SSH.useLocalServer` off;
 * `containers`, `containers-standdown`, `containers-no-proposals`, `containers-trust`, `containers-volume`,
 * `containers-explorer`, `containers-ports`, `containers-features`, `containers-shutdown`, `containers-view`, `containers-context`, `containers-env-host`, `containers-env-ctx`, `containers-env-socket`, `containers-git`, `containers-display` and the two `containers-index-…` launches do the same with Dev Containers installed, the second with a stand-in carrying the other Dev
 * Containers extension's id, the third without the proposed API, the fourth with workspace trust on and core's startup
 * prompt off, the fifth for the rows that clear the `vscode` volume's server folder and the sixth with the Remote
 * Explorer installed beside it, and the seventh for the rows that read core's Ports view, with the other Dev Containers
 * installed and disabled as in `containers`; `containers-killed-23`, `containers-killed-35` and
 * `containers-killed-43` run the same `containers-killed` suite, each naming its killed case in
 * `HARNESS_KILLED_CASE`, so that a launch runs one row and kills the launch's editor last;
 * `extensionpack` installs Dev Containers and Remote - SSH from their VSIX files and then the extension pack from its own,
 * with the editor's gallery variables pointed at a closed port, so that no gallery data is the state it starts from, and
 * core's dialogs drawn in the window, so the row on the pick answers core's external-link prompt there;
 * and each case of the host-case suites (suite-ports, then suite-install) runs after every other launch,
 * with its host setup and its own script.
 */
export function launchesOf(root: string): Launch[] {
  const launches: Launch[] = [
    {label: 'local', runner: 'runner', suite: 'suite-local'},
    {
      label: 'remote',
      runner: 'runner-remote',
      suite: 'suite-remote',
      folderUri: REMOTE_FOLDER_URI,
      settings: REMOTE_SUITE_SETTINGS,
    },
    {
      label: 'reconnect',
      runner: 'runner-remote',
      suite: 'suite-reconnect',
      folderUri: REMOTE_FOLDER_URI,
    },
    forwardingLaunch('agent', 'agentfwd'),
    forwardingLaunch(
      'agent-off',
      'agentfwd-off',
      {'remote.SSH.enableAgentForwarding': false},
      NO_RUNNING_SERVER,
    ),
    forwardingLaunch('x11', 'x11fwd'),
    {...forwardingLaunch('x11-noxauth', 'x11fwd'), hostBase: 'debian-12'},
    ...failureCases(root).map((failure): Launch => ({
      label: failureLabel(failure.label ?? failure.alias),
      runner: 'runner-remote',
      suite: 'suite-failure',
      folderUri: `vscode-remote://ssh-remote+${failure.alias}/home/harness`,
      ...(failure.settings === undefined ? {} : {settings: failure.settings}),
      environment: {HARNESS_FAILURE_CASE: failure.label ?? failure.alias},
      ownScript: true,
      ...(failure.clientListeners === undefined
        ? {}
        : {clientListeners: failure.clientListeners}),
    })),

    {
      label: 'terminal',
      runner: 'runner-remote',
      suite: 'suite-terminal',
      folderUri: REMOTE_FOLDER_URI,
      settings: {
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    },
    {
      // The terminal-mode connect that leaves the port-kind server the socket launch's row is about, run right before it:
      // a selection that names `socket` makes both.
      label: 'socket-prime',
      runner: 'runner-remote',
      suite: 'suite-socket-prime',
      folderUri: REMOTE_FOLDER_URI,
      namedOnly: true,
      partOf: 'socket',
      settings: {
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    },
    {
      label: 'socket',
      runner: 'runner-remote',
      suite: 'suite-socket',
      folderUri: REMOTE_FOLDER_URI,
      settings: {
        'remote.SSH.remoteServerListenOnSocket': true,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    },
    {
      label: 'slow',
      runner: 'runner-remote',
      suite: 'suite-slow',
      folderUri: REMOTE_FOLDER_URI,
      ownScript: true,
      hostExtensions: ['slow-remote'],
      // Without commands the entry still makes the run wait out the previous launch's helper, so the resolve is fresh.
      hostSetup: [],
    },
    {
      label: 'remote-ubuntu',
      runner: 'runner-remote',
      suite: 'suite-remote',
      folderUri: REMOTE_FOLDER_URI,
      hostBase: 'ubuntu-26.04',
      settings: REMOTE_SUITE_SETTINGS,
    },
    ...clientCases(root).map((each): Launch => ({
      label: each.label,
      runner: 'runner-remote',
      suite: 'suite-client',
      folderUri: REMOTE_FOLDER_URI,
      ownScript: true,
      settings: {
        ...(each.setting === null ? {} : {'remote.SSH.path': each.setting}),
        ...each.settings,
      },
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/clients/path${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
        HARNESS_CLIENT_CASE: each.label,
        ...each.environment,
      },
    })),
    {
      label: 'terminal-pick',
      kind: 'plain',
      suite: 'terminal-pick',
      settings: {'remote.SSH.useLocalServer': false},
    },
    {
      label: 'windows',
      kind: 'plain',
      suite: 'windows',
      environment: WINDOWS_ENVIRONMENT,
    },
    // Terminal mode with the login terminal shown and the extension's own prompts (no script), read through the renderer.
    {
      ...RENDERER_LAUNCH,
      label: 'terminal-login',
      suite: 'terminal-login',
      settings: {
        ...RENDERER_LAUNCH.settings,
        ...PALETTE_HISTORY_OFF,
        'remote.SSH.useLocalServer': false,
        'remote.SSH.showLoginTerminal': true,
        'remote.SSH.remotePlatform': {
          password: 'linux',
          'password-retry': 'linux',
          'proxy-ask': 'linux',
          'proxy-ask-terminal': 'linux',
        },
        // Core hides the tab list of a single terminal; the rows read what the panel lists.
        'terminal.integrated.tabs.hideCondition': 'never',
      },
      environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
    },
    // The passphrase key's window connects through the shared local connection server with the extension's own inputs, read through the renderer, and the run's empty agent.
    {
      ...RENDERER_LAUNCH,
      label: 'passphrase-input',
      suite: 'passphrase',
      settings: {
        // The remote name after the folder, as core's own label gives it.
        'window.title': '[${rootName}]${remoteName}',
        'window.dialogStyle': 'custom',
        'remote.SSH.remotePlatform': Object.fromEntries(
          [
            'passkey',
            ...passkeyCopies(),
            'passkey-then-second',
            'loosekey',
            ...PASSKEY_VARIANTS,
          ].map(alias => [alias, 'linux']),
        ),
      },
      // The user's home is the run's own, so that a search for the passphrase reads only what the run wrote.
      environment: {
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        HOME: '<run>/home-passphrase',
      },
    },
    // Terminal mode on the Ubuntu 26.04 host, whose account harness-odd asks a question the extension does not recognise.
    {
      ...RENDERER_LAUNCH,
      label: 'terminal-odd',
      suite: 'terminal-odd',
      hostBase: 'ubuntu-26.04',
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {'ask-odd': 'linux'},
      },
      environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
    },
    // The editor starts with SSH_AUTH_SOCK naming a socket where no agent runs yet; a row starts the agent later.
    {
      ...RENDERER_LAUNCH,
      label: 'passphrase-late',
      suite: 'passphrase-late',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        'window.dialogStyle': 'custom',
        'remote.SSH.remotePlatform': {'passkey-add-yes': 'linux'},
      },
      environment: {
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        SSH_AUTH_SOCK: '<run>/late-agent.sock',
      },
    },
    // Its rows read the window's title and remote indicator, as the renderer helpers do. The rows about what a startup
    // file does to the connect run on the Ubuntu 26.04 host, whose login bash reads its startup files on a connect with
    // no command; the rest run on Alpine's, whose bash reads none there.
    {
      ...RENDERER_LAUNCH,
      label: 'login-shells',
      suite: 'login-shells',
      files: LOGIN_SHELLS_ALPINE_FILES,
      partOf: 'login-shells',
      settings: {
        ...RENDERER_LAUNCH.settings,
      },
    },
    {
      ...RENDERER_LAUNCH,
      label: 'login-shells-ubuntu',
      suite: 'login-shells',
      files: LOGIN_SHELLS_UBUNTU_FILES,
      partOf: 'login-shells',
      hostBase: 'ubuntu-26.04',
      settings: {
        ...RENDERER_LAUNCH.settings,
      },
    },
    {
      ...RENDERER_LAUNCH,
      label: 'preconnect',
      suite: 'preconnect',
      // Names the platform of the host under both its aliases, so that a Windows client's connect asks no pick before
      // the script runs.
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.remotePlatform': {harness: 'linux', '127.0.0.1': 'linux'},
      },
      // A variable of the editor's environment, which the script of a row reports it received.
      environment: {REMOTE_OSS_F2108_VARIABLE: 'f2108-<run>'},
    },
    {
      // The SSH configuration file rows write the account's own config file, so the window's editor has a home of
      // the run's own; each row answers from the launch's own script and record.
      label: 'ssh-config',
      runner: 'runner',
      suite: 'suite-ssh-config',
      ownScript: true,
      environment: {HOME: '<run>/home'},
    },
    // The environment of the `windows` launch, and a launch of its own for the file whose rows start from a fresh profile:
    // each plain launch has a user-data folder of its own, which no other file has written to before it.
    {
      label: 'fresh-profile',
      kind: 'plain',
      suite: 'fresh-profile',
      environment: WINDOWS_ENVIRONMENT,
    },
    {
      label: 'config-files',
      kind: 'plain',
      suite: 'config-files',
      environment: {
        HOME: '<run>/home',
        PATH: '<run>/ssh-bin<pathsep><path>',
        SSH_AUTH_SOCK: '',
        XDG_CACHE_HOME: '<run>/xdg/cache',
        XDG_CONFIG_HOME: '<run>/xdg/config',
        XDG_DATA_HOME: '<run>/xdg/data',
        XDG_STATE_HOME: '<run>/xdg/state',
      },
    },
    {
      // Keyboard-interactive logins on the Ubuntu 26.04 host's two PAM accounts, then a search for what was typed.
      label: 'secrets',
      kind: 'plain',
      suite: 'secrets',
      hostBase: 'ubuntu-26.04',
      environment: {HOME: '<run>/home-secrets'},
      // Each attempt starts from the same accounts: a forced change gives harness-expired a new password.
      hostSetup: [{command: SECRETS_ACCOUNTS_RESET}],
    },
    {
      // The account that may not create agent links in /tmp, on the Ubuntu 26.04 host; each attempt starts with its ACL entry.
      ...RENDERER_LAUNCH,
      label: 'agent-notmp',
      suite: 'agent-notmp',
      hostBase: 'ubuntu-26.04',
      hostSetup: [{command: AGENT_NOTMP_ACL}],
    },
    {
      ...RENDERER_LAUNCH,
      label: 'default-ports',
      suite: 'default-ports',
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.defaultForwardedPorts': [
          {name: 'web', remotePort: 8632, localPort: 18632},
        ],
      },
    },
    // The core features of the editor in a window on the SSH host, read through the renderer.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-core',
      suite: 'ssh-core',
      settings: {
        ...RENDERER_LAUNCH.settings,
        // A new window opens no Welcome page of its own, as in the containers launches: a row reads the window's editors
        // and the page it draws, and the page's focus is not what a row means to test.
        'workbench.startupEditor': 'none',
        ...PALETTE_HISTORY_OFF,
      },
      // A recording xdg-open that the rows write into the run's folder comes first on the editor's PATH, as in the
      // web-ui launch, so that a URL the product of a row opens is recorded there and never handed to a real browser
      // on the runner (athena's ruling on #4603).
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    // The same with the pinned OpenSSH client as the user's `remote.SSH.path`, for the criteria about keywords newer than
    // the runners' client; the rows run plain `ssh` through the same path.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-newclient',
      suite: 'ssh-newclient',
      sshClient: 'pinned',
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.path': '${HARNESS_SSH_CLIENT}',
      },
    },
    // The same client with the extension's own pickers: the empty script makes Remote - SSH show its real quick picks, which
    // the host-key row reads (its items and the focused one), and the rows of ssh-newclient need the script.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-newclient-pickers',
      suite: 'ssh-newclient-pickers',
      sshClient: 'pinned',
      environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.path': '${HARNESS_SSH_CLIENT}',
      },
    },
    // Remote - SSH beside the core editor's own SSH agent hosts: AI features start off, and core's agent-host keys sit in the
    // settings at their defaults. The empty script makes Remote - SSH show its real pickers, in the run's own home.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-agents',
      suite: 'ssh-agents',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        ...PALETTE_HISTORY_OFF,
        'window.dialogStyle': 'custom',
        'chat.disableAIFeatures': true,
        'chat.remoteAgentHostsEnabled': true,
        'chat.remoteAgentHosts': [],
        'chat.sshRemoteAgentHostCommand': '',
        'chat.agentHost.forwardSSHAgent': false,
      },
      environment: {
        HOME: '<run>/home-agents',
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
      },
    },
    // The host pick of Connect to Host... as the editor draws it, and the picks and the error of the rows that lead from it.
    // The empty script makes Remote - SSH show its real pickers, in the run's own home, and core's dialogs are drawn in the
    // window. The rows write the configuration file they name themselves.
    {
      ...RENDERER_LAUNCH,
      label: 'connect-pickers',
      suite: 'connect-pickers',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        ...PALETTE_HISTORY_OFF,
        'window.dialogStyle': 'custom',
      },
      environment: {
        HOME: '<run>/home-pickers',
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
      },
    },
    // The user's own SSH_ASKPASS program: the editor's environment names the run's stand-in askpass and puts the
    // run's ssh recorder first on the PATH, and the extension's own inputs are real, so a row sees which of the two
    // answered. The stand-ins are written into `<run>/askpass-bin` by the suite's `before` hook.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-askpass',
      suite: 'ssh-askpass',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        'window.dialogStyle': 'custom',
      },
      environment: {
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        SSH_ASKPASS: '<run>/askpass-bin/answer',
        PATH: '<run>/askpass-bin<pathsep><path>',
      },
    },
    // The same stand-ins with the askpass variables the editor's own environment can hold otherwise: an empty
    // `SSH_ASKPASS` and `SSH_ASKPASS_REQUIRE=never`, which the extension must not let reach a login of its own.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-askpass-env',
      suite: 'ssh-askpass-env',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        'window.dialogStyle': 'custom',
      },
      environment: {
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        SSH_ASKPASS: '',
        SSH_ASKPASS_REQUIRE: 'never',
        PATH: '<run>/askpass-bin<pathsep><path>',
      },
    },
    // The same again with an `SSH_ASKPASS` of a single space, which names no program.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-askpass-space',
      suite: 'ssh-askpass-space',
      settings: {
        'window.title': '[${rootName}]${remoteName}',
        'window.dialogStyle': 'custom',
      },
      environment: {
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        SSH_ASKPASS: ' ',
        PATH: '<run>/askpass-bin<pathsep><path>',
      },
    },
    // A window on the SSH host whose editor is killed, one case per launch like `containers-killed-*`: the harness kills the
    // launch's editor tree (the connection is not closed), and the row goes on against the host, with an editor of its own
    // only where its case relaunches one. Each case names itself in `HARNESS_KILLED_CASE`.
    ...['12', '13', '14'].map(killedCase => ({
      ...RENDERER_LAUNCH,
      label: `ssh-killed-${killedCase}`,
      suite: 'ssh-killed',
      environment: {HARNESS_KILLED_CASE: killedCase},
    })),
    // The host's lock files while a window installs from the run's slow download source: one plain launch, each row a window of
    // its own on a fresh host, with the settings it needs written to the user settings.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-locks',
      suite: 'ssh-locks',
    },
    // A host whose login PATH has neither curl nor wget, the account `nofetch`: one plain launch, each row a window of its
    // own on that account.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-downloaders',
      suite: 'ssh-downloaders',
    },
    // Dev Containers beside Remote - SSH, in a window on the SSH host: the commands that edit a configuration where it lives.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-containers',
      suite: 'ssh-containers',
      withExtensions: ['remote-oss.remote-containers'],
      registry: true,
      templates: true,
      // The dialogs are the in-window ones, which the renderer helpers can read and answer.
      // The host's platform is given, so a Windows client does not ask for it in a pick that closes at once unanswered.
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    },
    // The same with an SSH host that is also an engine, and an editor whose PATH holds the SSH client and no
    // `docker`, with no DOCKER_HOST: a container that starts can only have come from the host's own engine.
    {
      ...SSH_ENGINE_LAUNCH,
      label: 'ssh-containers-engine',
      suite: 'ssh-containers-engine',
    },
    // The same on the CLI-source editor, so that its windows have the exec server that Explore a Volume reaches the host's
    // Docker by. Named only, as `cli-path`: a run that names no launch needs no CLI archives' token; CI's parts make it.
    {
      ...SSH_ENGINE_LAUNCH,
      label: 'ssh-containers-exec',
      suite: 'ssh-containers-exec',
      cliSource: true as const,
      namedOnly: true,
      // The editor's own GnuPG home is the run's, empty: a connect copies no keyring of the machine's user.
      environment: {
        ...SSH_ENGINE_LAUNCH.environment,
        GNUPGHOME: `${RUN_FOLDER_TOKEN}/gnupg`,
      },
      files: [
        'attach.test.ts',
        'clean-up.test.ts',
        'clone.test.ts',
        'compose-ssh.test.ts',
        'dotfiles-ssh.test.ts',
        'explore-volume.test.ts',
        'gpg-ssh.test.ts',
        'host-requirements-ssh.test.ts',
        'host-shutdown.test.ts',
        'missing-docker.test.ts',
        'recovery.test.ts',
        'tag-hash.test.ts',
        'reopen-in-ssh.test.ts',
        'reopen-workspace.test.ts',
        'volume-clone.test.ts',
      ],
    },
    // The SSH clone row asserts a profile that has never given the clone warning, which only a launch of its own starts
    // with: the other files of ssh-containers-exec give it.
    {
      ...SSH_ENGINE_LAUNCH,
      label: 'ssh-first-clone',
      suite: 'ssh-containers-exec',
      cliSource: true as const,
      namedOnly: true,
      files: ['first-clone.test.ts'],
    },
    {
      label: 'no-proposals',
      kind: 'plain',
      suite: 'no-proposals',
      proposedApi: false,
    },
    // Remote - SSH beside a stand-in carrying the other SSH extension's id, in a local window the renderer helpers read.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-standdown',
      suite: 'ssh-standdown',
      withExtensions: ['remote-oss.remote-ssh'],
      standIns: ['ms-vscode-remote.remote-ssh'],
    },
    // The CLI path: the editor's copy names a CLI source. Named only, so a run that names no launch needs no CLI archives'
    // token; CI's parts make it (tools/acceptance-parts.ts), in the job whose fetch step holds that token.
    {
      ...RENDERER_LAUNCH,
      label: 'cli-path',
      suite: 'cli-path',
      cliSource: true as const,
      earlierServerArchive: true,
      namedOnly: true,
    },
    // The licence gate on the CLI path: the editor's copy lists licence lines of the run's own, so a server the setting
    // names is one whose terms the user must accept first. The script is empty, so the dialog is the real drawn one.
    {
      ...RENDERER_LAUNCH,
      label: 'cli-licence',
      suite: 'cli-licence',
      fixtureLicence: true as const,
      namedOnly: true,
      // No script: the licence dialog is core's own, drawn in the window, and the row accepts it as a user does.
      environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
    },
    // WSL on Linux: its commands stay out of the way where WSL cannot run, in a desktop window, in the browser build
    // the editor stands in for with `remote.extensionKind`, and beside the other WSL extension, where it stands down.
    {
      ...RENDERER_LAUNCH,
      label: 'wsl-linux',
      suite: 'wsl',
      files: [
        'activation.test.ts',
        'connect-linux.test.ts',
        'desktop-ids.test.ts',
        'show-log-local.test.ts',
        'add-distro-local.test.ts',
        'no-distro-button.test.ts',
      ],
      withExtensions: ['remote-oss.remote-wsl'],
      settings: {...RENDERER_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
    },
    {
      ...RENDERER_LAUNCH,
      label: 'wsl-linux-web',
      suite: 'wsl',
      files: ['activation-web.test.ts'],
      withExtensions: ['remote-oss.remote-wsl'],
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.extensionKind': {'remote-oss.remote-wsl': ['web']},
      },
    },
    // remote-wsl in a macOS desktop window: the platform workflow's macOS job runs it.
    {
      ...RENDERER_LAUNCH,
      label: 'wsl-mac',
      suite: 'wsl',
      files: ['desktop-ids.test.ts', 'no-distro-button.test.ts'],
      withExtensions: ['remote-oss.remote-wsl'],
      namedOnly: true,
      settings: {...RENDERER_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
    },
    {
      ...RENDERER_LAUNCH,
      label: 'wsl',
      suite: 'wsl',
      files: [
        'add-distro.test.ts',
        'channel-contract.test.ts',
        'connect.test.ts',
        'detached-readout.test.ts',
        'distros.test.ts',
        'picker.test.ts',
        'quiet-start.test.ts',
        'show-log.test.ts',
      ],
      withExtensions: ['remote-oss.remote-wsl'],
      namedOnly: true,
      wslDistros: true,
    },
    // The connect commands from a folder in Restricted Mode, over the run's distros.
    {
      ...TRUST_LAUNCH,
      label: 'wsl-trust',
      suite: 'wsl',
      files: ['picker-trust.test.ts'],
      withExtensions: ['remote-oss.remote-wsl'],
      namedOnly: true,
      wslDistros: true,
      settings: {
        ...TRUST_LAUNCH.settings,
        ...PALETTE_HISTORY_OFF,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // A Windows machine with WSL uninstalled: the platform workflow's Windows job of this launch runs `wsl --uninstall`
    // first, and its rows read what the WSL commands do when the feature is not there. A folder opens in Restricted Mode.
    {
      ...TRUST_LAUNCH,
      label: 'wsl-absent',
      suite: 'wsl-absent',
      withExtensions: ['remote-oss.remote-wsl'],
      namedOnly: true,
      windowsClient: true,
      // its job has no WSL distro, so the run has no SSH host to start (#4465)
      hostless: true,
      settings: {
        ...TRUST_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // A Windows machine with WSL installed and no distro: the hosted image as it comes, with no step that installs one.
    {
      ...TRUST_LAUNCH,
      label: 'wsl-nodistro',
      suite: 'wsl-nodistro',
      withExtensions: ['remote-oss.remote-wsl'],
      namedOnly: true,
      windowsClient: true,
      // its job has no WSL distro, so the run has no SSH host to start (#4465)
      hostless: true,
      settings: {
        ...TRUST_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // A Windows SSH host: the platform workflow's Windows job runs Windows' OpenSSH Server on 127.0.0.1, and the
    // launch's windows open it as `winhost`, its platform known so no pick is asked, or as `winhost-unknown`, with none.
    // Pseudo-terminals are permitted for the launch, so no row writes a setting the editor may read late.
    {
      ...RENDERER_LAUNCH,
      label: 'windows-host',
      suite: 'windows-host',
      namedOnly: true,
      windowsHost: true,
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.remotePlatform': {winhost: 'windows'},
        'remote.SSH.permitPtyAllocation': true,
      },
    },
    // The warning about the Windows-bundled ssh (#4300): the editor's PATH has no Git for Windows and its Program Files is an
    // empty folder of the run, so the only client the lookup finds is the one under SystemRoot; the windows open the run's
    // Windows SSH host. The setting is false here, where every other launch of a Windows client has it true.
    {
      ...RENDERER_LAUNCH,
      label: 'ssh-win-bundled',
      suite: 'ssh-windows-client',
      namedOnly: true,
      windowsHost: true,
      environment: {
        PATH: PATH_WITHOUT_GIT_TOKEN,
        ProgramFiles: `${RUN_FOLDER_TOKEN}/program-files-empty`,
        ProgramW6432: `${RUN_FOLDER_TOKEN}/program-files-empty`,
      },
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.remotePlatform': {winhost: 'windows'},
        'remote.SSH.permitPtyAllocation': true,
        'remote.SSH.suppressWindowsSshWarning': false,
      },
    },
    // A macOS SSH host: the platform workflow's macOS job gives the runner's own sshd a key, and the launch's windows open
    // the machine as `mac-self`, its platform known so no pick is asked. The run serves the macOS server archive.
    {
      ...RENDERER_LAUNCH,
      label: 'mac-host',
      suite: 'mac-host',
      namedOnly: true,
      macHost: true,
      settings: {
        ...RENDERER_LAUNCH.settings,
        'remote.SSH.remotePlatform': {'mac-self': 'macOS'},
      },
    },
    // Dev Containers on a Windows client whose engine is the WSL distro's own, reached through executeInWSL; the platform
    // workflow's Windows job only, by name.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-wsl',
      suite: 'containers-wsl',
      namedOnly: true,
      windowsClient: true,
    },
    // Dev Containers on a Windows client whose only engine is the WSL distro's, with default settings (#4954): the editor
    // gets the run's PATH without the folder that holds docker.exe, and not the DOCKER_HOST the Windows job sets for the
    // whole run, so nothing on the Windows side reaches an engine. Its rows read the distro's engine through wsl.exe; the
    // platform workflow's Windows job only, by name.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-distro-only',
      suite: 'containers-wsl-distro-only',
      namedOnly: true,
      windowsClient: true,
      withoutVariables: ['DOCKER_HOST'],
      environment: {PATH: PATH_WITHOUT_DOCKER_TOKEN},
    },
    // Dev Containers in a Remote - WSL window of the distro that holds the engine, on a Windows client with nothing of
    // Docker on its side (#6024): the platform workflow's Windows job, in the group of `containers-wsl`.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-wsl-window',
      suite: 'containers-wsl-window',
      namedOnly: true,
      windowsClient: true,
      withExtensions: ['remote-oss.remote-containers', 'remote-oss.remote-wsl'],
      withoutVariables: ['DOCKER_HOST'],
      environment: {PATH: PATH_WITHOUT_DOCKER_TOKEN},
    },
    // Dev Containers on a Windows client with Docker Desktop's WSL 2 engine; the platform workflow's Windows job only,
    // by name.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-desktop',
      suite: 'containers-desktop',
      namedOnly: true,
      windowsClient: true,
      // The rows print the fresh-open check's step stamps, which are debug lines.
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'dev.containers.logLevel': 'debug',
      },
      // The image's own docker.exe drives Windows containers, so Docker Desktop's client comes first.
      environment: {
        PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
      },
    },
    // The same Docker Desktop launch with workspace trust on and core's startup prompt off (#5551): a folder opens
    // untrusted and silent, so the trust dialog a reopen asks for is the one a row reads before the requirements
    // dialog. Its label is short because the editor's socket path in the run folder counts it (tooling-66).
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-desktop-tr',
      suite: 'containers-desktop-trust',
      namedOnly: true,
      windowsClient: true,
      workspaceTrust: true,
      environment: {
        PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
      },
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // Dev Containers in a Remote - WSL window on a Windows client with Docker Desktop, whose WSL integration is on for its
    // default distro (#5944): the platform workflow's own Windows job, by exact label. The label is short because the
    // editor's socket path in the run folder counts it (tooling-66).
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-dwsl',
      suite: 'containers-desktop-wsl',
      namedOnly: true,
      windowsClient: true,
      withExtensions: ['remote-oss.remote-containers', 'remote-oss.remote-wsl'],
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'dev.containers.logLevel': 'debug',
      },
      environment: {
        PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
      },
    },
    {
      ...RENDERER_LAUNCH,
      label: 'wsl-linux-standdown',
      suite: 'wsl',
      files: ['activation-standdown.test.ts'],
      withExtensions: ['remote-oss.remote-wsl'],
      standIns: ['ms-vscode-remote.remote-wsl'],
    },
    {...EXPLORER_LAUNCH, label: 'explorer', suite: 'explorer'},
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-alone',
      suite: 'explorer-alone',
      disabledExtensions: ['remote-oss.remote-ssh'],
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-trust',
      suite: 'explorer-trust',
      workspaceTrust: true,
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-trust-pickers',
      suite: 'explorer-trust-pickers',
      workspaceTrust: true,
      // The empty script makes Remote - SSH show its real pickers, in the run's own home.
      environment: {
        ...EXPLORER_LAUNCH.environment,
        HOME: '<run>/home',
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
      },
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-home',
      suite: 'explorer-home',
      settings: {
        ...EXPLORER_LAUNCH.settings,
        ...PALETTE_HISTORY_OFF,
      },
      // The empty script makes Remote - SSH show its real pickers, which the rows of the SSH group's hand-overs read.
      environment: {
        ...EXPLORER_LAUNCH.environment,
        HOME: '<run>/home',
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
      },
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-rows',
      suite: 'explorer-rows',
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-folders',
      suite: 'explorer-folders',
      // The empty script makes Remote - SSH show its real pickers, which the SSH group's hand-overs in an SSH window read.
      // A recording xdg-open comes first on the editor's PATH, as in the ssh-core launch, so that the rows of the commands
      // see that no address is opened and never hand one to a real browser on the runner.
      environment: {
        ...EXPLORER_LAUNCH.environment,
        REMOTE_OSS_ACCEPTANCE_SCRIPT: '',
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-no-proposals',
      suite: 'explorer-no-proposals',
      proposedApi: false,
    },
    {
      // The Add New SSH Host flow writes the user's file, so the editor has a home of the run's own.
      ...EXPLORER_LAUNCH,
      label: 'add-host',
      suite: 'add-host',
      environment: {
        ...EXPLORER_LAUNCH.environment,
        HOME: '<run>/add-host-home',
      },
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-standdown',
      suite: 'explorer-standdown',
      standIns: ['ms-vscode.remote-explorer'],
    },
    {
      ...EXPLORER_LAUNCH,
      label: 'explorer-stand-in',
      suite: 'explorer-stand-in',
      // The companion is a stand-in with code that carries Remote - SSH's id, so the rows can make its calls fail.
      codeStandIns: ['remote-oss.remote-ssh'],
    },
    {
      ...TRUST_LAUNCH,
      label: 'trust',
      suite: 'trust',
      settings: {
        ...TRUST_LAUNCH.settings,
        ...PALETTE_HISTORY_OFF,
        // Core's default is never; the rows answer core's startup prompt, so this launch turns it on.
        'security.workspace.trust.startupPrompt': 'once',
        // Each host the rows connect to, so that a Windows client asks no platform pick that nothing answers: the
        // connect would be cancelled before ssh starts, and core never asks its question of a folder whose remote does
        // not resolve (#5324, #5197).
        'remote.SSH.remotePlatform': {
          harness: 'linux',
          'harness-bash': 'linux',
          nowhere: 'linux',
        },
      },
      // A recording xdg-open that the rows write into the run's folder comes first on the editor's PATH, as in the
      // ssh-core launch, so that a URL the product of a row opens is recorded there and never handed to a real
      // browser on the runner (athena's ruling on #4603).
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    {
      ...TRUST_LAUNCH,
      label: 'trust-terminal',
      suite: 'trust-terminal',
      settings: {
        ...TRUST_LAUNCH.settings,
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {harness: 'linux', agentfwd: 'linux'},
      },
    },
    // The terminal mode in an untrusted folder with core's dialogs drawn in the window and no script, so the failure dialog is
    // the one the editor draws, in the order it draws it after core's trust dialog.
    {
      ...TRUST_LAUNCH,
      label: 'trust-terminal-drawn',
      suite: 'trust-terminal-drawn',
      settings: {
        ...TRUST_LAUNCH.settings,
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {harness: 'linux', agentfwd: 'linux'},
      },
      environment: {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
    },
    {
      ...RENDERER_LAUNCH,
      label: 'web-ui',
      suite: 'web-ui',
      settings: {...RENDERER_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
      // A recording xdg-open that the suite writes into the run's folder comes first on the editor's PATH, so that
      // opening the web UI opens nothing on the machine.
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    {
      ...TRUST_LAUNCH,
      label: 'web-ui-trust',
      suite: 'web-ui-trust',
      // The same browser, in a launch with workspace trust on and core's startup prompt off, so that a window opens in
      // Restricted Mode and silent.
      // A terminal-mode connect in this launch waits on core's trust question before its login terminal starts, so its
      // rows connect only through the local server.
      settings: {
        ...TRUST_LAUNCH.settings,
        ...PALETTE_HISTORY_OFF,
        'security.workspace.trust.startupPrompt': 'never',
      },
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    // The containers suite runs in two parts of about an hour each, on two runners: the files from the start of the
    // alphabet to rebuild-virtual, and the rest (the backstop's times of 2026-11-01); a third launch holds the files
    // that read the home folder, with a folder of the run as the home folder (USERPROFILE is Windows's) and its user-data
    // folder inside it.
    ...(
      [
        ['a', CONTAINERS_A_FILES, {}],
        ['b', CONTAINERS_B_FILES, {}],
        [
          'home',
          CONTAINERS_HOME_FILES,
          {
            HOME: `${RUN_FOLDER_TOKEN}/containers-home`,
            USERPROFILE: `${RUN_FOLDER_TOKEN}/containers-home`,
            DOCKER_CONFIG: hostDockerConfig(),
          },
        ],
      ] as const
    ).map(([part, files, home]): Launch => ({
      ...CONTAINERS_LAUNCH,
      label: `containers-${part}`,
      suite: 'containers',
      files,
      ...(part === 'home' ? {userDataFolder: 'containers-home/user-data'} : {}),
      partOf: 'containers',
      registry: true,
      templates: true,
      settings: {...CONTAINERS_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
      // A recording xdg-open first on the editor's PATH, so that a row can tell whether a link was opened.
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
        ...home,
      },
      // The other Dev Containers, installed and disabled: the package works beside it and warns of nothing.
      standIns: ['ms-vscode-remote.remote-containers'],
      disabledExtensions: ['ms-vscode-remote.remote-containers'],
    })),
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-standdown',
      suite: 'containers-standdown',
      standIns: ['ms-vscode-remote.remote-containers'],
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-no-proposals',
      suite: 'containers-no-proposals',
      proposedApi: false,
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-trust',
      suite: 'containers-trust',
      workspaceTrust: true,
      // A Docker configuration of its own, so that a row can change it, and what watches it, without touching the machine's.
      environment: {DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`},
      // The run's registry and templates, as in `containers`: the wizard's rows run in an untrusted folder too.
      registry: true,
      templates: true,
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        // A folder opens untrusted and silent, so the only trust dialog is the one Reopen asks for.
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-nodocker',
      suite: 'containers-nodocker',
      workspaceTrust: true,
      // A Docker configuration of its own, and a PATH with no `docker` on it (the run's own, without the folder that holds
      // docker, which the rows' own calls name as HARNESS_DOCKER_FOLDER): a row proves that nothing a window does before
      // its folder is trusted needs the default program. The editor is told it was started from a command line, so that
      // it does not resolve the user's login shell on macOS and Linux and put the folders of the shell's PATH (a
      // Homebrew prefix, with docker in it) back: it keeps the PATH given here, as on a Windows host, which never resolves.
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        PATH: PATH_WITHOUT_DOCKER_TOKEN,
        HARNESS_DOCKER_FOLDER: DOCKER_FOLDER_TOKEN,
        VSCODE_CLI: '1',
      },
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        // A folder opens untrusted and silent, so the only trust dialog is the one Reopen asks for.
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-user-cli',
      suite: 'containers-user-cli',
      files: [
        'cli-bin.test.ts',
        'install-linux.test.ts',
        'install-macos.test.ts',
        'install-path.test.ts',
        'install-windows.test.ts',
      ],
      workspaceTrust: true,
      // Install devcontainer CLI offers `~/bin` and `~/.local/bin` only when the window's PATH names them by their exact
      // text, so the window has a home of the run's own, the two folders first on its PATH (each row makes or omits them),
      // and VSCODE_CLI, so that the editor keeps that PATH and does not put the login shell's back. No row needs Docker:
      // its variable is emptied, as in the ssh launch, so that a runner's engine variable does not leak in.
      environment: {...USER_CLI_ENVIRONMENT, DOCKER_HOST: ''},
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // The same home and PATH as `containers-user-cli`, and a launch of its own: its one file uninstalls the extension the
    // other files of the launch need, and installs it again.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-user-uninst',
      suite: 'containers-user-cli',
      files: ['lifecycle.test.ts', 'uninstall-windows.test.ts'],
      workspaceTrust: true,
      environment: {...USER_CLI_ENVIRONMENT, DOCKER_HOST: ''},
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // The same home and PATH as `containers-user-cli`, with the run's engine left on: a window connected to a dev container
    // runs the command, which is still the editor's.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-user-engine',
      suite: 'containers-user-cli',
      files: ['install-container.test.ts'],
      workspaceTrust: true,
      environment: USER_CLI_ENVIRONMENT,
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-user-shell',
      suite: 'containers-user-shell',
      workspaceTrust: true,
      // Install devcontainer CLI reads the window's PATH after core has resolved the user's login shell, which core does
      // at start unless it was told it was started from a command line. So there is no VSCODE_CLI here, the shell is
      // bash, and the home is the run's own: its `.bash_profile`, which each row writes before it restarts the editor, is
      // the only thing that can put `~/bin` on the PATH, which names no folder of the home. No row needs Docker.
      environment: {
        HOME: `${RUN_FOLDER_TOKEN}/home`,
        SHELL: '/bin/bash',
        PATH: RUN_PATH_TOKEN,
        HARNESS_RUN_PATH: RUN_PATH_TOKEN,
        XDG_CACHE_HOME: `${RUN_FOLDER_TOKEN}/xdg/cache`,
        XDG_CONFIG_HOME: `${RUN_FOLDER_TOKEN}/xdg/config`,
        XDG_DATA_HOME: `${RUN_FOLDER_TOKEN}/xdg/data`,
        XDG_STATE_HOME: `${RUN_FOLDER_TOKEN}/xdg/state`,
        DOCKER_HOST: '',
      },
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // What a container terminal sees of the host's ssh agent. The run's agent is reachable on the first launch;
    // the second starts with no SSH_AUTH_SOCK at all, the third with one that names a socket where no agent listens.
    // The first also has the run's GnuPG home as the editor's own, where the rows on GnuPG start their agent.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-agent',
      suite: 'containers-agent',
      files: [
        'agent-reachable.test.ts',
        'agent-reconnect.test.ts',
        'dotfiles-agent.test.ts',
        'gpg-agent.test.ts',
      ],
      environment: {GNUPGHOME: `${RUN_FOLDER_TOKEN}/gnupg`},
    },
    // The same rows with the run's GnuPG home in keyboxd mode, which is a home of its own.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-agent-keyboxd',
      suite: 'containers-agent',
      files: ['gpg-keyboxd.test.ts'],
      environment: {GNUPGHOME: `${RUN_FOLDER_TOKEN}/gnupg-keyboxd`},
      // The launch's label would put the editor's socket past the length the editor warns at.
      userDataFolder: 'user-data-kbxd',
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-agent-none',
      suite: 'containers-agent',
      files: ['agent-none.test.ts'],
      withoutVariables: ['SSH_AUTH_SOCK'],
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-agent-dead',
      suite: 'containers-agent',
      files: ['agent-dead.test.ts'],
      environment: {SSH_AUTH_SOCK: `${RUN_FOLDER_TOKEN}/dead-agent.sock`},
    },
    // The editor's own process environment holds a Compose project name that is not valid, which only the row of AC-57's
    // process case reads; one launch for each value, since an environment is the editor's from its start.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-a-badname-spaces',
      suite: 'containers-config',
      files: ['compose-invalid-process.test.ts'],
      environment: {COMPOSE_PROJECT_NAME: 'F0413 Proc.Caps'},
      userDataFolder: 'user-data-bnspaces',
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-a-badname-caps',
      suite: 'containers-config',
      files: ['compose-invalid-process.test.ts'],
      environment: {COMPOSE_PROJECT_NAME: 'F0413ProcCaps'},
      userDataFolder: 'user-data-bncaps',
    },
    // The editor's own process environment names the Compose project, which only the row of AC-9's second half reads.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-a-composename',
      suite: 'containers-config',
      files: ['compose-name-process.test.ts'],
      environment: {COMPOSE_PROJECT_NAME: 'c5850-process'},
      // The launch's label would put the editor's socket past the length the editor warns at.
      userDataFolder: 'user-data-cname',
    },
    // The editor's own process environment lists the Compose files of a configuration with no compose file, which only the row of AC-67's second half reads.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-a-composefile',
      suite: 'containers-config',
      files: ['compose-file-process.test.ts'],
      environment: {
        COMPOSE_FILE: ['docker-compose.yml', 'proc-override.yml'].join(
          path.delimiter,
        ),
      },
      // The launch's label would put the editor's socket past the length the editor warns at.
      userDataFolder: 'user-data-cfile',
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-volume',
      suite: 'containers-volume',
      // The pull request lookup of Clone GitHub Pull Request in Container Volume goes to the download host's stand-in.
      environment: {
        REMOTE_OSS_GITHUB_API: '${HARNESS_DOWNLOADS_LOCAL}/github',
        // The base repository of a pull request is cloned from the download host's git stand-in, by the address a container reaches.
        REMOTE_OSS_GITHUB_CLONE: '${HARNESS_DOWNLOADS_BRIDGE}/git',
        // The run's GnuPG home is the editor's own, where the row on GnuPG starts its agent.
        GNUPGHOME: `${RUN_FOLDER_TOKEN}/gnupg`,
      },
      files: [
        'bootstrap-clone.test.ts',
        'bootstrap.test.ts',
        'clone-cache.test.ts',
        'clone-named-volume.test.ts',
        'clone-pull-request.test.ts',
        'clone-pull-request-head.test.ts',
        'clone-requirements.test.ts',
        'clone.test.ts',
        'compose-env.test.ts',
        'compose-external.test.ts',
        'compose-missing.test.ts',
        'dotfiles-volume.test.ts',
        'gpg-volume.test.ts',
        'history.test.ts',
        'new-dev-container.test.ts',
        'ownership.test.ts',
        'recovery.test.ts',
        'uri-handler.test.ts',
        'volume.test.ts',
      ],
    },
    // The clone warning's rows need a profile that has never given the warning, which only a launch of their own starts
    // with: the other volume rows give it.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-first-clone',
      suite: 'containers-volume',
      files: ['clone-warning.test.ts'],
    },
    // The pull request command's warning row asserts the same never-asked profile and gives the warning, which the rows
    // of the launch above would meet given: it has a launch of its own.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-first-pr',
      suite: 'containers-volume',
      files: ['clone-pull-request-warning.test.ts'],
    },
    // Explore a Volume opens its window in Restricted Mode, which only a launch with workspace trust on shows; the other
    // volume rows run with trust off, as a folder of theirs needs no trust question.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-volume-trust',
      suite: 'containers-volume',
      files: [
        'clone-restricted.test.ts',
        'explore-volume.test.ts',
        'try-sample.test.ts',
      ],
      workspaceTrust: true,
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // The editor starts with two variables of its own, one set and one empty, which a configuration's references read.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-config',
      suite: 'containers-config',
      // Its own files, below, run in launches whose editor environment names a Compose project or lists its files.
      files: [
        'failures.test.ts',
        'image-label.test.ts',
        'label.test.ts',
        'lifecycle-substitution.test.ts',
        'no-name-errors.test.ts',
        'relay-host.test.ts',
        'substitution-setups.test.ts',
        'substitution.test.ts',
      ],
      // The harness's echo relay is on only here, so the relay host runs only for this launch's connects.
      environment: {
        C112_SET: 'from-host',
        C112_EMPTY: '',
        REMOTE_OSS_ACCEPTANCE_RELAY_ECHO: '1',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-explorer',
      suite: 'containers-explorer',
      withExtensions: [
        'remote-oss.remote-containers',
        'remote-oss.remote-explorer',
      ],
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-single',
      suite: 'containers-single',
      withExtensions: [
        'remote-oss.remote-containers',
        'remote-oss.remote-explorer',
      ],
      // The SSH companion is a stand-in carrying Remote - SSH's id but contributing no remoteHelp, so this extension is
      // the only contributor: the section's rows open its own links directly, as in a dev-container window (AC-15).
      codeStandIns: ['remote-oss.remote-ssh'],
      // The criterion's folder window is in Restricted Mode: workspace trust on and core's startup prompt off, as the
      // other trust launches do, so the folder opens untrusted and silent.
      workspaceTrust: true,
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-ports',
      suite: 'containers-ports',
      registry: true,
      // The other Dev Containers, installed and disabled, as in `containers`: the Ports view's rows are core's.
      standIns: ['ms-vscode-remote.remote-containers'],
      disabledExtensions: ['ms-vscode-remote.remote-containers'],
    },
    // The rows that read a Docker context with no DOCKER_HOST set need an editor with no DOCKER_HOST, which the Windows job sets for the whole run: the editor
    // of this launch does not get it, and the rows reach the run's engine through a Docker context they make.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-ports-ctx',
      suite: 'containers-ports-ctx',
      registry: true,
      withoutVariables: ['DOCKER_HOST'],
      standIns: ['ms-vscode-remote.remote-containers'],
      disabledExtensions: ['ms-vscode-remote.remote-containers'],
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-features',
      suite: 'containers-features',
      registry: true,
      templates: true,
      // A recording xdg-open the rows write into the run's folder comes first on the editor's PATH, so that Learn More
      // opens nothing on the machine and its address can be read.
      // The CLI there fetches a Feature's tarball over HTTPS from the run's download host, whose certificate it trusts
      // by this variable and by nothing else.
      environment: {
        PATH: `${RUN_FOLDER_TOKEN}/browser-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
        NODE_EXTRA_CA_CERTS: '${HARNESS_DOWNLOADS_CERTIFICATE}',
      },
      // The other Dev Containers, installed and disabled, as in `containers`.
      standIns: ['ms-vscode-remote.remote-containers'],
      disabledExtensions: ['ms-vscode-remote.remote-containers'],
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-shutdown',
      suite: 'containers-shutdown',
      settings: {...CONTAINERS_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
      // The other Dev Containers, installed and disabled, as in `containers`.
      standIns: ['ms-vscode-remote.remote-containers'],
      disabledExtensions: ['ms-vscode-remote.remote-containers'],
    },
    ...INDEX_CASES.map((indexCase): Launch => ({
      ...CONTAINERS_LAUNCH,
      label: `containers-index-${indexCase.label}`,
      suite: 'containers-index',
      templates: true,
      environment: {
        REMOTE_OSS_TEMPLATE_INDEX: indexCase.address,
        HARNESS_INDEX_CASE: indexCase.label,
      },
    })),
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-killed-23',
      suite: 'containers-killed',
      environment: {HARNESS_KILLED_CASE: '23'},
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-killed-35',
      suite: 'containers-killed',
      environment: {HARNESS_KILLED_CASE: '35'},
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-killed-43',
      suite: 'containers-killed',
      environment: {HARNESS_KILLED_CASE: '43'},
    },
    // Named only: it needs Podman 5 on the machine, and the run refuses without it.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-podman',
      suite: 'containers-podman',
      engine: 'podman',
      namedOnly: true,
    },
    // Dev Containers on a macOS or Windows client whose engine is Podman's machine, started stopped by the row (#5640): the
    // user setting names Podman as the Docker program. Named only, by the platform workflow's macOS and Windows jobs; the
    // Linux parts leave it out.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-podman-machine',
      suite: 'containers-podman-machine',
      // A shorter folder name than the label gives: the editor's socket path in it must stay under 107 characters.
      userDataFolder: 'user-data-podman-vm',
      namedOnly: true,
      windowsClient: true,
      settings: {
        ...CONTAINERS_LAUNCH.settings,
        'dev.containers.dockerPath': 'podman',
      },
    },
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-context',
      suite: 'containers-context',
      // A Docker configuration of its own, so that a row can create, use and delete a context without touching the machine's,
      // and the variable `R` that a `${localEnv:R}` in an attach file reads.
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        ['R']: 'hostval',
      },
    },
    // The editor starts with a DOCKER_HOST and a DOCKER_CONTEXT of its own: the host is the address its rows publish a daemon on.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-env-host',
      suite: 'containers-env-host',
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        DOCKER_HOST: ENGINE_HOST_ADDRESS,
        DOCKER_CONTEXT: ENGINE_HOST_CONTEXT,
      },
    },
    // The editor starts with a DOCKER_CONTEXT of its own and no DOCKER_HOST: the context its rows make for a dead endpoint.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-env-ctx',
      suite: 'containers-env-ctx',
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        DOCKER_CONTEXT: ENGINE_CONTEXT_NAME,
      },
    },
    // The editor starts with a DOCKER_HOST that names the engine's own socket, and nothing else of the engine's.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-env-socket',
      suite: 'containers-env-socket',
      environment: {DOCKER_HOST: ENGINE_OWN_SOCKET},
    },
    // The editor starts with a home of its own, so that the host's Git configuration a connection copies is the files its
    // rows write there: `HOME` and `XDG_CONFIG_HOME` are the run's `git-home`. The editor's own `git` trusts the
    // certificate authority a row of the HTTPS clones writes to `git-ca.pem` of the run; no row writes
    // it before it serves one, and no other row of the launch reaches an HTTPS address.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-git',
      suite: 'containers-git',
      environment: {
        HOME: `${RUN_FOLDER_TOKEN}/git-home`,
        XDG_CONFIG_HOME: `${RUN_FOLDER_TOKEN}/git-home/.config`,
        GIT_SSL_CAINFO: `${RUN_FOLDER_TOKEN}/git-ca.pem`,
        DOCKER_CONFIG: hostDockerConfig(),
      },
    },
    // The editor starts with a home of the run's own, so that the host's Docker configuration the product reads is the
    // file a row writes in it, and a Docker configuration folder of the run's, which the engine's contexts are copied
    // into (the account's folder is named by `HARNESS_HOST_DOCKER_CONFIG`), so that the product's own `docker` calls
    // reach the engine. The host's credential helper `docker-credential-acc-creds` is written into the run's stand-in
    // folder, first on the PATH, by the rows' `before`.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-creds',
      suite: 'containers',
      files: ['docker-credentials.test.ts'],
      partOf: 'containers',
      settings: {...CONTAINERS_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
      environment: {
        HOME: `${RUN_FOLDER_TOKEN}/creds-home`,
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/creds-docker-config`,
        HARNESS_HOST_DOCKER_CONFIG: hostDockerConfig(),
      },
    },
    // The editor starts with the harness's own X display and an absolute WAYLAND_DISPLAY naming a socket the rows make before
    // they open a folder, which is what a container made from this editor binds.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-display',
      suite: 'containers-display',
      environment: {WAYLAND_DISPLAY: `${RUN_FOLDER_TOKEN}/wayland-c184.sock`},
    },
    // A Docker daemon reached over SSH (tooling-123): a Docker configuration of its own for the contexts its rows make,
    // and the run's own `ssh` first on the editor's PATH, which reads the run's ssh_config and known hosts file, never the
    // account's ~/.ssh. The rows start the host and write that `ssh` (tests/acceptance/windows/engine-fixture.ts).
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-ssh-engine',
      suite: 'containers-ssh-engine',
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        PATH: `${RUN_FOLDER_TOKEN}/ssh-engine-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    // The same with the SSH Docker host's address as the editor's DOCKER_HOST, which its row publishes there.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-ssh-env-host',
      suite: 'containers-ssh-env-host',
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        DOCKER_HOST: SSH_ENGINE_HOST_ADDRESS,
        PATH: `${RUN_FOLDER_TOKEN}/ssh-engine-bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    // The same with the editor's PATH holding `docker` alone and no `ssh`: the engine settings' PATH is ignored, so only
    // the editor's own PATH can lack `ssh`.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-ssh-noclient',
      suite: 'containers-ssh-noclient',
      environment: {
        DOCKER_CONFIG: `${RUN_FOLDER_TOKEN}/docker-config`,
        PATH: `${RUN_FOLDER_TOKEN}/docker-only-bin`,
        HARNESS_RUN_PATH: RUN_PATH_TOKEN,
      },
    },
    // A Kubernetes cluster of the run's own (#3773): the editor's KUBECONFIG is the cluster's, and its PATH
    // finds the pinned `kubectl` first, as the pod window's calls take them from the login shell.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-k8s',
      suite: 'containers-k8s',
      kubernetes: true,
      environment: {
        KUBECONFIG: `${RUN_FOLDER_TOKEN}/${KUBERNETES_FOLDER}/kubeconfig`,
        PATH: `${RUN_FOLDER_TOKEN}/${KUBERNETES_FOLDER}/bin${PATH_SEPARATOR_TOKEN}${RUN_PATH_TOKEN}`,
      },
    },
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'containers-tools',
      suite: 'containers-tools',
    },
    // Each row of these needs the trust warning not yet accepted: a launch per file gives each a user-data folder of its
    // own.
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'tools-selection',
      suite: 'containers-tools-fresh',
      files: ['selection.test.ts'],
    },
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'tools-removed',
      suite: 'containers-tools-fresh',
      files: ['removed.test.ts'],
    },
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'tools-stopped',
      suite: 'containers-tools-fresh',
      files: ['stopped.test.ts'],
    },
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'tools-restricted',
      suite: 'containers-tools-fresh',
      files: ['restricted.test.ts'],
      workspaceTrust: true,
      settings: {
        ...CONTAINERS_TOOLS_LAUNCH.settings,
        'security.workspace.trust.startupPrompt': 'never',
      },
    },
    // Container Tools runs on the UI side of a window attached to a container.
    {
      ...CONTAINERS_TOOLS_LAUNCH,
      label: 'containers-tools-ui',
      suite: 'containers-tools-ui',
      settings: {
        ...CONTAINERS_TOOLS_LAUNCH.settings,
        'remote.extensionKind': {'ms-azuretools.vscode-containers': ['ui']},
      },
    },
    // The pack from its VSIX beside its two members, installed in that order, with no gallery to reach.
    {
      ...RENDERER_LAUNCH,
      label: 'extensionpack',
      suite: 'extensionpack',
      withExtensions: [
        'remote-oss.remote-containers',
        'remote-oss.remote-ssh',
        'remote-oss.vscode-remote-extensionpack',
      ],
      environment: UNREACHABLE_GALLERY,
    },
    // The same, in German, with no language pack: the display language the pack's strings are read for.
    {
      ...RENDERER_LAUNCH,
      label: 'extensionpack-german',
      suite: 'extensionpack-german',
      withExtensions: [
        'remote-oss.remote-containers',
        'remote-oss.remote-ssh',
        'remote-oss.vscode-remote-extensionpack',
      ],
      environment: UNREACHABLE_GALLERY,
      locale: 'de',
    },
    // The pack and Remote - SSH without Dev Containers: a member of the pack that is not installed, with no gallery to fetch it from.
    {
      ...RENDERER_LAUNCH,
      label: 'extensionpack-partial',
      suite: 'extensionpack-partial',
      withExtensions: ['remote-oss.vscode-remote-extensionpack'],
      environment: UNREACHABLE_GALLERY,
    },
    // The same with a fixture language pack active: the display language the pack's strings are read for.
    ...['de', 'hu'].map((language): PlainLaunch => ({
      ...RENDERER_LAUNCH,
      label: `extensionpack-lp-${language}`,
      suite: 'extensionpack-language',
      withExtensions: [
        'remote-oss.remote-containers',
        'remote-oss.remote-ssh',
        'remote-oss.vscode-remote-extensionpack',
      ],
      environment: UNREACHABLE_GALLERY,
      locale: language,
      languagePack: language,
    })),
    ...HOST_CASE_SUITES.flatMap(suite =>
      hostCases(root, suite.suite).map((hostCase, position, cases): Launch => ({
        label: hostCaseLabel(suite, hostCase),
        runner: 'runner-remote',
        suite: suite.suite,
        folderUri: `vscode-remote://ssh-remote+${
          hostCase.authority ?? 'harness'
        }/home/harness`,
        settings: hostCase.settings,
        ...(hostCase.settingsTail === undefined
          ? {}
          : {settingsTail: hostCase.settingsTail}),
        environment: {[suite.caseVariable]: hostCase.label},
        ...(hostCase.primer === true
          ? {
              namedOnly: true,
              partOf: hostCaseLabel(suite, cases[position + 1] ?? hostCase),
            }
          : {}),
        ...(hostCase.cliStandIn === true ? {cliStandIn: true as const} : {}),
        ...(hostCase.hostBase === undefined
          ? {}
          : {hostBase: hostCase.hostBase}),
        ...(hostCase.earlierServerArchive === true
          ? {earlierServerArchive: true as const}
          : {}),
        ownScript: true,
        hostSetup: hostSetupOf(hostCase, suite),
      })),
    ),
    GENUINE_LAUNCH,
    GENUINE_LICENSED_LAUNCH,
    SSH_NO_PROPOSALS_LAUNCH,
    GENUINE_CONTAINERS_LAUNCH,
    GENUINE_CONTAINERS_ACCEPT_A_LAUNCH,
    GENUINE_CONTAINERS_ACCEPT_B_LAUNCH,
    // Last: its rows remove every container of the run, the run's host and registry included.
    {
      ...CONTAINERS_LAUNCH,
      label: 'containers-view',
      suite: 'containers-view',
      registry: true,
      settings: {...CONTAINERS_LAUNCH.settings, ...PALETTE_HISTORY_OFF},
    },
  ];
  return launches;
}

/** The launch with the label `label`; it fails naming the label when there is none. */
export function launchLabelled(
  launches: readonly Launch[],
  label: string,
): Launch {
  const found = launches.find(launch => launch.label === label);
  if (found === undefined) {
    throw new Error(`no launch is labelled ${label}`);
  }
  return found;
}

/** The groups a run can name with `@<group>`, in the order a selection line lists them. */
export const LAUNCH_GROUPS = [
  'ssh',
  'hosts',
  'explorer',
  'containers',
  'genuine',
] as const;

/** One of the groups of launches. */
export type LaunchGroup = (typeof LAUNCH_GROUPS)[number];

/**
 * The one group of `launch`, from the table alone: `genuine` for the genuine client, `containers` for a launch that
 * installs Dev Containers, `explorer` for one that installs Remote Explorer and not Dev Containers, `hosts` for the
 * host-case launches, `ssh` for every other.
 */
export function launchGroupOf(launch: Launch): LaunchGroup {
  if (launch.kind === 'plain') {
    const extensions = launch.withExtensions ?? [];
    if (launch.client === 'vscode') {
      return 'genuine';
    }
    if (extensions.includes('remote-oss.remote-containers')) {
      return 'containers';
    }
    return extensions.includes('remote-oss.remote-explorer')
      ? 'explorer'
      : 'ssh';
  }
  return HOST_CASE_SUITES.some(suite => suite.suite === launch.suite)
    ? 'hosts'
    : 'ssh';
}

/**
 * What every VSCodium window launch has by default (#3444): the editor makes no check for updates of the extensions it
 * has installed, so a newer version published to the gallery is never installed during a run, and no request is made
 * at all (an unreachable gallery would instead raise error notifications in windows whose rows expect none). Nor does
 * it check for updates of itself (#3961): on macOS its updater downloads a newer editor during a launch and replaces the
 * run's pinned editor with it once the launch quits, so a later launch of the job would run another version.
 */
export const NO_UPDATE_CHECKS = {
  'extensions.autoCheckUpdates': false,
  'update.mode': 'none',
} as const;

/**
 * What every launch has for its extensions (#5325): the editor neither updates them nor checks the gallery for newer
 * ones. With its default (`on`) `extensions.autoUpdate` replaces an extension under test with the one published to the
 * gallery during the run, which a runner launch has as much as a window launch. It is written as `off`, the value the
 * editor rewrites `false` to the first time it reads the file, which every row that compares the settings file before
 * and after would otherwise see as a change.
 */
export const NO_EXTENSION_AUTO_UPDATE = {
  'extensions.autoUpdate': 'off',
  'extensions.autoCheckUpdates': false,
} as const;

/**
 * The setting that picks how a terminal is drawn. The harness sets it to `off` on every client, so that core draws the
 * terminal with its DOM renderer, whose `.xterm-rows` the renderer helpers read: with the default (`auto`) the Windows
 * runner draws it on canvases and has none (reading-2829-terminal-renderer; the probe of platform run 46274878617 found
 * the terminal present, two canvases and no rows).
 */
const TERMINAL_RENDERER_SETTING = 'terminal.integrated.gpuAcceleration';

/**
 * The setting that silences Remote - SSH's warning about the Windows-bundled ssh client. The hosted Windows image has that
 * client first on `PATH` (platform run 47561597107, step 3 of its probe), so the harness sets it `true` on a Windows
 * client and only a launch about the warning names it `false` (#4300).
 */
const WINDOWS_WARNING_SETTING = 'remote.SSH.suppressWindowsSshWarning';

/**
 * The level of Dev Containers' log. Its default is `debug`, whose extra lines break the rows that compare
 * the log's lines exactly, so a launch of Dev Containers runs at `info` and a row about the debug lines names `debug` in
 * its launch's own settings.
 */
const LOG_LEVEL_SETTING = 'dev.containers.logLevel';

/** The user settings a launch gets: the terminal's renderer, on a Windows client the silenced warning about the bundled ssh, the info level of Dev Containers' log for a launch that installs it, the editor's no update checks of a plain launch, its own, the window port range of a launch of the `ssh` group that is not an exception, and the engine's `dev.containers.dockerPath` of a launch that has one. */
export function settingsOfLaunch(
  launch: Launch,
  platform: NodeJS.Platform = process.platform,
): Readonly<Record<string, unknown>> {
  const own: Record<string, unknown> = {
    [TERMINAL_RENDERER_SETTING]: 'off',
    // On macOS core opens a link through LaunchServices, and on Windows through the system's default browser, unless
    // this names the recording browser (#3545).
    ...(platform === 'darwin' || platform === 'win32'
      ? {[BROWSER_SETTING]: BROWSER_NAME}
      : {}),
    ...(platform === 'win32' ? {[WINDOWS_WARNING_SETTING]: true} : {}),
    ...(installsContainers(launch) ? {[LOG_LEVEL_SETTING]: 'info'} : {}),
    ...(launch.kind === 'plain' && launch.client !== 'vscode'
      ? NO_UPDATE_CHECKS
      : {}),
    ...NO_EXTENSION_AUTO_UPDATE,
    ...launch.settings,
  };
  const ranged =
    launchGroupOf(launch) === 'ssh' &&
    !(launch.label in WINDOW_PORT_DEFAULT_LAUNCHES) &&
    own[WINDOW_PORT_RANGE_SETTING] === undefined
      ? {...own, [WINDOW_PORT_RANGE_SETTING]: WINDOW_PORT_RANGE}
      : own;
  return launch.engine === undefined
    ? ranged
    : {...ranged, 'dev.containers.dockerPath': launch.engine};
}

/** Whether a launch installs Dev Containers. */
function installsContainers(launch: Launch): boolean {
  return (
    launch.kind === 'plain' &&
    (launch.withExtensions ?? []).includes('remote-oss.remote-containers')
  );
}

/** Whether a launch installs Dev Containers, whose rows need the run's dev container image; a launch that publishes its templates builds it too, because the run's `mini` template names it. */
export function needsDevContainerImage(launch: Launch): boolean {
  return (
    installsContainers(launch) ||
    (launch.kind === 'plain' && launch.templates === true)
  );
}

/** What a launch needs of the machine that runs it. CI's jobs and steps read these, never a launch's label. */
export interface LaunchNeeds {
  /**
   * It uses the run's engine for more than its SSH host: it builds the dev container image, or starts the run's
   * Kubernetes cluster, the run's registry or an engine of its own. CI runs it on GitHub's runners.
   */
  needsDocker: boolean;
  /** It installs pinned extensions, whose files CI keeps cached. */
  pinnedExtensions: boolean;
  /** Its engine is Podman, which CI installs (tools/install-podman). */
  podman: boolean;
  /** It runs the pinned OpenSSH client, which CI builds or restores (tools/install-openssh). */
  pinnedSshClient: boolean;
}

/** What `launch` needs, from its definition alone. */
export function launchNeeds(launch: Launch): LaunchNeeds {
  return {
    needsDocker:
      needsDevContainerImage(launch) ||
      launch.kubernetes === true ||
      launch.registry === true ||
      launch.engine !== undefined,
    pinnedExtensions:
      launch.kind === 'plain' && (launch.pinnedExtensions ?? []).length > 0,
    podman: launch.engine === 'podman',
    pinnedSshClient: launch.sshClient === 'pinned',
  };
}

/** The folder a suite is bundled into: `dist` for the shared suite, `dist-<name>` for `suite-<name>`. */
export function bundleFolderOf(suite: string): string {
  return suite === 'suite' ? 'dist' : `dist-${suite.slice('suite-'.length)}`;
}

/** The development extensions that are bundled, each once: folders under tests/acceptance with a `src/extension.ts`. */
export function extensionsOf(launches: readonly Launch[]): string[] {
  return [
    ...new Set(
      runnerLaunches(launches).flatMap(launch => [
        ...(launch.extraExtensions ?? []),
        ...(launch.hostExtensions ?? []),
      ]),
    ),
  ];
}

/** Where a host extension is on the harness host: the user's home folder, which the remote window can load it from. */
export function hostExtensionFolder(extension: string): string {
  return `/home/harness/${extension}`;
}

/** The launches that run tests in a window of the editor, by test-cli. */
export function runnerLaunches(launches: readonly Launch[]): RunnerLaunch[] {
  return launches.filter(launch => launch.kind === undefined);
}

/** The suites that are bundled: the shared helpers, then each suite of a launch with a runner once. */
export function suitesOf(launches: readonly Launch[]): string[] {
  return [
    'suite',
    ...new Set(runnerLaunches(launches).map(launch => launch.suite)),
  ];
}
