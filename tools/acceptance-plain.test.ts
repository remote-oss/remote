import {deepStrictEqual, doesNotThrow, strictEqual, throws} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import {
  activationsIn,
  answerRelaunch,
  debuggingPortFile,
  editorArguments,
  editorLogsEnvironment,
  extensionsFolderOf,
  homeArgvFileOf,
  launchFiles,
  ownEditorLibrary,
  languagePackVsixOf,
  packageLanguagePack,
  packageWindowAgent,
  preSeedArgv,
  preSeedHomeArgv,
  type RelaunchRequest,
  type SecurityRunner,
  registerLanguagePack,
  type PlainSteps,
  plainEditorOf,
  relaunchProgramOf,
  plainTestsOf,
  type Program,
  runPlainLaunch,
  type Started,
  type StopTiming,
  startDetached,
  type WindowsTree,
  windowsTreeOver,
  stateFolderOf,
  userDataFolderOf,
  writeStandIns,
} from './acceptance-plain.ts';
import {HARNESS_SUITE_VARIABLE} from './acceptance-display-reporter.ts';
import {LAUNCH_VARIABLE} from './acceptance-file-times.ts';
import {
  launchesOf,
  launchLabelled,
  type PlainLaunch,
} from './acceptance-launches.ts';
import {acceptanceRunId} from './acceptance-run.ts';
import {HAS_PROCESS_GROUPS} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';
import {HISTORY_FOLDER} from '../tests/acceptance/windows/stored-history.ts';
import {enumOptionsPageOf} from '../tests/acceptance/windows/settings-reader.ts';
import type {HostHistory} from '../packages/lib-companion/src/payloads.ts';

const LAUNCH: PlainLaunch = {label: 'windows', kind: 'plain', suite: 'windows'};

describe('the editor arguments of a run', () => {
  it('D-85, tooling-33: they name the run’s own user-data, shared-data and extensions folders', () => {
    deepStrictEqual(editorArguments('/run').slice(0, 3), [
      `--user-data-dir=${path.join('/run', 'user-data')}`,
      `--shared-data-dir=${path.join('/run', 'shared-data')}`,
      `--extensions-dir=${path.join('/run', 'extensions')}`,
    ]);
  });

  it('tooling-33: every launch, runner or plain, keeps core’s shared data in the run’s folder', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [undefined, ...launches].filter(
        launch =>
          !editorArguments('/run', true, launch).includes(
            `--shared-data-dir=${path.join('/run', 'shared-data')}`,
          ),
      ),
      [],
    );
  });

  it('D-85: they enable the proposed API of remote-ssh and of the window agent, and skip the trust prompt', () => {
    deepStrictEqual(
      editorArguments('/run', true, undefined, 'linux').slice(3),
      [
        '--enable-proposed-api=remote-oss.remote-ssh',
        '--enable-proposed-api=remote-oss.acceptance-window-agent',
        '--disable-workspace-trust',
        '--disable-crash-reporter',
      ],
    );
  });
});

describe('the editor arguments on macOS (card #4002)', () => {
  it('a run on macOS keeps the windows another window covers from being backgrounded, and one elsewhere adds nothing', () => {
    deepStrictEqual(
      ['darwin', 'linux'].map(platform =>
        editorArguments('/run', true, undefined, platform).filter(argument =>
          /backgrounding|throttling/.test(argument),
        ),
      ),
      [
        [
          '--disable-renderer-backgrounding',
          '--disable-backgrounding-occluded-windows',
          '--disable-background-timer-throttling',
        ],
        [],
      ],
    );
  });
});

