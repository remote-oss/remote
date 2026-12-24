import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  bundleFolderOf,
  clientCases,
  CLIENT_EPHEMERAL_LOWEST,
  CONFIG_FILE_LAUNCHES,
  extensionsOf,
  failureCases,
  LABEL_FORM,
  LAUNCH_GROUPS,
  launchGroupOf,
  launchesOf,
  launchNeeds,
  needsDevContainerImage,
  HOST_CASE_SUITES,
  type HostCase,
  WINDOW_PORT_DEFAULT_LAUNCHES,
  WINDOW_PORT_RANGE,
  WINDOW_PORT_RANGE_SETTING,
  windowPortRangeProblem,
  hostCases,
  hostSetupOf,
  holderListeningCommand,
  hostDockerConfig,
  portFreeCommand,
  type Launch,
  launchLabelled,
  runnerLaunches,
  settingsOfLaunch,
  suitesOf,
  pathKeysOf,
  runEnvironmentOf,
  withHarnessBases,
  withRunTokens,
} from './acceptance-launches.ts';
import {chosenLaunches} from './acceptance.ts';
import {browserFolderOf, withBrowserStandIn} from './browser-stand-in.ts';
import {HOST_EPHEMERAL_RANGE} from './acceptance-run.ts';
import {UPDATE_SERVICE_NAME} from './acceptance-downloads.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** The editor publisher's download hosts: its update service, and the host the service sends a server download to. */
const PUBLISHER_HOSTS: readonly string[] = [
  UPDATE_SERVICE_NAME,
  'vscode.download.prss.microsoft.com',
];

/** A call that answers a dialog with the licence's Accept and Continue, by its text or by a name for it. */
const ACCEPT_ANSWER = /answerDialog\(\s*[^,()]+,\s*[^)]*accept/i;

/** Whether a file of the suite folder `suite` under `root`'s tests/acceptance answers a dialog with Accept and Continue. */
function suiteAccepts(root: string, suite: string): boolean {
  const folder = path.join(root, 'tests', 'acceptance', suite);
  return (
    existsSync(folder) &&
    readdirSync(folder, {recursive: true, encoding: 'utf8'})
      .filter(file => file.endsWith('.ts'))
      .some(file =>
        ACCEPT_ANSWER.test(readFileSync(path.join(folder, file), 'utf8')),
      )
  );
}

/**
 * What breaks D-104's terms in `table`, one line per launch and term: a launch that names a publisher host or whose
 * suite under `root` accepts the licence without `publisherDownloads` or `fixtureLicence` (the run's own placeholder
 * licence on its own host: it may accept, and may not be a genuine or publisher launch), a launch with it outside the
 * genuine group or on a host base of its own (the run unpins the harness host only), and a genuine launch whose
 * telemetry or update check is on.
 */
function publisherBreaches(
  table: readonly Launch[],
  root = REPOSITORY_ROOT,
): string[] {
  return table.flatMap(launch => {
    const named = PUBLISHER_HOSTS.filter(host =>
      JSON.stringify(launch).includes(host),
    );
    const genuine = launchGroupOf(launch) === 'genuine';
    const fixture = launch.kind === 'plain' && launch.fixtureLicence === true;
    const settings = settingsOfLaunch(launch);
    return [
      ...(named.length > 0 && launch.publisherDownloads !== true
        ? [`${launch.label} names ${named.join(', ')}`]
        : []),
      ...(launch.publisherDownloads !== true &&
      !fixture &&
      suiteAccepts(root, launch.suite)
        ? [`${launch.label} accepts the licence`]
        : []),
      ...(fixture &&
      (launch.publisherDownloads === true ||
        genuine ||
        launch.client === 'vscode')
        ? [`${launch.label} has a fixture licence on a publisher launch`]
        : []),
      ...(launch.publisherDownloads === true && !genuine
        ? [`${launch.label} is no genuine launch`]
        : []),
      ...(launch.publisherDownloads === true && launch.hostBase !== undefined
        ? [`${launch.label} has a host base`]
        : []),
      ...(genuine &&
      (settings['telemetry.telemetryLevel'] !== 'off' ||
        settings['update.mode'] !== 'none')
        ? [`${launch.label} keeps telemetry or the update check on`]
        : []),
    ];
  });
}

/** The values of `extensions.autoUpdate` that leave the extensions alone: the editor rewrites `false` to `off`. */
const AUTO_UPDATE_OFF: readonly unknown[] = ['off', false];

/**
 * The launches of `table` that leave the editor's extension auto-update or its check for newer extensions on, on
 * `platform` (#5325): either replaces an extension under test with the one published to the gallery.
 */
function autoUpdateBreaches(
  table: readonly Launch[],
  platform: NodeJS.Platform,
): string[] {
  return table
    .filter(launch => {
      const settings = settingsOfLaunch(launch, platform);
      return (
        !AUTO_UPDATE_OFF.includes(settings['extensions.autoUpdate']) ||
        settings['extensions.autoCheckUpdates'] !== false
      );
    })
    .map(launch => `${launch.label} leaves extension updates on`);
}

/**
 * What is wrong with the parts of the launches run in parts in `table`, one line per file: a test file of the suite
 * folder under `root` that no part lists or that two parts list, and a listed file that the folder doesn't have.
 */
function partBreaches(table: readonly Launch[], root: string): string[] {
  const wholes = new Map<string, Launch[]>();
  for (const launch of table) {
    if (launch.kind === 'plain' && launch.partOf !== undefined) {
      wholes.set(launch.partOf, [...(wholes.get(launch.partOf) ?? []), launch]);
    }
  }
  return [...wholes].flatMap(([whole, parts]) => {
    const suite = parts[0]?.suite ?? '';
    const present = readdirSync(path.join(root, 'tests', 'acceptance', suite))
      .filter(file => file.endsWith('.test.ts'))
      .sort();
    const listed = parts.flatMap(part =>
      part.kind === 'plain' ? (part.files ?? []) : [],
    );
    return [
      ...present.flatMap(file => {
        const count = listed.filter(each => each === file).length;
        return count === 1
          ? []
          : [`${whole}: ${file} is in ${String(count)} parts`];
      }),
      ...listed
        .filter(file => !present.includes(file))
        .map(file => `${whole}: ${file} is no test file of ${suite}`),
    ];
  });
}

const [PORTS_SUITE, INSTALL_SUITE] = HOST_CASE_SUITES as [
  (typeof HOST_CASE_SUITES)[number],
  (typeof HOST_CASE_SUITES)[number],
];

/** The labels of the host-case launches, in the order of the suites and their cases. */
function hostLaunchLabels(): string[] {
  return HOST_CASE_SUITES.flatMap(suite =>
    hostCases(REPOSITORY_ROOT, suite.suite).map(
      hostCase => `${suite.prefix}-${hostCase.label}`,
    ),
  );
}

/** The labels of the launches from the explorer ones on, in their order. */
function labelsFromExplorer(): string[] {
  return [
    'wsl-linux',
    'wsl-linux-web',
    'wsl-mac',
    'wsl',
    'wsl-trust',
    'wsl-absent',
    'wsl-nodistro',
    'windows-host',
    'ssh-win-bundled',
    'mac-host',
    'containers-wsl',
    'containers-distro-only',
    'containers-wsl-window',
    'containers-desktop',
    'containers-desktop-tr',
    'containers-dwsl',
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
    ...CONTAINERS_LAUNCHES,
    'extensionpack',
    'extensionpack-german',
    'extensionpack-partial',
    'extensionpack-lp-de',
    'extensionpack-lp-hu',
    ...hostLaunchLabels(),
    'genuine',
    'genuine-licensed',
    'ssh-no-proposals',
    'genuine-containers',
    'genuine-accept-a',
    'genuine-accept-b',
    'containers-view',
  ];
}

/** The containers launches from containers-a on, in the run's order. */
const CONTAINERS_LAUNCHES = [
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
  'containers-explorer',
  'containers-single',
  'containers-ports',
  'containers-ports-ctx',
  'containers-features',
  'containers-shutdown',
  'containers-index-broken',
  'containers-index-down',
  'containers-index-proxy',
  'containers-killed-23',
  'containers-killed-35',
  'containers-killed-43',
  'containers-podman',
  'containers-podman-machine',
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
];

/** A machine with no docker anywhere, so that a token that takes docker's folder off the PATH changes nothing. */
const NO_DOCKER = {exists: () => false, realpath: (folder: string) => folder};

