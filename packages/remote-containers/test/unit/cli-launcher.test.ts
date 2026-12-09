import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {buildArgumentsOf} from '../../src/cli-bin/build-arguments.ts';
import {
  BUILD_HELP_TEXT,
  OPEN_HELP_TEXT,
  topHelpOf,
} from '../../src/cli-bin/launcher-help.ts';
import {type LauncherPorts, runLauncher} from '../../src/cli-bin/launcher.ts';

describe('the build surface of the launcher (card containers-211)', () => {
  it('F-1201 AC-38 (c211-build-folder): the positional folder, or --workspace-folder when both are given, becomes --workspace-folder', () => {
    deepStrictEqual(
      [
        buildArgumentsOf(['real']),
        buildArgumentsOf(['real', '--workspace-folder', 'other']),
        buildArgumentsOf(['--workspace-folder=other', 'real']),
        buildArgumentsOf([]),
      ],
      [
        {kind: 'build', forwarded: ['--workspace-folder', 'real']},
        {kind: 'build', forwarded: ['--workspace-folder', 'other']},
        {kind: 'build', forwarded: ['--workspace-folder', 'other']},
        {kind: 'build', forwarded: []},
      ],
    );
  });

  it('F-1201 AC-38 (c211-build-verbose): --verbose is debug output unless --log-level is given, and --disable-telemetry is accepted and dropped', () => {
    deepStrictEqual(
      [
        buildArgumentsOf(['--verbose', '--disable-telemetry']),
        buildArgumentsOf(['--verbose', '--log-level', 'trace']),
        buildArgumentsOf(['--log-level=info', '--verbose']),
      ],
      [
        {kind: 'build', forwarded: ['--log-level', 'debug']},
        {kind: 'build', forwarded: ['--log-level', 'trace']},
        {kind: 'build', forwarded: ['--log-level=info']},
      ],
    );
  });

  it('F-1201 AC-38 (c211-build-options-part): the options of the list pass on, valued ones with their value and flags alone', () => {
    deepStrictEqual(
      buildArgumentsOf([
        '--no-cache',
        '--image-name',
        'img',
        '--push',
        '--buildkit=never',
      ]),
      {
        kind: 'build',
        forwarded: [
          '--no-cache',
          '--image-name',
          'img',
          '--push',
          '--buildkit=never',
        ],
      },
    );
  });

  it('F-1201 AC-39, 7.E5: an option outside the list, or a second folder, is unknown by its name, and --help is the help', () => {
    deepStrictEqual(
      [
        buildArgumentsOf(['--label', 'a=b']),
        buildArgumentsOf(['--output=x']),
        buildArgumentsOf(['one', 'two']),
        buildArgumentsOf(['-h']),
        buildArgumentsOf(['--help']),
      ],
      [
        {kind: 'unknown', argument: 'label'},
        {kind: 'unknown', argument: 'output'},
        {kind: 'unknown', argument: 'two'},
        {kind: 'help'},
        {kind: 'help'},
      ],
    );
  });

  it('F-1201 AC-38 (c211-build-missing-value-part): an option that takes a value and gets none is named', () => {
    deepStrictEqual(buildArgumentsOf(['--config']), {
      kind: 'missing',
      option: 'config',
    });
  });
});

