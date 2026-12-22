import {deepStrictEqual} from 'node:assert';
import {
  type SettingLayers,
  serverPolicyOf,
  setupFilePathOf,
  type WslServerSettings,
  wslOverrideOf,
  wslOverridePolicy,
  wslServerSettingsOf,
} from '../../src/server/server-policy.ts';
import {OVERRIDE_POLICIES} from 'lib-product';

const CODE = {applicationName: 'code', serverDataFolderName: '.vscode-server'};
const CODIUM = {applicationName: 'codium'};
const HOME = '/home/u';
const DEFAULTS: WslServerSettings = {
  scriptLessStartup: false,
  polling: false,
  pollingInterval: 5000,
  useShellEnvironment: true,
};

describe('D7 policy: the lib-server parameters of a WSL connect (card #5228, F-6304, F-6601)', () => {
  it('F-6304 BR-1, BR-10 (con8-mode-script): with the script-less setting off or not true the install is one script, the requirements helper runs and the cleanup keeps the leftovers', () => {
    const records = [false, undefined, 'true', 1].map(scriptLessStartup => {
      const {policy} = serverPolicyOf(
        CODE,
        {...DEFAULTS, scriptLessStartup},
        {version: 2, home: HOME},
        false,
      );
      return [
        policy.installMode,
        policy.requirementsCheck,
        policy.cleanup.kind,
      ];
    });
    deepStrictEqual(
      records,
      Array(4).fill([
        'singleScript',
        'bundledHelper',
        'onlyCurrentKeepLeftovers',
      ]),
    );
  });

  it('F-6304 BR-1, BR-7, BR-10 (con8-mode-script-less): with the script-less setting true the install is stepwise, with no requirements check and a cleanup that removes the leftovers', () => {
    const {policy} = serverPolicyOf(
      CODE,
      {...DEFAULTS, scriptLessStartup: true},
      {version: 2, home: HOME},
      false,
    );
    deepStrictEqual(
      [policy.installMode, policy.requirementsCheck, policy.cleanup.kind],
      ['stepwise', 'none', 'onlyCurrentRemoveLeftovers'],
    );
  });

  it('F-6303 BR-1 (con8-setup-path): the setup file is <home>/<serverDataFolderName>/server-env-setup, and the policy names it; a product with no data folder name uses its application’s', () => {
    deepStrictEqual(
      [
        setupFilePathOf(HOME, CODE),
        setupFilePathOf(HOME, CODIUM),
        serverPolicyOf(CODE, DEFAULTS, {version: 2, home: HOME}, false).policy
          .environmentSetup,
      ],
      [
        '/home/u/.vscode-server/server-env-setup',
        '/home/u/.codium-server/server-env-setup',
        '/home/u/.vscode-server/server-env-setup',
      ],
    );
  });

  it('F-6304 BR-14, BR-15 (con8-options-allowed): the policy allows the host proxy, the telemetry switch and the file watcher’s polling, and the licence switch follows the acceptance', () => {
    const accepted = serverPolicyOf(
      CODE,
      DEFAULTS,
      {version: 2, home: HOME},
      true,
    );
    const refused = serverPolicyOf(
      CODE,
      DEFAULTS,
      {version: 2, home: HOME},
      false,
    );
    deepStrictEqual(
      [
        accepted.policy.allowedExtraStartOptions.includes('useHostProxy'),
        accepted.policy.allowedExtraStartOptions.includes('disableTelemetry'),
        accepted.policy.allowedExtraStartOptions.includes('fileWatcherPolling'),
        accepted.start.licenceAccepted,
        refused.start.licenceAccepted,
      ],
      [true, true, true, true, false],
    );
  });

  it('F-6601 BR-1 to BR-4 (con8-polling-version): polling true gives the interval on WSL 1 and nothing on WSL 2, and polling unset or false gives nothing on either', () => {
    function pollingFor(
      version: 1 | 2,
      polling: unknown,
      pollingInterval: unknown,
    ): number {
      return serverPolicyOf(
        CODE,
        {...DEFAULTS, polling, pollingInterval},
        {version, home: HOME},
        false,
      ).start.fileWatcherPollingMilliseconds;
    }
    deepStrictEqual(
      [
        pollingFor(1, true, 15000),
        pollingFor(1, true, undefined),
        pollingFor(2, true, 15000),
        pollingFor(1, false, 15000),
        pollingFor(1, undefined, 15000),
      ],
      [15000, 5000, 0, 0, 0],
    );
  });
});