describe('the launches of the VSCodium run', () => {
  it('#5325 (c5325-auto-update-off): no launch leaves extension auto-update on, on any client platform, and a launch that sets it on is named', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const named: Launch = {
      kind: 'plain',
      label: 'broken',
      suite: 'suite-local',
      settings: {'extensions.autoUpdate': 'on'},
    };
    const checking: Launch = {
      kind: 'plain',
      label: 'checking',
      suite: 'suite-local',
      settings: {'extensions.autoCheckUpdates': true},
    };
    deepStrictEqual(
      [
        ...(['linux', 'win32', 'darwin'] as const).map(platform =>
          autoUpdateBreaches(launches, platform),
        ),
        autoUpdateBreaches([named, checking], 'linux'),
      ],
      [
        [],
        [],
        [],
        [
          'broken leaves extension updates on',
          'checking leaves extension updates on',
        ],
      ],
    );
  });

  it('#5324 (c5324-remote-platform): the remote launch names the host platform, so a Windows client asks no pick that nothing answers', () => {
    const remote = launchesOf(REPOSITORY_ROOT).find(
      launch => launch.label === 'remote',
    );
    deepStrictEqual(
      remote === undefined
        ? undefined
        : settingsOfLaunch(remote)['remote.SSH.remotePlatform'],
      {harness: 'linux'},
    );
  });

  it('#5197 (c5197-trust-platform): the trust launch names the platform of each host its rows connect to, so a Windows client asks no pick that nothing answers', () => {
    const trust = launchesOf(REPOSITORY_ROOT).find(
      launch => launch.label === 'trust',
    );
    deepStrictEqual(
      trust === undefined
        ? undefined
        : settingsOfLaunch(trust)['remote.SSH.remotePlatform'],
      {harness: 'linux', 'harness-bash': 'linux', nowhere: 'linux'},
    );
  });

  it('#2829 (reading-2829-terminal-renderer): every launch has the terminal drawn by core’s DOM renderer, unless its own settings say another, which stays', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const first = launches[0];
    if (first === undefined) {
      throw new Error('the table has no launch');
    }
    const own: Launch = {
      ...first,
      settings: {'terminal.integrated.gpuAcceleration': 'on'},
    };
    deepStrictEqual(
      [
        launches.filter(
          launch =>
            settingsOfLaunch(launch)['terminal.integrated.gpuAcceleration'] !==
            'off',
        ).length,
        settingsOfLaunch(own)['terminal.integrated.gpuAcceleration'],
      ],
      [0, 'on'],
    );
  });

  it('#3545: on macOS and Windows every launch has the recording browser named as the editor’s external browser, unless its own settings name another; on Linux none has the key', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const first = launches[0];
    if (first === undefined) {
      throw new Error('the table has no launch');
    }
    const own: Launch = {
      ...first,
      settings: {'workbench.externalBrowser': 'chrome'},
    };
    deepStrictEqual(
      [
        launches.filter(
          launch =>
            settingsOfLaunch(launch, 'darwin')['workbench.externalBrowser'] !==
              'acceptance-browser' &&
            launch.settings?.['workbench.externalBrowser'] === undefined,
        ).length,
        settingsOfLaunch(own, 'darwin')['workbench.externalBrowser'],
        launches.filter(
          launch =>
            settingsOfLaunch(launch, 'win32')['workbench.externalBrowser'] !==
              'acceptance-browser' &&
            launch.settings?.['workbench.externalBrowser'] === undefined,
        ).length,
        launches.filter(
          launch =>
            settingsOfLaunch(launch, 'linux')['workbench.externalBrowser'] !==
            undefined,
        ).length,
      ],
      [0, 'chrome', 0, 0],
    );
  });

  it('#4300: on a Windows client every launch silences the warning about the bundled ssh unless its own settings name it; on macOS and Linux none sets it unless its own settings do', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const first = launches[0];
    if (first === undefined) {
      throw new Error('the table has no launch');
    }
    const key = 'remote.SSH.suppressWindowsSshWarning';
    const own: Launch = {...first, settings: {[key]: false}};
    deepStrictEqual(
      [
        launches.filter(
          launch =>
            settingsOfLaunch(launch, 'win32')[key] !== true &&
            launch.settings?.[key] === undefined,
        ).length,
        settingsOfLaunch(own, 'win32')[key],
        launches.filter(launch =>
          ['darwin', 'linux'].some(
            platform =>
              settingsOfLaunch(launch, platform as NodeJS.Platform)[key] !==
                undefined && launch.settings?.[key] === undefined,
          ),
        ).length,
      ],
      [0, false, 0],
    );
  });

  it('#3545: a launch that puts folders of its own first on its PATH keeps them first, the recording browser after them and before the run’s search path', () => {
    const search = '/usr/bin';
    const folder = browserFolderOf('/run');
    const launches = launchesOf(REPOSITORY_ROOT).filter(
      launch => launch.environment?.PATH !== undefined,
    );
    const broken = launches.flatMap(launch => {
      const own =
        withRunTokens(launch.environment, '/run', search, 'linux', NO_DOCKER)
          ?.PATH ?? '';
      const entries = own
        .split(path.delimiter)
        .filter(entry => entry !== search);
      const made =
        withBrowserStandIn(
          withRunTokens(launch.environment, '/run', search, 'linux', NO_DOCKER),
          '/run',
          search,
        ).PATH?.split(path.delimiter) ?? [];
      const expected = entries.includes(folder)
        ? entries
        : [...entries, folder];
      return made.slice(0, expected.length).join('|') === expected.join('|')
        ? []
        : [launch.label];
    });
    deepStrictEqual(
      [
        launches.length > 5,
        launches.some(launch => launch.label === 'containers-desktop'),
        broken,
      ],
      [true, true, []],
    );
  });

  it('#5197: on Windows every launch’s PATH, made by the run’s tokens and the recording browser, names the browser folder once, written with backslashes, so that cmd starts the recording browser by a path that holds no `/`', () => {
    const run = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\acceptance-r';
    const search = 'C:\\tools;C:\\Windows\\system32';
    const folder = browserFolderOf(run, path.win32);
    const launches = launchesOf(REPOSITORY_ROOT);
    const wrong = launches.flatMap(launch => {
      const named = (
        withBrowserStandIn(
          withRunTokens(launch.environment, run, search, 'win32', NO_DOCKER),
          run,
          search,
          path.win32,
        ).PATH ?? ''
      )
        .split(';')
        .filter(entry => entry !== '' && path.win32.resolve(entry) === folder);
      return named.length === 1 && named[0] === folder
        ? []
        : [`${launch.label}: ${named.join(' | ')}`];
    });
    deepStrictEqual(
      [
        launches.filter(launch =>
          (launch.environment?.PATH ?? '').startsWith('<run>/browser-bin'),
        ).length >= 6,
        wrong,
      ],
      [true, []],
    );
  });

  it('tooling-53: every launch has one group from the table, and every group has a launch', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    function groupOf(label: string): string {
      const launch = launches.find(each => each.label === label);
      return launch === undefined ? 'none' : launchGroupOf(launch);
    }
    deepStrictEqual(
      [
        LAUNCH_GROUPS.filter(
          group => !launches.some(launch => launchGroupOf(launch) === group),
        ),
        [
          'local',
          'ports-range',
          'explorer',
          'containers-explorer',
          'containers-a',
          'genuine',
          'ssh-no-proposals',
        ].map(groupOf),
      ],
      [
        [],
        [
          'ssh',
          'hosts',
          'explorer',
          'containers',
          'containers',
          'genuine',
          'genuine',
        ],
      ],
    );
  });

  const launches = launchesOf(REPOSITORY_ROOT);

  it('tooling-70, tooling-34: remote-ubuntu is the remote launch on the Ubuntu 26.04 host, and secrets, agent-notmp and the host cases install-default-source and install-template-zip (F-3902 AC-1, AC-26, which name their host base) are the launches on another host with a host setup', () => {
    const remote = launches.find(launch => launch.label === 'remote');
    deepStrictEqual(
      [
        launches.find(launch => launch.label === 'remote-ubuntu'),
        launches
          .filter(
            launch =>
              launch.hostBase !== undefined && launch.hostSetup !== undefined,
          )
          .map(launch => launch.label),
        ['install-default-source', 'install-template-zip'].map(
          label => launches.find(launch => launch.label === label)?.hostBase,
        ),
      ],
      [
        {...remote, label: 'remote-ubuntu', hostBase: 'ubuntu-26.04'},
        [
          'secrets',
          'agent-notmp',
          'install-default-source',
          'install-template-zip',
        ],
        ['debian-12', 'debian-12'],
      ],
    );
  });

  it('tooling-34: the secrets launch is a plain launch on the Ubuntu 26.04 host with a HOME of its own, whose host setup gives both keyboard-interactive accounts the run password again and expires harness-expired’s', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'secrets'),
      {
        label: 'secrets',
        kind: 'plain',
        suite: 'secrets',
        hostBase: 'ubuntu-26.04',
        environment: {HOME: '<run>/home-secrets'},
        hostSetup: [
          {
            command:
              'printf "%s:%s\\n" harness-2fa "$HOST_PASSWORD" harness-expired "$HOST_PASSWORD" | chpasswd && chage -d 0 harness-expired',
          },
        ],
      },
    );
  });

  it('coverage-99: the agent-notmp launch is a renderer launch on the Ubuntu 26.04 host whose host setup puts back the ACL entry that keeps harness-notmp from creating links in /tmp', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'agent-notmp'),
      {
        kind: 'plain',
        debuggingPort: true,
        settings: {
          'window.title': '[${rootName}]',
          'window.dialogStyle': 'custom',
        },
        label: 'agent-notmp',
        suite: 'agent-notmp',
        hostBase: 'ubuntu-26.04',
        hostSetup: [{command: 'setfacl -m u:harness-notmp:r-x /tmp'}],
      },
    );
  });

  it('D-85: the labels are local, remote, reconnect, agent, agent-off, x11, x11-noxauth, the failing connects in the order of the cases file, then terminal, socket, slow, the client searches, terminal-pick, windows, terminal-login, passphrase-input, terminal-odd, passphrase-late, login-shells and its Ubuntu part, preconnect, default-ports, no-proposals, cli-path, the two wsl-linux launches, wsl-mac, wsl, wsl-linux-standdown, the nine explorer launches, the three trust launches, the five containers launches, containers-podman, the ports cases in the order of theirs and the six genuine launches last, and containers-view last, because its rows empty the run’s daemon', () => {
    deepStrictEqual(
      launches.map(launch => launch.label),
      [
        'local',
        'remote',
        'reconnect',
        'agent',
        'agent-off',
        'x11',
        'x11-noxauth',
        ...failureCases(REPOSITORY_ROOT).map(
          failure => `failure-${failure.label ?? failure.alias}`,
        ),
        'terminal',
        'socket-prime',
        'socket',
        'slow',
        'remote-ubuntu',
        ...clientCases(REPOSITORY_ROOT).map(each => each.label),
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
        ...['12', '13', '14'].map(killedCase => `ssh-killed-${killedCase}`),
        'ssh-locks',
        'ssh-downloaders',
        'ssh-containers',
        'ssh-containers-engine',
        'ssh-containers-exec',
        'ssh-first-clone',
        'no-proposals',
        'ssh-standdown',
        'cli-path',
        'cli-licence',
        ...labelsFromExplorer(),
      ],
    );
  });

  it('#4327: the ssh-containers-engine launch gives the editor the run’s ssh-only folder as its whole PATH, an empty DOCKER_HOST, and tells it it was started from a command line so that it does not put the login shell’s PATH back', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'ssh-containers-engine')
        ?.environment,
      {
        PATH: '<run>/ssh-only-bin<powershell-path>',
        HARNESS_RUN_PATH: '<path>',
        DOCKER_HOST: '',
        VSCODE_CLI: '1',
      },
    );
  });

  it('F-1004 (#5878): the ssh-containers-exec launch gives the editor the run’s GnuPG home on top of the ssh-engine environment, so that no keyring of the machine’s user is copied into a container', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'ssh-containers-exec')
        ?.environment,
      {
        PATH: '<run>/ssh-only-bin<powershell-path>',
        HARNESS_RUN_PATH: '<path>',
        DOCKER_HOST: '',
        VSCODE_CLI: '1',
        GNUPGHOME: '<run>/gnupg',
      },
    );
  });

  it('#4927: on Windows the ssh-containers-engine editor’s PATH adds the folder of Windows PowerShell, which the login terminal runs ssh through by its bare name, and elsewhere it stays the ssh-only folder alone', () => {
    const environment = launches.find(
      launch => launch.label === 'ssh-containers-engine',
    )?.environment;
    deepStrictEqual(
      [
        withRunTokens(environment, '/run', 'p', 'linux', NO_DOCKER)?.PATH,
        withRunTokens(
          environment,
          'C:\\run',
          'p',
          'win32',
          NO_DOCKER,
          '',
          'D:\\Win',
        )?.PATH,
      ],
      [
        '/run/ssh-only-bin',
        'C:\\run/ssh-only-bin;D:\\Win\\System32\\WindowsPowerShell\\v1.0',
      ],
    );
  });

  it('coverage-38: the add-host launch runs with a HOME of its own in the run, which no other launch shares', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.environment?.HOME === '<run>/add-host-home')
        .map(launch => [launch.label, launch.suite]),
      [['add-host', 'add-host']],
    );
  });

  it("coverage-119: the ssh-config launch runs the F-2203 rows in a window whose HOME is the run's own, with its own script and record", () => {
    const launch = runnerLaunches(launches).find(
      each => each.label === 'ssh-config',
    );
    deepStrictEqual(
      [launch?.runner, launch?.suite, launch?.ownScript, launch?.environment],
      ['runner', 'suite-ssh-config', true, {HOME: '<run>/home'}],
    );
  });

  it('coverage-20: the config-files launch runs with its own HOME, the recorder first on the PATH and no agent socket', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'config-files')?.environment,
      {
        HOME: '<run>/home',
        PATH: '<run>/ssh-bin<pathsep><path>',
        SSH_AUTH_SOCK: '',
        XDG_CACHE_HOME: '<run>/xdg/cache',
        XDG_CONFIG_HOME: '<run>/xdg/config',
        XDG_DATA_HOME: '<run>/xdg/data',
        XDG_STATE_HOME: '<run>/xdg/state',
      },
    );
  });

  it('connect-39: the forwarding launches open their aliases with the case named, and agent-off turns agent forwarding off', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.suite === 'suite-forwarding')
        .map(launch => [
          launch.label,
          launch.folderUri,
          launch.environment,
          launch.settings,
        ]),
      [
        [
          'agent',
          'vscode-remote://ssh-remote+agentfwd/home/harness',
          {HARNESS_FORWARDING_CASE: 'agent'},
          undefined,
        ],
        [
          'agent-off',
          'vscode-remote://ssh-remote+agentfwd-off/home/harness',
          {HARNESS_FORWARDING_CASE: 'agent-off'},
          {'remote.SSH.enableAgentForwarding': false},
        ],
        [
          'x11',
          'vscode-remote://ssh-remote+x11fwd/home/harness',
          {HARNESS_FORWARDING_CASE: 'x11'},
          undefined,
        ],
        [
          'x11-noxauth',
          'vscode-remote://ssh-remote+x11fwd/home/harness',
          {HARNESS_FORWARDING_CASE: 'x11-noxauth'},
          undefined,
        ],
      ],
    );
  });

  it('tooling-30, tooling-33, containers-09, connect-81: only the explorer launches install the explorer, the wsl-linux launches and wsl WSL and the containers launches Dev Containers, they, the trust launches, terminal-login, both login-shells parts, preconnect, agent-notmp and default-ports open a debugging port, and explorer-alone disables remote-ssh and containers the stand-in of the other Dev Containers', () => {
    deepStrictEqual(
      launches.flatMap(launch =>
        launch.kind === 'plain' &&
        (launch.withExtensions !== undefined ||
          launch.debuggingPort !== undefined ||
          launch.disabledExtensions !== undefined)
          ? [
              [
                launch.label,
                launch.withExtensions,
                launch.debuggingPort,
                launch.disabledExtensions,
              ],
            ]
          : [],
      ),
      [
        ['terminal-login', undefined, true, undefined],
        ['passphrase-input', undefined, true, undefined],
        ['terminal-odd', undefined, true, undefined],
        ['passphrase-late', undefined, true, undefined],
        ['login-shells', undefined, true, undefined],
        ['login-shells-ubuntu', undefined, true, undefined],
        ['preconnect', undefined, true, undefined],
        ['agent-notmp', undefined, true, undefined],
        ['default-ports', undefined, true, undefined],
        ['ssh-core', undefined, true, undefined],
        ['ssh-newclient', undefined, true, undefined],
        ['ssh-newclient-pickers', undefined, true, undefined],
        ['ssh-agents', undefined, true, undefined],
        ['connect-pickers', undefined, true, undefined],
        ['ssh-askpass', undefined, true, undefined],
        ['ssh-askpass-env', undefined, true, undefined],
        ['ssh-askpass-space', undefined, true, undefined],
        ['ssh-killed-12', undefined, true, undefined],
        ['ssh-killed-13', undefined, true, undefined],
        ['ssh-killed-14', undefined, true, undefined],
        ['ssh-locks', undefined, true, undefined],
        ['ssh-downloaders', undefined, true, undefined],
        ['ssh-containers', ['remote-oss.remote-containers'], true, undefined],
        [
          'ssh-containers-engine',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'ssh-containers-exec',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        ['ssh-first-clone', ['remote-oss.remote-containers'], true, undefined],
        ['ssh-standdown', ['remote-oss.remote-ssh'], true, undefined],
        ['cli-path', undefined, true, undefined],
        ['cli-licence', undefined, true, undefined],
        ['wsl-linux', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl-linux-web', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl-mac', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl-trust', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl-absent', ['remote-oss.remote-wsl'], true, undefined],
        ['wsl-nodistro', ['remote-oss.remote-wsl'], true, undefined],
        ['windows-host', undefined, true, undefined],
        ['ssh-win-bundled', undefined, true, undefined],
        ['mac-host', undefined, true, undefined],
        ['containers-wsl', ['remote-oss.remote-containers'], true, undefined],
        [
          'containers-distro-only',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-wsl-window',
          ['remote-oss.remote-containers', 'remote-oss.remote-wsl'],
          true,
          undefined,
        ],
        [
          'containers-desktop',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-desktop-tr',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-dwsl',
          ['remote-oss.remote-containers', 'remote-oss.remote-wsl'],
          true,
          undefined,
        ],
        ['wsl-linux-standdown', ['remote-oss.remote-wsl'], true, undefined],
        ['explorer', ['remote-oss.remote-explorer'], true, undefined],
        [
          'explorer-alone',
          ['remote-oss.remote-explorer'],
          true,
          ['remote-oss.remote-ssh'],
        ],
        ['explorer-trust', ['remote-oss.remote-explorer'], true, undefined],
        [
          'explorer-trust-pickers',
          ['remote-oss.remote-explorer'],
          true,
          undefined,
        ],
        ['explorer-home', ['remote-oss.remote-explorer'], true, undefined],
        ['explorer-rows', ['remote-oss.remote-explorer'], true, undefined],
        ['explorer-folders', ['remote-oss.remote-explorer'], true, undefined],
        [
          'explorer-no-proposals',
          ['remote-oss.remote-explorer'],
          true,
          undefined,
        ],
        ['add-host', ['remote-oss.remote-explorer'], true, undefined],
        ['explorer-standdown', ['remote-oss.remote-explorer'], true, undefined],
        ['explorer-stand-in', ['remote-oss.remote-explorer'], true, undefined],
        ['trust', undefined, true, undefined],
        ['trust-terminal', undefined, true, undefined],
        ['trust-terminal-drawn', undefined, true, undefined],
        ['web-ui', undefined, true, undefined],
        ['web-ui-trust', undefined, true, undefined],
        ...['containers-a', 'containers-b', 'containers-home'].map(label => [
          label,
          ['remote-oss.remote-containers'],
          true,
          ['ms-vscode-remote.remote-containers'],
        ]),
        [
          'containers-standdown',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-no-proposals',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        ['containers-trust', ['remote-oss.remote-containers'], true, undefined],
        [
          'containers-nodocker',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-user-cli',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-user-uninst',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-user-engine',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-user-shell',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        ['containers-agent', ['remote-oss.remote-containers'], true, undefined],
        [
          'containers-agent-keyboxd',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-agent-none',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-agent-dead',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-a-badname-spaces',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-a-badname-caps',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-a-composename',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-a-composefile',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-volume',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-first-clone',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-first-pr',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-volume-trust',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-config',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-explorer',
          ['remote-oss.remote-containers', 'remote-oss.remote-explorer'],
          true,
          undefined,
        ],
        [
          'containers-single',
          ['remote-oss.remote-containers', 'remote-oss.remote-explorer'],
          true,
          undefined,
        ],
        [
          'containers-ports',
          ['remote-oss.remote-containers'],
          true,
          ['ms-vscode-remote.remote-containers'],
        ],
        [
          'containers-ports-ctx',
          ['remote-oss.remote-containers'],
          true,
          ['ms-vscode-remote.remote-containers'],
        ],
        [
          'containers-features',
          ['remote-oss.remote-containers'],
          true,
          ['ms-vscode-remote.remote-containers'],
        ],
        [
          'containers-shutdown',
          ['remote-oss.remote-containers'],
          true,
          ['ms-vscode-remote.remote-containers'],
        ],
        [
          'containers-index-broken',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-index-down',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-index-proxy',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-killed-23',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-killed-35',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-killed-43',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-podman',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-podman-machine',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-context',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-env-host',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-env-ctx',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        [
          'containers-env-socket',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        ['containers-git', ['remote-oss.remote-containers'], true, undefined],
        ['containers-creds', ['remote-oss.remote-containers'], true, undefined],
        [
          'containers-display',
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ],
        ...[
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
        ].map(label => [
          label,
          ['remote-oss.remote-containers'],
          true,
          undefined,
        ]),
        ...['extensionpack', 'extensionpack-german'].map(label => [
          label,
          [
            'remote-oss.remote-containers',
            'remote-oss.remote-ssh',
            'remote-oss.vscode-remote-extensionpack',
          ],
          true,
          undefined,
        ]),
        [
          'extensionpack-partial',
          ['remote-oss.vscode-remote-extensionpack'],
          true,
          undefined,
        ],
        ...['extensionpack-lp-de', 'extensionpack-lp-hu'].map(label => [
          label,
          [
            'remote-oss.remote-containers',
            'remote-oss.remote-ssh',
            'remote-oss.vscode-remote-extensionpack',
          ],
          true,
          undefined,
        ]),
        ['genuine', ['remote-oss.remote-explorer'], true, undefined],
        ['genuine-licensed', ['remote-oss.remote-explorer'], true, undefined],
        ['ssh-no-proposals', ['remote-oss.remote-explorer'], true, undefined],
        ...['genuine-containers', 'genuine-accept-a', 'genuine-accept-b'].map(
          label => [label, ['remote-oss.remote-containers'], true, undefined],
        ),
        ['containers-view', ['remote-oss.remote-containers'], true, undefined],
      ],
    );
  });

  it('containers-09, containers-12: the containers launches draw dialogs in the window and download the server from the run’s host; containers and containers-standdown have the other extension’s stand-in, only containers-no-proposals turns the proposed API off, containers-volume has neither, containers-explorer adds the explorer, and containers-trust, containers-nodocker, containers-volume-trust and containers-single silence core’s startup trust prompt', () => {
    const shared = {
      'window.title': '[${rootName}]',
      'window.dialogStyle': 'custom',
      'files.simpleDialog.enable': true,
      'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
      'workbench.startupEditor': 'none',
    };
    deepStrictEqual(
      launches
        .filter(launch => launch.label.startsWith('containers'))
        .map(launch => [
          launch.label,
          launch.suite,
          launch.settings,
          launch.kind === 'plain' ? launch.standIns : undefined,
          launch.proposedApi,
        ]),
      [
        ['containers-wsl', 'containers-wsl', shared, undefined, undefined],
        [
          'containers-distro-only',
          'containers-wsl-distro-only',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-wsl-window',
          'containers-wsl-window',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-desktop',
          'containers-desktop',
          {...shared, 'dev.containers.logLevel': 'debug'},
          undefined,
          undefined,
        ],
        [
          'containers-desktop-tr',
          'containers-desktop-trust',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-dwsl',
          'containers-desktop-wsl',
          {...shared, 'dev.containers.logLevel': 'debug'},
          undefined,
          undefined,
        ],
        ...['containers-a', 'containers-b', 'containers-home'].map(label => [
          label,
          'containers',
          {...shared, 'workbench.commandPalette.history': 0},
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ]),
        [
          'containers-standdown',
          'containers-standdown',
          shared,
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ],
        [
          'containers-no-proposals',
          'containers-no-proposals',
          shared,
          undefined,
          false,
        ],
        [
          'containers-trust',
          'containers-trust',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-nodocker',
          'containers-nodocker',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-user-cli',
          'containers-user-cli',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-user-uninst',
          'containers-user-cli',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-user-engine',
          'containers-user-cli',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-user-shell',
          'containers-user-shell',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        ['containers-agent', 'containers-agent', shared, undefined, undefined],
        [
          'containers-agent-keyboxd',
          'containers-agent',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-agent-none',
          'containers-agent',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-agent-dead',
          'containers-agent',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-a-badname-spaces',
          'containers-config',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-a-badname-caps',
          'containers-config',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-a-composename',
          'containers-config',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-a-composefile',
          'containers-config',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-volume',
          'containers-volume',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-first-clone',
          'containers-volume',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-first-pr',
          'containers-volume',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-volume-trust',
          'containers-volume',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-config',
          'containers-config',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-explorer',
          'containers-explorer',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-single',
          'containers-single',
          {...shared, 'security.workspace.trust.startupPrompt': 'never'},
          undefined,
          undefined,
        ],
        [
          'containers-ports',
          'containers-ports',
          shared,
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ],
        [
          'containers-ports-ctx',
          'containers-ports-ctx',
          shared,
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ],
        [
          'containers-features',
          'containers-features',
          shared,
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ],
        [
          'containers-shutdown',
          'containers-shutdown',
          {...shared, 'workbench.commandPalette.history': 0},
          ['ms-vscode-remote.remote-containers'],
          undefined,
        ],
        [
          'containers-index-broken',
          'containers-index',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-index-down',
          'containers-index',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-index-proxy',
          'containers-index',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-killed-23',
          'containers-killed',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-killed-35',
          'containers-killed',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-killed-43',
          'containers-killed',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-podman',
          'containers-podman',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-podman-machine',
          'containers-podman-machine',
          {...shared, 'dev.containers.dockerPath': 'podman'},
          undefined,
          undefined,
        ],
        [
          'containers-context',
          'containers-context',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-env-host',
          'containers-env-host',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-env-ctx',
          'containers-env-ctx',
          shared,
          undefined,
          undefined,
        ],
        [
          'containers-env-socket',
          'containers-env-socket',
          shared,
          undefined,
          undefined,
        ],
        ['containers-git', 'containers-git', shared, undefined, undefined],
        [
          'containers-creds',
          'containers',
          {...shared, 'workbench.commandPalette.history': 0},
          undefined,
          undefined,
        ],
        [
          'containers-display',
          'containers-display',
          shared,
          undefined,
          undefined,
        ],
        ...[
          'containers-ssh-engine',
          'containers-ssh-env-host',
          'containers-ssh-noclient',
          'containers-k8s',
        ].map(label => [label, label, shared, undefined, undefined]),
        [
          'containers-tools',
          'containers-tools',
          {...shared, 'telemetry.telemetryLevel': 'off'},
          undefined,
          undefined,
        ],
        [
          'containers-tools-ui',
          'containers-tools-ui',
          {
            ...shared,
            'telemetry.telemetryLevel': 'off',
            'remote.extensionKind': {'ms-azuretools.vscode-containers': ['ui']},
          },
          undefined,
          undefined,
        ],
        [
          'containers-view',
          'containers-view',
          {...shared, 'workbench.commandPalette.history': 0},
          undefined,
          undefined,
        ],
      ],
    );
  });

  it('tooling-107: the explorer launches, and only they, record the pushes their inbox receives in a file of the run', () => {
    const named = launchesOf(REPOSITORY_ROOT)
      .filter(
        launch =>
          launch.environment?.REMOTE_OSS_ACCEPTANCE_COMPANION_RECORD !==
          undefined,
      )
      .map(launch => [
        launch.label,
        launch.environment?.REMOTE_OSS_ACCEPTANCE_COMPANION_RECORD,
      ]);
    deepStrictEqual(
      named,
      [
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
      ].map(label => [label, '<run>/companion-record.jsonl']),
    );
  });

  it('tooling-121: the explorer-stand-in launch carries the code stand-in of Remote - SSH, names the mode file in the run, and draws core’s dialogs in the window; containers-single is the only other launch with a code stand-in', () => {
    const launch = launchesOf(REPOSITORY_ROOT).find(
      each => each.label === 'explorer-stand-in',
    );
    deepStrictEqual(
      [
        launch?.kind === 'plain' ? launch.codeStandIns : undefined,
        launch?.environment?.REMOTE_OSS_ACCEPTANCE_STAND_IN_MODE,
        launch?.settings?.['window.dialogStyle'],
        launchesOf(REPOSITORY_ROOT)
          .filter(
            each => each.kind === 'plain' && each.codeStandIns !== undefined,
          )
          .map(each => each.label),
      ],
      [
        ['remote-oss.remote-ssh'],
        '<run>/stand-in-mode.json',
        'custom',
        ['explorer-stand-in', 'containers-single'],
      ],
    );
  });

  it('coverage-25b: the explorer-standdown launch installs Remote Explorer and carries the reference explorer’s stand-in', () => {
    deepStrictEqual(
      launches.flatMap(launch =>
        launch.label === 'explorer-standdown' && launch.kind === 'plain'
          ? [[launch.withExtensions, launch.standIns]]
          : [],
      ),
      [[['remote-oss.remote-explorer'], ['ms-vscode.remote-explorer']]],
    );
  });

  it('containers-09: only the containers launches need the run’s dev container image', () => {
    deepStrictEqual(
      launches.filter(needsDevContainerImage).map(launch => launch.label),
      [
        'ssh-containers',
        'ssh-containers-engine',
        'ssh-containers-exec',
        'ssh-first-clone',
        'containers-wsl',
        'containers-distro-only',
        'containers-wsl-window',
        'containers-desktop',
        'containers-desktop-tr',
        'containers-dwsl',
        ...CONTAINERS_LAUNCHES,
        'extensionpack',
        'extensionpack-german',
        'extensionpack-lp-de',
        'extensionpack-lp-hu',
        'genuine-containers',
        'genuine-accept-a',
        'genuine-accept-b',
        'containers-view',
      ],
    );
  });

  it('#3773: only containers-k8s asks for the run’s Kubernetes cluster, and it needs the dev container image its pod runs', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.kubernetes === true)
        .map(launch => [launch.label, needsDevContainerImage(launch)]),
      [['containers-k8s', true]],
    );
  });

  it('tooling-33, containers-12, coverage-25c: explorer-trust, the three trust launches, web-ui-trust, containers-trust, containers-nodocker, containers-volume-trust, containers-single and tools-restricted are the only ones with workspace trust on; explorer-trust keeps the explorer’s title, trust turns core’s startup prompt on, trust-terminal keeps core’s defaults with the terminal mode, and web-ui-trust, containers-trust, containers-nodocker, containers-volume-trust, containers-single and tools-restricted turn the prompt off', () => {
    deepStrictEqual(
      launches.flatMap(launch =>
        launch.kind === 'plain' && launch.workspaceTrust !== undefined
          ? [[launch.label, launch.workspaceTrust, launch.settings]]
          : [],
      ),
      [
        [
          'wsl-trust',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'workbench.commandPalette.history': 0,
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'wsl-absent',
          true,
          {
            'window.title': '[${rootName}]',
            'security.workspace.trust.startupPrompt': 'never',
            'window.dialogStyle': 'custom',
          },
        ],
        [
          'wsl-nodistro',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-desktop-tr',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'explorer-trust',
          true,
          {
            'window.title': '[${rootName}]${remoteName}',
            'window.dialogStyle': 'custom',
          },
        ],
        [
          'explorer-trust-pickers',
          true,
          {
            'window.title': '[${rootName}]${remoteName}',
            'window.dialogStyle': 'custom',
          },
        ],
        [
          'trust',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'workbench.commandPalette.history': 0,
            'security.workspace.trust.startupPrompt': 'once',
            'remote.SSH.remotePlatform': {
              harness: 'linux',
              'harness-bash': 'linux',
              nowhere: 'linux',
            },
          },
        ],
        [
          'trust-terminal',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'remote.SSH.useLocalServer': false,
            'remote.SSH.remotePlatform': {harness: 'linux', agentfwd: 'linux'},
          },
        ],
        [
          'trust-terminal-drawn',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'remote.SSH.useLocalServer': false,
            'remote.SSH.remotePlatform': {harness: 'linux', agentfwd: 'linux'},
          },
        ],
        [
          'web-ui-trust',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'workbench.commandPalette.history': 0,
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-trust',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-nodocker',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-user-cli',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-user-uninst',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-user-engine',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-user-shell',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-volume-trust',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'containers-single',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
        [
          'tools-restricted',
          true,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'files.simpleDialog.enable': true,
            'remote.serverDownloadBaseUrl': '${HARNESS_DOWNLOADS_LOCAL}/ok',
            'workbench.startupEditor': 'none',
            'telemetry.telemetryLevel': 'off',
            'security.workspace.trust.startupPrompt': 'never',
          },
        ],
      ],
    );
  });

  it('D-85: every label has the form of an alias', () => {
    deepStrictEqual(
      launches.filter(launch => !LABEL_FORM.test(launch.label)),
      [],
    );
  });

  it('D-85: the terminal launch turns the local server off and names the platform of the host, so that no pick is asked', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'terminal')?.settings,
      {
        'remote.SSH.useLocalServer': false,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    );
  });

  it('c5167-remote-platform: the preconnect launch keeps the renderer launch’s settings and names the platform of both aliases of the host, so that a Windows client’s connect asks no pick before the script runs', () => {
    const settings = launches.find(
      launch => launch.label === 'preconnect',
    )?.settings;
    deepStrictEqual(settings, {
      'window.title': '[${rootName}]',
      'window.dialogStyle': 'custom',
      'remote.SSH.remotePlatform': {harness: 'linux', '127.0.0.1': 'linux'},
    });
  });

  it('F-2410 AC-2: the socket launch turns the listen-on-socket setting on and names the platform of the host', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'socket')?.settings,
      {
        'remote.SSH.remoteServerListenOnSocket': true,
        'remote.SSH.remotePlatform': {harness: 'linux'},
      },
    );
  });

  it('tooling-51: the genuine launch starts VS Code, is made only when named, shows the real dialogs and keeps the download on the run’s host', () => {
    const genuine = launches.find(launch => launch.label === 'genuine');
    deepStrictEqual(
      [
        genuine?.kind,
        genuine?.kind === 'plain' ? genuine.client : undefined,
        genuine?.namedOnly,
        genuine?.environment,
        genuine?.settings,
        genuine?.kind === 'plain' ? genuine.withExtensions : undefined,
      ],
      [
        'plain',
        'vscode',
        true,
        {REMOTE_OSS_ACCEPTANCE_SCRIPT: ''},
        {
          'window.title': '[${rootName}]',
          'window.dialogStyle': 'custom',
          'remote.SSH.localServerDownload': 'off',
          'telemetry.telemetryLevel': 'off',
          'update.mode': 'none',
          'extensions.autoCheckUpdates': false,
          'extensions.autoUpdate': false,
          'workbench.enableExperiments': false,
          'workbench.settings.enableNaturalLanguageSearch': false,
          'chat.disableAIFeatures': true,
        },
        ['remote-oss.remote-explorer'],
      ],
    );
  });

  it('card #4819 follow-up: a launch that installs Dev Containers runs its log at info, which its own settings can change, and no other launch names the level', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const installing = launches.filter(
      launch =>
        launch.kind === 'plain' &&
        (launch.withExtensions ?? []).includes('remote-oss.remote-containers'),
    );
    const first = installing[0];
    if (first === undefined) {
      throw new Error('the table has no launch with Dev Containers');
    }
    deepStrictEqual(
      [
        installing.filter(
          launch =>
            settingsOfLaunch(launch)['dev.containers.logLevel'] !== 'info' &&
            launch.settings?.['dev.containers.logLevel'] === undefined,
        ).length,
        launches
          .filter(launch => !installing.includes(launch))
          .filter(
            launch =>
              settingsOfLaunch(launch)['dev.containers.logLevel'] !== undefined,
          ).length,
        settingsOfLaunch({
          ...first,
          settings: {'dev.containers.logLevel': 'debug'},
        })['dev.containers.logLevel'],
      ],
      [0, 0, 'debug'],
    );
  });

  it('#4827: every launch whose suite has a file that reads the Dev Containers log runs that log at info, or names its own level, so no row that compares its lines sees debug lines it did not ask for', () => {
    const readsLog = /containersLog(?:Since)?\(/u;
    const suitesReading = readdirSync(
      path.join(REPOSITORY_ROOT, 'tests', 'acceptance'),
      {withFileTypes: true},
    )
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .filter(suite =>
        readdirSync(path.join(REPOSITORY_ROOT, 'tests', 'acceptance', suite))
          .filter(file => file.endsWith('.test.ts'))
          .some(file =>
            readsLog.test(
              readFileSync(
                path.join(REPOSITORY_ROOT, 'tests', 'acceptance', suite, file),
                'utf8',
              ),
            ),
          ),
      );
    /** The launches of `table` that read the log and have neither the harness's info nor a level of their own. */
    function unleveled(table: readonly Launch[]): string[] {
      return table
        .filter(
          launch =>
            suitesReading.includes(launch.suite) &&
            settingsOfLaunch(launch)['dev.containers.logLevel'] !== 'info' &&
            launch.settings?.['dev.containers.logLevel'] === undefined,
        )
        .map(launch => launch.label);
    }
    const launches = launchesOf(REPOSITORY_ROOT);
    const inheriting = launches.find(
      launch =>
        suitesReading.includes(launch.suite) &&
        launch.settings?.['dev.containers.logLevel'] === undefined,
    );
    if (inheriting === undefined) {
      throw new Error('the table has no launch that reads the log');
    }
    const bare: Launch = {
      kind: 'plain',
      label: 'bare',
      suite: inheriting.suite,
    };
    deepStrictEqual(
      [
        unleveled(launches),
        unleveled([
          {
            ...inheriting,
            settings: {'dev.containers.logLevel': 'debug'},
          },
        ]),
        unleveled([bare]),
      ],
      [[], [], ['bare']],
    );
  });

  it('containers-101, #5640: only the containers-podman launch names an engine, and its user settings gain dev.containers.dockerPath podman, as the containers-podman-machine launch’s do, while no other launch gets it', () => {
    const podman = launches.find(
      launch => launch.label === 'containers-podman',
    );
    deepStrictEqual(
      [
        launches
          .filter(launch => launch.engine !== undefined)
          .map(launch => [launch.label, launch.engine]),
        launches
          .filter(
            launch =>
              launch.engine === undefined &&
              launch.label !== 'containers-podman-machine',
          )
          .every(
            launch =>
              settingsOfLaunch(launch)['dev.containers.dockerPath'] ===
              undefined,
          ),
        podman === undefined
          ? undefined
          : settingsOfLaunch(podman)['dev.containers.dockerPath'],
        launches.find(launch => launch.label === 'containers-a')?.settings?.[
          'dev.containers.dockerPath'
        ],
        launches.find(launch => launch.label === 'containers-podman-machine')
          ?.settings?.['dev.containers.dockerPath'],
      ],
      [[['containers-podman', 'podman']], true, 'podman', undefined, 'podman'],
    );
  });

  it('#3003: the cli-path launch is a renderer launch with the title the page helpers find a window by and core’s custom dialogs, which a page read shows', () => {
    deepStrictEqual(
      launches.find(launch => launch.label === 'cli-path')?.settings,
      {'window.title': '[${rootName}]', 'window.dialogStyle': 'custom'},
    );
  });

  it('tooling-51, connect-84, containers-101, tooling-168, #2355: socket-prime (a part of socket), the containers-podman launch, ssh-containers-exec, cli-path, wsl-mac, wsl, the ports and install primers and the six genuine launches are named only, and only the genuine ones start VS Code', () => {
    deepStrictEqual(
      launches
        .filter(
          launch =>
            launch.namedOnly !== undefined ||
            (launch.kind === 'plain' && launch.client !== undefined),
        )
        .map(launch => launch.label),
      [
        'socket-prime',
        'ssh-containers-exec',
        'ssh-first-clone',
        'cli-path',
        'cli-licence',
        'wsl-mac',
        'wsl',
        'wsl-trust',
        'wsl-absent',
        'wsl-nodistro',
        'windows-host',
        'ssh-win-bundled',
        'mac-host',
        'containers-wsl',
        'containers-distro-only',
        'containers-wsl-window',
        'containers-desktop',
        'containers-desktop-tr',
        'containers-dwsl',
        'containers-podman',
        'containers-podman-machine',
        'ports-reuse-prime',
        'install-install-present-prime',
        'install-install-present-stopped-prime',
        'install-install-repaired-prime',
        'genuine',
        'genuine-licensed',
        'ssh-no-proposals',
        'genuine-containers',
        'genuine-accept-a',
        'genuine-accept-b',
      ],
    );
  });

  it('tooling-99, D-104: only a genuine launch with publisherDownloads names the publisher’s download hosts, and every genuine launch keeps telemetry and the update check off', () => {
    deepStrictEqual(publisherBreaches(launches), []);
  });

  it('tooling-99: the D-104 check finds each breach of a table that has them', () => {
    const genuine = launchLabelled(launches, 'genuine');
    const template = {
      'remote.SSH.serverDownloadUrlTemplate': `https://${UPDATE_SERVICE_NAME}/commit:\${commit}/server-\${os}-\${arch}/stable`,
    };
    const based: Launch = {
      ...genuine,
      label: 'genuine-based',
      publisherDownloads: true,
      hostBase: 'ubuntu-26.04',
    };
    const marked: Launch = {
      ...genuine,
      label: 'genuine-marked',
      publisherDownloads: true,
      settings: {...genuine.settings, ...template},
    };
    const broken: Launch[] = [
      {
        label: 'ssh-named',
        runner: 'runner-remote',
        suite: 's',
        settings: template,
      },
      {
        label: 'ssh-redirect',
        runner: 'runner-remote',
        suite: 's',
        hostSetup: [
          {command: 'wget https://vscode.download.prss.microsoft.com/x'},
        ],
      },
      {
        label: 'ssh-marked',
        runner: 'runner-remote',
        suite: 's',
        publisherDownloads: true,
      },
      {
        ...genuine,
        label: 'genuine-unmarked',
        settings: {...genuine.settings, ...template},
      },
      based,
      {
        ...genuine,
        label: 'genuine-telemetry',
        settings: {...genuine.settings, 'telemetry.telemetryLevel': 'all'},
      },
      marked,
    ];
    deepStrictEqual(publisherBreaches(broken), [
      'ssh-named names update.code.visualstudio.com',
      'ssh-redirect names vscode.download.prss.microsoft.com',
      'ssh-marked is no genuine launch',
      'genuine-unmarked names update.code.visualstudio.com',
      'genuine-based has a host base',
      'genuine-telemetry keeps telemetry or the update check on',
    ]);
  });

  it('tooling-99, D-104: a launch whose suite answers a dialog with Accept and Continue needs publisherDownloads, and a suite that only reads the buttons or cancels does not', () => {
    const workspace = new TemporaryWorkspace('launches');
    try {
      workspace.write(
        'tests/acceptance/accepts/accept.test.ts',
        "await answerDialog(name, 'Accept and Continue');\n",
      );
      workspace.write(
        'tests/acceptance/accepts-by-name/rows/accept.test.ts',
        'await answerDialog(\n  name,\n  LICENCE.accept,\n);\n',
      );
      workspace.write(
        'tests/acceptance/cancels/cancel.test.ts',
        "await answerDialog(name, 'Cancel');\n" +
          "deepStrictEqual(buttons, ['Cancel', 'Accept and Continue']);\n",
      );
      function plain(label: string, suite: string): Launch {
        return {
          label,
          kind: 'plain',
          suite,
          client: 'vscode',
          settings: {
            'telemetry.telemetryLevel': 'off',
            'update.mode': 'none',
          },
        };
      }
      /** A launch with the fixture licence on a suite that accepts, with the fields of `extra`. */
      function fixture(
        label: string,
        extra: {client?: 'vscode'; publisherDownloads?: true},
      ): Launch {
        return {
          label,
          kind: 'plain',
          suite: 'accepts',
          fixtureLicence: true,
          settings: {
            'telemetry.telemetryLevel': 'off',
            'update.mode': 'none',
          },
          ...extra,
        };
      }
      deepStrictEqual(
        publisherBreaches(
          [
            plain('accepts', 'accepts'),
            plain('accepts-by-name', 'accepts-by-name'),
            plain('cancels', 'cancels'),
            plain('missing', 'missing'),
            {...plain('marked', 'accepts'), publisherDownloads: true},
            fixture('fixture', {}),
            fixture('fixture-on-vscode', {client: 'vscode'}),
            fixture('fixture-with-publisher', {publisherDownloads: true}),
          ],
          workspace.root,
        ),
        [
          'accepts accepts the licence',
          'accepts-by-name accepts the licence',
          'fixture-on-vscode has a fixture licence on a publisher launch',
          'fixture-with-publisher has a fixture licence on a publisher launch',
          'fixture-with-publisher is no genuine launch',
        ],
      );
    } finally {
      workspace.remove();
    }
  });

  it('#4217, #4796, #4954: only containers-distro-only and containers-ports-ctx drop DOCKER_HOST and only containers-agent-none drops SSH_AUTH_SOCK from the run’s environment of its editor', () => {
    deepStrictEqual(
      launchesOf(REPOSITORY_ROOT)
        .filter(launch => launch.withoutVariables !== undefined)
        .map(launch => [launch.label, launch.withoutVariables]),
      [
        ['containers-distro-only', ['DOCKER_HOST']],
        ['containers-wsl-window', ['DOCKER_HOST']],
        ['containers-agent-none', ['SSH_AUTH_SOCK']],
        ['containers-ports-ctx', ['DOCKER_HOST']],
      ],
    );
  });

  it('tooling-96: the two parts of the containers launch list disjoint files that together are exactly the containers suite’s test files, each part’s alphabetical', () => {
    const parts = launches.filter(
      launch => launch.kind === 'plain' && launch.partOf === 'containers',
    );
    deepStrictEqual(
      [
        parts.map(launch => launch.label),
        partBreaches(launches, REPOSITORY_ROOT),
        parts.every(
          launch =>
            launch.kind === 'plain' &&
            JSON.stringify(launch.files) ===
              JSON.stringify([...(launch.files ?? [])].sort()),
        ),
      ],
      [
        ['containers-a', 'containers-b', 'containers-home', 'containers-creds'],
        [],
        true,
      ],
    );
  });

  it('#4356, #5004, #5061: the rows that assert a profile that never gave the clone warning each stand alone in a launch of their own, and no other launch lists their files', () => {
    function filesOf(label: string): readonly string[] | undefined {
      const launch = launches.find(each => each.label === label);
      return launch?.kind === 'plain' ? launch.files : undefined;
    }
    function listing(file: string): string[] {
      return launches
        .filter(
          launch => launch.kind === 'plain' && launch.files?.includes(file),
        )
        .map(launch => launch.label);
    }
    deepStrictEqual(
      [
        filesOf('containers-first-clone'),
        filesOf('containers-first-pr'),
        filesOf('ssh-first-clone'),
        listing('clone-warning.test.ts'),
        listing('clone-pull-request-warning.test.ts'),
        listing('first-clone.test.ts'),
      ],
      [
        ['clone-warning.test.ts'],
        ['clone-pull-request-warning.test.ts'],
        ['first-clone.test.ts'],
        ['containers-first-clone'],
        ['containers-first-pr'],
        ['ssh-first-clone'],
      ],
    );
  });

  it('tooling-96: the parts check names a test file in no part, one in two parts and a listed file the suite folder lacks', () => {
    const workspace = new TemporaryWorkspace('launches');
    try {
      for (const file of [
        'a.test.ts',
        'b.test.ts',
        'c.test.ts',
        'helpers.ts',
      ]) {
        workspace.write(`tests/acceptance/split/${file}`, '');
      }
      function part(label: string, files: string[]): Launch {
        return {label, kind: 'plain', suite: 'split', files, partOf: 'split'};
      }
      deepStrictEqual(
        partBreaches(
          [
            part('split-a', ['a.test.ts', 'b.test.ts']),
            part('split-b', ['b.test.ts', 'gone.test.ts']),
          ],
          workspace.root,
        ),
        [
          'split: b.test.ts is in 2 parts',
          'split: c.test.ts is in 0 parts',
          'split: gone.test.ts is no test file of split',
        ],
      );
    } finally {
      workspace.remove();
    }
  });

  it('D-85: no launch outside the list sets remote.SSH.configFile', () => {
    deepStrictEqual(
      launches
        .filter(
          launch =>
            launch.settings?.['remote.SSH.configFile'] !== undefined &&
            !CONFIG_FILE_LAUNCHES.includes(launch.label),
        )
        .map(launch => launch.label),
      [],
    );
  });

  it('#2600: only ssh-newclient asks for the pinned OpenSSH client, its remote.SSH.path is the path the run passes, and ssh-core keeps the machine’s ssh and opens no Welcome page', () => {
    const client = '/cache/remote-oss/openssh-10.6p2-9ae44872090c/bin/ssh';
    deepStrictEqual(
      [
        launches
          .filter(launch => launch.sshClient === 'pinned')
          .map(launch => launch.label),
        withHarnessBases(launchLabelled(launches, 'ssh-newclient').settings, {
          HARNESS_SSH_CLIENT: client,
        }),
        launchLabelled(launches, 'ssh-core').settings,
      ],
      [
        ['ssh-newclient', 'ssh-newclient-pickers'],
        {
          'window.title': '[${rootName}]',
          'window.dialogStyle': 'custom',
          'remote.SSH.path': client,
        },
        {
          'window.title': '[${rootName}]',
          'window.dialogStyle': 'custom',
          'workbench.startupEditor': 'none',
          'workbench.commandPalette.history': 0,
        },
      ],
    );
  });

  it('#4603: ssh-core puts the recording browser of the run’s folder first on the editor’s PATH, so that a URL the product of a row opens is recorded there and never handed to a real browser on the runner', () => {
    deepStrictEqual(launchLabelled(launches, 'ssh-core').environment, {
      PATH: '<run>/browser-bin<pathsep><path>',
    });
  });

  it('#2940: every launch whose rows read the order of the palette’s list starts with the palette’s history switched off, so no earlier command leads the alphabetical list', () => {
    function history(launch: Launch): unknown {
      return settingsOfLaunch(launch)['workbench.commandPalette.history'];
    }
    deepStrictEqual(
      [
        [
          'ssh-core',
          'ssh-agents',
          'connect-pickers',
          'terminal-login',
          'wsl-linux',
          'trust',
          'web-ui',
          'web-ui-trust',
          'containers-shutdown',
          'containers-view',
          'explorer-home',
        ].map(label => history(launchLabelled(launches, label))),
        launches
          .filter(launch => launch.suite === 'containers')
          .map(history)
          .filter(value => value !== 0),
        history(launchLabelled(launches, 'windows')),
      ],
      [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], [], undefined],
    );
  });

  it("#2653: the steps of the pinned OpenSSH client run for every launch that asks for it, in both workflows, by the part's mark and never a label", () => {
    const condition = 'if: matrix.part.pinnedSshClient';
    const steps = ['ci.yml', 'acceptance-launches.yml'].map(
      file =>
        readFileSync(
          path.join(REPOSITORY_ROOT, '.github', 'workflows', file),
          'utf8',
        )
          .split('\n')
          .filter(line => line.includes(condition)).length,
    );
    deepStrictEqual(
      [
        steps,
        launchesOf(REPOSITORY_ROOT)
          .filter(launch => launch.sshClient === 'pinned')
          .map(launch => [launch.label, launchNeeds(launch).pinnedSshClient]),
      ],
      [
        // the cache and the install, in the shared steps and in the CLI job's copy of them
        [4, 4],
        [
          ['ssh-newclient', true],
          ['ssh-newclient-pickers', true],
        ],
      ],
    );
  });

  it('tooling-168: of the forwarding launches only agent-off has a host setup: it ends the servers of the account, waits until none is left, and removes the agent links', () => {
    deepStrictEqual(
      ['agent', 'agent-off', 'x11', 'x11-noxauth'].map(label => {
        const launch = launchLabelled(launches, label);
        return launch.kind === undefined ? launch.hostSetup : 'not a runner';
      }),
      [
        undefined,
        [
          {
            command:
              "pkill -f '/home/harness/[.]vscodium-server-insiders/bin/'; for i in $(seq 1 20); do pgrep -f '/home/harness/[.]vscodium-server-insiders/bin/' >/dev/null || exit 0; sleep 0.5; done; exit 1",
          },
          {command: 'rm -f /tmp/vscode-ssh-auth-sock-*'},
        ],
        undefined,
        undefined,
      ],
    );
  });

  it('D-85: the settings of their own are the remote launches, agent-off, the terminal and socket launches, the failing connects that name them, the client searches, both login-shells parts, preconnect, agent-notmp, default-ports, cli-path, the explorer, trust and containers launches and every ports case', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.settings !== undefined)
        .map(launch => launch.label),
      [
        'remote',
        'agent-off',
        'failure-refused-shown',
        'failure-platform-escape',
        'failure-port-range-busy',
        'failure-i686',
        'failure-install-path-invalid',
        'failure-install-path-nocreate',
        'failure-install-path-root',
        'failure-install-path-file',
        'failure-install-path-readonly',
        'failure-manual-bootstrap',
        'failure-download-offline',
        'failure-proxy-invalid',
        'failure-proxy-refused',
        'terminal',
        'socket-prime',
        'socket',
        'remote-ubuntu',
        ...clientCases(REPOSITORY_ROOT).map(each => each.label),
        'terminal-pick',
        'terminal-login',
        'passphrase-input',
        'terminal-odd',
        'passphrase-late',
        'login-shells',
        'login-shells-ubuntu',
        'preconnect',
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
        'ssh-containers-exec',
        'ssh-first-clone',
        'ssh-standdown',
        'cli-path',
        'cli-licence',
        ...labelsFromExplorer(),
      ],
    );
  });

  it('coverage-25a: an explorer launch titles each window with its folder name in brackets, the remote name after', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.label.startsWith('explorer'))
        .map(launch => launch.settings?.['window.title']),
      Array.from({length: 10}, () => '[${rootName}]${remoteName}'),
    );
  });

  it('coverage-10: a failing connect with a label launches on failure-<label>, so one alias runs twice', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.suite === 'suite-failure')
        .map(launch => launch.label),
      [
        'failure-refused',
        'failure-nowhere',
        'failure-stranger',
        'failure-refused-shown',
        'failure-stranger-cancel',
        'failure-readonly',
        'failure-platform-escape',
        'failure-port-range-busy',
        'failure-i686',
        'failure-install-path-invalid',
        'failure-install-path-nocreate',
        'failure-install-path-root',
        'failure-install-path-file',
        'failure-install-path-readonly',
        'failure-manual-bootstrap',
        'failure-download-offline',
        'failure-proxy-invalid',
        'failure-proxy-refused',
      ],
    );
  });

  it('coverage-10: each failing connect names its case for the window, by its label or its alias', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.suite === 'suite-failure')
        .map(launch => [
          launch.label,
          launch.environment?.HARNESS_FAILURE_CASE,
        ]),
      [
        ['failure-refused', 'refused'],
        ['failure-nowhere', 'nowhere'],
        ['failure-stranger', 'stranger'],
        ['failure-refused-shown', 'refused-shown'],
        ['failure-stranger-cancel', 'stranger-cancel'],
        ['failure-readonly', 'readonly'],
        ['failure-platform-escape', 'platform-escape'],
        ['failure-port-range-busy', 'port-range-busy'],
        ['failure-i686', 'i686'],
        ['failure-install-path-invalid', 'install-path-invalid'],
        ['failure-install-path-nocreate', 'install-path-nocreate'],
        ['failure-install-path-root', 'install-path-root'],
        ['failure-install-path-file', 'install-path-file'],
        ['failure-install-path-readonly', 'install-path-readonly'],
        ['failure-manual-bootstrap', 'manual-bootstrap'],
        ['failure-download-offline', 'download-offline'],
        ['failure-proxy-invalid', 'proxy-invalid'],
        ['failure-proxy-refused', 'proxy-refused'],
      ],
    );
  });

  it('#680: the client listeners of a failing connect reach its launch, and a case without them has none', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.suite === 'suite-failure')
        .map(launch => [launch.label, launch.clientListeners]),
      [
        ['failure-refused', undefined],
        ['failure-nowhere', undefined],
        ['failure-stranger', undefined],
        ['failure-refused-shown', undefined],
        ['failure-stranger-cancel', undefined],
        ['failure-readonly', undefined],
        ['failure-platform-escape', undefined],
        ['failure-port-range-busy', [41060, 41061]],
        ['failure-i686', undefined],
        ['failure-install-path-invalid', undefined],
        ['failure-install-path-nocreate', undefined],
        ['failure-install-path-root', undefined],
        ['failure-install-path-file', undefined],
        ['failure-install-path-readonly', undefined],
        ['failure-manual-bootstrap', undefined],
        ['failure-download-offline', undefined],
        ['failure-proxy-invalid', undefined],
        ['failure-proxy-refused', undefined],
      ],
    );
  });

  it('coverage-10: the settings of a failing connect reach its launch', () => {
    deepStrictEqual(
      [
        launches.find(launch => launch.label === 'failure-refused-shown')
          ?.settings,
        launches.find(launch => launch.label === 'failure-platform-escape')
          ?.settings,
        launches.find(launch => launch.label === 'failure-stranger-cancel')
          ?.settings,
      ],
      [
        {'remote.SSH.showLoginTerminal': true},
        {'remote.SSH.useLocalServer': false},
        undefined,
      ],
    );
  });

  it('coverage-10: a label outside its form is refused', () => {
    const workspace = new TemporaryWorkspace('launches');
    try {
      workspace.write('tests/acceptance/suite-failure/cases.json', {
        cases: [{alias: 'a', cite: 'c', script: [], dialog: 'd', label: 'A-b'}],
      });
      throws(() => failureCases(workspace.root), /label must match/);
    } finally {
      workspace.remove();
    }
  });

  it("coverage-10: a label the same as another connect's alias is refused", () => {
    const workspace = new TemporaryWorkspace('launches');
    try {
      workspace.write('tests/acceptance/suite-failure/cases.json', {
        cases: [
          {alias: 'refused', cite: 'c', script: [], dialog: 'd'},
          {
            label: 'refused',
            alias: 'stranger',
            cite: 'c',
            script: [],
            dialog: 'd',
          },
        ],
      });
      throws(
        () => failureCases(workspace.root),
        /two failing connects share the label "refused"/,
      );
    } finally {
      workspace.remove();
    }
  });

  it('coverage-10: two connects with the same label are refused', () => {
    const workspace = new TemporaryWorkspace('launches');
    try {
      workspace.write('tests/acceptance/suite-failure/cases.json', {
        cases: [
          {label: 'x', alias: 'a', cite: 'c', script: [], dialog: 'd'},
          {label: 'x', alias: 'b', cite: 'c', script: [], dialog: 'd'},
        ],
      });
      throws(
        () => failureCases(workspace.root),
        /two failing connects share the label "x"/,
      );
    } finally {
      workspace.remove();
    }
  });
});