describe('the help of the launcher (card containers-211)', () => {
  it('F-1201 AC-31: the help of open names the positional with its default, --disable-telemetry and --config with their texts', () => {
    deepStrictEqual(
      [
        OPEN_HELP_TEXT.startsWith(
          'devcontainer open [path]\n\nOpen a dev container in VS Code\n',
        ),
        OPEN_HELP_TEXT.includes('path to project folder'),
        OPEN_HELP_TEXT.includes('[default: "."]'),
        lineOfOption('--disable-telemetry')?.endsWith(
          'Disable telemetry  [boolean] [default: false]',
        ),
        lineOfOption('--config')?.endsWith(
          'devcontainer.json path. The default is to use .devcontainer/devcontainer.json or, if that does not exist, .devcontainer.json in the workspace folder.  [string]',
        ),
      ],
      [true, true, true, true, true],
    );
  });

  it('F-1201 AC-38 (c211-build-help): the help of build names its texts and lists the options in order, the open CLI’s newer ones absent', () => {
    const names = [
      ...BUILD_HELP_TEXT.matchAll(/^ {2}(-h, --help|--[a-z-]+)/gm),
    ].map(each => each[1]);
    deepStrictEqual(
      [
        BUILD_HELP_TEXT.includes(
          'path to folder containing .devcontainer to build',
        ),
        BUILD_HELP_TEXT.includes('Run build with increased log level'),
        names,
      ],
      [
        true,
        true,
        [
          '-h, --help',
          '--disable-telemetry',
          '--verbose',
          '--user-data-folder',
          '--docker-path',
          '--docker-compose-path',
          '--workspace-folder',
          '--config',
          '--log-level',
          '--log-format',
          '--no-cache',
          '--image-name',
          '--cache-from',
          '--buildkit',
          '--platform',
          '--push',
        ],
      ],
    );
  });

  it('F-1201 AC-31: the top help lists open first among the CLI’s commands and ends with the CLI’s version and the install folder; a help with no command list is kept', () => {
    const cliHelp =
      'devcontainer <command>\n\nCommands:\n  devcontainer up  Create\n\nOptions:\n  --help\n';
    deepStrictEqual(
      [
        topHelpOf(cliHelp, '0.89.0', '/ext'),
        topHelpOf('plain\n', '0.89.0', '/ext'),
      ],
      [
        'devcontainer <command>\n\nCommands:\n  devcontainer open [path]          Open a dev container in VS Code\n  devcontainer up  Create\n\nOptions:\n  --help\n\ndevcontainer@0.89.0 /ext\n',
        'plain\n\ndevcontainer@0.89.0 /ext\n',
      ],
    );
  });
});

/** The line of the help of `open` that names `option`: the text also holds the positional's notes and -h. */
function lineOfOption(option: string): string | undefined {
  return OPEN_HELP_TEXT.split('\n').find(line => line.includes(option));
}

/** A launcher over a machine in memory, and what it did. */
function launcherOf(
  files: Readonly<Record<string, string>> = {},
  folders: readonly string[] = [],
  current = '/work',
) {
  const printed: string[] = [];
  const complaints: string[] = [];
  const cliCalls: string[][] = [];
  const launched: string[] = [];
  const ports: LauncherPorts = {
    current,
    flavor: path.posix,
    environment: {},
    kindOf: target =>
      Promise.resolve(
        folders.includes(target)
          ? 'folder'
          : target in files
            ? 'file'
            : 'missing',
      ),
    readText: file => Promise.resolve(files[file]),
    extensionPath: '/ext',
    elapsed: () => 12,
    system: {
      nodeVersion: 'v24.1.0',
      platform: 'linux',
      release: '7.2.15',
      arch: 'x64',
    },
    stdout: text => printed.push(text),
    stderr: text => complaints.push(text),
    cliOutput: argv =>
      Promise.resolve(
        argv[0] === '--version' ? '0.89.0\n' : 'Commands:\n  devcontainer up\n',
      ),
    runCli: argv => {
      cliCalls.push([...argv]);
      return Promise.resolve(argv[0] === 'fails' ? 3 : 0);
    },
    launchEditor: address => launched.push(address),
  };
  return {ports, printed, complaints, cliCalls, launched};
}

const PROJECT = '/work/proj';
const CONFIG = `${PROJECT}/.devcontainer/devcontainer.json`;
/** The banner line `open` prints to stderr for the machine of `launcherOf`. */
const BANNER =
  '\u001b[1m[12 ms] @devcontainers/cli 0.89.0. Node.js v24.1.0. linux 7.2.15 x64.\u001b[22m\n';

/** An address with the hex of its authority replaced, so a row compares what is around it. */
function maskedOf(address: string): string {
  return address.replace(/dev-container%2B[0-9a-f]+/, 'dev-container%2B<hex>');
}

/** What the hex of an address's authority holds: the folder, or the JSON of the folder and the configuration file. */
function payloadOf(address: string): string {
  return Buffer.from(
    /dev-container%2B([0-9a-f]+)/.exec(address)?.[1] ?? '',
    'hex',
  ).toString('utf8');
}

/** What `open` of the folder `folder`, which holds a valid default configuration, did. */
async function openedFolder(folder: string): Promise<{
  status: number;
  complaints: string[];
  cliCalls: string[][];
  payloads: string[];
  addresses: string[];
}> {
  const session = launcherOf(
    {[`${folder}/.devcontainer/devcontainer.json`]: '{}'},
    [folder],
  );
  const status = await runLauncher(
    ['open', path.posix.basename(folder)],
    session.ports,
  );
  return {
    status,
    complaints: session.complaints,
    cliCalls: session.cliCalls,
    payloads: session.launched.map(payloadOf),
    addresses: session.launched.map(maskedOf),
  };
}