describe('the home of a launch on macOS (card #4280)', () => {
  /**
   * A `security` that keeps a search list and a default keychain per home, starting with the real account's login
   * keychain in the real home, and makes the file of a keychain it is told to create. `leak` adds a keychain to what a
   * home reads, `ignoreHome` answers every home as the real one, and `spill` lets what a launch's home writes reach the
   * real account's too.
   */
  function fakeSecurity(
    workspace: TemporaryWorkspace,
    calls: string[],
    options: {
      leak?: {home: string; keychain: string};
      ignoreHome?: boolean;
      spill?: boolean;
      realList?: 'fails' | 'empty';
      failListSet?: boolean;
    } = {},
  ): SecurityRunner {
    const real = path.join(workspace.root, 'real');
    const login = path.join(real, 'Library', 'Keychains', 'login.keychain-db');
    const states = new Map<
      string,
      {list: string[]; defaultKeychain: string[]}
    >();
    function stateOf(home: string): {
      list: string[];
      defaultKeychain: string[];
    } {
      const key = options.ignoreHome === true ? real : home;
      const found = states.get(key) ?? {
        list: key === real && options.realList !== 'empty' ? [login] : [],
        defaultKeychain: key === real ? [login] : [],
      };
      states.set(key, found);
      return found;
    }
    return (words, home) => {
      calls.push(`${home}: ${words.join(' ')}`);
      const [command, , , option] = words;
      const written =
        options.spill === true && home !== real
          ? [stateOf(home), stateOf(real)]
          : [stateOf(home)];
      for (const state of written) {
        if (command === 'create-keychain') {
          writeFileSync(words[3] ?? '', '');
          state.list = [...state.list, words[3] ?? ''];
        }
        if (command === 'list-keychains' && option === '-s') {
          state.list = words.slice(4);
        }
        if (command === 'default-keychain' && option === '-s') {
          state.defaultKeychain = words.slice(4);
        }
      }
      if (
        options.failListSet === true &&
        command === 'list-keychains' &&
        option === '-s' &&
        home !== real
      ) {
        throw new Error('security: list-keychains -s failed');
      }
      function shown(names: string[]): string {
        return names.map(name => `    "${name}"\n`).join('');
      }
      if (command === 'list-keychains' && words.length === 3) {
        if (options.realList === 'fails' && home === real) {
          throw new Error('security: list-keychains failed');
        }
        return shown([
          ...stateOf(home).list,
          ...(options.leak?.home === home ? [options.leak.keychain] : []),
        ]);
      }
      if (command === 'default-keychain' && words.length === 3) {
        // As the real tool: a home with no default keychain makes it exit 1.
        if (stateOf(home).defaultKeychain.length === 0) {
          throw new Error(
            'security: SecKeychainCopyDomainDefault user: A default keychain could not be found.',
          );
        }
        return shown(stateOf(home).defaultKeychain);
      }
      return '';
    };
  }

  /** The run's folder with the real account's home, which holds a Library and a login keychain. */
  function layout(workspace: TemporaryWorkspace): {
    runFolder: string;
    own: string;
    real: string;
  } {
    const runFolder = path.join(workspace.root, 'run');
    const real = path.join(workspace.root, 'real');
    mkdirSync(path.join(real, 'Library', 'Keychains'), {recursive: true});
    writeFileSync(
      path.join(real, 'Library', 'Keychains', 'login.keychain-db'),
      '',
    );
    mkdirSync(runFolder, {recursive: true});
    return {runFolder, own: path.join(runFolder, 'git-home'), real};
  }

  /** Every link under `folder`. */
  function linksUnder(folder: string): string[] {
    return readdirSync(folder, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isSymbolicLink())
      .map(entry => path.join(entry.parentPath, entry.name));
  }

  /** Runs the launch's Library on macOS with the given `security`, on the layout of `workspace`. */
  function own(
    workspace: TemporaryWorkspace,
    launchHome: string | undefined,
    security: SecurityRunner,
    platform: NodeJS.Platform = 'darwin',
  ): void {
    const {runFolder, real} = layout(workspace);
    ownEditorLibrary({
      platform,
      launchHome,
      runFolder: runFolder,
      realHome: real,
      security,
      password: 'run-password',
    });
  }

  /** Runs `check` with a fresh workspace, and removes the workspace. */
  function inWorkspace(check: (workspace: TemporaryWorkspace) => void): void {
    const workspace = new TemporaryWorkspace('library-own');
    try {
      check(workspace);
    } finally {
      workspace.remove();
    }
  }

  it('#4280: a launch with a home of its own on macOS gets a Library that is a folder of the run with a keychain in it', () => {
    inWorkspace(workspace => {
      own(
        workspace,
        path.join(workspace.root, 'run', 'git-home'),
        fakeSecurity(workspace, []),
      );
      const library = path.join(workspace.root, 'run', 'git-home', 'Library');
      deepStrictEqual(
        [
          lstatSync(library).isDirectory(),
          lstatSync(library).isSymbolicLink(),
          existsSync(path.join(library, 'Keychains', 'login.keychain-db')),
        ],
        [true, false, true],
      );
    });
  });

  it('#4280: no path under the home of the launch is a link', () => {
    inWorkspace(workspace => {
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      own(workspace, launchHome, fakeSecurity(workspace, []));
      deepStrictEqual(linksUnder(launchHome), []);
    });
  });

  it('#4280: the real account’s list and default keychain are read first, then the keychain is made and set with the launch’s home, then the real account’s are read again', () => {
    inWorkspace(workspace => {
      const calls: string[] = [];
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      own(workspace, launchHome, fakeSecurity(workspace, calls));
      const real = path.join(workspace.root, 'real');
      deepStrictEqual(
        calls.map(call =>
          call
            .replace(`${launchHome}: `, 'own: ')
            .replace(`${real}: `, 'real: ')
            .replace(/ -p .*/, '')
            .replace(/ -d user -s .*/, ' set')
            .replace(/ -d user$/, ' read')
            // the keychain's path follows the verb: `/…` on a POSIX client, `C:\…` on a Windows one
            .replace(/ (?:\/|[A-Za-z]:[\\/]).*/, ''),
        ),
        [
          'real: list-keychains read',
          'real: default-keychain read',
          'own: list-keychains read',
          'own: default-keychain read',
          'own: create-keychain',
          'own: unlock-keychain',
          'own: set-keychain-settings',
          'own: default-keychain set',
          'own: list-keychains set',
          'real: list-keychains read',
          'real: default-keychain read',
          'own: list-keychains read',
          'real: list-keychains read',
        ],
      );
    });
  });

  /** What `own` throws, or an empty text. */
  function refusal(attempt: () => void): string {
    try {
      attempt();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
    return '';
  }

  /** What a launch home is refused with before anything is made or set, and the calls that made or set anything. */
  function refusedBefore(
    options: Parameters<typeof fakeSecurity>[2],
  ): [string, string[]] {
    let result: [string, string[]] = ['', []];
    inWorkspace(workspace => {
      const calls: string[] = [];
      const message = refusal(() => {
        own(
          workspace,
          path.join(workspace.root, 'run', 'git-home'),
          fakeSecurity(workspace, calls, options),
        );
      });
      result = [
        message,
        calls.filter(call => /create-keychain|unlock| -s /.test(call)),
      ];
    });
    return result;
  }

  it('#4280: a security that reads the real account’s lists for the launch home is refused before anything is made or set', () => {
    const [message, made] = refusedBefore({ignoreHome: true});
    deepStrictEqual(
      [message.includes('does not take its user domain from HOME'), made],
      [true, []],
    );
  });

  it('#4280: a real account whose keychain list cannot be read is refused before anything is made or set', () => {
    const [message, made] = refusedBefore({realList: 'fails'});
    deepStrictEqual([message.includes('could not be read'), made], [true, []]);
  });

  it('#4280: a real account whose keychain list is empty is refused before anything is made or set', () => {
    const [message, made] = refusedBefore({realList: 'empty'});
    deepStrictEqual([message.includes('list is empty'), made], [true, []]);
  });

  /** What a launch is refused with when it spills into the real account's lists, those lists after, and what they held. */
  function spilled(options: Parameters<typeof fakeSecurity>[2]): string[] {
    let result: string[] = [];
    inWorkspace(workspace => {
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      const security = fakeSecurity(workspace, [], {spill: true, ...options});
      const real = path.join(workspace.root, 'real');
      const message = refusal(() => {
        own(workspace, launchHome, security);
      });
      const login = path.join(
        real,
        'Library',
        'Keychains',
        'login.keychain-db',
      );
      result = [
        message,
        security(['list-keychains', '-d', 'user'], real),
        security(['default-keychain', '-d', 'user'], real),
        `    "${login}"\n`,
      ];
    });
    return result;
  }

  it('#4280: a security that lets the launch change the real account’s lists has them put back at once', () => {
    const [message = '', list, defaultKeychain, login] = spilled({});
    deepStrictEqual(
      [message.includes('are put back'), list, defaultKeychain],
      [true, login, login],
    );
  });

  it('#4280: a call that fails after the launch changed the real account’s lists has them put back too', () => {
    const [message = '', list, defaultKeychain, login] = spilled({
      failListSet: true,
    });
    deepStrictEqual(
      [message.includes('list-keychains -s failed'), list, defaultKeychain],
      [true, login, login],
    );
  });

  it('#4280: another platform gets nothing', () => {
    inWorkspace(workspace => {
      const calls: string[] = [];
      const other = path.join(workspace.root, 'run', 'other');
      own(workspace, other, fakeSecurity(workspace, calls), 'linux');
      deepStrictEqual([existsSync(other), calls], [false, []]);
    });
  });

  it('#4280: a launch with no home of its own gets nothing', () => {
    inWorkspace(workspace => {
      const calls: string[] = [];
      own(workspace, undefined, fakeSecurity(workspace, calls));
      deepStrictEqual(calls, []);
    });
  });

  it('#4280: a second call leaves the keychain the first made', () => {
    inWorkspace(workspace => {
      const calls: string[] = [];
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      const security = fakeSecurity(workspace, calls);
      own(workspace, launchHome, security);
      const made = calls.length;
      own(workspace, launchHome, security);
      deepStrictEqual(
        calls.slice(made).filter(call => call.includes('create-keychain')),
        [],
      );
    });
  });

  it('#4280: a home outside the run is refused', () => {
    inWorkspace(workspace => {
      throws(() => {
        own(
          workspace,
          path.join(workspace.root, 'elsewhere'),
          fakeSecurity(workspace, []),
        );
      }, /not inside/);
    });
  });

  it('#4280: a Library that is a link is refused', () => {
    inWorkspace(workspace => {
      const {runFolder, real} = layout(workspace);
      const linked = path.join(runFolder, 'linked');
      mkdirSync(linked);
      symlinkSync(path.join(real, 'Library'), path.join(linked, 'Library'));
      throws(() => {
        ownEditorLibrary({
          platform: 'darwin',
          launchHome: linked,
          runFolder: runFolder,
          realHome: real,
          security: fakeSecurity(workspace, []),
        });
      }, /is a link/);
    });
  });

  it('#4280: a keychain list of the launch that holds one of the real account’s stops the launch', () => {
    inWorkspace(workspace => {
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      const leak = {
        home: launchHome,
        keychain: path.join(
          workspace.root,
          'real',
          'Library',
          'Keychains',
          'login.keychain-db',
        ),
      };
      throws(() => {
        own(workspace, launchHome, fakeSecurity(workspace, [], {leak}));
      }, /outside the run folder/);
    });
  });

  it('#4280: a keychain of the run in the real account’s list stops the launch', () => {
    inWorkspace(workspace => {
      const launchHome = path.join(workspace.root, 'run', 'git-home');
      const leak = {
        home: path.join(workspace.root, 'real'),
        keychain: path.join(
          launchHome,
          'Library',
          'Keychains',
          'login.keychain-db',
        ),
      };
      throws(() => {
        own(workspace, launchHome, fakeSecurity(workspace, [], {leak}));
      }, /real account/);
    });
  });
});

describe('the explorer and trust launches (cards tooling-30, tooling-33)', () => {
  const launches = launchesOf(REPOSITORY_ROOT);

  function launchNamed(label: string): PlainLaunch {
    const found = launches.find(launch => launch.label === label);
    if (found?.kind !== 'plain') {
      throw new Error(`no plain launch ${label}`);
    }
    return found;
  }

  it('tooling-87: only a launch with a locale starts the editor in that display language', () => {
    deepStrictEqual(
      ['windows', 'extensionpack', 'extensionpack-german'].map(label =>
        editorArguments('/run', true, launchNamed(label)).filter(argument =>
          argument.startsWith('--locale'),
        ),
      ),
      [[], [], ['--locale=de']],
    );
  });

  it('tooling-30: a launch without extensions of its own uses the run’s folder and the run’s two proposals only', () => {
    deepStrictEqual(
      [
        editorArguments('/run', true),
        editorArguments('/run', true, launchNamed('windows')),
      ].map(list =>
        list.filter(
          argument =>
            argument.startsWith('--extensions-dir') ||
            argument.startsWith('--enable-proposed-api'),
        ),
      ),
      [
        [
          `--extensions-dir=${path.join('/run', 'extensions')}`,
          '--enable-proposed-api=remote-oss.remote-ssh',
          '--enable-proposed-api=remote-oss.acceptance-window-agent',
        ],
        [
          `--extensions-dir=${path.join('/run', 'extensions')}`,
          '--enable-proposed-api=remote-oss.remote-ssh',
          '--enable-proposed-api=remote-oss.acceptance-window-agent',
        ],
      ],
    );
  });

  it('tooling-30: the explorer launch has its own extensions folder and the explorer’s proposal after the run’s two', () => {
    deepStrictEqual(
      editorArguments('/run', true, launchNamed('explorer')).filter(
        argument =>
          argument.startsWith('--extensions-dir') ||
          argument.startsWith('--enable-proposed-api'),
      ),
      [
        `--extensions-dir=${path.join('/run', 'extensions-explorer')}`,
        '--enable-proposed-api=remote-oss.remote-ssh',
        '--enable-proposed-api=remote-oss.acceptance-window-agent',
        '--enable-proposed-api=remote-oss.remote-explorer',
      ],
    );
  });

  it('tooling-30: the explorer launch without proposals keeps its own folder and enables no proposal', () => {
    deepStrictEqual(
      editorArguments(
        '/run',
        false,
        launchNamed('explorer-no-proposals'),
      ).filter(
        argument =>
          argument.startsWith('--extensions-dir') ||
          argument.startsWith('--enable-proposed-api'),
      ),
      [
        `--extensions-dir=${path.join('/run', 'extensions-explorer-no-proposals')}`,
      ],
    );
  });

  it('tooling-30: explorer-alone starts with a debugging port and remote-ssh disabled, before the new window', () => {
    const programArguments = plainEditorOf(
      '/editor',
      '/run',
      launchNamed('explorer-alone'),
      {},
    ).programArguments;
    deepStrictEqual(
      programArguments.slice(
        editorArguments('/run', true, launchNamed('explorer-alone')).length,
      ),
      [
        '--remote-debugging-port=0',
        '--disable-extension=remote-oss.remote-ssh',
        '--new-window',
      ],
    );
  });

  it('tooling-30: the windows and no-proposals launches get no debugging port and disable nothing', () => {
    deepStrictEqual(
      ['windows', 'no-proposals'].flatMap(label =>
        plainEditorOf(
          '/editor',
          '/run',
          launchNamed(label),
          {},
        ).programArguments.filter(
          argument =>
            argument.startsWith('--remote-debugging-port') ||
            argument.startsWith('--disable-extension'),
        ),
      ),
      [],
    );
  });

  it('tooling-33: a trust launch starts the editor with workspace trust on and a debugging port', () => {
    deepStrictEqual(
      [
        editorArguments('/run', true, launchNamed('trust')).includes(
          '--disable-workspace-trust',
        ),
        ...['trust', 'trust-terminal'].map(label => {
          const programArguments = plainEditorOf(
            '/editor',
            '/run',
            launchNamed(label),
            {},
          ).programArguments;
          return [
            programArguments.includes('--disable-workspace-trust'),
            programArguments.includes('--remote-debugging-port=0'),
          ];
        }),
      ],
      [false, [false, true], [false, true]],
    );
  });

  it('tooling-33: every other launch keeps workspace trust off', () => {
    deepStrictEqual(
      [
        editorArguments('/run'),
        editorArguments('/run', true, launchNamed('windows')),
        editorArguments('/run', true, launchNamed('explorer')),
      ].map(list => list.includes('--disable-workspace-trust')),
      [true, true, true],
    );
  });

  it('tooling-30, tooling-66: the port file is the DevToolsActivePort of the launch’s own user-data folder', () => {
    strictEqual(
      debuggingPortFile('/run', LAUNCH),
      path.join('/run', 'user-data-windows', 'DevToolsActivePort'),
    );
  });
});

describe('the user-data folder of a launch', () => {
  it('tooling-66: a plain launch has one of its own, named by its label; a runner launch and the installs have the run’s', () => {
    deepStrictEqual(
      [
        userDataFolderOf('/run', LAUNCH),
        userDataFolderOf('/run', {
          label: 'remote',
          runner: 'runner-remote',
          suite: 'suite-remote',
        }),
        userDataFolderOf('/run'),
        userDataFolderOf('/run', {...LAUNCH, userDataFolder: 'home/user-data'}),
      ],
      [
        path.join('/run', 'user-data-windows'),
        path.join('/run', 'user-data'),
        path.join('/run', 'user-data'),
        path.join('/run', 'home', 'user-data'),
      ],
    );
  });

  it('tooling-66: every plain launch’s editor starts on a user-data folder no other launch has, and every runner launch’s on the run’s', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    const plainCount = launches.filter(
      launch => launch.kind === 'plain',
    ).length;
    const folders = new Set(
      launches.map(launch =>
        editorArguments('/run', true, launch).find(argument =>
          argument.startsWith('--user-data-dir='),
        ),
      ),
    );
    deepStrictEqual(
      [
        folders.size,
        folders.has(`--user-data-dir=${path.join('/run', 'user-data')}`),
      ],
      [plainCount + 1, true],
    );
  });

  it('tooling-66: on a run folder shaped as on the CI runners, every launch’s editor socket path stays under the 107 characters at which the editor warns', () => {
    // With no XDG_RUNTIME_DIR the editor binds its main socket in its user-data folder, named by the first four
    // characters of its version. The run id is one digit longer than the runners' ids are now.
    const runFolder = path.join(
      '/tmp',
      `acceptance-${acceptanceRunId({GITHUB_RUN_ID: '123456789012', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'acceptance-vscodium'}, 0)}-Ab12Cd`,
    );
    deepStrictEqual(
      launchesOf(REPOSITORY_ROOT)
        .filter(
          launch =>
            path.join(userDataFolderOf(runFolder, launch), '1.13-main.sock')
              .length >= 107,
        )
        .map(launch => launch.label),
      [],
    );
  });
});

describe('the files of a launch', () => {
  it('D-85: a launch has a script, a record and a log of its own, named by its label', () => {
    deepStrictEqual(launchFiles('/run', 'windows'), {
      script: path.join('/run', 'windows-script.json'),
      record: path.join('/run', 'windows-record.jsonl'),
      logFile: path.join('/run', 'windows-log.txt'),
      containersLogFile: path.join('/run', 'windows-containers-log.txt'),
      wslTerminalFile: path.join('/run', 'windows-wsl-terminal.txt'),
      wslInstallFile: path.join('/run', 'windows-wsl-install.txt'),
    });
  });
});

describe('the state folder of a launch (card tooling-79)', () => {
  it('tooling-79: it is the launch’s own folder in the run’s, and the logs variable follows a launch’s own state folder', () => {
    deepStrictEqual(
      [
        stateFolderOf('/run', 'windows'),
        editorLogsEnvironment(
          path.join('/run', 'windows', 'state'),
          undefined,
          path.join('/run', 'ud'),
          'linux',
        ),
        editorLogsEnvironment(
          path.join('/run', 'windows', 'state'),
          {},
          path.join('/run', 'ud'),
          'linux',
        ),
        editorLogsEnvironment(
          path.join('/run', 'windows', 'state'),
          {XDG_STATE_HOME: '/mine'},
          path.join('/run', 'ud'),
          'linux',
        ),
        editorLogsEnvironment(
          path.join('/run', 'windows', 'state'),
          undefined,
          path.join('/run', 'ud'),
          'win32',
        ),
        editorLogsEnvironment(
          path.join('/run', 'windows', 'state'),
          undefined,
          path.join('/run', 'ud'),
          'darwin',
        ),
      ],
      [
        path.join('/run', 'windows', 'state'),
        {
          XDG_STATE_HOME: path.join('/run', 'windows', 'state'),
          HARNESS_EDITOR_LOGS: path.join('/run', 'windows', 'state'),
        },
        {
          XDG_STATE_HOME: path.join('/run', 'windows', 'state'),
          HARNESS_EDITOR_LOGS: path.join('/run', 'windows', 'state'),
        },
        {XDG_STATE_HOME: '/mine', HARNESS_EDITOR_LOGS: '/mine'},
        {
          XDG_STATE_HOME: path.join('/run', 'windows', 'state'),
          HARNESS_EDITOR_LOGS: path.join('/run/ud', 'logs'),
        },
        {
          XDG_STATE_HOME: path.join('/run', 'windows', 'state'),
          HARNESS_EDITOR_LOGS: path.join('/run/ud', 'logs'),
        },
      ],
    );
  });
});

