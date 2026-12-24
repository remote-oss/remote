import {deepStrictEqual} from 'node:assert';
import {encodeAuthority} from 'lib-authority';
import {
  devContainerPayloadOf,
  type DevContainerFolder,
} from '../../src/authority/payload.ts';
import {
  canReopenInWSLOf,
  volumeOnWSLOf,
  wslOuterOfFolder,
} from '../../src/authority/reopen-in-wsl.ts';
import {volumePayloadOf} from '../../src/volumes/volume-payload.ts';

const CONFIG = {
  $mid: 1 as const,
  fsPath: 'c:\\work\\app\\.devcontainer\\devcontainer.json',
  external: 'file:///c%3A/work/app/.devcontainer/devcontainer.json',
  path: '/c:/work/app/.devcontainer/devcontainer.json',
  scheme: 'file',
};
const FOLDER: DevContainerFolder = {
  kind: 'folder',
  hostPath: 'c:\\work\\app',
  localDocker: false,
  configFile: CONFIG,
};

/** The authority of a dev container window with `target`. */
function authorityOf(target: DevContainerFolder): string {
  return encodeAuthority({
    family: 'dev-container',
    target: {payload: devContainerPayloadOf(target)},
    rawHostString: 'x',
  });
}

describe('Reopen Folder in WSL is offered (card containers-203, F-0207 AC-53, F-1301 AC-3)', () => {
  it('F-0207 AC-53: a window whose payload names a distro, or whose folder is on a WSL share, can be reopened in WSL', () => {
    deepStrictEqual(
      [
        canReopenInWSLOf(authorityOf({...FOLDER, wslDistro: 'Ubuntu'})),
        canReopenInWSLOf(
          authorityOf({
            ...FOLDER,
            hostPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
          }),
        ),
      ],
      [true, true],
    );
  });

  it('F-0207 AC-53: a window with a Windows folder and no distro, a legacy payload, another family, a malformed authority and no authority are not', () => {
    deepStrictEqual(
      [
        canReopenInWSLOf(authorityOf(FOLDER)),
        canReopenInWSLOf(
          encodeAuthority({
            family: 'dev-container',
            target: {payload: Buffer.from('c:\\work', 'utf8').toString('hex')},
            rawHostString: 'x',
          }),
        ),
        canReopenInWSLOf(
          encodeAuthority({
            family: 'attached-container',
            target: {payload: '7b7d'},
            rawHostString: 'x',
          }),
        ),
        canReopenInWSLOf('not an authority'),
        canReopenInWSLOf(undefined),
      ],
      [false, false, false, false, false],
    );
  });
});

describe('Reopen Folder in WSL is offered in a volume window reached through WSL (card #6025, F-0410 AC-26)', () => {
  /** The payload of a clone, from a Remote - WSL window when it is given the distro `wslDistro`. */
  function volumeFrom(wslDistro?: string): string {
    return volumePayloadOf({
      kind: 'volume',
      repositoryPath: 'https://example.test/repo.git',
      volumeName: 'data',
      folder: 'repo',
      inspectVolume: false,
      ...(wslDistro === undefined ? {} : {wslDistro}),
    });
  }
  const FOLDER_PAYLOAD = devContainerPayloadOf(FOLDER);

  it('F-0410 AC-26 (c6025-key-wsl): a volume window whose payload names a distro offers it, and a volume window that names none, one reached through an SSH host, a folder window with a distro, and no authority do not', () => {
    deepStrictEqual(
      [
        volumeOnWSLOf(`dev-container+${volumeFrom('Ubuntu')}`),
        volumeOnWSLOf(`dev-container+${volumeFrom()}`),
        volumeOnWSLOf(`dev-container+${volumeFrom()}@ssh-remote+devbox`),
        volumeOnWSLOf(authorityOf({...FOLDER, wslDistro: 'Ubuntu'})),
        volumeOnWSLOf(`dev-container+${FOLDER_PAYLOAD}@wsl+Ubuntu`),
        volumeOnWSLOf(undefined),
      ],
      [true, false, false, false, false, false],
    );
  });
});

describe('the WSL window a folder was opened from (card #6024, F-0410 AC-23)', () => {
  /** The folder of a window whose configuration file has the address `external`. */
  function folderAt(scheme: string, external: string): DevContainerFolder {
    return {
      ...FOLDER,
      configFile: {...CONFIG, scheme, external},
    };
  }

  it('F-0410 AC-23 (c6024-wsl-folder-outer): a folder whose configuration is a wsl+ address gives the WSL outer of that distro, and one on this machine or on an SSH host gives none', () => {
    deepStrictEqual(
      [
        folderAt(
          'vscode-remote',
          'vscode-remote://wsl%2Bubuntu-24.04/w/.devcontainer/devcontainer.json',
        ),
        folderAt(
          'vscode-remote',
          'vscode-remote://ssh-remote%2Bbox/w/.devcontainer/devcontainer.json',
        ),
        FOLDER,
      ].map(wslOuterOfFolder),
      [
        {kind: 'wsl', authority: 'wsl+ubuntu-24.04', distro: 'ubuntu-24.04'},
        undefined,
        undefined,
      ],
    );
  });
});