describe('the install case with a stand-in CLI', () => {
  it('#2735: the launch of a case that names a stand-in CLI starts the CLI-source editor, and no other launch of the table does', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [
        launches
          .filter(launch => launch.kind === undefined && launch.cliStandIn)
          .map(launch => launch.label),
        hostCases(REPOSITORY_ROOT, 'suite-install')
          .filter(hostCase => hostCase.cliStandIn === true)
          .map(hostCase => `install-${hostCase.label}`),
      ],
      [['install-local-exec-cli'], ['install-local-exec-cli']],
    );
  });
});

describe('the ports cases', () => {
  const launches = launchesOf(REPOSITORY_ROOT);
  const cases = hostCases(REPOSITORY_ROOT, 'suite-ports');

  /** The case of the suite by its label; an error when the cases file lacks it. */
  function caseOf(label: string): HostCase {
    const current = cases.find(candidate => candidate.label === label);
    if (current === undefined) {
      throw new Error(`no ports case named ${label}`);
    }
    return current;
  }

  it('coverage-13: a ports launch opens its case on the default authority', () => {
    const current = caseOf('range');
    deepStrictEqual(
      launches.filter(launch => launch.label === 'ports-range'),
      [
        {
          label: 'ports-range',
          runner: 'runner-remote',
          suite: 'suite-ports',
          folderUri: 'vscode-remote://ssh-remote+harness/home/harness',
          settings: current.settings,
          environment: {HARNESS_PORTS_CASE: 'range'},
          ownScript: true,
          hostSetup: hostSetupOf(current, PORTS_SUITE),
        },
      ],
    );
  });

  it('coverage-13: a ports launch named by an authority opens it', () => {
    strictEqual(
      launches.find(launch => launch.label === 'ports-address')?.folderUri,
      'vscode-remote://ssh-remote+harness@127.0.0.1/home/harness',
    );
  });

  it('coverage-13, #2683: the setup frees the held ports and the server, then holds each port once the host has no other socket on it, and waits for each holder to listen', () => {
    const current = caseOf('range-gaps');
    deepStrictEqual(hostSetupOf(current, PORTS_SUITE), [
      {command: "pkill -f 'n[c] -lk -p'; true"},
      {
        command:
          "pkill -f '/home/harness/[.]vscodium-server-insiders/bin/'; " +
          'for i in $(seq 1 20); do ' +
          "pgrep -f '/home/harness/[.]vscodium-server-insiders/bin/' >/dev/null || exit 0; " +
          'sleep 0.5; done; exit 1',
      },
      {command: portFreeCommand(45001)},
      {command: portFreeCommand(45000)},
      {command: 'nc -lk -p 45000 -s 127.0.0.1 -e /bin/true', detach: true},
      {command: portFreeCommand(45002)},
      {command: 'nc -lk -p 45002 -s 127.0.0.1 -e /bin/true', detach: true},
      {command: holderListeningCommand(45000)},
      {command: holderListeningCommand(45002)},
    ]);
  });

  it('#2683: a holder that does not listen within five seconds fails the setup with the sockets that have its port and the holders that run', () => {
    deepStrictEqual(
      holderListeningCommand(45002),
      [
        'for i in $(seq 1 20); do ',
        "netstat -ltn | grep -q ' 127.0.0.1:45002 ' && exit 0; ",
        'sleep 0.25; done; ',
        'echo "nothing listens on 127.0.0.1:45002 after 5 s; the sockets with that local port:"; ',
        "netstat -tanp | awk '$4 ~ /:45002$/'; ",
        'echo "the holders that run:"; ',
        "ps | grep '[n]c -lk'; exit 1",
      ].join(''),
    );
  });

  it('coverage-13: a case that keeps the server gets no kill of it', () => {
    const current = caseOf('reuse');
    deepStrictEqual(hostSetupOf(current, PORTS_SUITE), [
      {command: "pkill -f 'n[c] -lk -p'; true"},
    ]);
  });

  it('coverage-13: a case with no holders and a random port frees only the server', () => {
    deepStrictEqual(hostSetupOf(caseOf('bind-all'), PORTS_SUITE).length, 2);
  });

  it('#2563: a case that expects a port waits, after the server is gone and before anything is held, until that port is free', () => {
    deepStrictEqual(
      hostSetupOf(caseOf('bind-all-range'), PORTS_SUITE).map(
        entry => entry.command === portFreeCommand(46000),
      ),
      [false, false, true],
    );
  });

  it("#2683: every port a ports case names on the host is below the host's own ephemeral range, so that no client socket of the host can hold it", () => {
    const [lowest = 0] = HOST_EPHEMERAL_RANGE.split(' ').map(Number);
    const named = cases
      .flatMap(
        current => JSON.stringify(current).match(/\b[1-5]\d{4}\b/gu) ?? [],
      )
      .map(Number)
      .filter(port => port >= 40000);
    deepStrictEqual(
      [named.length > 0, named.filter(port => port >= lowest)],
      [true, []],
    );
  });

  it("#2453: every port the tunnel range rows name is above the launch's window ports and below the client's ephemeral range, so no outgoing connection of the client can hold one", () => {
    const [, lastWindowPort = 0] = WINDOW_PORT_RANGE.split('-').map(Number);
    const source = readFileSync(
      path.join(
        REPOSITORY_ROOT,
        'tests',
        'acceptance',
        'ssh-core',
        'tunnel-ranges.test.ts',
      ),
      'utf8',
    );
    // F-2104 AC-18's values are the spec's and no socket ever binds them: the row asserts that no window uses one. Exactly the numbers of `NAMED_PORTS` are left out.
    const neverBound = (
      /const NAMED_PORTS = \[([^\]]*)\]/u.exec(source)?.[1] ?? ''
    )
      .split(',')
      .map(Number);
    const named = (source.match(/\b\d{5}\b/gu) ?? [])
      .map(Number)
      .filter(port => port <= 65_535 && !neverBound.includes(port));
    deepStrictEqual(
      [
        named.length > 0,
        named.filter(
          port => port >= CLIENT_EPHEMERAL_LOWEST || port <= lastWindowPort,
        ),
      ],
      [true, []],
    );
  });

  it('#2563: a case that keeps its server, or holds the port it expects, does not wait for the port, and a holder waits for its own port once', () => {
    deepStrictEqual(
      [
        hostSetupOf(caseOf('reuse'), PORTS_SUITE).length,
        hostSetupOf({...caseOf('range-held'), port: 45000}, PORTS_SUITE).filter(
          entry => entry.command === portFreeCommand(45000),
        ).length,
      ],
      [1, 1],
    );
  });

  it('#2563: the wait ignores TIME_WAIT, gives up after thirty seconds, and then names the sockets that hold the port and fails', () => {
    deepStrictEqual(
      portFreeCommand(46000),
      [
        'for i in $(seq 1 120); do ',
        'netstat -tan | awk \'$4 ~ /:46000$/ && $6 != "TIME_WAIT"\' | grep -q . || exit 0; ',
        'sleep 0.25; done; ',
        'echo "port 46000 is still in use on the host:"; ',
        "netstat -tanp | awk '$4 ~ /:46000$/'; exit 1",
      ].join(''),
    );
  });

  it('coverage-13: a label outside its form is refused', () => {
    const workspace = new TemporaryWorkspace('ports');
    try {
      workspace.write('tests/acceptance/suite-ports/cases.json', {
        cases: [{label: 'A-b', cite: 'c', settings: {}, outcome: 'connected'}],
      });
      throws(
        () => hostCases(workspace.root, 'suite-ports'),
        /label must match/,
      );
    } finally {
      workspace.remove();
    }
  });

  it('coverage-13: two cases with the same label are refused', () => {
    const workspace = new TemporaryWorkspace('ports');
    try {
      workspace.write('tests/acceptance/suite-ports/cases.json', {
        cases: [
          {label: 'x', cite: 'c', settings: {}, outcome: 'connected'},
          {label: 'x', cite: 'c', settings: {}, outcome: 'connected'},
        ],
      });
      throws(
        () => hostCases(workspace.root, 'suite-ports'),
        /share the label "x"/,
      );
    } finally {
      workspace.remove();
    }
  });
});