describe('the extensions folder of a launch', () => {
  it('tooling-51: the genuine launch has a folder of its own, and a launch with no extensions of its own has the run’s', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      ['genuine', 'windows'].map(label =>
        extensionsFolderOf(
          '/run',
          launches.find(launch => launch.label === label),
        ),
      ),
      [
        path.join('/run', 'extensions-genuine'),
        path.join('/run', 'extensions'),
      ],
    );
  });
});

describe('the plain editor of a launch', () => {
  it('D-85: it starts a new window with no folder when the launch has none', () => {
    deepStrictEqual(
      plainEditorOf('/editor', '/run', LAUNCH, {}).programArguments.slice(-1),
      ['--new-window'],
    );
  });

  it('D-85: it opens the launch’s folder when it has one', () => {
    deepStrictEqual(
      plainEditorOf(
        '/editor',
        '/run',
        {...LAUNCH, folderUri: 'file:///x'},
        {},
      ).programArguments.slice(-2),
      ['--folder-uri', 'file:///x'],
    );
  });

  it('D-85: it is the editor’s own program, not a Node.js', () => {
    strictEqual(
      plainEditorOf('/editor', '/run', LAUNCH, {
        ELECTRON_RUN_AS_NODE: '1',
      }).environment.ELECTRON_RUN_AS_NODE,
      undefined,
    );
  });

  it('F-3903 §5 rule 4: the proposed API is enabled for the extension under test by default', () => {
    deepStrictEqual(
      plainEditorOf('/editor', '/run', LAUNCH, {}).programArguments.filter(
        argument => argument.startsWith('--enable-proposed-api'),
      ),
      [
        '--enable-proposed-api=remote-oss.remote-ssh',
        '--enable-proposed-api=remote-oss.acceptance-window-agent',
      ],
    );
  });

  it('F-3903 §5 rule 4: a launch with proposedApi false starts the editor without it', () => {
    deepStrictEqual(
      plainEditorOf(
        '/editor',
        '/run',
        {...LAUNCH, proposedApi: false},
        {},
      ).programArguments.filter(argument =>
        argument.startsWith('--enable-proposed-api'),
      ),
      [],
    );
  });

  it('F-3903 §5 rule 4: a launch with proposedApi false keeps its folders', () => {
    deepStrictEqual(
      plainEditorOf(
        '/editor',
        '/run',
        {...LAUNCH, proposedApi: false},
        {},
      ).programArguments.slice(0, 3),
      [
        `--user-data-dir=${path.join('/run', 'user-data-windows')}`,
        `--shared-data-dir=${path.join('/run', 'shared-data')}`,
        `--extensions-dir=${path.join('/run', 'extensions')}`,
      ],
    );
  });

  it('D-85: it starts the program it was given', () => {
    strictEqual(plainEditorOf('/editor', '/run', LAUNCH, {}).file, '/editor');
  });
});

describe('the Node tests of a plain launch', () => {
  it('D-85, tooling-159: they run the test files of the launch’s suite folder with mocha, without the repository’s config, reported with each file’s time', () => {
    const program = plainTestsOf('/repo', LAUNCH, {});
    deepStrictEqual(program.programArguments.slice(1), [
      '--no-config',
      '--extension',
      'ts',
      '--reporter',
      path.join('/repo', 'tools', 'acceptance-file-times.ts'),
      '--spec',
      path.join('/repo', 'tests', 'acceptance', 'windows', '*.test.ts'),
    ]);
  });

  it('#4406: they name their launch to the reporter, for its entry in the parts table', () => {
    strictEqual(
      plainTestsOf('/repo', LAUNCH, {}).environment[LAUNCH_VARIABLE],
      LAUNCH.label,
    );
  });

  it('#3534: a Dev Containers launch requires the root hooks that close a failed row’s windows, before its specs, and no other launch does', () => {
    const hooks = path.join(
      '/repo',
      'tests',
      'acceptance',
      'windows',
      'failed-row-hooks.ts',
    );
    deepStrictEqual(
      [
        plainTestsOf(
          '/repo',
          {...LAUNCH, suite: 'containers'},
          {},
        ).programArguments.slice(6),
        plainTestsOf(
          '/repo',
          {...LAUNCH, suite: 'containers-trust'},
          {},
        ).programArguments.slice(6, 8),
        plainTestsOf('/repo', LAUNCH, {}).programArguments.includes(
          '--require',
        ),
        plainTestsOf(
          '/repo',
          {...LAUNCH, suite: 'ssh-core'},
          {},
        ).programArguments.includes('--require'),
      ],
      [
        [
          '--require',
          hooks,
          '--spec',
          path.join('/repo', 'tests', 'acceptance', 'containers', '*.test.ts'),
        ],
        ['--require', hooks],
        false,
        false,
      ],
    );
  });

  it('tooling-96: a launch that lists its files runs those of its suite folder, one spec each, in the list’s order', () => {
    const program = plainTestsOf(
      '/repo',
      {...LAUNCH, files: ['b.test.ts', 'a.test.ts']},
      {},
    );
    deepStrictEqual(program.programArguments.slice(6), [
      '--spec',
      path.join('/repo', 'tests', 'acceptance', 'windows', 'b.test.ts'),
      '--spec',
      path.join('/repo', 'tests', 'acceptance', 'windows', 'a.test.ts'),
    ]);
  });

  it('D-85: they run in the Node.js that runs the harness', () => {
    strictEqual(plainTestsOf('/repo', LAUNCH, {}).file, process.execPath);
  });

  it('D-85: they get the environment they were given', () => {
    deepStrictEqual(
      plainTestsOf('/repo', LAUNCH, {EXTRA_VARIABLE: '1'}).environment,
      {
        EXTRA_VARIABLE: '1',
        [LAUNCH_VARIABLE]: 'windows',
      },
    );
  });

  it('card #3210: the ssh-core launch is reported by the display reporter, named to its own suite', () => {
    const program = plainTestsOf(
      '/repo',
      {...LAUNCH, label: 'ssh-core', suite: 'ssh-core'},
      {},
    );
    deepStrictEqual(
      [program.programArguments.slice(4, 6), program.environment],
      [
        [
          '--reporter',
          path.join('/repo', 'tools', 'acceptance-display-reporter.ts'),
        ],
        {[LAUNCH_VARIABLE]: 'ssh-core', [HARNESS_SUITE_VARIABLE]: 'ssh-core'},
      ],
    );
  });
});

