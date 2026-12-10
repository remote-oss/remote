import {deepStrictEqual} from 'node:assert';
import type {PathMapper} from 'lib-wsl';
import type {CliTarget} from '../../src/cli/cli-arguments.ts';
import type {CliFailure, ConfigurationResult} from '../../src/cli/cli-lines.ts';
import type {FirstCheckHost} from '../../src/engine/first-check-host.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';
import {distroReadingBridge} from '../../src/open/distro-read.ts';

const NEVER = new AbortController().signal;
const FOLDER = 'c:\\work\\app';
const FILE = 'c:\\work\\app\\.devcontainer\\devcontainer.json';
const CONFIGURATION: ConfigurationResult = {
  kind: 'configuration',
  configuration: {},
  workspaceFolder: '/workspaces/app',
  workspaceMount: undefined,
  mergedConfiguration: undefined,
};

/** The mapper of `c:\x` to `/mnt/c/x`, which fails for the path named `bad`. */
const MOUNTED: PathMapper = {
  toDistro: (windowsPath, distro) =>
    Promise.resolve(
      windowsPath.includes('bad')
        ? {kind: 'notTranslatable', detail: 'no such place'}
        : {
            kind: 'mapped',
            mapped: {
              distro,
              linuxPath: `/mnt/c${windowsPath.slice(2).replaceAll('\\', '/')}`,
            },
          },
    ),
  toWindows: () => Promise.reject(new Error('the read maps nothing back')),
};

/** The distro host of the settings' route, or of a share folder whose own path is `inDistro`. */
function hostOf(
  chosenBy: 'settings' | 'share',
  folder = FOLDER,
): Extract<FirstCheckHost, {kind: 'distro'}> {
  return {
    kind: 'distro',
    distro: 'Ubuntu-24.04' as RegisteredDistro,
    choice: {kind: 'distro', distro: 'Ubuntu-24.04', folder, chosenBy},
    engineFor: () => {
      throw new Error('the read starts no engine');
    },
  };
}

const TARGET: CliTarget = {
  workspaceFolder: FOLDER,
  configFile: FILE,
  dockerPath: 'docker',
  idLabels: [],
  mountWorkspaceGitRoot: true,
  mountGitWorktreeCommonDir: false,
  features: {defaultFeatures: {}, lockfile: false},
  mounts: [],
  logLevel: 'info',
};

/** What the distro's bridge was asked, and the bridge over it. */
function bridgeOver(host: Extract<FirstCheckHost, {kind: 'distro'}>) {
  const asked: Array<{target: CliTarget; container: unknown; merged: unknown}> =
    [];
  const bridge = distroReadingBridge(host, MOUNTED, {
    readConfiguration: (
      target,
      container,
      onEvent,
      cancellation,
      stdin,
      merged,
    ) => {
      asked.push({target, container, merged});
      return Promise.resolve<ConfigurationResult | CliFailure>(CONFIGURATION);
    },
  });
  return {asked, bridge};
}

describe('the configuration read in the distro of the first check (card #5343, F-0207 AC-20)', () => {
  it('F-0207 AC-20 (c5343-mapped): the distro’s CLI reads the folder and the file as /mnt paths, with the rest of the target and the read’s other arguments as they were', async () => {
    const {asked, bridge} = bridgeOver(hostOf('settings'));
    const result = await bridge.readConfiguration(
      TARGET,
      undefined,
      () => undefined,
      NEVER,
      undefined,
      true,
    );
    deepStrictEqual(
      [result, asked],
      [
        CONFIGURATION,
        [
          {
            target: {
              ...TARGET,
              workspaceFolder: '/mnt/c/work/app',
              configFile: '/mnt/c/work/app/.devcontainer/devcontainer.json',
            },
            container: undefined,
            merged: true,
          },
        ],
      ],
    );
  });

  it('F-0207 AC-20 (c5343-share): a folder of the distro’s share is the distro’s already, and only the file is mapped', async () => {
    const {asked, bridge} = bridgeOver(hostOf('share', '/home/u/app'));
    await bridge.readConfiguration(
      {...TARGET, workspaceFolder: '\\\\wsl$\\Ubuntu-24.04\\home\\u\\app'},
      undefined,
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      asked.map(each => each.target.workspaceFolder),
      ['/home/u/app'],
    );
  });

  it('F-0207 AC-20 (c5343-unmapped): a path the distro cannot be given is a spawn failure naming it, and the CLI is not asked', async () => {
    const {asked, bridge} = bridgeOver(hostOf('settings'));
    const result = await bridge.readConfiguration(
      {...TARGET, configFile: 'c:\\bad\\devcontainer.json'},
      undefined,
      () => undefined,
      NEVER,
    );
    deepStrictEqual(
      [result, asked],
      [
        {
          kind: 'spawnFailed',
          message: 'c:\\bad\\devcontainer.json: no such place',
        },
        [],
      ],
    );
  });
});