describe('the install cases (card coverage-17)', () => {
  const STOP_SERVER =
    "pkill -f '/home/harness/[.]vscodium-server-insiders/bin/'; " +
    'for i in $(seq 1 20); do ' +
    "pgrep -f '/home/harness/[.]vscodium-server-insiders/bin/' >/dev/null || exit 0; " +
    'sleep 0.5; done; exit 1';
  const REMOVE =
    'rm -rf /home/harness/.vscodium-server-insiders /mnt/small/data /tmp/srv /home/harness/inst';

  /** An install case of `fields`, with the label and cite every case has. */
  function installCase(fields: Partial<HostCase>): HostCase {
    return {label: 'x', cite: 'c', settings: {}, ...fields};
  }

  it('coverage-17: a case that keeps nothing stops the server and removes the data folder', () => {
    deepStrictEqual(hostSetupOf(installCase({}), INSTALL_SUITE), [
      {command: "pkill -f 'n[c] -lk -p'; true"},
      {command: STOP_SERVER},
      {command: REMOVE},
    ]);
  });

  it('coverage-17: a case that keeps the files stops the server and removes nothing', () => {
    deepStrictEqual(
      hostSetupOf(installCase({keepFiles: true}), INSTALL_SUITE),
      [{command: "pkill -f 'n[c] -lk -p'; true"}, {command: STOP_SERVER}],
    );
  });

  it('coverage-17: a case that keeps the server neither stops nor removes it', () => {
    deepStrictEqual(
      hostSetupOf(installCase({keepServer: true}), INSTALL_SUITE),
      [{command: "pkill -f 'n[c] -lk -p'; true"}],
    );
  });

  it("coverage-17: a case's own commands run last, in order", () => {
    deepStrictEqual(
      hostSetupOf(
        installCase({keepServer: true, setup: ['true a', 'true b']}),
        INSTALL_SUITE,
      ),
      [
        {command: "pkill -f 'n[c] -lk -p'; true"},
        {command: 'true a'},
        {command: 'true b'},
      ],
    );
  });

  it('coverage-17: each install case is a launch of its own, named install-<label>, with its variable', () => {
    const install = launchesOf(REPOSITORY_ROOT).filter(launch =>
      launch.label.startsWith('install-'),
    );
    deepStrictEqual(
      install.map(launch => [
        launch.label,
        launch.suite,
        launch.kind === 'plain' ? undefined : launch.environment,
      ]),
      hostCases(REPOSITORY_ROOT, 'suite-install').map(hostCase => [
        `install-${hostCase.label}`,
        'suite-install',
        {HARNESS_INSTALL_CASE: hostCase.label},
      ]),
    );
  });

  /** Writes the install cases `cases` into a temporary workspace and gives the error text of reading them. */
  function errorOfCases(cases: unknown[]): string {
    const workspace = new TemporaryWorkspace('primers');
    try {
      workspace.write('tests/acceptance/suite-install/cases.json', {cases});
      try {
        hostCases(workspace.root, 'suite-install');
      } catch (error) {
        return (error as Error).message;
      }
      return '';
    } finally {
      workspace.remove();
    }
  }

  const BASIC = {cite: 'c', settings: {}, outcome: 'connected'};

  it('tooling-168: naming a case that needs a primer makes the primer right before it, and no selection makes the primer alone', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    function labels(selected: string[]): string[] {
      return (chosenLaunches(launches, selected) as Launch[]).map(
        launch => launch.label,
      );
    }
    deepStrictEqual(
      [
        labels(['install-install-present']),
        labels(['install-install-present-stopped']),
        labels(['install-install-repaired']),
        labels(['all', '!install-install-present']).filter(label =>
          label.endsWith('-prime'),
        ),
        labels(['install-install-present', '!install-install-present']),
        labels(['install-install-present-prime']),
      ],
      [
        ['install-install-present-prime', 'install-install-present'],
        [
          'install-install-present-stopped-prime',
          'install-install-present-stopped',
        ],
        ['install-install-repaired-prime', 'install-install-repaired'],
        [],
        [],
        ['install-install-present-prime'],
      ],
    );
  });

  it('tooling-168: a primer is a launch of its case, named only, listed right before it', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const primers = launches.filter(
      launch =>
        launch.label.startsWith('install-') && launch.label.endsWith('-prime'),
    );
    deepStrictEqual(
      primers.map(launch => [
        launch.label,
        launch.namedOnly,
        launch.partOf,
        launches[launches.indexOf(launch) + 1]?.label,
      ]),
      [
        [
          'install-install-present-prime',
          true,
          'install-install-present',
          'install-install-present',
        ],
        [
          'install-install-present-stopped-prime',
          true,
          'install-install-present-stopped',
          'install-install-present-stopped',
        ],
        [
          'install-install-repaired-prime',
          true,
          'install-install-repaired',
          'install-install-repaired',
        ],
      ],
    );
  });

  it('tooling-168: a case that needs a primer that is not listed right before it is refused', () => {
    deepStrictEqual(
      [
        errorOfCases([{label: 'a', ...BASIC, needs: 'missing'}]),
        errorOfCases([
          {label: 'p', ...BASIC, primer: true},
          {label: 'x', ...BASIC},
          {label: 'a', ...BASIC, needs: 'p'},
        ]),
        errorOfCases([
          {label: 'p', ...BASIC},
          {label: 'a', ...BASIC, needs: 'p'},
        ]),
      ],
      [
        'the suite-install case "a" needs "missing", which must be the primer case listed right before it',
        'the suite-install primer "p" must be listed right before the case that needs it',
        'the suite-install case "a" needs "p", which must be the primer case listed right before it',
      ],
    );
  });

  it('tooling-168: a primer that no case needs is refused', () => {
    strictEqual(
      errorOfCases([
        {label: 'p', ...BASIC, primer: true},
        {label: 'a', ...BASIC},
      ]),
      'the suite-install primer "p" must be listed right before the case that needs it',
    );
  });

  it("coverage-17: the download host's bases are put into a launch's settings, at any depth, and nothing else", () => {
    deepStrictEqual(
      withHarnessBases(
        {
          template: '${HARNESS_DOWNLOADS_HTTP}/ok/${os}-${arch}/${commit}',
          nested: [{local: '${HARNESS_DOWNLOADS_LOCAL}/x'}],
          other: '${HARNESS_RUN_FOLDER}',
          count: 3,
        },
        {
          HARNESS_DOWNLOADS_HTTP: 'http://downloads:9',
          HARNESS_DOWNLOADS_LOCAL: 'http://127.0.0.1:9',
        },
      ),
      {
        template: 'http://downloads:9/ok/${os}-${arch}/${commit}',
        nested: [{local: 'http://127.0.0.1:9/x'}],
        other: '${HARNESS_RUN_FOLDER}',
        count: 3,
      },
    );
  });

  it("tooling-200: the distro's bases are put into a launch's settings", () => {
    deepStrictEqual(
      withHarnessBases('${HARNESS_DOWNLOADS_DISTRO_BASE}/ok/${os}-${arch}', {
        HARNESS_DOWNLOADS_DISTRO_BASE: 'http://172.29.32.1:9',
      }),
      'http://172.29.32.1:9/ok/${os}-${arch}',
    );
  });

  it('coverage-17: a base the run has not got is left as written', () => {
    deepStrictEqual(
      withHarnessBases('${HARNESS_DOWNLOADS_HTTPS}/ok', {}),
      '${HARNESS_DOWNLOADS_HTTPS}/ok',
    );
  });
});