/** The configuration `--config` names in the rows of the other configuration file. */
const OTHER = `${PROJECT}/other.json`;

describe('the launcher’s commands (card containers-211)', () => {
  it('F-1201 AC-32 (c211-open-launcher-part): open prints one banner line and launches the editor on the folder’s address, exiting 0', async () => {
    const session = launcherOf({[CONFIG]: '{}'}, [PROJECT]);
    const status = await runLauncher(['open', 'proj'], session.ports);
    deepStrictEqual(
      [
        status,
        session.complaints,
        session.launched.map(maskedOf),
        session.cliCalls,
      ],
      [
        0,
        [BANNER],
        ['vscode-remote://dev-container%2B<hex>/workspaces/proj'],
        [],
      ],
    );
  });

  it('F-1201 AC-32 (c211-open-inside): open with no path, run inside the folder, prints one banner line and launches the editor on that folder’s address, exiting 0', async () => {
    const session = launcherOf({[CONFIG]: '{}'}, [PROJECT], PROJECT);
    const status = await runLauncher(['open'], session.ports);
    deepStrictEqual(
      [
        status,
        session.complaints,
        session.launched.map(maskedOf),
        session.launched.map(payloadOf),
        session.cliCalls,
      ],
      [
        0,
        [BANNER],
        ['vscode-remote://dev-container%2B<hex>/workspaces/proj'],
        [PROJECT],
        [],
      ],
    );
  });

  it('F-1201 AC-33 (c211-config-substituted): --config naming another file takes that file’s workspaceFolder, substituted', async () => {
    const session = launcherOf(
      {
        [CONFIG]: '{}',
        [OTHER]: '{"workspaceFolder": "/w/${localWorkspaceFolderBasename}"}',
      },
      [PROJECT],
    );
    const status = await runLauncher(
      ['open', 'proj', '--config', 'proj/other.json'],
      session.ports,
    );
    deepStrictEqual(
      [
        status,
        session.complaints,
        session.launched.map(maskedOf),
        session.cliCalls,
      ],
      [0, [BANNER], ['vscode-remote://dev-container%2B<hex>/w/proj'], []],
    );
  });

  it('F-1201 AC-33 (c211-config-none): --config naming a file without workspaceFolder gives /workspaces/<name>', async () => {
    const session = launcherOf({[CONFIG]: '{}', [OTHER]: '{"image": "x"}'}, [
      PROJECT,
    ]);
    const status = await runLauncher(
      ['open', 'proj', '--config', 'proj/other.json'],
      session.ports,
    );
    deepStrictEqual(
      [status, session.launched.map(maskedOf), session.cliCalls],
      [0, ['vscode-remote://dev-container%2B<hex>/workspaces/proj'], []],
    );
  });

  it('F-1201 AC-33 (c211-config-compose): --config naming a Compose file gives /', async () => {
    const session = launcherOf(
      {
        [CONFIG]: '{}',
        [OTHER]: '{"dockerComposeFile": "c.yml", "service": "app"}',
      },
      [PROJECT],
    );
    const status = await runLauncher(
      ['open', 'proj', '--config', 'proj/other.json'],
      session.ports,
    );
    deepStrictEqual(
      [status, session.launched.map(maskedOf), session.cliCalls],
      [0, ['vscode-remote://dev-container%2B<hex>/'], []],
    );
  });

  it('F-1201 AC-42 (c211-compose-config): a default Compose configuration with --config naming it gives /', async () => {
    const session = launcherOf(
      {[CONFIG]: '{"dockerComposeFile": "c.yml", "service": "app"}'},
      [PROJECT],
    );
    const status = await runLauncher(
      ['open', 'proj', '--config', 'proj/.devcontainer/devcontainer.json'],
      session.ports,
    );
    deepStrictEqual(
      [status, session.launched.map(maskedOf), session.cliCalls],
      [0, ['vscode-remote://dev-container%2B<hex>/'], []],
    );
  });

  it('F-1201 AC-34 (c211-config-launcher-part): open with an existing --config exits 0 and launches with hostPath and configFile', async () => {
    const session = launcherOf({[CONFIG]: '{}', [OTHER]: '{}'}, [PROJECT]);
    const status = await runLauncher(
      ['open', 'proj', '--config', 'proj/other.json'],
      session.ports,
    );
    deepStrictEqual(
      [
        status,
        session.launched.map(
          address => JSON.parse(payloadOf(address)) as unknown,
        ),
      ],
      [
        0,
        [
          {
            hostPath: PROJECT,
            configFile: {$mid: 1, path: OTHER, scheme: 'file'},
          },
        ],
      ],
    );
  });

  it('F-1201 AC-46 (c211-folder-space): a folder with a space or a $ prints the banner, exits 0, calls no CLI, and keeps the full path', async () => {
    deepStrictEqual(
      [
        await openedFolder('/work/sp ace'),
        await openedFolder('/work/dollar$x'),
      ],
      [
        {
          status: 0,
          complaints: [BANNER],
          cliCalls: [],
          payloads: ['/work/sp ace'],
          addresses: [
            'vscode-remote://dev-container%2B<hex>/workspaces/sp%20ace',
          ],
        },
        {
          status: 0,
          complaints: [BANNER],
          cliCalls: [],
          payloads: ['/work/dollar$x'],
          addresses: [
            'vscode-remote://dev-container%2B<hex>/workspaces/dollar%24x',
          ],
        },
      ],
    );
  });

  it('F-1201 AC-46 (c211-workspace-space): a configuration whose workspaceFolder has a space or a $ prints the banner, exits 0, calls no CLI, and launches on the full path, percent-encoded', async () => {
    const session = launcherOf({[CONFIG]: '{"workspaceFolder": "/w/a b$c"}'}, [
      PROJECT,
    ]);
    const status = await runLauncher(['open', 'proj'], session.ports);
    deepStrictEqual(
      [
        status,
        session.complaints,
        session.launched.map(maskedOf),
        session.launched.map(payloadOf),
        session.cliCalls,
      ],
      [
        0,
        [BANNER],
        ['vscode-remote://dev-container%2B<hex>/w/a%20b%24c'],
        [PROJECT],
        [],
      ],
    );
  });

  it('F-1201 AC-47 (c211-folder-quote): a folder named with a single or a double quote does not crash, calls no CLI, and is launched on its address', async () => {
    const outcomes = [
      await openedFolder("/work/sq'uote"),
      await openedFolder('/work/dq"uote'),
    ];
    deepStrictEqual(
      outcomes.map(outcome => [
        outcome.status,
        outcome.complaints,
        outcome.cliCalls,
        outcome.payloads,
        outcome.addresses,
      ]),
      [
        [
          0,
          [BANNER],
          [],
          ["/work/sq'uote"],
          ["vscode-remote://dev-container%2B<hex>/workspaces/sq'uote"],
        ],
        [
          0,
          [BANNER],
          [],
          ['/work/dq"uote'],
          ['vscode-remote://dev-container%2B<hex>/workspaces/dq%22uote'],
        ],
      ],
    );
  });

  it('F-1201 AC-48 (c211-workspace-file-part): open of a .code-workspace file beside .devcontainer prints the banner, exits 0 and opens the folder it is in', async () => {
    const session = launcherOf(
      {
        '/work/ws/.devcontainer/devcontainer.json': '{}',
        '/work/ws/ws.code-workspace': '{"folders": []}',
      },
      ['/work/ws'],
    );
    const status = await runLauncher(
      ['open', 'ws/ws.code-workspace'],
      session.ports,
    );
    deepStrictEqual(
      [
        status,
        session.complaints,
        session.launched.map(payloadOf),
        session.cliCalls,
      ],
      [0, [BANNER], ['/work/ws'], []],
    );
  });

  it('F-1201 AC-35, AC-44 (c211-refused-no-cli): an open that is refused, for each of a folder with no configuration, an empty one, an invalid one, a path that does not exist and a file that is no workspace file, names the folder or file on stderr, exits 1, launches nothing and calls no CLI', async () => {
    const refusals = [];
    for (const [files, argument] of [
      [{}, 'proj'],
      [{[CONFIG]: ''}, 'proj'],
      [{[CONFIG]: '{"workspaceFolder": "/x"'}, 'proj'],
      [{}, 'gone'],
      [{'/work/notes.txt': 'x'}, 'notes.txt'],
    ] as const) {
      const session = launcherOf(files, [PROJECT]);
      refusals.push([
        await runLauncher(['open', argument], session.ports),
        session.complaints,
        session.launched,
        session.cliCalls,
      ]);
    }
    deepStrictEqual(refusals, [
      [1, ['/work/proj has no dev container configuration file\n'], [], []],
      [
        1,
        ['/work/proj/.devcontainer/devcontainer.json holds no configuration\n'],
        [],
        [],
      ],
      [
        1,
        [
          '/work/proj/.devcontainer/devcontainer.json is not valid JSON with comments\n',
        ],
        [],
        [],
      ],
      [1, ['/work/gone does not exist\n'], [], []],
      [
        1,
        ['/work/notes.txt is neither a folder nor a .code-workspace file\n'],
        [],
        [],
      ],
    ]);
  });

  it('F-1201 AC-49: open with a second positional argument prints "Unknown argument" and then the help, exits 1 and launches nothing; --help and a missing --config value are told too', async () => {
    const session = launcherOf({[CONFIG]: '{}'}, [PROJECT]);
    const statuses = [
      await runLauncher(['open', 'proj', 'trail'], session.ports),
      await runLauncher(['open', '--help'], session.ports),
      await runLauncher(['open', 'proj', '--config'], session.ports),
    ];
    deepStrictEqual(
      [
        statuses,
        session.complaints,
        session.printed,
        session.launched,
        session.cliCalls,
      ],
      [
        [1, 0, 1],
        [
          `Unknown argument: trail\n${OPEN_HELP_TEXT}`,
          `${OPEN_HELP_TEXT}\nNot enough arguments following: config\n`,
        ],
        [OPEN_HELP_TEXT],
        [],
        [],
      ],
    );
  });

  it('F-1201 AC-49: open with an unknown option, not a second argument, keeps the help first and then Unknown argument, exits 1 and launches nothing', async () => {
    const session = launcherOf({[CONFIG]: '{}'}, [PROJECT]);
    const status = await runLauncher(['open', 'proj', '--foo'], session.ports);
    deepStrictEqual(
      [status, session.complaints, session.launched, session.cliCalls],
      [1, [`${OPEN_HELP_TEXT}\nUnknown argument: foo\n`], [], []],
    );
  });

  it('F-1201 AC-38 (c211-build-bare-part): a bare build forwards no folder, so the CLI builds its own current directory', async () => {
    const session = launcherOf({}, [], '/work/proj');
    const status = await runLauncher(['build'], session.ports);
    deepStrictEqual([status, session.cliCalls], [0, [['build']]]);
  });

  it('F-1201 AC-38 (c211-build-run-part): build runs the CLI’s build on the translated arguments and gives its status', async () => {
    const session = launcherOf();
    const status = await runLauncher(
      ['build', 'real', '--verbose'],
      session.ports,
    );
    deepStrictEqual(
      [status, session.cliCalls],
      [0, [['build', '--workspace-folder', 'real', '--log-level', 'debug']]],
    );
  });

  it('F-1201 AC-39: build with an option outside the list prints its help and Unknown argument, exits 1 and builds nothing; --help and a missing value are told too', async () => {
    const session = launcherOf();
    const statuses = [
      await runLauncher(['build', '--label', 'a=b'], session.ports),
      await runLauncher(['build', '--help'], session.ports),
      await runLauncher(['build', '--config'], session.ports),
    ];
    deepStrictEqual(
      [statuses, session.complaints, session.printed, session.cliCalls],
      [
        [1, 0, 1],
        [
          `${BUILD_HELP_TEXT}\nUnknown argument: label\n`,
          `${BUILD_HELP_TEXT}\nNot enough arguments following: config\n`,
        ],
        [BUILD_HELP_TEXT],
        [],
      ],
    );
  });

  it('F-1201 AC-31: no command, --help and -h print the topLine help with open first; any other command goes to the CLI unchanged with its status', async () => {
    const session = launcherOf();
    const statuses = [
      await runLauncher([], session.ports),
      await runLauncher(['--help'], session.ports),
      await runLauncher(['-h'], session.ports),
      await runLauncher(['fails', '--x', 'y z'], session.ports),
    ];
    const topLine = session.printed[0] ?? '';
    deepStrictEqual(
      [
        statuses,
        session.printed.length,
        topLine.includes('devcontainer open [path]'),
        topLine.endsWith('devcontainer@0.89.0 /ext\n'),
        session.cliCalls,
      ],
      [[0, 0, 0, 3], 3, true, true, [['fails', '--x', 'y z']]],
    );
  });
});