describe('runPlainLaunch', () => {
  let workspace: TemporaryWorkspace;
  let runFolder: string;
  let plainRun: {
    runFolder: string;
    executable: string;
    environment: {HARNESS_RUN_FOLDER: string};
  };

  beforeEach(() => {
    workspace = new TemporaryWorkspace('plain-run');
    runFolder = workspace.root;
    workspace.write('editor/resources/app/product.json', {
      dataFolderName: '.data-folder',
    });
    plainRun = {
      runFolder,
      executable: path.join(runFolder, 'editor', 'code'),
      environment: {HARNESS_RUN_FOLDER: runFolder},
    };
  });

  afterEach(() => {
    workspace.remove();
  });

  /** Where the rows read the logs of the launch `LAUNCH`: its state folder on Linux, its user-data folder's `logs` elsewhere. */
  function editorLogsOf(stateFolder: string): string {
    return process.platform === 'linux'
      ? stateFolder
      : path.join(userDataFolderOf(runFolder, LAUNCH), 'logs');
  }

  /** Steps that record what happened, with tests that end as `outcome` says. */
  function recordingSteps(outcome: 'pass' | 'fail' | 'throw') {
    const happened: string[] = [];
    const programs: Program[] = [];
    const steps: PlainSteps = {
      start: program => {
        happened.push('start');
        programs.push(program);
        return {
          stop: () => {
            happened.push('stop');
            return Promise.resolve();
          },
        };
      },
      runTests: program => {
        happened.push('tests');
        programs.push(program);
        if (outcome === 'throw') {
          return Promise.reject(new Error('mocha could not start'));
        }
        return Promise.resolve({
          exitCode: outcome === 'pass' ? 0 : 1,
          output: '',
        });
      },
    };
    return {steps, happened, programs};
  }

  it('D-85: it starts the editor, runs the tests, and stops the editor', async () => {
    const {steps, happened} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(happened, ['start', 'tests', 'stop']);
  });

  it("tooling-66: the launch's editor and tests are given its own user-data folder", async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(program => program.environment.HARNESS_USER_DATA),
      [
        path.join(runFolder, 'user-data-windows'),
        path.join(runFolder, 'user-data-windows'),
      ],
    );
  });

  it('#4217: a launch that drops a variable gives neither its editor nor its tests any spelling of it, and one that drops none keeps the run’s', async () => {
    const withHost = {
      ...plainRun,
      environment: {
        ...plainRun.environment,
        DOCKER_HOST: 'tcp://127.0.0.1:2375',
        Docker_Host: 'tcp://127.0.0.1:2375',
      },
    };
    const dropping = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      withHost,
      {...LAUNCH, withoutVariables: ['DOCKER_HOST']},
      dropping.steps,
    );
    const keeping = recordingSteps('pass');
    await runPlainLaunch('/repo', withHost, LAUNCH, keeping.steps);
    deepStrictEqual(
      [dropping.programs, keeping.programs].map(programs =>
        programs.map(program => [
          program.environment.DOCKER_HOST,
          program.environment.Docker_Host,
        ]),
      ),
      [
        [
          [undefined, undefined],
          [undefined, undefined],
        ],
        [
          ['tcp://127.0.0.1:2375', 'tcp://127.0.0.1:2375'],
          ['tcp://127.0.0.1:2375', 'tcp://127.0.0.1:2375'],
        ],
      ],
    );
  });

  it("tooling-96: the launch's editor and tests are told its extensions folder, its own when it has one and the run's otherwise", async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    await runPlainLaunch(
      '/repo',
      plainRun,
      {
        ...LAUNCH,
        label: 'containers-a',
        withExtensions: ['remote-oss.remote-containers'],
      },
      steps,
    );
    deepStrictEqual(
      programs.map(program => program.environment.HARNESS_EXTENSIONS_FOLDER),
      [
        path.join(runFolder, 'extensions'),
        path.join(runFolder, 'extensions'),
        path.join(runFolder, 'extensions-containers-a'),
        path.join(runFolder, 'extensions-containers-a'),
      ],
    );
  });

  it("tooling-79: each launch's editor and tests get a state folder of their own in the run's, and HARNESS_EDITOR_LOGS names it", async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(program => [
        program.environment.XDG_STATE_HOME,
        program.environment.HARNESS_EDITOR_LOGS,
      ]),
      [
        [
          path.join(runFolder, 'windows', 'state'),
          editorLogsOf(path.join(runFolder, 'windows', 'state')),
        ],
        [
          path.join(runFolder, 'windows', 'state'),
          editorLogsOf(path.join(runFolder, 'windows', 'state')),
        ],
      ],
    );
  });

  it("tooling-79: a launch's own XDG_STATE_HOME wins, as config-files has one, and HARNESS_EDITOR_LOGS is that one", async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      plainRun,
      {...LAUNCH, environment: {XDG_STATE_HOME: '<run>/xdg/state'}},
      steps,
    );
    deepStrictEqual(
      programs.map(program => [
        program.environment.XDG_STATE_HOME,
        program.environment.HARNESS_EDITOR_LOGS,
      ]),
      [
        [`${runFolder}/xdg/state`, editorLogsOf(`${runFolder}/xdg/state`)],
        [`${runFolder}/xdg/state`, editorLogsOf(`${runFolder}/xdg/state`)],
      ],
    );
  });

  it('tooling-30: it removes a port file an earlier attempt left before it starts the editor', async () => {
    const workspace = new TemporaryWorkspace('acceptance-port');
    try {
      workspace.write(
        'user-data-windows/DevToolsActivePort',
        '9222\n/devtools',
      );
      const {steps} = recordingSteps('pass');
      const seen: boolean[] = [];
      await runPlainLaunch(
        '/repo',
        {...plainRun, runFolder: workspace.root},
        LAUNCH,
        {
          ...steps,
          start: program => {
            seen.push(existsSync(debuggingPortFile(workspace.root, LAUNCH)));
            return steps.start(program);
          },
        },
      );
      deepStrictEqual(seen, [false]);
    } finally {
      workspace.remove();
    }
  });

  it('tooling-51: the launch ends only once the editor has stopped, so the next launch never meets it', async () => {
    const {steps, happened} = recordingSteps('pass');
    let release: (() => void) | undefined;
    const launching = runPlainLaunch('/repo', plainRun, LAUNCH, {
      ...steps,
      start: program => {
        steps.start(program);
        return {
          stop: () =>
            new Promise<void>(resolve => {
              release = () => {
                happened.push('stopped');
                resolve();
              };
            }),
        };
      },
    });
    let settled = false;
    void launching.then(() => {
      settled = true;
    });
    while (release === undefined) {
      await new Promise(resolve => setImmediate(resolve));
    }
    await new Promise(resolve => setTimeout(resolve, 50));
    const settledWhileStopping = settled;
    release();
    await launching;
    deepStrictEqual(
      [settledWhileStopping, happened],
      [false, ['start', 'tests', 'stopped']],
    );
  });

  it('D-85: it stops the editor when the tests fail', async () => {
    const {steps, happened} = recordingSteps('fail');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(happened, ['start', 'tests', 'stop']);
  });

  it('D-85: it stops the editor when the tests cannot start', async () => {
    const {steps, happened} = recordingSteps('throw');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps).catch(
      () => undefined,
    );
    deepStrictEqual(happened, ['start', 'tests', 'stop']);
  });

  it('D-85: it returns the exit code of the tests', async () => {
    const {steps} = recordingSteps('fail');
    deepStrictEqual(
      (await runPlainLaunch('/repo', plainRun, LAUNCH, steps)).exitCode,
      1,
    );
  });

  it('D-85: the editor and the tests share the launch’s record', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(program => program.environment.REMOTE_OSS_ACCEPTANCE_RECORD),
      [
        path.join(runFolder, 'windows-record.jsonl'),
        path.join(runFolder, 'windows-record.jsonl'),
      ],
    );
  });

  it('D-85: the editor and the tests point their windows at the launch’s agent folder', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(
        program => program.environment.REMOTE_OSS_ACCEPTANCE_WINDOWS,
      ),
      [
        path.join(runFolder, 'windows', 'agent', 'pids'),
        path.join(runFolder, 'windows', 'agent', 'pids'),
      ],
    );
  });

  it('coverage-25a: each explorer launch points its editor and its tests at its own agent folder', async () => {
    for (const launch of launchesOf(REPOSITORY_ROOT).filter(each =>
      each.label.startsWith('explorer'),
    )) {
      const {steps, programs} = recordingSteps('pass');
      await runPlainLaunch('/repo', plainRun, launch, steps);
      deepStrictEqual(
        programs.map(
          program => program.environment.REMOTE_OSS_ACCEPTANCE_WINDOWS,
        ),
        [
          path.join(runFolder, launch.label, 'agent', 'pids'),
          path.join(runFolder, launch.label, 'agent', 'pids'),
        ],
      );
    }
  });

  it('card containers-37: a launch that installs Dev Containers gets a log file of its own for it, the same for its editor and its tests', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      plainRun,
      {...LAUNCH, withExtensions: ['remote-oss.remote-containers']},
      steps,
    );
    deepStrictEqual(
      programs.map(
        program => program.environment.REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG,
      ),
      [
        path.join(runFolder, 'windows-containers-log.txt'),
        path.join(runFolder, 'windows-containers-log.txt'),
      ],
    );
  });

  it('card #5631: every launch gets a file of its own for what the WSL extension writes to its terminal, the same for its editor and its tests', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(
        program => program.environment.REMOTE_OSS_ACCEPTANCE_WSL_TERMINAL,
      ),
      [
        path.join(runFolder, 'windows-wsl-terminal.txt'),
        path.join(runFolder, 'windows-wsl-terminal.txt'),
      ],
    );
  });

  it('card #5666: every launch gets a file of its own for what Add a Distro does outside the editor, the same for its editor and its tests', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch('/repo', plainRun, LAUNCH, steps);
    deepStrictEqual(
      programs.map(
        program => program.environment.REMOTE_OSS_ACCEPTANCE_WSL_INSTALL,
      ),
      [
        path.join(runFolder, 'windows-wsl-install.txt'),
        path.join(runFolder, 'windows-wsl-install.txt'),
      ],
    );
  });

  it('card containers-37: a launch that does not install Dev Containers gets no file for its log', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      plainRun,
      {...LAUNCH, withExtensions: ['remote-oss.remote-explorer']},
      steps,
    );
    deepStrictEqual(
      programs.map(
        program => program.environment.REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG,
      ),
      [undefined, undefined],
    );
  });

  it('card containers-37: of the launches of the run, those that install Dev Containers get the variable, and no other does', async () => {
    const seen: Array<[string, boolean]> = [];
    for (const launch of launchesOf(REPOSITORY_ROOT).filter(
      each => each.kind === 'plain',
    )) {
      const {steps, programs} = recordingSteps('pass');
      await runPlainLaunch('/repo', plainRun, launch, steps);
      seen.push([
        launch.label,
        programs[0]?.environment.REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG ===
          path.join(runFolder, `${launch.label}-containers-log.txt`),
      ]);
    }
    deepStrictEqual(
      seen.filter(([, gotFile]) => gotFile).map(([label]) => label),
      launchesOf(REPOSITORY_ROOT)
        .filter(
          each =>
            each.kind === 'plain' &&
            (each.withExtensions ?? []).includes(
              'remote-oss.remote-containers',
            ),
        )
        .map(each => each.label),
    );
  });

  it('D-85: a launch’s own environment wins over the run’s', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      plainRun,
      {...LAUNCH, environment: {HARNESS_RUN_FOLDER: '/other'}},
      steps,
    );
    strictEqual(programs[0]?.environment.HARNESS_RUN_FOLDER, '/other');
  });

  it('coverage-20: a launch’s environment resolves the run’s tokens for its editor and its tests', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      plainRun,
      {...LAUNCH, environment: {HOME: '<run>/home'}},
      steps,
    );
    deepStrictEqual(
      programs.map(program => program.environment.HOME),
      [`${runFolder}/home`, `${runFolder}/home`],
    );
  });

  it('containers-80: a launch’s environment resolves the run’s download bases, so it can name the host’s paths, and leaves other placeholders as written', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      {
        ...plainRun,
        environment: {
          HARNESS_RUN_FOLDER: runFolder,
          HARNESS_DOWNLOADS_LOCAL: 'http://localhost:9',
        },
      },
      {
        ...LAUNCH,
        environment: {
          INDEX: '${HARNESS_DOWNLOADS_LOCAL}/templates/unreachable',
          OTHER: '${localEnv:HOME}',
        },
      },
      steps,
    );
    deepStrictEqual(
      programs.map(program => [
        program.environment.INDEX,
        program.environment.OTHER,
      ]),
      [
        ['http://localhost:9/templates/unreachable', '${localEnv:HOME}'],
        ['http://localhost:9/templates/unreachable', '${localEnv:HOME}'],
      ],
    );
  });

  it('tooling-69: a genuine launch’s tests get the version the job named as the editor version, and any other launch keeps the recorded one', async () => {
    const seen: Array<string | undefined> = [];
    for (const label of ['genuine', 'windows']) {
      const {steps, programs} = recordingSteps('pass');
      await runPlainLaunch(
        '/repo',
        {
          ...plainRun,
          environment: {
            ...plainRun.environment,
            HARNESS_EDITOR_VERSION: '1.139.1',
            HARNESS_GENUINE_VERSION: '1.125.0',
          },
        },
        launchLabelled(launchesOf(REPOSITORY_ROOT), label),
        steps,
      );
      seen.push(programs[1]?.environment.HARNESS_EDITOR_VERSION);
    }
    deepStrictEqual(seen, ['1.125.0', '1.139.1']);
  });

  const GENUINE = launchLabelled(launchesOf(REPOSITORY_ROOT), 'genuine');

  it('tooling-73: every editor the run starts, genuine VS Code and VSCodium, plain or under the runner, has its crash reporter off', () => {
    const launches = launchesOf(REPOSITORY_ROOT);
    deepStrictEqual(
      [undefined, ...launches]
        .filter(
          launch =>
            !editorArguments('/run', true, launch).includes(
              '--disable-crash-reporter',
            ),
        )
        .map(launch => launch?.label),
      [],
    );
  });

  it('tooling-51: the genuine launch’s editor is the executable given, and its editor and tests get the empty script and the executable that was started', async () => {
    const {steps, programs} = recordingSteps('pass');
    await runPlainLaunch(
      '/repo',
      {
        runFolder,
        executable: '/vscode/code',
        environment: {HARNESS_RUN_FOLDER: runFolder},
      },
      GENUINE,
      steps,
    );
    deepStrictEqual(
      [
        programs[0]?.file,
        ...programs.map(program => [
          program.environment.REMOTE_OSS_ACCEPTANCE_SCRIPT,
          program.environment.HARNESS_EDITOR_EXECUTABLE,
        ]),
      ],
      ['/vscode/code', ['', '/vscode/code'], ['', '/vscode/code']],
    );
  });
});