describe('the client-search launches', () => {
  const searches = launchesOf(REPOSITORY_ROOT).filter(launch =>
    launch.label.startsWith('client-'),
  );

  it('coverage-31: there are 24, one for each case of the cases file', () => {
    deepStrictEqual(
      [searches.length, clientCases(REPOSITORY_ROOT).length],
      [24, 24],
    );
  });

  it('coverage-11: each runs suite-client in a remote window with a script and record of its own', () => {
    deepStrictEqual(
      searches.map(launch => [
        launch.kind,
        launch.suite,
        launch.folderUri,
        'ownScript' in launch ? launch.ownScript : undefined,
      ]),
      searches.map(() => [
        undefined,
        'suite-client',
        'vscode-remote://ssh-remote+harness/home/harness',
        true,
      ]),
    );
  });

  it("coverage-11: each puts the run's fake clients first on the PATH and names its case", () => {
    deepStrictEqual(
      searches.map(launch => launch.environment),
      searches.map(launch => ({
        PATH: '<run>/clients/path<pathsep><path>',
        HARNESS_CLIENT_CASE: launch.label,
        ...(launch.label === 'client-tilde' ? {HOME: '<run>/home'} : {}),
      })),
    );
  });

  it("coverage-11: an unset setting leaves remote.SSH.path out of the launch's settings", () => {
    deepStrictEqual(
      searches.find(launch => launch.label === 'client-unset')?.settings,
      {},
    );
  });

  it('coverage-11: an empty setting is written as an empty path', () => {
    deepStrictEqual(
      searches.find(launch => launch.label === 'client-empty')?.settings,
      {'remote.SSH.path': ''},
    );
  });

  it('coverage-11: the two Windows cases differ only in the warning setting', () => {
    deepStrictEqual(
      ['client-windows', 'client-windows-suppressed'].map(
        label =>
          searches.find(launch => launch.label === label)?.settings?.[
            'remote.SSH.suppressWindowsSshWarning'
          ],
      ),
      [false, true],
    );
  });

  it('coverage-11: every case cites a criterion of F-2101, F-2410 AC-18 for the old client with the server on a socket, or F-2603 AC-19 for the broken pipe', () => {
    deepStrictEqual(
      clientCases(REPOSITORY_ROOT).filter(
        each => !/^(F-2101 AC-\d+|F-2410 AC-18|F-2603 AC-19)$/.test(each.cite),
      ),
      [],
    );
  });
});