/** The editor's `inspect` over `layers` by key, which records whether each ask was with a folder resource. */
function inspectOf(layers: Record<string, SettingLayers>) {
  const asked: Array<[string, boolean]> = [];
  return {
    asked,
    inspect: (key: string, withFolderResource: boolean): SettingLayers => {
      asked.push([key, withFolderResource]);
      return layers[key] ?? {};
    },
  };
}

describe('D7 policy: the settings snapshot (card #5228, F-6304 BR-9, F-6303 BR-11)', () => {
  const SCRIPT_LESS = 'remote.WSL.experimental.scriptLessStartup';
  const SHELL = 'remote.WSL.useShellEnvironment';

  it('F-6304 BR-9, AC-15, AC-23 (con8-settings-layers): the folder’s value wins over the workspace’s and the workspace’s over the user’s, and a value that is only in the folder counts', () => {
    const folderOnly = inspectOf({[SCRIPT_LESS]: {workspaceFolderValue: true}});
    const all = inspectOf({
      [SCRIPT_LESS]: {
        globalValue: false,
        workspaceValue: false,
        workspaceFolderValue: true,
      },
    });
    const workspaceOverUser = inspectOf({
      [SCRIPT_LESS]: {globalValue: false, workspaceValue: true},
    });
    deepStrictEqual(
      [folderOnly, all, workspaceOverUser].map(
        scene => wslServerSettingsOf(scene.inspect, 'folder').scriptLessStartup,
      ),
      [true, true, true],
    );
  });

  it('F-6303 BR-11 (con8-shell-user-layer): useShellEnvironment is the user layer’s value alone, true when the user set none, whatever the workspace and the folder say', () => {
    const userFalse = inspectOf({
      [SHELL]: {globalValue: false, workspaceValue: true},
    });
    const onlyFolder = inspectOf({
      [SHELL]: {workspaceFolderValue: false, workspaceValue: false},
    });
    deepStrictEqual(
      [userFalse, onlyFolder].map(
        scene =>
          wslServerSettingsOf(scene.inspect, 'folder').useShellEnvironment,
      ),
      [false, true],
    );
  });

  it('F-6601 (con8-workspace-file-no-folder): a .code-workspace window and a window with no folder ask for no folder resource, a folder window asks for it, and the shell environment never does', () => {
    const asks = (['folder', 'workspaceFile', 'empty'] as const).map(window => {
      const scene = inspectOf({});
      wslServerSettingsOf(scene.inspect, window);
      return scene.asked;
    });
    deepStrictEqual(asks, [
      [
        ['remote.WSL.experimental.scriptLessStartup', true],
        ['remote.WSL.fileWatcher.polling', true],
        ['remote.WSL.fileWatcher.pollingInterval', true],
        ['remote.WSL.useShellEnvironment', false],
      ],
      [
        ['remote.WSL.experimental.scriptLessStartup', false],
        ['remote.WSL.fileWatcher.polling', false],
        ['remote.WSL.fileWatcher.pollingInterval', false],
        ['remote.WSL.useShellEnvironment', false],
      ],
      [
        ['remote.WSL.experimental.scriptLessStartup', false],
        ['remote.WSL.fileWatcher.polling', false],
        ['remote.WSL.fileWatcher.pollingInterval', false],
        ['remote.WSL.useShellEnvironment', false],
      ],
    ]);
  });
  it('F-7902 rule 3 (§2): the download template is the user layer’s text, named as that layer; a workspace value, an empty text or another type is none', () => {
    deepStrictEqual(
      [
        {globalValue: 'https://example.invalid/${commit}', workspaceValue: 'x'},
        {workspaceValue: 'https://example.invalid/${commit}'},
        {globalValue: ''},
        {globalValue: 5},
      ].map(layers => wslOverrideOf(() => layers)),
      [
        {
          value: 'https://example.invalid/${commit}',
          layer: 'defaultProfileUser',
        },
        undefined,
        undefined,
        undefined,
      ],
    );
  });
  it('F-7902 rule 3: the override policy is lib-product’s row for remote-wsl, and a table without it fails loudly', () => {
    let refusal = '';
    try {
      wslOverridePolicy({});
    } catch (caught) {
      refusal = caught instanceof Error ? caught.message : String(caught);
    }
    deepStrictEqual(
      [wslOverridePolicy(), refusal],
      [
        OVERRIDE_POLICIES['remote-wsl'],
        'lib-product names no override policy for remote-wsl',
      ],
    );
  });
});