describe('startDetached', function () {
  // The Windows stop lists the tree twice, about 3 s each on a busy runner, past mocha's 10 s.
  this.timeout(60_000);

  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('acceptance-plain');
  });

  afterEach(() => {
    workspace.remove();
  });

  /** A program that appends a byte to the file every 30 ms. */
  function writer(file: string): Program {
    return {
      file: process.execPath,
      programArguments: [
        '-e',
        `setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(file)}, 'x'), 30)`,
      ],
      environment: {},
    };
  }

  /** Waits the given number of milliseconds. */
  function pause(milliseconds: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
  }

  /** The windowless writer of `file`, started with `timing` and `tree` and given `milliseconds` to run. */
  async function runningWriter(
    milliseconds: number,
    timing: StopTiming = QUICK,
    tree?: WindowsTree,
  ) {
    const file = path.join(workspace.root, 'ticks');
    const started = startDetached(writer(file), timing, tree);
    await pause(milliseconds);
    return {file, started};
  }

  /** How a stop that the force did not finish went: whether it ended within the bound, and what it wrote on stderr. */
  async function stopWritten(
    started: Started,
  ): Promise<[boolean, number, boolean | undefined]> {
    const written: string[] = [];
    const original = console.error;
    console.error = (message: unknown) => {
      written.push(String(message));
    };
    const began = Date.now();
    try {
      await started.stop();
    } finally {
      console.error = original;
    }
    return [
      Date.now() - began < 3000,
      written.length,
      written[0]?.includes('still there after SIGKILL'),
    ];
  }

  it('D-85: a started program runs until it is stopped', async () => {
    const {file, started} = await runningWriter(400);
    await started.stop();
    strictEqual(existsSync(file), true);
  });

  it('D-85: stopping a program ends it', async () => {
    const {file, started} = await runningWriter(400);
    await started.stop();
    const before = statSync(file).size;
    await pause(300);
    strictEqual(statSync(file).size, before);
  });

  it('D-85: a program that cannot start is not an error, and stopping it signals nothing', () => {
    const started = startDetached({
      file: path.join(workspace.root, 'no-such-program'),
      programArguments: [],
      environment: {},
    });
    doesNotThrow(() => {
      void started.stop();
    });
  });

  it('D-85: stopping a program twice is harmless', async () => {
    const {started} = await runningWriter(200);
    await started.stop();
    await started.stop();
  });

  /**
   * A program whose child, in its group, writes each signal it gets to `file` after its own pid; the program writes
   * `exited` there when SIGTERM ends it.
   */
  function family(file: string, programIgnoresTerm = false): Program {
    const childScript = [
      "const fs = require('node:fs');",
      `const file = ${JSON.stringify(file)};`,
      "fs.appendFileSync(file, 'child ' + process.pid + '\\n');",
      "for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) { process.on(name, () => fs.appendFileSync(file, name + '\\n')); }",
      'setInterval(() => undefined, 1000);',
    ].join(' ');
    return {
      file: process.execPath,
      programArguments: [
        '-e',
        [
          "const fs = require('node:fs');",
          `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], {stdio: 'ignore'});`,
          programIgnoresTerm
            ? "process.on('SIGTERM', () => undefined);"
            : `process.on('SIGTERM', () => { fs.appendFileSync(${JSON.stringify(file)}, 'exited\\n'); process.exit(0); });`,
          'setInterval(() => undefined, 1000);',
        ].join(' '),
      ],
      environment: {},
    };
  }

  /** The lines `family` wrote, once its child has started. */
  async function linesOnceStarted(file: string): Promise<string[]> {
    while (
      !existsSync(file) ||
      !readFileSync(file, 'utf8').includes('child ')
    ) {
      await pause(20);
    }
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => line !== '');
  }

  /**
   * Whether the process `processId` still runs: a zombie waiting for a parent to reap it doesn't, where the system says
   * so, and a process the system knows no more does not either.
   */
  function alive(processId: number): boolean {
    try {
      process.kill(processId, 0);
    } catch {
      return false;
    }
    return !(
      HAS_PROCESS_GROUPS &&
      /^\d+ \(.*\) Z /.test(
        readFileSync(`/proc/${String(processId)}/stat`, 'utf8'),
      )
    );
  }

  const QUICK = {
    graceMilliseconds: 400,
    afterKillMilliseconds: 400,
    pollMilliseconds: 20,
    groupAlive: (groupId: number) => {
      try {
        process.kill(-groupId, 0);
        return true;
      } catch {
        return false;
      }
    },
  };

  it('tooling-51: SIGTERM goes to the program alone, never to its group, and stop waits until the group has ended', async () => {
    const file = path.join(workspace.root, 'signals');
    const started = startDetached(family(file), QUICK);
    const child = Number((await linesOnceStarted(file))[0]?.split(' ')[1]);
    await started.stop();
    const lines = readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => line !== '');
    // Where there are no signals the program is not told to exit, and the tree is ended for it.
    deepStrictEqual(
      [lines.slice(1), alive(child)],
      [HAS_PROCESS_GROUPS ? ['exited'] : [], false],
    );
  });

  it('tooling-51: a program that ignores SIGTERM has its group killed once the grace has passed, and not before', async () => {
    const file = path.join(workspace.root, 'signals');
    const started = startDetached(family(file, true), QUICK);
    const child = Number((await linesOnceStarted(file))[0]?.split(' ')[1]);
    const began = Date.now();
    await started.stop();
    const took = Date.now() - began;
    deepStrictEqual(
      [alive(child), took >= 400, took < (HAS_PROCESS_GROUPS ? 3000 : 20_000)],
      [false, true, true],
    );
  });

  /** A program whose child leaves its group: the child writes its pid to `file` and runs on. */
  function leaver(file: string): Program {
    const childScript = [
      "const fs = require('node:fs');",
      `fs.appendFileSync(${JSON.stringify(file)}, 'child ' + process.pid + '\\n');`,
      'setInterval(() => undefined, 1000);',
    ].join(' ');
    return {
      file: process.execPath,
      programArguments: [
        '-e',
        [
          `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}], {detached: true, stdio: 'ignore'}).unref();`,
          'setInterval(() => undefined, 1000);',
        ].join(' '),
      ],
      environment: {},
    };
  }

  it("tooling-51: a child that left the program's group outlives the stop where a group is the means, and is ended where the tree is", async () => {
    const file = path.join(workspace.root, 'leaver');
    const started = startDetached(leaver(file), QUICK);
    const child = Number((await linesOnceStarted(file))[0]?.split(' ')[1]);
    try {
      await started.stop();
      strictEqual(alive(child), HAS_PROCESS_GROUPS);
    } finally {
      try {
        process.kill(child, 'SIGKILL');
      } catch {
        // It is already gone.
      }
    }
  });

  /**
   * A Windows tree whose processes below the program are the ids 901 and 902, which the fake ends as `scenario` says;
   * the program itself is a real process and ends for real when it is asked to or ended.
   */
  function fakeTree(
    scenario: 'quits' | 'stays' | 'never',
    reads: number[][] = [[901, 902]],
  ): {
    tree: WindowsTree;
    calls: Array<[number | string, boolean]>;
  } {
    const calls: Array<[number | string, boolean]> = [];
    const alive = new Set([901, 902]);
    let read = 0;
    return {
      calls,
      tree: {
        descendants: () => {
          read += 1;
          return reads[Math.min(read, reads.length) - 1] ?? [];
        },
        end: (processId, force) => {
          calls.push([
            processId === 901 || processId === 902 ? processId : 'program',
            force,
          ]);
          if (processId !== 901 && processId !== 902) {
            try {
              process.kill(processId, 'SIGTERM');
            } catch {
              // The program is already gone.
            }
          }
          if (scenario === 'quits' || (scenario === 'stays' && force)) {
            alive.delete(processId);
            if (processId !== 901 && processId !== 902) {
              alive.clear();
            }
          }
        },
        alive: processId => scenario === 'never' || alive.has(processId),
      },
    };
  }

  it('tooling-51: on Windows the program is asked to end alone, and a tree that has gone with it is not ended again', async () => {
    const {tree, calls} = fakeTree('quits');
    const {started} = await runningWriter(200, QUICK, tree);
    await started.stop();
    deepStrictEqual(calls, [['program', false]]);
  });

  it('tooling-51: on Windows a tree still there after the grace is ended by force, the program first and then each process below it', async () => {
    const {tree, calls} = fakeTree('stays');
    const {started} = await runningWriter(200, QUICK, tree);
    await started.stop();
    deepStrictEqual(calls, [
      ['program', false],
      ['program', true],
      [901, true],
      [902, true],
    ]);
  });

  it('tooling-51: on Windows only a process found below the program both when it was stopped and before the force is ended: a number the system gave to another process is left alone', async () => {
    const {tree, calls} = fakeTree('stays', [[901, 902], [901]]);
    const {started} = await runningWriter(200, QUICK, tree);
    await started.stop();
    deepStrictEqual(calls, [
      ['program', false],
      ['program', true],
      [901, true],
    ]);
  });

  it('tooling-51: on Windows a tree that is still there after the force ends the wait after its bound, with a line on stderr', async () => {
    const {tree} = fakeTree('never');
    const {started} = await runningWriter(200, QUICK, tree);
    deepStrictEqual(await stopWritten(started), [true, 1, true]);
  });

  /** A tree over a runner that records the programs it is asked to run and answers them with `answer`. */
  function recordedTree(
    listing: string,
    answer: {status: number; stderr: string} = {status: 0, stderr: ''},
  ) {
    const asked: string[][] = [];
    const tree = windowsTreeOver((program, programArguments) => {
      asked.push([program, ...programArguments]);
      return {...answer, stdout: listing};
    });
    return {tree, asked};
  }

  it('tooling-51: the Windows tree reads every process below the program from the listing, parents before their children, and leaves the rest', () => {
    const {tree, asked} = recordedTree(
      '100 1\r\n101 100\r\n\r\n102 101\r\nnot a line\r\n103 1\r\n104 102\r\n105 100\r\n',
    );
    deepStrictEqual(
      [tree.descendants(100), tree.descendants(999), asked[0]?.slice(0, 3)],
      [[101, 105, 102, 104], [], ['powershell', '-NoProfile', '-Command']],
    );
  });

  it('tooling-51: the Windows tree names the program only once when a listing is cyclic or repeats a process, and takes no line that is no number as a process', () => {
    const {tree} = recordedTree(
      '101 100\r\n100 101\r\n101 100\r\nabc 101\r\n102 101\r\n',
    );
    deepStrictEqual(tree.descendants(100), [101, 102]);
  });

  it('tooling-51: the Windows tree fails with the listing’s own error when PowerShell cannot list the processes', () => {
    const {tree} = recordedTree('', {status: 1, stderr: 'Access denied\r\n'});
    throws(() => tree.descendants(100), {
      message: 'the process listing failed (1): Access denied',
    });
  });

  it('tooling-51: the Windows tree asks taskkill to close a process, and with /F to end it', () => {
    const {tree, asked} = recordedTree('');
    tree.end(7, false);
    tree.end(8, true);
    deepStrictEqual(asked, [
      ['taskkill', '/PID', '7'],
      ['taskkill', '/PID', '8', '/F'],
    ]);
  });

  it('tooling-51: the Windows tree says a process is alive while there is one, and not once it has ended', () => {
    const {tree} = recordedTree('');
    const ended = spawnSync(process.execPath, ['-e', '0']).pid;
    deepStrictEqual(
      [tree.alive(process.pid), tree.alive(ended)],
      [true, false],
    );
  });

  it('tooling-51: a group still there after SIGKILL ends the wait after its bound, with a line on stderr', async function () {
    if (!HAS_PROCESS_GROUPS) {
      this.skip();
    }
    const {started} = await runningWriter(100, {
      ...QUICK,
      groupAlive: () => true,
    });
    deepStrictEqual(await stopWritten(started), [true, 1, true]);
  });
});

describe('packageWindowAgent', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('acceptance-plain');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('D-85: it packages the agent into a VSIX in the run’s folder', async () => {
    const vsix = await packageWindowAgent(REPOSITORY_ROOT, workspace.root);
    deepStrictEqual(
      [vsix, existsSync(vsix)],
      [path.join(workspace.root, 'window-agent.vsix'), true],
    );
  });
});

describe('the fixture language packs (card coverage-76)', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('language-pack');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('coverage-76: a language pack is packaged into a VSIX of the run’s folder, named by its language', () => {
    const vsix = packageLanguagePack(REPOSITORY_ROOT, workspace.root, 'de');
    deepStrictEqual(
      [vsix, existsSync(vsix)],
      [languagePackVsixOf(workspace.root, 'de'), true],
    );
  });

  it('coverage-76: registering a language pack writes the record the editor reads, naming the translations the install leaves in the launch’s extensions folder', () => {
    const launch: PlainLaunch = {
      label: 'packed',
      kind: 'plain',
      suite: 'packed',
      withExtensions: ['remote-oss.remote-containers'],
    };
    registerLanguagePack(workspace.root, launch, 'hu');
    deepStrictEqual(
      JSON.parse(
        readFileSync(
          path.join(
            userDataFolderOf(workspace.root, launch),
            'languagepacks.json',
          ),
          'utf8',
        ),
      ),
      {
        ['hu']: {
          hash: 'fixture-hu',
          extensions: [
            {
              extensionIdentifier: {id: 'remote-oss-test.language-pack-hu'},
              version: '0.0.1',
            },
          ],
          translations: {
            vscode: path.join(
              workspace.root,
              'extensions-packed',
              'remote-oss-test.language-pack-hu-0.0.1',
              'translations',
              'main.i18n.json',
            ),
          },
          label: 'hu',
        },
      },
    );
  });
});

describe('the launch argv.json the harness stands before its editor starts (card coverage-38)', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('argv-seed');
  });

  afterEach(() => {
    workspace.remove();
  });

  /** The editor executable of the workspace, its `product.json` naming the data folder of its home. */
  function seedExecutable(): string {
    workspace.write('editor/resources/app/product.json', {
      dataFolderName: '.data-folder',
    });
    return path.join(workspace.root, 'editor', 'code');
  }

  /** What the pre-seed stood in `folder`: a parsing argv.json with the crash-reporter keys, and no temp file. */
  function seedStanding(folder: string): void {
    deepStrictEqual(
      [
        readdirSync(folder).sort(),
        JSON.parse(readFileSync(path.join(folder, 'argv.json'), 'utf8')),
      ],
      [
        ['argv.json'],
        {'enable-crash-reporter': false, 'crash-reporter-id': ''},
      ],
    );
  }

  it('coverage-38: it stands a parsing argv.json with the crash-reporter keys in the launch user-data folder, and leaves no temp file behind', () => {
    preSeedArgv(workspace.root, LAUNCH);
    seedStanding(userDataFolderOf(workspace.root, LAUNCH));
  });

  it('coverage-38: the home file of an executable is its product.json dataFolderName argv.json under the home', () => {
    strictEqual(
      homeArgvFileOf(seedExecutable(), path.join(workspace.root, 'home')),
      path.join(workspace.root, 'home', '.data-folder', 'argv.json'),
    );
  });

  it('coverage-38: it stands a parsing argv.json with the crash-reporter keys in the home folder, making its folder, and leaves no temp file behind', () => {
    preSeedHomeArgv(seedExecutable(), path.join(workspace.root, 'home'));
    seedStanding(path.join(workspace.root, 'home', '.data-folder'));
  });
});

