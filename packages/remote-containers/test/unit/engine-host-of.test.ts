import {deepStrictEqual} from 'node:assert';
import {
  type EngineWindow,
  type EngineWslSettings,
  engineHostOf,
  originWindowOf,
  labelFolderOf,
  pinnedInWindowDistro,
} from '../../src/engine/engine-host-of.ts';

const LOCAL: EngineWindow = {remoteName: undefined, distro: undefined};
const WSL_WINDOW: EngineWindow = {remoteName: 'wsl', distro: 'Ubuntu'};
const SETTINGS_OFF: EngineWslSettings = {
  executeInWSL: false,
  executeInWSLDistro: '',
};
const SETTINGS_ON: EngineWslSettings = {
  executeInWSL: true,
  executeInWSLDistro: '',
};
const SETTINGS_NAMED: EngineWslSettings = {
  executeInWSL: true,
  executeInWSLDistro: 'Debian',
};

describe('the engine host of a command (card containers-203, F-0207 BR-18)', () => {
  it('F-0207 BR-19: a folder on a WSL share uses that distro whatever the settings say, even a distro the settings do not name', () => {
    const share = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app';
    const expected = {
      kind: 'distro',
      distro: 'Ubuntu',
      folder: '/home/me/app',
      chosenBy: 'share',
    };
    deepStrictEqual(
      [
        engineHostOf(LOCAL, share, SETTINGS_OFF, 'win32'),
        engineHostOf(LOCAL, share, SETTINGS_NAMED, 'win32'),
        engineHostOf(
          LOCAL,
          '\\\\wsl$\\Ubuntu\\home\\me\\app',
          SETTINGS_ON,
          'win32',
        ),
      ],
      [expected, expected, expected],
    );
  });

  it('F-1301 BR-9: a wsl window’s distro-native folder uses its distro, and its /mnt/<drive>/ folder is handed off to the local host as the Windows folder', () => {
    deepStrictEqual(
      [
        engineHostOf(WSL_WINDOW, '/home/me/app', SETTINGS_NAMED, 'win32'),
        engineHostOf(
          WSL_WINDOW,
          '/mnt/c/Users/me/app',
          SETTINGS_NAMED,
          'win32',
        ),
      ],
      [
        {
          kind: 'distro',
          distro: 'Ubuntu',
          folder: '/home/me/app',
          chosenBy: 'window',
        },
        {kind: 'local', folder: 'c:\\Users\\me\\app'},
      ],
    );
  });

  it('F-0207 BR-3, BR-16: a local Windows window with executeInWSL on uses the configured distro, and an empty one asks for the default with no name', () => {
    deepStrictEqual(
      [
        engineHostOf(LOCAL, 'c:\\work\\app', SETTINGS_NAMED, 'win32'),
        engineHostOf(LOCAL, 'c:\\work\\app', SETTINGS_ON, 'win32'),
      ],
      [
        {
          kind: 'distro',
          distro: 'Debian',
          folder: 'c:\\work\\app',
          chosenBy: 'settings',
        },
        {
          kind: 'distro',
          distro: undefined,
          folder: 'c:\\work\\app',
          chosenBy: 'settings',
        },
      ],
    );
  });

  it('F-0207 BR-4, BR-18: with executeInWSL off, in another remote, and on Linux or macOS whatever the settings say, the host is the local one', () => {
    deepStrictEqual(
      [
        engineHostOf(LOCAL, 'c:\\work\\app', SETTINGS_OFF, 'win32'),
        engineHostOf(
          {remoteName: 'ssh-remote', distro: undefined},
          '/home/me/app',
          SETTINGS_NAMED,
          'win32',
        ),
        engineHostOf(WSL_WINDOW, '/home/me/app', SETTINGS_NAMED, 'linux'),
        engineHostOf(LOCAL, '/home/me/app', SETTINGS_NAMED, 'darwin'),
        engineHostOf(
          LOCAL,
          '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
          SETTINGS_NAMED,
          'linux',
        ),
        engineHostOf(
          {remoteName: 'wsl', distro: undefined},
          '/home/me/app',
          SETTINGS_NAMED,
          'win32',
        ),
      ],
      [
        {kind: 'local', folder: 'c:\\work\\app'},
        {kind: 'local', folder: '/home/me/app'},
        {kind: 'local', folder: '/home/me/app'},
        {kind: 'local', folder: '/home/me/app'},
        {kind: 'local', folder: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'},
        {kind: 'local', folder: '/home/me/app'},
      ],
    );
  });
});

describe('the engine host of a Remote-SSH window (card #3080, F-0207 AC-28)', () => {
  it('F-0207 AC-28 (c3080-engine-host-part): a Remote-SSH window on a Linux host with executeInWSL on and a distro that does not exist gets the local engine host, as with the defaults', () => {
    const settings = {executeInWSL: true, executeInWSLDistro: 'no-such-distro'};
    const window = {remoteName: 'ssh-remote', distro: undefined};
    deepStrictEqual(
      [
        engineHostOf(window, '/home/me/app', settings, 'linux'),
        engineHostOf(window, '/home/me/app', settings, 'win32'),
        engineHostOf(window, '/home/me/app', SETTINGS_OFF, 'linux'),
      ],
      [
        {kind: 'local', folder: '/home/me/app'},
        {kind: 'local', folder: '/home/me/app'},
        {kind: 'local', folder: '/home/me/app'},
      ],
    );
  });
});

describe('the folder label of a container in a distro (card containers-203, F-0207 BR-19)', () => {
  it('F-0207 BR-19: executeInWSL keeps the Windows folder, and a folder of the distro, by a share or a wsl window, is the wsl.localhost form', () => {
    const choices = [
      engineHostOf(LOCAL, 'c:\\work\\app', SETTINGS_ON, 'win32'),
      engineHostOf(
        LOCAL,
        '\\\\wsl$\\Ubuntu\\home\\me\\app',
        SETTINGS_OFF,
        'win32',
      ),
      engineHostOf(WSL_WINDOW, '/home/me/app', SETTINGS_OFF, 'win32'),
    ].flatMap(choice => (choice.kind === 'distro' ? [choice] : []));
    deepStrictEqual(
      choices.map(choice => labelFolderOf(choice, 'Ubuntu')),
      [
        'c:\\work\\app',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
      ],
    );
  });

  it('F-0207 BR-15: a connect’s origin is the window its configuration file’s URI names: a wsl window for a wsl+ URI, else none, whatever window is being resolved', () => {
    /** A configuration file a remote window's URI names, by its external form. */
    function remote(external: string): {scheme: string; external: string} {
      return {scheme: 'vscode-remote', external};
    }
    deepStrictEqual(
      [
        originWindowOf(
          remote(
            'vscode-remote://wsl%2BDebian/home/u/p/.devcontainer/devcontainer.json',
          ),
        ),
        originWindowOf({
          scheme: 'file',
          external: 'file:///c%3A/work/p/.devcontainer/devcontainer.json',
        }),
        originWindowOf(
          remote(
            'vscode-remote://ssh-remote%2Bhost/home/u/p/devcontainer.json',
          ),
        ),
        originWindowOf({scheme: 'vscode-remote'}),
        originWindowOf(remote('not a uri')),
      ],
      [
        {remoteName: 'wsl', distro: 'Debian'},
        {remoteName: undefined, distro: undefined},
        {remoteName: undefined, distro: undefined},
        {remoteName: undefined, distro: undefined},
        {remoteName: undefined, distro: undefined},
      ],
    );
  });
});

describe('the engine a clone pins in a Remote - WSL window (card #6025, F-0410 AC-26)', () => {
  it('F-0410 AC-26 (c6025-pin-distro): a clone started in a wsl+ window names the distro beside the engine it has, and one started in any other window pins the engine as it is', () => {
    const engine = {context: 'desktop'};
    deepStrictEqual(
      [
        pinnedInWindowDistro(engine, 'wsl+Ubuntu'),
        pinnedInWindowDistro(engine, 'ssh-remote+box'),
        pinnedInWindowDistro(engine, undefined),
      ],
      [{context: 'desktop', wslDistro: 'Ubuntu'}, engine, engine],
    );
  });
});
