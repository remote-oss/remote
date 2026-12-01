import {deepStrictEqual} from 'node:assert';
import {
  backLabel,
  caseSensitive,
  bareContainerLabel,
  containerLabel,
  cloneInVolumeNotice,
  coreButtons,
  engineMountSourceOf,
  engineSettingsOf,
  engineSuffix,
  ioPerformanceRows,
  reuseMilliseconds,
  userIdSyncs,
  configFileUriOf,
  folderUriOf,
  posixPath,
  shownLabel,
} from '../tests/acceptance/windows/platform-forms.ts';

describe('the forms of a value on the platform of the run (card #2828)', () => {
  it('#3414: a file system is case-sensitive when the upper-case name of a file just made is not there, and the probe file is removed either way', () => {
    function probing(foldsCase: boolean): [boolean, string[]] {
      const calls: string[] = [];
      const result = caseSensitive('/run', {
        make: file => calls.push(`make ${file}`),
        exists: file => {
          calls.push(`exists ${file}`);
          return foldsCase;
        },
        remove: file => calls.push(`remove ${file}`),
      });
      return [result, calls];
    }
    deepStrictEqual(
      [probing(false), probing(true)],
      [
        [
          true,
          [
            'make /run/probe-case-a',
            'exists /run/PROBE-CASE-A',
            'remove /run/probe-case-a',
          ],
        ],
        [
          false,
          [
            'make /run/probe-case-a',
            'exists /run/PROBE-CASE-A',
            'remove /run/probe-case-a',
          ],
        ],
      ],
    );
  });

  it("#3423: the configuration file of a folder stands in its URI as the platform writes it, the harness path on Linux and macOS and the editor's lower-case drive form on Windows", () => {
    const configuration =
      'C:\\Users\\selene\\run\\c54-identity\\.devcontainer\\devcontainer.json';
    const asWritten = {
      $mid: 1,
      fsPath: configuration,
      external: `file://${configuration}`,
      path: configuration,
      scheme: 'file',
    };
    deepStrictEqual(
      [
        configFileUriOf(configuration, 'linux'),
        configFileUriOf(
          '/home/selene/run/c54-identity/.devcontainer/devcontainer.json',
          'darwin',
        ),
        configFileUriOf(configuration, 'win32'),
      ],
      [
        asWritten,
        {
          $mid: 1,
          fsPath:
            '/home/selene/run/c54-identity/.devcontainer/devcontainer.json',
          external:
            'file:///home/selene/run/c54-identity/.devcontainer/devcontainer.json',
          path: '/home/selene/run/c54-identity/.devcontainer/devcontainer.json',
          scheme: 'file',
        },
        {
          $mid: 1,
          fsPath:
            'c:\\Users\\selene\\run\\c54-identity\\.devcontainer\\devcontainer.json',
          external:
            'file:///c%3A/Users/selene/run/c54-identity/.devcontainer/devcontainer.json',
          path: '/c:/Users/selene/run/c54-identity/.devcontainer/devcontainer.json',
          scheme: 'file',
        },
      ],
    );
  });

  it('#3414: a path under a folder is written with / between its segments whatever the separator, and a path with none is unchanged', () => {
    deepStrictEqual(
      [
        posixPath('.devcontainer\\devcontainer.json', '\\'),
        posixPath('docs\\sub\\b.md', '\\'),
        posixPath('docs/sub/b.md', '/'),
        posixPath('zeta.txt', '\\'),
      ],
      [
        '.devcontainer/devcontainer.json',
        'docs/sub/b.md',
        'docs/sub/b.md',
        'zeta.txt',
      ],
    );
  });

  it('#3414: the Back button of a quick input carries the platform’s keybinding: Alt+LeftArrow on Windows, Ctrl+Alt+- elsewhere', () => {
    deepStrictEqual(
      [backLabel('win32'), backLabel('linux'), backLabel('darwin')],
      ['Back (Alt+LeftArrow)', 'Back (Ctrl+Alt+-)', 'Back (Ctrl+Alt+-)'],
    );
  });

  it('#2828: core puts the primary button last on Linux and first on Windows, the others in their order', () => {
    deepStrictEqual(
      [
        coreButtons(['Cancel', 'Reload Window'], 'linux'),
        coreButtons(['Cancel', 'Reload Window'], 'win32'),
        coreButtons(
          ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
          'win32',
        ),
        coreButtons([], 'win32'),
      ],
      [
        ['Cancel', 'Reload Window'],
        ['Reload Window', 'Cancel'],
        ['Retry', 'Edit devcontainer.json Locally', 'More Actions...'],
        [],
      ],
    );
  });

  it('#2828: a folder URI has a lower-case drive letter and forward slashes on Windows, and the path as it is elsewhere', () => {
    deepStrictEqual(
      [
        folderUriOf(
          'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\run\\proj',
          'win32',
        ),
        folderUriOf('/tmp/run/proj', 'linux'),
        folderUriOf('/tmp/run/proj', 'darwin'),
      ],
      [
        'file:///c:/Users/RUNNER~1/AppData/Local/Temp/run/proj',
        'file:///tmp/run/proj',
        'file:///tmp/run/proj',
      ],
    );
  });

  it('#2828: the engine is named after the window on Windows with a TCP engine, and not on Linux or with another engine', () => {
    deepStrictEqual(
      [
        engineSuffix('tcp://127.0.0.1:61168', 'win32'),
        engineSuffix('tcp://127.0.0.1:61168', 'linux'),
        engineSuffix('npipe:////./pipe/docker_engine', 'win32'),
        engineSuffix(undefined, 'win32'),
      ],
      [' @ tcp://127.0.0.1:61168', '', '', ''],
    );
  });

  it('#2828: the status bar cuts a label of more than 40 characters, and the label of a dev container carries the suffix first', () => {
    deepStrictEqual(
      [
        shownLabel('Dev Container: short'),
        containerLabel('c43-stop', 'tcp://127.0.0.1:61168', 'win32'),
        containerLabel('c43-restart', 'tcp://127.0.0.1:61168', 'win32'),
        containerLabel('c43-stop', 'tcp://127.0.0.1:61168', 'linux'),
      ],
      [
        'Dev Container: short',
        'Dev Container: c43-stop @ tcp://127.0.0.…',
        'Dev Container: c43-restart @ tcp://127.0…',
        'Dev Container: c43-stop',
      ],
    );
  });
  it('#3424: the mount source of a folder on a drive is the distro path of its long form on Windows, read through the given long-path function', () => {
    deepStrictEqual(
      engineMountSourceOf(
        'C:\\Users\\RUNNER~1\\work',
        'win32',
        () => 'C:\\Users\\runneradmin\\work',
      ),
      '/mnt/c/Users/runneradmin/work',
    );
  });

  it('#3424: a folder that is not on a drive stands as written as its mount source on Windows', () => {
    deepStrictEqual(
      engineMountSourceOf('/mnt/c/Users/runneradmin/work', 'win32'),
      '/mnt/c/Users/runneradmin/work',
    );
  });

  it('#3424: a folder stands as written as its mount source on Linux and macOS', () => {
    deepStrictEqual(
      [
        engineMountSourceOf('/run/c122/work', 'linux'),
        engineMountSourceOf('/Users/selene/work', 'darwin'),
      ],
      ['/run/c122/work', '/Users/selene/work'],
    );
  });
  it('#3425: the payload settings of a container window name the run TCP engine on Windows, and stand empty otherwise', () => {
    deepStrictEqual(
      [
        engineSettingsOf('win32', 'tcp://127.0.0.1:59801'),
        engineSettingsOf('win32', 'npipe:////./pipe/docker_engine'),
        engineSettingsOf('win32', ''),
        engineSettingsOf('linux', 'tcp://127.0.0.1:59801'),
        engineSettingsOf('darwin', 'tcp://127.0.0.1:59801'),
      ],
      [{settings: {host: 'tcp://127.0.0.1:59801'}}, {}, {}, {}, {}],
    );
  });
});