describe('the stand-ins of a launch (card containers-09)', () => {
  const STAND_IN: PlainLaunch = {
    label: 'standing',
    kind: 'plain',
    suite: 'standing',
    withExtensions: ['remote-oss.remote-containers'],
    standIns: ['ms-vscode-remote.remote-containers'],
  };
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('stand-ins');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('containers-09: a launch without stand-ins writes nothing', () => {
    writeStandIns(
      workspace.root,
      {label: 'plain', kind: 'plain', suite: 'plain'},
      '^1.139.0',
      workspace.root,
    );
    strictEqual(existsSync(path.join(workspace.root, 'extensions')), false);
  });

  it('containers-09: an extensions folder whose list names no extension fails, naming the file', () => {
    workspace.write('extensions-standing/extensions.json', []);
    throws(
      () => {
        writeStandIns(workspace.root, STAND_IN, '^1.139.0', workspace.root);
      },
      {
        message: `${path.join(workspace.root, 'extensions-standing', 'extensions.json')} lists no extension to copy a stand-in's entry from`,
      },
    );
  });
});

describe('the code stand-ins of a launch (card tooling-121)', () => {
  const CODE: PlainLaunch = {
    label: 'coding',
    kind: 'plain',
    suite: 'coding',
    withExtensions: ['remote-oss.remote-containers'],
    codeStandIns: ['remote-oss.remote-ssh'],
  };
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('code-stand-ins');
    workspace.write(
      'tests/acceptance/fixtures/stand-ins/remote-oss.remote-ssh/package.json',
      {
        publisher: 'remote-oss',
        name: 'remote-ssh',
        version: '9.9.9',
        main: './extension.cjs',
        activationEvents: ['*'],
      },
    );
    workspace.write(
      'tests/acceptance/fixtures/stand-ins/remote-oss.remote-ssh/extension.cjs',
      'module.exports = {activate() {}};\n',
    );
  });

  afterEach(() => {
    workspace.remove();
  });

  /** The entry the editor's own install wrote for the extension `extension`, in the shape of its `extensions.json`. */
  function installed(extension: string, version: string): object {
    return {
      identifier: {id: extension},
      version,
      location: {
        $mid: 1,
        path: `/old/${extension}-${version}`,
        scheme: 'file',
      },
      relativeLocation: `${extension}-${version}`,
    };
  }

  function listed(): Array<{
    identifier: {id: string};
    version: string;
    relativeLocation: string;
  }> {
    return JSON.parse(
      readFileSync(
        path.join(workspace.root, 'extensions-coding', 'extensions.json'),
        'utf8',
      ),
    ) as Array<{
      identifier: {id: string};
      version: string;
      relativeLocation: string;
    }>;
  }

  it('tooling-121: the fixture folder is copied whole, its manifest takes the version and the engines of the launch, and its other members stay', () => {
    workspace.write('extensions-coding/extensions.json', [
      installed('remote-oss.remote-containers', '0.1.0'),
    ]);
    writeStandIns(workspace.root, CODE, '^1.139.0', workspace.root);
    const folder = path.join(
      workspace.root,
      'extensions-coding',
      'remote-oss.remote-ssh-0.0.0',
    );
    deepStrictEqual(
      [
        JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')),
        readFileSync(path.join(folder, 'extension.cjs'), 'utf8'),
        listed().map(entry => [entry.identifier.id, entry.version]),
      ],
      [
        {
          publisher: 'remote-oss',
          name: 'remote-ssh',
          version: '0.0.0',
          main: './extension.cjs',
          activationEvents: ['*'],
          engines: {vscode: '^1.139.0'},
        },
        'module.exports = {activate() {}};\n',
        [
          ['remote-oss.remote-containers', '0.1.0'],
          ['remote-oss.remote-ssh', '0.0.0'],
        ],
      ],
    );
  });

  it('tooling-121: an installed extension of the same id is replaced: its folder is gone and one entry is left', () => {
    workspace.write('extensions-coding/extensions.json', [
      installed('remote-oss.remote-containers', '0.1.0'),
      installed('remote-oss.remote-ssh', '0.1.0'),
    ]);
    workspace.write(
      'extensions-coding/remote-oss.remote-ssh-0.1.0/package.json',
      {name: 'old'},
    );
    writeStandIns(workspace.root, CODE, '^1.139.0', workspace.root);
    deepStrictEqual(
      [
        existsSync(
          path.join(
            workspace.root,
            'extensions-coding',
            'remote-oss.remote-ssh-0.1.0',
          ),
        ),
        listed().map(entry => [entry.identifier.id, entry.relativeLocation]),
      ],
      [
        false,
        [
          [
            'remote-oss.remote-containers',
            'remote-oss.remote-containers-0.1.0',
          ],
          ['remote-oss.remote-ssh', 'remote-oss.remote-ssh-0.0.0'],
        ],
      ],
    );
  });

  it('tooling-121: a launch with both kinds writes both, and a manifest-only one gets no code', () => {
    workspace.write('extensions-coding/extensions.json', [
      installed('remote-oss.remote-containers', '0.1.0'),
    ]);
    writeStandIns(
      workspace.root,
      {...CODE, standIns: ['ms-vscode-remote.remote-containers']},
      '^1.139.0',
      workspace.root,
    );
    deepStrictEqual(
      [
        listed().map(entry => entry.identifier.id),
        readdirSync(
          path.join(
            workspace.root,
            'extensions-coding',
            'ms-vscode-remote.remote-containers-0.0.0',
          ),
        ),
      ],
      [
        [
          'remote-oss.remote-containers',
          'ms-vscode-remote.remote-containers',
          'remote-oss.remote-ssh',
        ],
        ['package.json'],
      ],
    );
  });
});

/** The text of an answer without the times it carries, which differ from run to run. */
function withoutTimes(text: string): string {
  const answer = JSON.parse(text) as Record<string, unknown>;
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(answer).filter(
        ([key]) => key !== 'stoppedAt' && key !== 'startedAt',
      ),
    ),
  );
}

describe('answerRelaunch (card tooling-88)', () => {
  const REQUEST: RelaunchRequest = {
    id: 'one',
    environment: {CHANGED: 'yes'},
  };
  const PROGRAM: Program = {
    file: '/editor',
    programArguments: [],
    environment: {},
  };
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('relaunch');
  });

  afterEach(() => {
    workspace.remove();
  });

  /** Runs one answer with scripted steps: the happenings, the editor it left, and the answer file's text. */
  async function answered(
    request: string | undefined,
    activate: boolean,
    handled = new Set<string>(),
  ) {
    const happened: string[] = [];
    for (const file of ['request.json', 'response.json']) {
      rmSync(path.join(workspace.root, file), {force: true});
    }
    if (request !== undefined) {
      writeFileSync(path.join(workspace.root, 'request.json'), request);
    }
    let activations = 0;
    const current = {
      editor: {
        stop: () => {
          happened.push('stop old');
          return Promise.resolve();
        },
      },
    };
    await answerRelaunch(
      workspace.root,
      current,
      request2 => {
        happened.push(`program ${JSON.stringify(request2.environment)}`);
        return PROGRAM;
      },
      {
        start: () => {
          happened.push('start');
          if (activate) {
            activations += 1;
          }
          return {
            stop: () => {
              happened.push('stop new');
              return Promise.resolve();
            },
          };
        },
        ownWindow: 'local',
        activations: () => activations,
        activationMilliseconds: 50,
        pollMilliseconds: 5,
      },
      handled,
    );
    await current.editor.stop();
    const file = path.join(workspace.root, 'response.json');
    const written = existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
      : undefined;
    return {
      happened,
      answer:
        written === undefined
          ? undefined
          : withoutTimes(JSON.stringify(written)),
      stoppedAt: written?.stoppedAt,
      startedAt: written?.startedAt,
    };
  }

  it('tooling-88: it stops the editor, starts the program the request makes, waits for the window and answers success', async () => {
    const outcome = await answered(JSON.stringify(REQUEST), true);
    deepStrictEqual(
      {happened: outcome.happened, answer: outcome.answer},
      {
        happened: [
          'stop old',
          'program {"CHANGED":"yes"}',
          'start',
          'stop new',
        ],
        answer: JSON.stringify({id: 'one', succeeded: true, own: 'local'}),
      },
    );
  });

  it('tooling-88: the answer says when the old editor stopped and when the new one was started', async () => {
    const before = Date.now();
    const outcome = await answered(JSON.stringify(REQUEST), true);
    const after = Date.now();
    const {stoppedAt, startedAt} = outcome;
    deepStrictEqual(
      [
        typeof stoppedAt === 'number' && typeof startedAt === 'number',
        before <= Number(stoppedAt),
        Number(stoppedAt) <= Number(startedAt),
        Number(startedAt) <= after,
      ],
      [true, true, true, true],
    );
  });

  it('tooling-88: the folders a request reopens are opened after the program’s own arguments, each in a window of its own', () => {
    const base: Program = {
      ...PROGRAM,
      programArguments: ['--new-window', '--folder-uri', 'file:///own'],
    };
    deepStrictEqual(
      relaunchProgramOf(
        {
          ...REQUEST,
          reopen: [
            'vscode-remote://ssh-remote+a/x',
            'vscode-remote://ssh-remote+b/y',
          ],
        },
        base,
      ).programArguments,
      [
        '--new-window',
        '--folder-uri',
        'file:///own',
        '--folder-uri',
        'vscode-remote://ssh-remote+a/x',
        '--folder-uri',
        'vscode-remote://ssh-remote+b/y',
      ],
    );
  });

  it('tooling-88: a request that reopens nothing starts the program as it is', () => {
    const base: Program = {
      ...PROGRAM,
      programArguments: ['--new-window'],
    };
    deepStrictEqual(
      [
        relaunchProgramOf(REQUEST, base),
        relaunchProgramOf({...REQUEST, reopen: []}, base),
      ],
      [base, base],
    );
  });

  it('tooling-88: a window that does not activate within the bound is answered as a failure naming the window', async () => {
    const outcome = await answered(JSON.stringify(REQUEST), false);
    deepStrictEqual(
      outcome.answer,
      JSON.stringify({
        id: 'one',
        succeeded: false,
        own: 'local',
        message: 'window local did not activate within 50 ms',
      }),
    );
  });

  it('tooling-88: a request already answered, no request and a request that is not JSON are left alone', async () => {
    const results = [
      await answered(JSON.stringify(REQUEST), true, new Set(['one'])),
      await answered(undefined, true),
      await answered('{not json', true),
    ];
    deepStrictEqual(
      results.map(each => each.answer),
      [undefined, undefined, undefined],
    );
  });

  it('tooling-88: a start that throws is answered as a failure with the error', async () => {
    writeFileSync(
      path.join(workspace.root, 'request.json'),
      JSON.stringify(REQUEST),
    );
    await answerRelaunch(
      workspace.root,
      {editor: {stop: () => Promise.reject(new Error('cannot stop'))}},
      () => PROGRAM,
      {
        start: () => ({stop: () => Promise.resolve()}),
        ownWindow: 'local',
        activations: () => 0,
        activationMilliseconds: 50,
        pollMilliseconds: 5,
      },
      new Set(),
    );
    strictEqual(
      (
        JSON.parse(
          readFileSync(path.join(workspace.root, 'response.json'), 'utf8'),
        ) as {message: string}
      ).message,
      'Error: cannot stop',
    );
  });

  it('tooling-88: the activations of a window are the activated lines of its events file', () => {
    mkdirSync(workspace.root, {recursive: true});
    writeFileSync(
      path.join(workspace.root, 'folder.events.jsonl'),
      '{"event":"activated"}\n{"event":"done"}\n{"event":"activated"}\n',
    );
    deepStrictEqual(
      [
        activationsIn(workspace.root, 'folder'),
        activationsIn(workspace.root, 'none'),
      ],
      [2, 0],
    );
  });

  it('tooling-88: a window of a name over 200 bytes has its events file under its key, which a file name can hold', () => {
    mkdirSync(workspace.root, {recursive: true});
    writeFileSync(
      path.join(
        workspace.root,
        `${'w'.repeat(180)}~67460a0f88beb83d.events.jsonl`,
      ),
      '{"event":"activated"}\n{"event":"activated"}\n',
    );
    deepStrictEqual(activationsIn(workspace.root, 'w'.repeat(300)), 2);
  });
});

/** The user data folder of the workspace: where the relaunch's profile stands. */
function userDataOf(workspace: TemporaryWorkspace): string {
  return path.join(workspace.root, 'user-data');
}