describe('the environment of a run (card #3172)', () => {
  it('#3172: a search path named Path is given as PATH, alone, with the variables over the rest', () => {
    deepStrictEqual(
      runEnvironmentOf({Path: 'C:\\Windows', TEMP: 'C:\\Temp'}, {HARNESS: '1'}),
      {PATH: 'C:\\Windows', TEMP: 'C:\\Temp', HARNESS: '1'},
    );
  });

  it('#3172: a search path named PATH stays as it is, and the two casings together give the first in sorted order, PATH, alone', () => {
    deepStrictEqual(
      [
        runEnvironmentOf({PATH: '/bin'}, {}),
        runEnvironmentOf(
          {Path: 'C:\\one', PATH: 'C:\\two', path: 'C:\\three'},
          {},
        ),
      ],
      [{PATH: '/bin'}, {PATH: 'C:\\two'}],
    );
  });

  it('#3172: an environment with no search path gives none, and a variable may name PATH over it', () => {
    deepStrictEqual(
      [
        runEnvironmentOf({TEMP: 'x'}, {}),
        runEnvironmentOf({Path: 'C:\\one'}, {PATH: 'C:\\two'}),
      ],
      [{TEMP: 'x'}, {PATH: 'C:\\two'}],
    );
  });

  it('#3172: the keys that name the search path are listed in sorted order, whatever their casing', () => {
    deepStrictEqual(
      [
        pathKeysOf({Path: 'a', PATH: 'b', other: 'c'}),
        pathKeysOf({}),
        pathKeysOf({path: 'a'}),
      ],
      [['PATH', 'Path'], [], ['path']],
    );
  });
});

