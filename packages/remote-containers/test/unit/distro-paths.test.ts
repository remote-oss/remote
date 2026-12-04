import {deepStrictEqual} from 'node:assert';
import type {PathMapper} from 'lib-wsl';
import type {DevContainerFolder} from '../../src/authority/payload.ts';
import {distroPathsOf, withLongPaths} from '../../src/engine/distro-paths.ts';
import type {DistroChoice} from '../../src/engine/engine-host-of.ts';
import type {RegisteredDistro} from '../../src/engine/wsl-distro-check.ts';

const UBUNTU = 'Ubuntu' as RegisteredDistro;
const NEVER = new AbortController().signal;

/** A folder whose configuration file is `configFile`, given by its scheme, path and file system path. */
function folderOf(
  hostPath: string,
  configFile: {scheme: string; path: string; fsPath?: string},
): DevContainerFolder {
  return {
    kind: 'folder',
    hostPath,
    localDocker: false,
    configFile: {$mid: 1, external: '', ...configFile},
  };
}

/** A mapper that puts a drive path under `/mnt/c` and a share path under its distro, and the paths it was asked. */
function mapperOf(asked: string[]): PathMapper {
  return {
    toDistro: (windowsPath, distro) => {
      asked.push(windowsPath);
      const linuxPath = windowsPath.startsWith('\\\\wsl.localhost\\')
        ? windowsPath
            .slice(`\\\\wsl.localhost\\${distro}`.length)
            .replaceAll('\\', '/')
        : `/mnt/c/${windowsPath.slice(3).replaceAll('\\', '/')}`;
      return Promise.resolve({kind: 'mapped', mapped: {distro, linuxPath}});
    },
    toWindows: () =>
      Promise.resolve({kind: 'notTranslatable', detail: 'unused'}),
  };
}

describe('the paths of a command in a WSL distro (card containers-203, #2156, F-0207 BR-15)', () => {
  it('F-0207 BR-15, F-0411 AC-25: the settings route maps the Windows folder and file, and the label keeps the Windows folder', async () => {
    const asked: string[] = [];
    const choice: DistroChoice = {
      kind: 'distro',
      distro: 'Ubuntu',
      folder: 'C:\\work\\proj',
      chosenBy: 'settings',
    };
    deepStrictEqual(
      [
        await distroPathsOf(
          folderOf('C:\\work\\proj', {
            scheme: 'file',
            path: '/c:/work/proj/.devcontainer/devcontainer.json',
            fsPath: 'C:\\work\\proj\\.devcontainer\\devcontainer.json',
          }),
          choice,
          UBUNTU,
          mapperOf(asked),
          NEVER,
        ),
        asked,
      ],
      [
        {
          workspaceFolder: '/mnt/c/work/proj',
          configFile: '/mnt/c/work/proj/.devcontainer/devcontainer.json',
          labelFolder: 'C:\\work\\proj',
        },
        ['C:\\work\\proj', 'C:\\work\\proj\\.devcontainer\\devcontainer.json'],
      ],
    );
  });

  it('F-0207 BR-15: the share route keeps the distro folder, maps the share file, and the label names the wsl.localhost form', async () => {
    const asked: string[] = [];
    const share = '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj';
    deepStrictEqual(
      [
        await distroPathsOf(
          folderOf(share, {
            scheme: 'file',
            path: '',
            fsPath: `${share}\\.devcontainer\\devcontainer.json`,
          }),
          {
            kind: 'distro',
            distro: 'Ubuntu',
            folder: '/home/u/proj',
            chosenBy: 'share',
          },
          UBUNTU,
          mapperOf(asked),
          NEVER,
        ),
        asked,
      ],
      [
        {
          workspaceFolder: '/home/u/proj',
          configFile: '/home/u/proj/.devcontainer/devcontainer.json',
          labelFolder: share,
        },
        [`${share}\\.devcontainer\\devcontainer.json`],
      ],
    );
  });

  it('F-0207 BR-15: a wsl window’s configuration file is its URI’s path, with nothing asked of the mapper', async () => {
    const asked: string[] = [];
    deepStrictEqual(
      [
        await distroPathsOf(
          folderOf('/home/u/proj', {
            scheme: 'vscode-remote',
            path: '/home/u/proj/.devcontainer/devcontainer.json',
          }),
          {
            kind: 'distro',
            distro: 'Ubuntu',
            folder: '/home/u/proj',
            chosenBy: 'window',
          },
          UBUNTU,
          mapperOf(asked),
          NEVER,
        ),
        asked,
      ],
      [
        {
          workspaceFolder: '/home/u/proj',
          configFile: '/home/u/proj/.devcontainer/devcontainer.json',
          labelFolder: '\\\\wsl.localhost\\Ubuntu\\home\\u\\proj',
        },
        [],
      ],
    );
  });

  it('F-0207 BR-15: a folder or a file the mapper can’t give, or whose wslpath fails to run, has the reason', async () => {
    const choice: DistroChoice = {
      kind: 'distro',
      distro: 'Ubuntu',
      folder: 'C:\\work\\proj',
      chosenBy: 'settings',
    };
    const folder = folderOf('C:\\work\\proj', {
      scheme: 'file',
      path: '',
      fsPath: 'D:\\elsewhere\\devcontainer.json',
    });
    const untranslatable: PathMapper = {
      ...mapperOf([]),
      toDistro: () =>
        Promise.resolve({kind: 'notTranslatable', detail: 'no drive'}),
    };
    const failing: PathMapper = {
      ...mapperOf([]),
      toDistro: windowsPath =>
        windowsPath.startsWith('D:')
          ? Promise.resolve({
              kind: 'failed' as const,
              failure: {kind: 'startFailed' as const, detail: 'stopped'},
            })
          : mapperOf([]).toDistro(windowsPath, 'Ubuntu', NEVER),
    };
    deepStrictEqual(
      [
        await distroPathsOf(folder, choice, UBUNTU, untranslatable, NEVER),
        await distroPathsOf(folder, choice, UBUNTU, failing, NEVER),
      ],
      [
        {detail: 'C:\\work\\proj: no drive'},
        {detail: 'D:\\elsewhere\\devcontainer.json: startFailed: stopped'},
      ],
    );
  });

  it('F-0411 AC-25, F-0207 BR-15: a Windows path is mapped in its long form, since a drive’s mount holds no 8.3 short names; one whose long form can’t be read is mapped as given, and the way back is the mapper’s own', async () => {
    const asked: string[] = [];
    const mapper = withLongPaths(mapperOf(asked), windowsPath =>
      windowsPath.includes('RUNNER~1')
        ? Promise.resolve(windowsPath.replace('RUNNER~1', 'runneradmin'))
        : Promise.reject(new Error('ENOENT')),
    );
    await mapper.toDistro('C:\\Users\\RUNNER~1\\proj', 'Ubuntu', NEVER);
    await mapper.toDistro('C:\\gone', 'Ubuntu', NEVER);
    deepStrictEqual(
      [
        asked,
        await mapper.toWindows('Ubuntu', '/home/u', 'wsl.localhost', NEVER),
      ],
      [
        ['C:\\Users\\runneradmin\\proj', 'C:\\gone'],
        {kind: 'notTranslatable', detail: 'unused'},
      ],
    );
  });
});