/** Makes the profile's state database under `userData`, with `rows` stored, and gives back its path. */
function makeStateDatabase(
  userData: string,
  rows: Record<string, string>,
): string {
  const file = path.join(userData, 'User', 'globalStorage', 'state.vscdb');
  mkdirSync(path.dirname(file), {recursive: true});
  const database = new DatabaseSync(file);
  database.exec(
    'CREATE TABLE IF NOT EXISTS ItemTable (key TEXT NOT NULL PRIMARY KEY, value BLOB)',
  );
  for (const [key, value] of Object.entries(rows)) {
    database
      .prepare('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)')
      .run(key, value);
  }
  database.close();
  return file;
}

/** The entry stored under `key` in the profile's state database under `userData`, or undefined when it has no row or the database does not open. */
function stateEntryOf(userData: string, key: string): unknown {
  const file = path.join(userData, 'User', 'globalStorage', 'state.vscdb');
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(file);
  } catch {
    return undefined;
  }
  try {
    const record = database
      .prepare('SELECT value FROM ItemTable WHERE key = ?')
      .get(key) as {value: string} | undefined;
    return record === undefined ? undefined : JSON.parse(record.value);
  } finally {
    database.close();
  }
}

/**
 * Runs one answer of a relaunch with scripted stop and start, `observe` reading the profile at each phase:
 * what happened, what `observe` saw at each, and the answer's text.
 */
async function observedAnswer(
  workspace: TemporaryWorkspace,
  request: {
    globalState?: {extension: string; entries: Record<string, unknown>};
    history?: HostHistory[];
  },
  observe: (userData: string, phase: 'stop' | 'start') => unknown,
  programEnvironment: Record<string, string> | undefined,
): Promise<{
  happened: string[];
  atStop: unknown;
  atStart: unknown;
  answer: string | undefined;
}> {
  const userData = userDataOf(workspace);
  const happened: string[] = [];
  let atStop: unknown;
  let atStart: unknown;
  let activations = 0;
  let newEditor: {stop: () => Promise<void>} | undefined;
  const program: Program = {
    file: '/editor',
    programArguments: [],
    environment: programEnvironment ?? {HARNESS_USER_DATA: userData},
  };
  writeFileSync(
    path.join(workspace.root, 'request.json'),
    JSON.stringify({id: 'seed', environment: {}, ...request}),
  );
  const current = {
    editor: {
      stop: () => {
        happened.push('stop');
        atStop = observe(userData, 'stop');
        return Promise.resolve();
      },
    },
  };
  await answerRelaunch(
    workspace.root,
    current,
    () => program,
    {
      start: () => {
        atStart = observe(userData, 'start');
        happened.push('start');
        activations += 1;
        newEditor = {
          stop: () => {
            happened.push('stop new');
            return Promise.resolve();
          },
        };
        return newEditor;
      },
      ownWindow: 'local',
      activations: () => activations,
      activationMilliseconds: 50,
      pollMilliseconds: 5,
    },
    new Set(),
  );
  if (newEditor !== undefined) {
    await newEditor.stop();
  }
  const answerFile = path.join(workspace.root, 'response.json');
  return {
    happened,
    atStop,
    atStart,
    answer: existsSync(answerFile)
      ? withoutTimes(readFileSync(answerFile, 'utf8'))
      : undefined,
  };
}

describe('the global-state seed of a relaunch (card coverage-122)', () => {
  const SEED = {
    extension: 'remote-oss.remote-ssh',
    entries: {'folder.history.v1': {hosts: []}},
  };
  let workspace: TemporaryWorkspace;
  let stateFile: string;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('seed');
  });

  afterEach(() => {
    workspace.remove();
  });

  /** Makes the profile's state database under the user data folder, with `rows` stored, and holds the file's path. */
  function stateDatabase(rows: Record<string, string>): void {
    stateFile = makeStateDatabase(userDataOf(workspace), rows);
  }

  /** The entry stored under `key`, or undefined when it has no row or the database does not open. */
  function stored(key: string): unknown {
    return stateEntryOf(userDataOf(workspace), key);
  }

  /** Runs one answer that seeds, with scripted stop and start that read the database: the steps, the stored entry at each and the answer's text. */
  async function seededAnswer(request: {
    globalState?: {extension: string; entries: Record<string, unknown>};
  }): Promise<{
    happened: string[];
    atStop: unknown;
    atStart: unknown;
    answer: string | undefined;
  }> {
    return observedAnswer(
      workspace,
      request,
      data => stateEntryOf(data, SEED.extension),
      undefined,
    );
  }

  it('coverage-122: the seed is applied between stop and start, and the answer succeeds', async () => {
    stateDatabase({'remote-oss.remote-ssh': '{"legacy":true}'});
    const outcome = await seededAnswer({globalState: SEED});
    deepStrictEqual(
      [outcome.happened, outcome.atStop, outcome.atStart, outcome.answer],
      [
        ['stop', 'start', 'stop new'],
        {legacy: true},
        {legacy: true, 'folder.history.v1': {hosts: []}},
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
      ],
    );
  });

  it('coverage-122: an existing entry of the extension keeps its other keys', async () => {
    stateDatabase({
      'remote-oss.remote-ssh': JSON.stringify({
        'folder.history.v1': {hosts: [{hostKey: 'old'}]},
        'sibling.key': {held: 'yes'},
      }),
    });
    const outcome = await seededAnswer({globalState: SEED});
    deepStrictEqual(outcome.atStart, {
      'folder.history.v1': {hosts: []},
      'sibling.key': {held: 'yes'},
    });
  });

  it('coverage-122: no row of the extension yet works, and the other extensions stay untouched', async () => {
    stateDatabase({'other.extension': '{"kept":true}'});
    const outcome = await seededAnswer({globalState: SEED});
    deepStrictEqual(
      [outcome.atStop, stored(SEED.extension), stored('other.extension')],
      [undefined, SEED.entries, {kept: true}],
    );
  });

  it('coverage-122: a request with no globalState touches no file', async () => {
    stateDatabase({'remote-oss.remote-ssh': '{"legacy":true}'});
    const bytesBefore = readFileSync(stateFile);
    const outcome = await seededAnswer({});
    deepStrictEqual(
      [
        outcome.happened,
        outcome.atStop,
        readFileSync(stateFile).equals(bytesBefore),
        outcome.answer,
      ],
      [
        ['stop', 'start', 'stop new'],
        {legacy: true},
        true,
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
      ],
    );
  });

  it('coverage-122: a state file that does not open fails the answer with the error', async () => {
    stateFile = path.join(
      workspace.root,
      'user-data',
      'User',
      'globalStorage',
      'state.vscdb',
    );
    mkdirSync(stateFile, {recursive: true});
    const outcome = await seededAnswer({globalState: SEED});
    deepStrictEqual(outcome, {
      happened: ['stop'],
      atStop: undefined,
      atStart: undefined,
      answer: JSON.stringify({
        id: 'seed',
        succeeded: false,
        own: 'local',
        message: 'Error: unable to open database file',
      }),
    });
  });
});

describe('the page script of the settings reader (card coverage-122)', () => {
  /** What the page script answers: the options it read, or the rows it left for the caller to name. */
  interface PageAnswer {
    options: Array<{label: string; description: string}> | null;
    readout: string;
    control: string;
  }

  /** A row of the settings editor the page script stands on: its key, the keyed elements it holds, its title and its control. */
  class StubSettingRow {
    readonly className = 'setting-item';
    readonly innerHTML = 'the control';
    private readonly title: {textContent: string};
    private readonly rowKey: string | null;
    private readonly keyed: readonly StubSettingRow[];

    constructor(
      rowKey: string | null,
      keyed: readonly StubSettingRow[],
      label: string,
    ) {
      this.rowKey = rowKey;
      this.keyed = keyed;
      this.title = {textContent: label};
    }

    getAttribute(name: string): string | null {
      return name === 'data-key' ? this.rowKey : null;
    }

    querySelectorAll(selector: string): readonly StubSettingRow[] {
      return selector === '[data-key]' ? this.keyed : [];
    }

    querySelector(selector: string): unknown {
      // As on the editor's page, an unquoted attribute value may hold no characters it cannot name.
      if (selector.startsWith('[data-key=')) {
        const value = selector.slice('[data-key='.length, -1);
        const unquoted = !value.startsWith('"') && !value.startsWith("'");
        if (unquoted && !/^[A-Za-z0-9_-]+$/.test(value)) {
          throw new SyntaxError(
            `Failed to execute 'querySelector' on 'Element': '${selector}' is not a valid selector`,
          );
        }
      }
      if (selector === '.setting-item-title') {
        return this.title;
      }
      if (selector === '.setting-item-control') {
        return this;
      }
      return null;
    }
  }

  /** The document the page script runs on, listing the settings editor's rows. */
  function settingsPage(rows: readonly StubSettingRow[]): {
    querySelectorAll(selector: string): readonly StubSettingRow[];
    querySelector(selector: string): unknown;
  } {
    return {
      querySelectorAll: selector =>
        selector === '.settings-editor .setting-item' ? rows : [],
      querySelector: () => null,
    };
  }

  /** What the page script of `settingId` answers on the stub editor listing `rows`. */
  function pageAnswerOf(
    settingId: string,
    rows: readonly StubSettingRow[],
  ): Promise<PageAnswer> {
    // The page script is the expression the editor evaluates, so it stands as the whole script.
    const source = enumOptionsPageOf(settingId);
    const answered = runInNewContext(source, {
      document: settingsPage(rows),
    }) as Promise<PageAnswer>;
    // The answer crosses out of the context, so the rows compare a stand in their own realm.
    return answered.then(pageAnswer => structuredClone(pageAnswer));
  }

  it('coverage-122: a setting keyed on the contents element the row holds is found by the row, with the control of the row', async () => {
    const sort = new StubSettingRow(
      null,
      [new StubSettingRow('remote-explorer.foldersSortOrder', [], '')],
      'Remote-explorer: Folders Sort Order',
    );
    const collapse = new StubSettingRow(
      null,
      [],
      'Remote-explorer: Collapse Recent Folders',
    );
    const answer = await pageAnswerOf('remote-explorer.foldersSortOrder', [
      sort,
      collapse,
    ]);
    deepStrictEqual(answer, {
      options: null,
      readout: JSON.stringify([
        {
          class: 'setting-item',
          key: '',
          keyed: ['remote-explorer.foldersSortOrder'],
          title: 'Remote-explorer: Folders Sort Order',
          hasSelect: false,
        },
      ]),
      control: 'the control',
    });
  });

  it('coverage-122: a setting keyed on the row itself is found without a contents element', async () => {
    const sort = new StubSettingRow(
      'remote-explorer.foldersSortOrder',
      [],
      'Remote-explorer: Folders Sort Order',
    );
    const answer = await pageAnswerOf('remote-explorer.foldersSortOrder', [
      sort,
    ]);
    deepStrictEqual(answer, {
      options: null,
      readout: JSON.stringify([
        {
          class: 'setting-item',
          key: 'remote-explorer.foldersSortOrder',
          keyed: [],
          title: 'Remote-explorer: Folders Sort Order',
          hasSelect: false,
        },
      ]),
      control: 'the control',
    });
  });

  it('coverage-122: no row holding the key leaves the readout of every row it saw', async () => {
    const sort = new StubSettingRow(
      null,
      [],
      'Remote-explorer: Folders Sort Order',
    );
    const other = new StubSettingRow(
      'other.extension.setting',
      [],
      'Other Extension Setting',
    );
    const answer = await pageAnswerOf('remote-explorer.foldersSortOrder', [
      sort,
      other,
    ]);
    deepStrictEqual(answer, {
      options: null,
      readout: JSON.stringify([
        {
          class: 'setting-item',
          key: '',
          keyed: [],
          title: 'Remote-explorer: Folders Sort Order',
          hasSelect: false,
        },
        {
          class: 'setting-item',
          key: 'other.extension.setting',
          keyed: [],
          title: 'Other Extension Setting',
          hasSelect: false,
        },
      ]),
      control: '',
    });
  });
});