describe('the run tokens (card coverage-11)', () => {
  it('#3976: <pathsep> is a colon, and a semicolon on Windows, where a drive letter holds a colon', () => {
    deepStrictEqual(
      [
        withRunTokens(
          '<run>/askpass-bin<pathsep><path>',
          '/run',
          '/bin',
          'linux',
        ),
        withRunTokens(
          '<run>/askpass-bin<pathsep><path>',
          'C:\\run',
          'C:\\bin',
          'win32',
        ),
      ],
      ['/run/askpass-bin:/bin', 'C:\\run/askpass-bin;C:\\bin'],
    );
  });

  it('coverage-11: <run> and <path> are replaced at any depth', () => {
    deepStrictEqual(
      withRunTokens(
        {
          first: '<run>/x',
          second: ['<path>', 3, {third: '<run>:<path>'}],
          fourth: true,
        },
        '/run',
        '/bin',
      ),
      {
        first: '/run/x',
        second: ['/bin', 3, {third: '/run:/bin'}],
        fourth: true,
      },
    );
  });

  it('#4590: the ssh-engine launches name <pathsep> before <path>, and a colon written before <path> is left as it is', () => {
    const environment = {
      PATH: '<run>/ssh-engine-bin<pathsep><path>',
      other: '<run>/xdg-bin:<path>',
    };
    deepStrictEqual(
      [
        withRunTokens(environment, 'C:\\run', 'C:\\Windows', 'win32'),
        withRunTokens(environment, '/run', '/bin', 'linux', NO_DOCKER),
      ],
      [
        {
          PATH: 'C:\\run/ssh-engine-bin;C:\\Windows',
          other: 'C:\\run/xdg-bin:C:\\Windows',
        },
        {PATH: '/run/ssh-engine-bin:/bin', other: '/run/xdg-bin:/bin'},
      ],
    );
  });

  it('#5197: every launch’s PATH joins its entries with <pathsep>, so on Windows a folder it puts first stays an entry of its own: no entry holds a semicolon, or a colon other than a drive letter’s', () => {
    deepStrictEqual(
      launchesOf(REPOSITORY_ROOT).flatMap(launch =>
        pathKeysOf(launch.environment ?? {}).flatMap(key =>
          (launch.environment?.[key] ?? '')
            .split('<pathsep>')
            .filter(entry => /[:;]/u.test(entry.replace(/^[A-Za-z]:\\/u, '')))
            .map(entry => `${launch.label}: ${entry}`),
        ),
      ),
      [],
    );
  });

  it('#4300: <path-without-git> is the run’s PATH without the entries under Git for Windows’ folder on Windows, and the PATH as it is elsewhere', () => {
    const search = 'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd';
    deepStrictEqual(
      [
        withRunTokens(
          '<path-without-git>',
          '/run',
          search,
          'win32',
          undefined,
          'C:\\Program Files',
        ),
        withRunTokens(
          '<path-without-git>',
          '/run',
          search,
          'linux',
          NO_DOCKER,
          'C:\\Program Files',
        ),
      ],
      ['C:\\Windows\\System32', search],
    );
  });

  it('#3611: <path-without-docker> is the run’s PATH without the folder that holds docker, and <docker-folder> that folder, per platform', () => {
    const linux = {
      exists: (file: string) => file === '/usr/bin/docker',
      realpath: (folder: string) => (folder === '/bin' ? '/usr/bin' : folder),
    };
    deepStrictEqual(
      [
        withRunTokens(
          {
            PATH: '<path-without-docker>',
            HARNESS_DOCKER_FOLDER: '<docker-folder>',
          },
          '/run',
          '/home/u/bin:/usr/bin:/bin',
          'linux',
          linux,
        ),
        withRunTokens(
          {
            PATH: '<path-without-docker>',
            HARNESS_DOCKER_FOLDER: '<docker-folder>',
          },
          'C:\\run',
          'C:\\Windows;C:\\Docker\\bin',
          'win32',
          {
            exists: file => file === 'C:\\Docker\\bin\\docker.exe',
            realpath: folder => folder,
          },
        ),
        withRunTokens('<path-without-docker>|<path>', '/run', '/bin', 'linux', {
          exists: () => false,
          realpath: folder => folder,
        }),
      ],
      [
        {PATH: '/home/u/bin', HARNESS_DOCKER_FOLDER: '/usr/bin'},
        {PATH: 'C:\\Windows', HARNESS_DOCKER_FOLDER: 'C:\\Docker\\bin'},
        '/bin|/bin',
      ],
    );
  });

  it('#3611: containers-nodocker runs on the run’s PATH without the folder that holds docker, and names that folder for the rows', () => {
    const launch = launchesOf(REPOSITORY_ROOT).find(
      each => each.label === 'containers-nodocker',
    );
    deepStrictEqual(
      [launch?.environment?.PATH, launch?.environment?.HARNESS_DOCKER_FOLDER],
      ['<path-without-docker>', '<docker-folder>'],
    );
  });

  it('coverage-11: a value without a token is unchanged, and so is null', () => {
    deepStrictEqual(
      [
        withRunTokens('plain', '/run', '/bin'),
        withRunTokens(null, '/run', '/bin'),
      ],
      ['plain', null],
    );
  });

  it('coverage-11: a label that is not in the form of an alias is refused', () => {
    const workspace = new TemporaryWorkspace('client-cases');
    try {
      workspace.write(
        'tests/acceptance/suite-client/cases.json',
        JSON.stringify({
          cases: [
            {
              label: 'Client',
              cite: 'F-2101 AC-1',
              setting: null,
              checked: [],
              used: 'x',
            },
          ],
        }),
      );
      throws(() => clientCases(workspace.root), /label must match/);
    } finally {
      workspace.remove();
    }
  });
});

describe('the launch with no runner', () => {
  const launches = launchesOf(REPOSITORY_ROOT);

  it('D-85: the windows launch is plain and has a suite folder of Node tests', () => {
    deepStrictEqual(
      launches.filter(launch => launch.label === 'windows'),
      [
        {
          label: 'windows',
          kind: 'plain',
          suite: 'windows',
          environment: {REMOTE_OSS_SENTINEL: 'sent1nel-<run>'},
        },
      ],
    );
  });

  it('#5272: the fresh-profile launch is plain, has the suite folder of fresh-window.test.ts alone and the environment of the windows launch, and is not named only', () => {
    deepStrictEqual(
      launches.filter(launch => launch.label === 'fresh-profile'),
      [
        {
          label: 'fresh-profile',
          kind: 'plain',
          suite: 'fresh-profile',
          environment: {REMOTE_OSS_SENTINEL: 'sent1nel-<run>'},
        },
      ],
    );
  });

  it('tooling-55, #3368: the login-shells launch is plain, has a suite folder of Node tests, and runs in two parts: the rows about what a startup file does to the connect on the Ubuntu 26.04 host, the rest on Alpine’s', () => {
    deepStrictEqual(
      launches.filter(launch => launch.partOf === 'login-shells'),
      [
        {
          label: 'login-shells',
          kind: 'plain',
          suite: 'login-shells',
          files: [
            'accounts.test.ts',
            'fish.test.ts',
            'more-shells.test.ts',
            'profile-environment.test.ts',
            'startup-files.test.ts',
            'window-modes.test.ts',
            'zz-state.test.ts',
          ],
          partOf: 'login-shells',
          debuggingPort: true,
          settings: {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
          },
        },
        {
          label: 'login-shells-ubuntu',
          kind: 'plain',
          suite: 'login-shells',
          files: [
            'install-tools.test.ts',
            'profile-handoff.test.ts',
            'timeouts.test.ts',
          ],
          partOf: 'login-shells',
          hostBase: 'ubuntu-26.04',
          debuggingPort: true,
          settings: {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
          },
        },
      ],
    );
  });

  it('F-3903 §5 rule 4: the no-proposals launch is plain and starts the editor without the proposed API', () => {
    deepStrictEqual(
      launches.filter(launch => launch.label === 'no-proposals'),
      [
        {
          label: 'no-proposals',
          kind: 'plain',
          suite: 'no-proposals',
          proposedApi: false,
        },
      ],
    );
  });

  it('F-3903 §5 rule 4: only the four no-proposals launches leave the proposed API out', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.proposedApi === false)
        .map(launch => launch.label),
      [
        'no-proposals',
        'explorer-no-proposals',
        'containers-no-proposals',
        'ssh-no-proposals',
      ],
    );
  });

  it('D-85: the launches with a runner leave out the plain one', () => {
    deepStrictEqual(
      runnerLaunches(launches).filter(launch => launch.label === 'windows'),
      [],
    );
  });

  it('D-85: a plain launch is bundled into no folder', () => {
    deepStrictEqual(
      suitesOf(launches).filter(suite => suite === 'windows'),
      [],
    );
  });
});

describe('the dialogs of the launches read through the renderer (card #5062)', () => {
  it('#5062: every launch with a debugging port draws core’s dialogs in the window, where a row reads them, and no other launch sets the style', () => {
    const all = launchesOf(REPOSITORY_ROOT);
    function drawn(launch: Launch): boolean {
      return settingsOfLaunch(launch)['window.dialogStyle'] === 'custom';
    }
    deepStrictEqual(
      [
        all.filter(
          launch =>
            launch.kind === 'plain' &&
            launch.debuggingPort === true &&
            !drawn(launch),
        ),
        all.filter(
          launch =>
            !(launch.kind === 'plain' && launch.debuggingPort === true) &&
            drawn(launch),
        ),
        drawn(launchLabelled(all, 'ssh-core')),
      ],
      [[], [], true],
    );
  });
});

describe('the suites of the launches', () => {
  it('D-85: the shared suite comes first and a suite shared by launches is listed once', () => {
    deepStrictEqual(
      suitesOf([
        {label: 'one', runner: 'runner', suite: 'suite-a'},
        {label: 'two', runner: 'runner', suite: 'suite-a'},
        {label: 'three', runner: 'runner', suite: 'suite-b'},
      ]),
      ['suite', 'suite-a', 'suite-b'],
    );
  });

  it('D-85: the suites of the repository hold suite-terminal once', () => {
    deepStrictEqual(
      suitesOf(launchesOf(REPOSITORY_ROOT)).filter(
        suite => suite === 'suite-terminal',
      ),
      ['suite-terminal'],
    );
  });

  it('D-85: the shared suite is bundled into dist', () => {
    deepStrictEqual(bundleFolderOf('suite'), 'dist');
  });

  it('D-85: a launch suite is bundled into dist-<name>', () => {
    deepStrictEqual(bundleFolderOf('suite-terminal'), 'dist-terminal');
  });
});

describe('the further extensions of the launches', () => {
  it('D-85: the repository loads the slow extension once', () => {
    deepStrictEqual(extensionsOf(launchesOf(REPOSITORY_ROOT)), ['slow-remote']);
  });

  it('D-85: an extension two launches load is listed once', () => {
    deepStrictEqual(
      extensionsOf([
        {label: 'one', runner: 'runner', suite: 's', extraExtensions: ['a']},
        {
          label: 'two',
          runner: 'runner',
          suite: 's',
          extraExtensions: ['a', 'b'],
        },
      ]),
      ['a', 'b'],
    );
  });
});