describe('cloneInVolumeNotice (F-0708 AC-19)', () => {
  it('#2828: a Windows or macOS host ends the notification with the volume sentence and links its last words', () => {
    deepStrictEqual(
      ['win32', 'darwin'].map(platform => cloneInVolumeNotice(platform)),
      [
        {
          sentence:
            ' Or: Clone repository in Docker volume for better I/O performance.',
          links: [
            {
              text: 'better I/O performance',
              href: 'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md#mount-performance-and-container-volumes',
            },
          ],
        },
        {
          sentence:
            ' Or: Clone repository in Docker volume for better I/O performance.',
          links: [
            {
              text: 'better I/O performance',
              href: 'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md#mount-performance-and-container-volumes',
            },
          ],
        },
      ],
    );
  });

  it('#2828: a Linux host adds nothing', () => {
    deepStrictEqual(cloneInVolumeNotice('linux'), {sentence: '', links: []});
  });
});

describe('reuseMilliseconds (#2828)', () => {
  it('#2828: a reload that reuses the server gets two seconds on Linux and macOS and eight on Windows', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => reuseMilliseconds(platform)),
      [2000, 2000, 8000],
    );
  });
});

describe('userIdSyncs (#2828)', () => {
  it('#2828: the CLI syncs the account to the host ids on Linux only', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => userIdSyncs(platform)),
      [true, false, false],
    );
  });
});

describe('ioPerformanceRows (#2828)', () => {
  it('#2828: the Details view adds the I/O performance hint under a bind mount on Windows only', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => ioPerformanceRows(platform)),
      [[], [], ['3 I/O performance: reduced by bridging OSes']],
    );
  });
});

describe('bareContainerLabel (#2828)', () => {
  it('#2828: a window with no name shows the engine suffix on Windows only', () => {
    deepStrictEqual(
      [
        bareContainerLabel('tcp://127.0.0.1:61168', 'win32'),
        bareContainerLabel('tcp://127.0.0.1:61168', 'linux'),
      ],
      ['Dev Container @ tcp://127.0.0.1:61168', 'Dev Container'],
    );
  });
});
