import {deepStrictEqual} from 'node:assert';
import {
  backKeybinding,
  cliReadsImageWithoutPull,
  closeWindowStroke,
  containerLabel,
  coreButtons,
  engineMountSourceOf,
  sharedBindOf,
  engineSuffix,
  editorUriOf,
  folderUriOf,
  ioPerformanceRows,
  isPreReloadNotice,
  posixPath,
  preReloadNoticeFor,
  largestGapOf,
  preReloadNoticeSampled,
  checksMillisecondsOf,
  recentPlaceholder,
  shownLabel,
  engineFakesSkipped,
  extensionlessScriptSpawns,
  skipOffWindowsClient,
  skipUntilEngineFakes,
  userIdSyncs,
  isUriAddress,
  connectTerminals,
  markersCommand,
  aliasLineCommand,
  proxyCommandOf,
  clientHasNc,
  PROXY_RELAY_SOURCE,
} from '../tests/acceptance/windows/platform-forms.ts';
import {editorFolderOf} from '../tests/acceptance/windows/editor-folder.ts';

describe('the forms of a value on the platform of the run (card #2828)', () => {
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

  it('#4945, #5197: a local path’s URI as the editor writes it, for a configuration file’s label and a window’s folder, has a lower-case drive letter with its colon written %3A and forward slashes on Windows, and the path as it is elsewhere', () => {
    deepStrictEqual(
      [
        editorUriOf(
          'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\run\\.devcontainer\\devcontainer.json',
          'win32',
        ),
        editorUriOf('/tmp/run/.devcontainer/devcontainer.json', 'linux'),
        editorUriOf('/tmp/run/.devcontainer/devcontainer.json', 'darwin'),
      ],
      [
        'file:///c%3A/Users/RUNNER~1/AppData/Local/Temp/run/.devcontainer/devcontainer.json',
        'file:///tmp/run/.devcontainer/devcontainer.json',
        'file:///tmp/run/.devcontainer/devcontainer.json',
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

  it('#2828: a container’s local-folder label has a drive path’s letter in lower case, with either slash, and any other path is unchanged', () => {
    deepStrictEqual(
      [
        editorFolderOf('C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\run\\proj'),
        editorFolderOf('c:\\run\\proj'),
        editorFolderOf('\\\\server\\share\\proj'),
        editorFolderOf('/tmp/run/proj'),
        editorFolderOf('D:\\run\\proj'),
        editorFolderOf('D:\\run\\a:b'),
        editorFolderOf('\\\\server\\C:\\share'),
        editorFolderOf('D:/work/run'),
      ],
      [
        'c:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\run\\proj',
        'c:\\run\\proj',
        '\\\\server\\share\\proj',
        '/tmp/run/proj',
        'd:\\run\\proj',
        'd:\\run\\a:b',
        '\\\\server\\C:\\share',
        'd:/work/run',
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
  it('#3535: checks under 400 ms forbid the pre-reload notice, from 400 to 499 ms either is fine, and from 500 ms on it is expected', () => {
    deepStrictEqual(
      [0, 399, 400, 499, 500, 501, 1500, 40_943].map(milliseconds =>
        preReloadNoticeFor(milliseconds),
      ),
      [
        'forbidden',
        'forbidden',
        'allowed',
        'allowed',
        'expected',
        'expected',
        'expected',
        'expected',
      ],
    );
  });

  it('#3535: a row that samples must have seen the notice only when it was expected and has been up for a second', () => {
    deepStrictEqual(
      [0, 400, 499, 500, 1499, 1500, 40_943].map(milliseconds =>
        preReloadNoticeSampled(milliseconds),
      ),
      [false, false, false, false, false, true, true],
    );
  });

  it('#3520: a row that samples must have seen the notice only when it was up for longer than the largest gap between its readings, a second at least', () => {
    deepStrictEqual(
      [
        preReloadNoticeSampled(1500, 0),
        preReloadNoticeSampled(1500, 1000),
        preReloadNoticeSampled(1500, 1001),
        preReloadNoticeSampled(1700, 1200),
        preReloadNoticeSampled(1699, 1200),
        preReloadNoticeSampled(1499, 300),
        preReloadNoticeSampled(1500, 300),
      ],
      [true, true, false, true, false, false, true],
    );
  });

  it('#3520: the largest gap between readings is the largest difference of two consecutive times, and none for fewer than two', () => {
    deepStrictEqual(
      [
        largestGapOf([]),
        largestGapOf([5]),
        largestGapOf([0, 100, 1300, 1400]),
        largestGapOf([0, 1200, 1300, 1400]),
        largestGapOf([10, 10]),
      ],
      [0, 0, 1200, 1200, 0],
    );
  });

  it('#3748: the length of the checks is the last the-checks-took line of the log, and none when there is no such line', () => {
    deepStrictEqual(
      [
        checksMillisecondsOf([]),
        checksMillisecondsOf(['Reading configuration: 2977 ms']),
        checksMillisecondsOf([
          'Reading configuration: 2977 ms',
          'the checks before the reload took 3410 ms',
          'the engine check failed: x',
          'the checks before the reload took 607 ms',
        ]),
        checksMillisecondsOf(['the checks before the reload took 12 s']),
        checksMillisecondsOf(['x the checks before the reload took 12 ms']),
        checksMillisecondsOf(['the checks before the reload took 12 ms later']),
      ],
      [undefined, undefined, 607, undefined, undefined, undefined],
    );
  });

  it('#3464, #3535: the notice of the checks before a reload is a Cancel and an endless bar with the product’s title, and nothing else is', () => {
    const notice = {
      message: 'Reading Dev Container Configuration (show log)',
      buttons: ['Cancel'],
      progress: 'infinite',
    };
    deepStrictEqual(
      [
        isPreReloadNotice(notice),
        isPreReloadNotice({...notice, message: 'Connecting to Dev Container'}),
        isPreReloadNotice({...notice, buttons: []}),
        isPreReloadNotice({...notice, buttons: ['Cancel', 'Retry']}),
        isPreReloadNotice({...notice, buttons: ['Retry']}),
        isPreReloadNotice({message: notice.message, buttons: notice.buttons}),
      ],
      [true, false, false, false, false, false],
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

  it('#4509: the bind of a shared folder names its engine path on both sides on Windows, the long form of a short name spelled out, and no C:\\ form is left in it', () => {
    deepStrictEqual(
      [
        sharedBindOf(
          'C:\\Users\\RUNNER~1\\.cache\\c133env',
          'win32',
          () => 'C:\\Users\\runneradmin\\.cache\\c133env',
        ),
        sharedBindOf('/mnt/c/Users/runneradmin/.cache/c133env', 'win32'),
      ],
      [
        '/mnt/c/Users/runneradmin/.cache/c133env:/mnt/c/Users/runneradmin/.cache/c133env',
        '/mnt/c/Users/runneradmin/.cache/c133env:/mnt/c/Users/runneradmin/.cache/c133env',
      ],
    );
  });

  it('#4509: the bind of a shared folder names the folder as written on both sides on Linux and macOS', () => {
    deepStrictEqual(
      [
        sharedBindOf('/home/runner/.cache/c133env', 'linux'),
        sharedBindOf('/Users/selene/.cache/c133env', 'darwin'),
      ],
      [
        '/home/runner/.cache/c133env:/home/runner/.cache/c133env',
        '/Users/selene/.cache/c133env:/Users/selene/.cache/c133env',
      ],
    );
  });

  it('#3487: the Open Recent picker names the platform’s keys: Cmd-key and Option-key on macOS, Ctrl-key and Alt-key on the others [oss]', () => {
    deepStrictEqual(
      [
        recentPlaceholder('darwin'),
        recentPlaceholder('win32'),
        recentPlaceholder('linux'),
      ],
      [
        'Select to open (hold Cmd-key to force new window or Option-key for same window)',
        'Select to open (hold Ctrl-key to force new window or Alt-key for same window)',
        'Select to open (hold Ctrl-key to force new window or Alt-key for same window)',
      ],
    );
  });
});

describe('backKeybinding (#3484)', () => {
  it('#3484: the Back keybinding per platform pins the label and the chord the pinned bundle registers', () => {
    deepStrictEqual(
      ['win32', 'darwin', 'linux'].map(platform => backKeybinding(platform)),
      [
        {
          label: 'Back (Alt+LeftArrow)',
          key: 'ArrowLeft',
          code: 'ArrowLeft',
          windowsVirtualKeyCode: 37,
          modifiers: 'ALT',
        },
        {
          label: 'Back (⌃-)',
          key: '-',
          code: 'Minus',
          windowsVirtualKeyCode: 189,
          modifiers: 'CONTROL',
        },
        {
          label: 'Back (Ctrl+Alt+-)',
          key: '-',
          code: 'Minus',
          windowsVirtualKeyCode: 189,
          modifiers: 'ALT_AND_CONTROL',
        },
      ],
    );
  });
});

describe('closeWindowStroke (#4442)', () => {
  it('#4442: the Close Window stroke per platform pins the chord the pinned bundle registers', () => {
    deepStrictEqual(
      ['win32', 'darwin', 'linux'].map(platform => closeWindowStroke(platform)),
      [
        {
          key: 'W',
          code: 'KeyW',
          windowsVirtualKeyCode: 87,
          nativeVirtualKeyCode: 87,
          modifiers: 10,
        },
        {
          key: 'W',
          code: 'KeyW',
          windowsVirtualKeyCode: 87,
          nativeVirtualKeyCode: 87,
          modifiers: 12,
        },
        {
          key: 'W',
          code: 'KeyW',
          windowsVirtualKeyCode: 87,
          nativeVirtualKeyCode: 87,
          modifiers: 10,
        },
      ],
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

describe('userIdSyncs (#2828)', () => {
  it('#2828: the CLI syncs the account to the host ids on Linux only', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => userIdSyncs(platform)),
      [true, false, false],
    );
  });

  it('#4090: node spawns an extensionless shell script on Linux and macOS and not on Windows', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        extensionlessScriptSpawns(platform),
      ),
      [true, true, false],
    );
  });

  it('#5726: a ProxyCommand that joins stdin and stdout to the target is nc on Linux and macOS and the run’s own node with a relay script on Windows, whose script reads the host and the port it is given', () => {
    deepStrictEqual(
      [
        proxyCommandOf('/run/relay.cjs', 'linux'),
        proxyCommandOf('/run/relay.cjs', 'darwin'),
        proxyCommandOf('C:\\run\\relay.cjs', 'win32', 'C:\\node\\node.exe'),
        PROXY_RELAY_SOURCE.includes(
          'net.connect(Number(process.argv[3]), process.argv[2])',
        ),
      ],
      [
        'ProxyCommand nc %h %p',
        'ProxyCommand nc %h %p',
        'ProxyCommand "C:/node/node.exe" "C:/run/relay.cjs" %h %p',
        true,
      ],
    );
  });

  it('#5726: a Linux and a macOS client have nc and a Windows client has none', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => clientHasNc(platform)),
      [true, true, false],
    );
  });

  it("#3532: the CLI reads an image's details without a pull on Linux only", () => {
    deepStrictEqual(
      [
        cliReadsImageWithoutPull('linux'),
        cliReadsImageWithoutPull('darwin'),
        cliReadsImageWithoutPull('win32'),
      ],
      [true, false, false],
    );
  });

  it('#4507: a row that fakes how the engine answers with a program at dockerPath skips on Windows alone, until card #3421', () => {
    const skipped: string[] = [];
    const context = {
      skip: (): never => {
        skipped.push('skipped');
        throw new Error('skip');
      },
    };
    const outcomes = ['linux', 'darwin', 'win32'].map(platform => {
      try {
        skipUntilEngineFakes(context, platform);
        return 'ran';
      } catch {
        return 'skipped';
      }
    });
    deepStrictEqual(
      {
        outcomes,
        calls: skipped,
        predicate: ['linux', 'darwin', 'win32'].map(platform =>
          engineFakesSkipped(platform),
        ),
      },
      {
        outcomes: ['ran', 'ran', 'skipped'],
        calls: ['skipped'],
        predicate: [false, false, true],
      },
    );
  });

  it('card #6043: a row whose criterion is given a Windows local folder window skips on every other client', () => {
    const outcomes = ['linux', 'darwin', 'win32'].map(platform => {
      try {
        skipOffWindowsClient(
          {
            skip: (): never => {
              throw new Error('skip');
            },
          },
          platform,
        );
        return 'ran';
      } catch {
        return 'skipped';
      }
    });
    deepStrictEqual(outcomes, ['skipped', 'skipped', 'ran']);
  });

  it('card #5332: an address with a scheme of two characters or more is a URI, and a drive path or a plain path is not', () => {
    deepStrictEqual(
      [
        'memfs:/second',
        'vscode-remote://ssh-remote+host/folder',
        'C:\\Users\\runner\\second',
        'c:/Users/runner/second',
        '/home/runner/second',
        'second',
      ].map(address => isUriAddress(address)),
      [true, true, false, false, false, false],
    );
  });

  it('#5197: a LocalCommand is written for cmd on Windows, each echo in parentheses, and for sh elsewhere', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => [
        markersCommand('out-x', 'err-x', platform),
        aliasLineCommand('the.out', platform),
      ]),
      [
        ['echo out-x; echo err-x >&2; exit 3', 'echo "%n" >> the.out; exit 3'],
        ['echo out-x; echo err-x >&2; exit 3', 'echo "%n" >> the.out; exit 3'],
        [
          '(echo out-x) & (echo err-x) 1>&2 & exit /b 3',
          '(echo %n)>> "the.out" & exit /b 3',
        ],
      ],
    );
  });

  it('#3943: a connected window lists the login terminal of the terminal mode on a Windows client alone', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => connectTerminals(platform)),
      [[], [], ['install']],
    );
  });
});