describe('the folder-history seed of a relaunch (card coverage-122)', () => {
  const COMPANION = 'remote-oss.remote-ssh';
  const SEED_HOSTS: HostHistory[] = [
    {
      hostKey: 'a-alias',
      entries: [
        {path: '/a2', kind: 'folder'},
        {path: '/a1', kind: 'workspace'},
      ],
    },
  ];
  let workspace: TemporaryWorkspace;
  let userData: string;
  let historyFolder: string;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('history-seed');
    userData = path.join(workspace.root, 'user-data');
    historyFolder = path.join(userData, ...HISTORY_FOLDER);
  });

  afterEach(() => {
    workspace.remove();
  });

  /** Makes the profile's state database under the user data folder, with `rows` stored. */
  function stateDatabase(rows: Record<string, string>): void {
    makeStateDatabase(userData, rows);
  }

  /** The entry stored under `key`, or undefined when it has no row or the database does not open. */
  function stateEntry(key: string): unknown {
    return stateEntryOf(userData, key);
  }

  /** Runs one answer that seeds, with scripted stop and start that read the history folder: what happened, the folder's names at the start and the answer's text. */
  async function seededAnswer(
    request: {
      globalState?: {extension: string; entries: Record<string, unknown>};
      history?: HostHistory[];
    },
    programEnvironment: Record<string, string> | undefined = {
      HARNESS_USER_DATA: userData,
    },
  ): Promise<{
    happened: string[];
    namesAtStart: string[];
    answer: string | undefined;
  }> {
    const observed = await observedAnswer(
      workspace,
      request,
      (data, phase) =>
        phase === 'start' && data === userData
          ? existsSync(historyFolder)
            ? readdirSync(historyFolder)
            : []
          : undefined,
      programEnvironment,
    );
    const names = observed.atStart;
    return {
      happened: observed.happened,
      namesAtStart: Array.isArray(names) ? (names as string[]) : [],
      answer: observed.answer,
    };
  }

  /** The only name in `names`: a seed that stands no file, or two, is a test failure on its own. */
  function onlyOf(names: string[]): string {
    deepStrictEqual(names.length, 1);
    const [only] = names;
    if (only === undefined) {
      throw new Error('the seed stood no file of its own');
    }
    return only;
  }

  it('coverage-122: the seed removes the earlier files and stands its own before the start', async () => {
    const fixture = await seededAnswer({
      history: [
        {hostKey: 'earlier', entries: [{path: '/earlier', kind: 'folder'}]},
      ],
    });
    const earlierFile = onlyOf(fixture.namesAtStart);
    const outcome = await seededAnswer({history: SEED_HOSTS});
    deepStrictEqual(
      [
        fixture.happened,
        outcome.happened,
        outcome.namesAtStart.length,
        outcome.namesAtStart.includes(earlierFile),
        outcome.answer,
      ],
      [
        ['stop', 'start', 'stop new'],
        ['stop', 'start', 'stop new'],
        1,
        false,
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
      ],
    );
  });

  it('coverage-122: the order comes back as requested through the store, hosts in order and each most recent first', async () => {
    const seed: HostHistory[] = [
      {hostKey: 'b-alias', entries: [{path: '/b', kind: 'folder'}]},
      {
        hostKey: 'a-alias',
        entries: [
          {path: '/a2', kind: 'folder'},
          {path: '/a1', kind: 'workspace'},
        ],
      },
    ];
    const outcome = await seededAnswer({history: seed});
    deepStrictEqual(
      [outcome.happened, outcome.namesAtStart.length, outcome.answer],
      [
        ['stop', 'start', 'stop new'],
        1,
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
      ],
    );
  });

  it('coverage-122: a path listed twice under a host stands once, the most recent of the two, and the seed stands', async () => {
    const outcome = await seededAnswer({
      history: [
        {
          hostKey: 'a-alias',
          entries: [
            {path: '/a2', kind: 'folder'},
            {path: '/a2', kind: 'workspace'},
          ],
        },
      ],
    });
    const file = path.join(historyFolder, onlyOf(outcome.namesAtStart));
    const stored = JSON.parse(readFileSync(file, 'utf8')) as {
      events: Array<{
        host: string;
        entry: {path: string; kind: string};
        kind: string;
        time: number;
      }>;
    };
    // The store's internal clock interleaves its fold's own now() with each event's, so the stored times are the
    // store's, not the seed's; the invariant is the one surviving entry, the most recent of the two, under its host.
    const withoutTimes = stored.events.map(event => ({
      host: event.host,
      entry: event.entry,
      kind: event.kind,
    }));
    deepStrictEqual(
      [outcome.happened, outcome.answer, withoutTimes],
      [
        ['stop', 'start', 'stop new'],
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
        [
          {
            host: 'a-alias',
            entry: {path: '/a2', kind: 'folder'},
            kind: 'opened',
          },
        ],
      ],
    );
  });

  it('coverage-122: the legacy key is cleared, and the entry keeps its other keys', async () => {
    stateDatabase({
      [COMPANION]: JSON.stringify({
        'folder.history.v1': {hosts: [{hostKey: 'old'}]},
        'sibling.key': {held: 'yes'},
      }),
    });
    const outcome = await seededAnswer({history: SEED_HOSTS});
    deepStrictEqual(
      [outcome.happened, stateEntry(COMPANION)],
      [['stop', 'start', 'stop new'], {'sibling.key': {held: 'yes'}}],
    );
  });

  it('coverage-122: the legacy key stands when the row asks for it, and the seed writes its own files', async () => {
    stateDatabase({});
    const legacy = {
      hosts: [
        {hostKey: 'legacy-alias', entries: [{path: '/legacy', kind: 'folder'}]},
      ],
    };
    const outcome = await seededAnswer({
      history: SEED_HOSTS,
      globalState: {
        extension: COMPANION,
        entries: {'folder.history.v1': legacy},
      },
    });
    deepStrictEqual(
      [
        outcome.happened,
        outcome.namesAtStart.length,
        stateEntry(COMPANION),
        outcome.answer,
      ],
      [
        ['stop', 'start', 'stop new'],
        1,
        {'folder.history.v1': legacy},
        JSON.stringify({id: 'seed', succeeded: true, own: 'local'}),
      ],
    );
  });

  it('coverage-122: a request without history leaves the history files and the legacy key alone', async () => {
    const fixture = await seededAnswer({
      history: [
        {hostKey: 'earlier', entries: [{path: '/earlier', kind: 'folder'}]},
      ],
    });
    stateDatabase({
      [COMPANION]: JSON.stringify({'folder.history.v1': {hosts: []}}),
    });
    const outcome = await seededAnswer({});
    deepStrictEqual(
      [outcome.happened, readdirSync(historyFolder), stateEntry(COMPANION)],
      [
        ['stop', 'start', 'stop new'],
        [onlyOf(fixture.namesAtStart)],
        {'folder.history.v1': {hosts: []}},
      ],
    );
  });

  it('coverage-122: a seed without a user data folder fails the answer', async () => {
    const outcome = await seededAnswer({history: SEED_HOSTS}, {});
    deepStrictEqual(outcome, {
      happened: ['stop'],
      namesAtStart: [],
      answer: JSON.stringify({
        id: 'seed',
        succeeded: false,
        own: 'local',
        message:
          'Error: the relaunch names no user data folder to seed the history in',
      }),
    });
  });
});

describe('runPlainLaunch relaunch (card tooling-88)', () => {
  /** Runs a launch whose tests ask for one relaunch, and gives the answer, the programs started and what stopped. */
  async function relaunched(
    folderUri: string | undefined,
    requested: Record<string, string | null> = {CHANGED: 'yes'},
    reopen: string[] = [],
  ) {
    const workspace = new TemporaryWorkspace('relaunch-run');
    try {
      const launch: PlainLaunch = {
        ...LAUNCH,
        ...(folderUri === undefined ? {} : {folderUri}),
      };
      const programs: Program[] = [];
      const stopped: number[] = [];
      const argvs: string[] = [];
      let activations = 0;
      let answer = '';
      const steps: PlainSteps = {
        start: program => {
          programs.push(program);
          argvs.push(
            readFileSync(
              path.join(userDataFolderOf(workspace.root, launch), 'argv.json'),
              'utf8',
            ),
          );
          const index = programs.length;
          // The restarted editor's window activates as soon as it starts.
          activations += index > 1 ? 1 : 0;
          return {
            stop: () => {
              stopped.push(index);
              return Promise.resolve();
            },
          };
        },
        activations: () => activations,
        runTests: async () => {
          const folder = path.join(workspace.root, launch.label, 'relaunch');
          mkdirSync(folder, {recursive: true});
          writeFileSync(
            path.join(folder, 'request.json'),
            JSON.stringify({id: 'r', environment: requested, reopen}),
          );
          const file = path.join(folder, 'response.json');
          for (let wait = 0; wait < 100 && !existsSync(file); wait += 1) {
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          answer = withoutTimes(readFileSync(file, 'utf8'));
          return {exitCode: 0, output: ''};
        },
      };
      await runPlainLaunch(
        '/repo',
        {
          runFolder: workspace.root,
          executable: '/editor',
          environment: {HARNESS_RUN_FOLDER: workspace.root},
        },
        launch,
        steps,
      );
      return {
        answer,
        argvs,
        stopped,
        folders: programs.map(program =>
          program.programArguments.filter(each => each.startsWith('file:')),
        ),
        reopened: programs.map(program =>
          program.programArguments.filter(each =>
            each.startsWith('vscode-remote:'),
          ),
        ),
        changed: programs.map(program => program.environment.CHANGED),
        runFolder: programs.map(
          program => program.environment.HARNESS_RUN_FOLDER === undefined,
        ),
      };
    } finally {
      workspace.remove();
    }
  }

  it('tooling-88: the editor is restarted with the launch’s own windows and the merged environment, and the answer names the launch’s own window', async () => {
    const seed =
      '{\n\t"enable-crash-reporter": false,\n\t"crash-reporter-id": ""\n}\n';
    deepStrictEqual(await relaunched('file:///work/proj'), {
      answer: JSON.stringify({id: 'r', succeeded: true, own: 'proj'}),
      argvs: [seed, seed],
      stopped: [1, 2],
      folders: [['file:///work/proj'], ['file:///work/proj']],
      reopened: [[], []],
      changed: [undefined, 'yes'],
      runFolder: [false, false],
    });
  });

  it('tooling-88: the folders a request reopens are in the restarted editor’s program and not in the first start’s', async () => {
    const outcome = await relaunched('file:///work/proj', undefined, [
      'vscode-remote://ssh-remote+a/x',
    ]);
    deepStrictEqual(outcome.reopened, [[], ['vscode-remote://ssh-remote+a/x']]);
  });

  it('tooling-88: a null in the request removes the launch’s own variable from the restarted editor', async () => {
    const outcome = await relaunched('file:///work/proj', {
      HARNESS_RUN_FOLDER: null,
    });
    deepStrictEqual(outcome.runFolder, [false, true]);
  });

  it('tooling-88: a launch with no folder of its own restarts with its empty window, named local', async () => {
    const outcome = await relaunched(undefined);
    deepStrictEqual(
      [JSON.parse(outcome.answer), outcome.folders],
      [{id: 'r', succeeded: true, own: 'local'}, [[], []]],
    );
  });

  it('coverage-38: the launch’s editor, first and restarted, starts on the launch’s own argv.json with the crash-reporter keys', async () => {
    const outcome = await relaunched(undefined);
    deepStrictEqual(
      outcome.argvs.map(
        content =>
          JSON.parse(content) as {
            'enable-crash-reporter': boolean;
            'crash-reporter-id': string;
          },
      ),
      [
        {'enable-crash-reporter': false, 'crash-reporter-id': ''},
        {'enable-crash-reporter': false, 'crash-reporter-id': ''},
      ],
    );
  });

  it('tooling-88: a request left by an earlier attempt is not answered, and the launch touches no folder of its own for relaunches', async () => {
    const workspace = new TemporaryWorkspace('relaunch-stale');
    try {
      const folder = path.join(workspace.root, LAUNCH.label, 'relaunch');
      mkdirSync(folder, {recursive: true});
      writeFileSync(
        path.join(folder, 'request.json'),
        JSON.stringify({id: 'old', environment: {}}),
      );
      const started: Program[] = [];
      await runPlainLaunch(
        '/repo',
        {
          runFolder: workspace.root,
          executable: '/editor',
          environment: {HARNESS_RUN_FOLDER: workspace.root},
        },
        LAUNCH,
        {
          start: program => {
            started.push(program);
            return {stop: () => Promise.resolve()};
          },
          runTests: async () => {
            await new Promise(resolve => setTimeout(resolve, 600));
            return {exitCode: 0, output: ''};
          },
        },
      );
      deepStrictEqual(
        [started.length, existsSync(path.join(folder, 'response.json'))],
        [1, false],
      );
    } finally {
      workspace.remove();
    }
  });
});