describe('the platform cases (card coverage-12)', () => {
  const launches = launchesOf(REPOSITORY_ROOT);
  const cases = hostCases(REPOSITORY_ROOT, 'suite-platform');

  it('coverage-12: the cases file gives the 24 launches, each named platform-<label>, in the file’s order', () => {
    deepStrictEqual(
      [
        launches
          .filter(launch => launch.label.startsWith('platform-'))
          .map(launch => launch.label),
        cases.length,
      ],
      [cases.map(each => `platform-${each.label}`), 24],
    );
  });

  it('coverage-12: each launch gets its case’s settings and names its case for the window', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.label.startsWith('platform-'))
        .map(launch => [
          launch.settings,
          launch.kind === undefined ? launch.environment : undefined,
        ]),
      cases.map(each => [each.settings, {HARNESS_PLATFORM_CASE: each.label}]),
    );
  });

  it('coverage-12: the typed user case and the mute case open their authorities', () => {
    deepStrictEqual(
      ['platform-typed-user', 'platform-mute-default', 'platform-default'].map(
        label => launches.find(launch => launch.label === label)?.folderUri,
      ),
      [
        'vscode-remote://ssh-remote+harness@harness/home/harness',
        'vscode-remote://ssh-remote+mute/home/harness',
        'vscode-remote://ssh-remote+harness/home/harness',
      ],
    );
  });

  it('coverage-12: the broken settings case writes its syntax error after members the editor still reads, the configuration file and the local server setting first', () => {
    const broken = cases.find(each => each.label === 'broken-settings');
    deepStrictEqual(
      [
        Object.keys(broken?.settings ?? {}),
        launches.find(launch => launch.label === 'platform-broken-settings')
          ?.settingsTail,
      ],
      [
        ['remote.SSH.useLocalServer'],
        '"acceptance.broken": 1 "acceptance.brokenToo": 2',
      ],
    );
  });

  it('#4510: the two containers-ports launches name no PATH of their own, so the run’s browser folder, which holds the recording browser of every platform, is the first the editor finds, and the rows read its one record', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.label.startsWith('containers-ports'))
        .map(launch => [
          launch.label,
          launch.kind === 'plain' ? launch.environment : 'not plain',
        ]),
      [
        ['containers-ports', undefined],
        ['containers-ports-ctx', undefined],
      ],
    );
  });

  it('containers-72, containers-70, containers-80, tooling-92, #3172: containers-desktop puts Docker Desktop’s client directory first on the editor’s PATH, containers and containers-features put a recording xdg-open of the run’s folder first on the editor’s PATH, containers-features also trusts the run’s download host certificate, the two index launches name the catalogue address they fail on, the three killed launches name their cases, containers-context and containers-trust give the Docker configuration of their own, containers-context also the variable R that the ${localEnv:R} of F-0602 AC-42 reads, containers-config sets a host variable and an empty one for the references of coverage-112 and turns the harness’s echo relay on, containers-nodocker also the run’s PATH with no docker (and the docker folder named for the rows) and the editor told it was started from a command line, so that it keeps that PATH, containers-distro-only the run’s PATH with no docker.exe (#4954), containers-volume the download host’s stand-in for GitHub’s API (#1975), containers-ssh-engine also the run’s ssh first on its PATH, containers-ssh-env-host that and the SSH host’s address as DOCKER_HOST, containers-ssh-noclient a PATH of docker alone, and containers-k8s (#3773) its cluster’s KUBECONFIG and the pinned kubectl first on its PATH, and no other containers launch sets an environment', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.label.startsWith('containers'))
        .map(launch => [
          launch.label,
          launch.kind === 'plain' ? launch.environment : undefined,
        ])
        .filter(([, environment]) => environment !== undefined),
      [
        ['containers-distro-only', {PATH: '<path-without-docker>'}],
        ['containers-wsl-window', {PATH: '<path-without-docker>'}],
        [
          'containers-desktop',
          {
            PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
          },
        ],
        [
          'containers-desktop-tr',
          {
            PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
          },
        ],
        [
          'containers-dwsl',
          {
            PATH: 'C:\\Program Files\\Docker\\Docker\\resources\\bin<pathsep><path>',
          },
        ],
        ['containers-a', {PATH: '<run>/browser-bin<pathsep><path>'}],
        ['containers-b', {PATH: '<run>/browser-bin<pathsep><path>'}],
        [
          'containers-home',
          {
            PATH: '<run>/browser-bin<pathsep><path>',
            HOME: '<run>/containers-home',
            USERPROFILE: '<run>/containers-home',
            DOCKER_CONFIG: hostDockerConfig(),
          },
        ],
        ['containers-trust', {DOCKER_CONFIG: '<run>/docker-config'}],
        [
          'containers-nodocker',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            PATH: '<path-without-docker>',
            HARNESS_DOCKER_FOLDER: '<docker-folder>',
            VSCODE_CLI: '1',
          },
        ],
        [
          'containers-user-cli',
          {
            HOME: '<run>/home',
            PATH: '<run>/home/bin<pathsep><run>/home/.local/bin<pathsep><path>',
            HARNESS_RUN_PATH: '<path>',
            XDG_CACHE_HOME: '<run>/xdg/cache',
            XDG_CONFIG_HOME: '<run>/xdg/config',
            XDG_DATA_HOME: '<run>/xdg/data',
            XDG_STATE_HOME: '<run>/xdg/state',
            DOCKER_HOST: '',
            VSCODE_CLI: '1',
          },
        ],
        [
          'containers-user-uninst',
          {
            HOME: '<run>/home',
            PATH: '<run>/home/bin<pathsep><run>/home/.local/bin<pathsep><path>',
            HARNESS_RUN_PATH: '<path>',
            XDG_CACHE_HOME: '<run>/xdg/cache',
            XDG_CONFIG_HOME: '<run>/xdg/config',
            XDG_DATA_HOME: '<run>/xdg/data',
            XDG_STATE_HOME: '<run>/xdg/state',
            DOCKER_HOST: '',
            VSCODE_CLI: '1',
          },
        ],
        [
          'containers-user-engine',
          {
            HOME: '<run>/home',
            PATH: '<run>/home/bin<pathsep><run>/home/.local/bin<pathsep><path>',
            HARNESS_RUN_PATH: '<path>',
            XDG_CACHE_HOME: '<run>/xdg/cache',
            XDG_CONFIG_HOME: '<run>/xdg/config',
            XDG_DATA_HOME: '<run>/xdg/data',
            XDG_STATE_HOME: '<run>/xdg/state',
            VSCODE_CLI: '1',
          },
        ],
        [
          'containers-user-shell',
          {
            HOME: '<run>/home',
            SHELL: '/bin/bash',
            PATH: '<path>',
            HARNESS_RUN_PATH: '<path>',
            XDG_CACHE_HOME: '<run>/xdg/cache',
            XDG_CONFIG_HOME: '<run>/xdg/config',
            XDG_DATA_HOME: '<run>/xdg/data',
            XDG_STATE_HOME: '<run>/xdg/state',
            DOCKER_HOST: '',
          },
        ],
        ['containers-agent', {GNUPGHOME: '<run>/gnupg'}],
        ['containers-agent-keyboxd', {GNUPGHOME: '<run>/gnupg-keyboxd'}],
        ['containers-agent-dead', {SSH_AUTH_SOCK: '<run>/dead-agent.sock'}],
        [
          'containers-a-badname-spaces',
          {COMPOSE_PROJECT_NAME: 'F0413 Proc.Caps'},
        ],
        ['containers-a-badname-caps', {COMPOSE_PROJECT_NAME: 'F0413ProcCaps'}],
        ['containers-a-composename', {COMPOSE_PROJECT_NAME: 'c5850-process'}],
        [
          'containers-a-composefile',
          {
            COMPOSE_FILE: ['docker-compose.yml', 'proc-override.yml'].join(
              path.delimiter,
            ),
          },
        ],
        [
          'containers-volume',
          {
            REMOTE_OSS_GITHUB_API: '${HARNESS_DOWNLOADS_LOCAL}/github',
            REMOTE_OSS_GITHUB_CLONE: '${HARNESS_DOWNLOADS_BRIDGE}/git',
            GNUPGHOME: '<run>/gnupg',
          },
        ],
        [
          'containers-config',
          {
            C112_SET: 'from-host',
            C112_EMPTY: '',
            REMOTE_OSS_ACCEPTANCE_RELAY_ECHO: '1',
          },
        ],
        [
          'containers-features',
          {
            PATH: '<run>/browser-bin<pathsep><path>',
            NODE_EXTRA_CA_CERTS: '${HARNESS_DOWNLOADS_CERTIFICATE}',
          },
        ],
        [
          'containers-index-broken',
          {
            REMOTE_OSS_TEMPLATE_INDEX:
              '${HARNESS_DOWNLOADS_LOCAL}/templates/broken-index.json',
            HARNESS_INDEX_CASE: 'broken',
          },
        ],
        [
          'containers-index-down',
          {
            REMOTE_OSS_TEMPLATE_INDEX:
              '${HARNESS_DOWNLOADS_LOCAL}/templates/unreachable',
            HARNESS_INDEX_CASE: 'down',
          },
        ],
        [
          'containers-index-proxy',
          {
            REMOTE_OSS_TEMPLATE_INDEX:
              'http://catalogue.invalid/templates/devcontainer-index.json',
            HARNESS_INDEX_CASE: 'proxy',
          },
        ],
        ['containers-killed-23', {HARNESS_KILLED_CASE: '23'}],
        ['containers-killed-35', {HARNESS_KILLED_CASE: '35'}],
        ['containers-killed-43', {HARNESS_KILLED_CASE: '43'}],
        [
          'containers-context',
          {DOCKER_CONFIG: '<run>/docker-config', ['R']: 'hostval'},
        ],
        [
          'containers-env-host',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            DOCKER_HOST: 'tcp://127.0.0.1:23760',
            DOCKER_CONTEXT: 'c133-env-conflict',
          },
        ],
        [
          'containers-env-ctx',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            DOCKER_CONTEXT: 'c133-env-dead',
          },
        ],
        ['containers-env-socket', {DOCKER_HOST: 'unix:///var/run/docker.sock'}],
        [
          'containers-git',
          {
            HOME: '<run>/git-home',
            XDG_CONFIG_HOME: '<run>/git-home/.config',
            GIT_SSL_CAINFO: '<run>/git-ca.pem',
            DOCKER_CONFIG: hostDockerConfig(),
          },
        ],
        [
          'containers-creds',
          {
            HOME: '<run>/creds-home',
            DOCKER_CONFIG: '<run>/creds-docker-config',
            HARNESS_HOST_DOCKER_CONFIG: hostDockerConfig(),
          },
        ],
        ['containers-display', {WAYLAND_DISPLAY: '<run>/wayland-c184.sock'}],
        [
          'containers-ssh-engine',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            PATH: '<run>/ssh-engine-bin<pathsep><path>',
          },
        ],
        [
          'containers-ssh-env-host',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            DOCKER_HOST: 'ssh://engine@127.0.0.1:23722',
            PATH: '<run>/ssh-engine-bin<pathsep><path>',
          },
        ],
        [
          'containers-ssh-noclient',
          {
            DOCKER_CONFIG: '<run>/docker-config',
            PATH: '<run>/docker-only-bin',
            HARNESS_RUN_PATH: '<path>',
          },
        ],
        [
          'containers-k8s',
          {
            KUBECONFIG: '<run>/kubernetes/kubeconfig',
            PATH: '<run>/kubernetes/bin<pathsep><path>',
          },
        ],
      ],
    );
  });

  it('coverage-48: web-ui is a renderer launch of the suite of its name, with a recording browser of the run’s folder first on the editor’s PATH and no extension of its own', () => {
    deepStrictEqual(
      launches
        .filter(launch => launch.label === 'web-ui')
        .map(launch =>
          launch.kind === 'plain'
            ? [
                launch.suite,
                launch.debuggingPort,
                launch.environment,
                launch.withExtensions,
                launch.workspaceTrust,
                launch.settings,
              ]
            : undefined,
        ),
      [
        [
          'web-ui',
          true,
          {PATH: '<run>/browser-bin<pathsep><path>'},
          undefined,
          undefined,
          {
            'window.title': '[${rootName}]',
            'window.dialogStyle': 'custom',
            'workbench.commandPalette.history': 0,
          },
        ],
      ],
    );
  });

  it('containers-59, tooling-56, tooling-74: only ssh-containers, the containers launch, containers-trust, containers-ports, containers-features and containers-view ask for the run’s registry', () => {
    deepStrictEqual(
      launchesOf(REPOSITORY_ROOT)
        .filter(launch => launch.registry === true)
        .map(launch => launch.label),
      [
        'ssh-containers',
        'ssh-containers-engine',
        'ssh-containers-exec',
        'ssh-first-clone',
        'containers-a',
        'containers-b',
        'containers-home',
        'containers-trust',
        'containers-ports',
        'containers-ports-ctx',
        'containers-features',
        'containers-view',
      ],
    );
  });

  it('tooling-57, containers-80: only ssh-containers, the containers launch, containers-trust, containers-features and the two index launches ask for the run’s templates', () => {
    deepStrictEqual(
      launchesOf(REPOSITORY_ROOT)
        .filter(launch => launch.templates === true)
        .map(launch => launch.label),
      [
        'ssh-containers',
        'ssh-containers-engine',
        'ssh-containers-exec',
        'ssh-first-clone',
        'containers-a',
        'containers-b',
        'containers-home',
        'containers-trust',
        'containers-features',
        'containers-index-broken',
        'containers-index-down',
        'containers-index-proxy',
      ],
    );
  });

  it('#2639: every launch of the ssh group gives the window the port range below the ephemeral ports but the two that keep the search’s default, each with its reason, and a launch that sets a range keeps its own', () => {
    const [first, last] = WINDOW_PORT_RANGE.split('-').map(Number);
    const all = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [
        (first ?? 0) > 1023 && (last ?? 65535) < CLIENT_EPHEMERAL_LOWEST,
        all
          .filter(
            launch =>
              launchGroupOf(launch) === 'ssh' &&
              settingsOfLaunch(launch)[WINDOW_PORT_RANGE_SETTING] === undefined,
          )
          .map(launch => launch.label),
        all
          .filter(
            launch =>
              launchGroupOf(launch) !== 'ssh' &&
              settingsOfLaunch(launch)[WINDOW_PORT_RANGE_SETTING] !== undefined,
          )
          .map(launch => launch.label),
        settingsOfLaunch(launchLabelled(all, 'failure-port-range-busy'))[
          WINDOW_PORT_RANGE_SETTING
        ],
        Object.values(WINDOW_PORT_DEFAULT_LAUNCHES).every(
          reason => reason.length > 20,
        ),
      ],
      [true, ['config-files', 'ssh-agents'], [], '41060-41061', true],
    );
  });

  it('#2639: the window port range is refused against an ephemeral range it overlaps, accepted below it, and a range that cannot be read is refused', () => {
    deepStrictEqual(
      [
        windowPortRangeProblem('20000-20999', '32768\t60999\n'),
        windowPortRangeProblem('20000-20999', '15000 60999')?.startsWith(
          "the window port range 20000-20999 overlaps this machine's ephemeral port range 15000-60999",
        ),
        windowPortRangeProblem('20000-20999', 'unreadable'),
      ],
      [
        undefined,
        true,
        'the window port range 20000-20999 or the ephemeral range "unreadable" cannot be read',
      ],
    );
  });
});
