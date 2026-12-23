/**
 * @fileoverview acceptance-plain: the launches that start the editor plainly, as a user does, with no test run in it.
 * One editor process, the launch's own user-data folder and the run's extensions folder, which holds our VSIX files and
 * the window agent's. The agent opens, reloads and closes the windows; a Node mocha run makes the assertions, from the record, the
 * agent's events and the host's state.
 */

import {HARNESS_SUITE_VARIABLE} from './acceptance-display-reporter.ts';
import {LAUNCH_VARIABLE} from './acceptance-file-times.ts';
import {OUTCOME_VARIABLE, outcomeFileOf} from './known-reds.ts';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {build} from 'esbuild';
import {
  needsDevContainerImage,
  withHarnessBases,
  withRunTokens,
  withoutVariablesOf,
  type Launch,
} from './acceptance-launches.ts';
import {withBrowserStandIn} from './browser-stand-in.ts';
import {withPathExtra} from './path-extra.ts';
import {type CommandRunner, runCommand} from './command-runner.ts';
import {productFileOf} from './acceptance-cli-editor.ts';
import {REPOSITORY_ROOT, resolveBinary} from './repository.ts';
import {windowNameOf} from '../tests/acceptance/window-agent/src/window-name.ts';
import {windowFileKey} from './window-file-key.ts';
import {startScript} from './script-file.ts';
import type {HostHistory} from '../packages/lib-companion/src/payloads.ts';

/** The extensions under test that use proposed API, enabled for them on the command line. */
const PROPOSED_API_EXTENSIONS: readonly string[] = [
  'remote-oss.remote-ssh',
  'remote-oss.acceptance-window-agent',
];

/**
 * The extensions folder of a launch: its own when it installs extensions of its own or pinned ones, or starts VS Code;
 * the run's otherwise.
 */
export function extensionsFolderOf(runFolder: string, launch?: Launch): string {
  return launch?.kind === 'plain' &&
    (launch.withExtensions !== undefined ||
      launch.pinnedExtensions !== undefined ||
      launch.client !== undefined)
    ? path.join(runFolder, `extensions-${launch.label}`)
    : path.join(runFolder, 'extensions');
}

/**
 * The user-data folder of a launch: its own for a launch with no runner, so nothing one launch stores reaches the next
 * (`user-data-<label>`, or the folder its `userDataFolder` names below the run's); the run's for the runner launches and the
 * installs.
 */
export function userDataFolderOf(runFolder: string, launch?: Launch): string {
  return launch?.kind === 'plain'
    ? path.join(runFolder, launch.userDataFolder ?? `user-data-${launch.label}`)
    : path.join(runFolder, 'user-data');
}

/**
 * The state folder of the editor of a launch, which the editor reads from `XDG_STATE_HOME` and writes its logs under:
 * the launch's own in the run's folder, so no two runs share one.
 */
export function stateFolderOf(runFolder: string, label: string): string {
  return path.join(runFolder, label, 'state');
}

/**
 * The variables that put the logs of an editor in a folder of the run: `XDG_STATE_HOME`, the launch's own state folder
 * unless the launch's `environment` names one, and `HARNESS_EDITOR_LOGS`, the folder the rows read the logs from. On
 * Linux the editor writes its logs under the state folder; on Windows and macOS it ignores `XDG_STATE_HOME` and writes
 * them under `logs` of its user-data folder (`userDataFolder`), where the platform runs of #2828 found them.
 */
export function editorLogsEnvironment(
  stateFolder: string,
  launchEnvironment: Readonly<Record<string, string | undefined>> | undefined,
  userDataFolder: string,
  platform: string = process.platform,
): {XDG_STATE_HOME: string; HARNESS_EDITOR_LOGS: string} {
  const state = launchEnvironment?.XDG_STATE_HOME ?? stateFolder;
  return {
    XDG_STATE_HOME: state,
    HARNESS_EDITOR_LOGS:
      platform === 'linux' ? state : path.join(userDataFolder, 'logs'),
  };
}

/** An entry of an extensions folder's `extensions.json`, as far as a stand-in's copy reads it. */
interface ExtensionEntry {
  identifier: {id: string};
  version: string;
  location: Record<string, unknown>;
  relativeLocation: string;
}

/** The version every stand-in has. */
const STAND_IN_VERSION = '0.0.0';

/** The folder of the code stand-ins' fixtures, below the repository's root. */
const STAND_IN_FIXTURES = path.join(
  'tests',
  'acceptance',
  'fixtures',
  'stand-ins',
);

/**
 * Puts the stand-ins of a launch into its own extensions folder, after the run's installs. A stand-in of `standIns` is a
 * folder with a manifest only (no code, no contribution, nothing from the extension it stands for); one of
 * `codeStandIns` is a copy of its fixture folder under `root`, which replaces an installed extension of the same id. Each
 * has an entry in the folder's `extensions.json`, copied from the first entry the editor's own install wrote, with the
 * stand-in's identifier, version and location. `engines` is the manifest's `engines.vscode`. The run's clean-up removes
 * the run's folder, so the stand-ins go with it.
 */
export function writeStandIns(
  runFolder: string,
  launch: Launch,
  engines: string,
  root: string,
): void {
  if (
    launch.kind !== 'plain' ||
    (launch.standIns === undefined && launch.codeStandIns === undefined)
  ) {
    return;
  }
  const folder = extensionsFolderOf(runFolder, launch);
  const listFile = path.join(folder, 'extensions.json');
  const installed = JSON.parse(
    readFileSync(listFile, 'utf8'),
  ) as ExtensionEntry[];
  const template = installed[0];
  if (template === undefined) {
    throw new Error(
      `${listFile} lists no extension to copy a stand-in's entry from`,
    );
  }
  const codeIds = launch.codeStandIns ?? [];
  const entries = installed.filter(entry => {
    const replaced = codeIds.includes(entry.identifier.id);
    if (replaced) {
      rmSync(path.join(folder, entry.relativeLocation), {
        recursive: true,
        force: true,
      });
    }
    return !replaced;
  });
  for (const extensionId of [...(launch.standIns ?? []), ...codeIds]) {
    const [publisher = '', name = ''] = extensionId.split('.');
    const relativeLocation = `${extensionId}-${STAND_IN_VERSION}`;
    const location = path.join(folder, relativeLocation);
    mkdirSync(location, {recursive: true});
    const code = codeIds.includes(extensionId);
    if (code) {
      cpSync(path.join(root, STAND_IN_FIXTURES, extensionId), location, {
        recursive: true,
      });
    }
    const manifestFile = path.join(location, 'package.json');
    const manifest = code
      ? (JSON.parse(readFileSync(manifestFile, 'utf8')) as object)
      : {
          publisher,
          name,
          displayName: 'Acceptance stand-in (not the reference)',
        };
    writeFileSync(
      manifestFile,
      `${JSON.stringify(
        {...manifest, version: STAND_IN_VERSION, engines: {vscode: engines}},
        null,
        2,
      )}\n`,
    );
    entries.push({
      ...template,
      identifier: {id: extensionId},
      version: STAND_IN_VERSION,
      // The editor's own fields of a file URI; its cached `fsPath` and `external` would name the copied entry's folder.
      location: {
        $mid: template.location.$mid,
        path: location,
        scheme: template.location.scheme,
      },
      relativeLocation,
    });
  }
  writeFileSync(listFile, JSON.stringify(entries));
}

/**
 * What every run's editor is started with: the launch's user-data and extensions folders and the run's shared-data
 * folder, the proposed API of the extensions unless a launch turns it off, workspace trust off unless a plain launch
 * turns it on, and no crash reports. A launch's own extensions bring their proposed API.
 */
export function editorArguments(
  runFolder: string,
  proposedApi = true,
  launch?: Launch,
  platform: string = process.platform,
): string[] {
  const ownExtensions =
    launch?.kind === 'plain' ? (launch.withExtensions ?? []) : [];
  return [
    `--user-data-dir=${userDataFolderOf(runFolder, launch)}`,
    // Core keeps trust decisions and the recent list in a folder of the user's home that every run would share.
    `--shared-data-dir=${path.join(runFolder, 'shared-data')}`,
    `--extensions-dir=${extensionsFolderOf(runFolder, launch)}`,
    ...(proposedApi
      ? [...PROPOSED_API_EXTENSIONS, ...ownExtensions].map(
          extensionId => `--enable-proposed-api=${extensionId}`,
        )
      : []),
    ...(launch?.kind === 'plain' && launch.locale !== undefined
      ? [`--locale=${launch.locale}`]
      : []),
    ...(launch?.kind === 'plain' && launch.workspaceTrust === true
      ? []
      : ['--disable-workspace-trust']),
    // VS Code reports crashes to its publisher when ~/.vscode/argv.json enables it, as its first run writes; the switch
    // wins over the file, which stays the user's own. VSCodium's build has no reporter and accepts the switch.
    '--disable-crash-reporter',
    // On macOS a window another window covers counts as hidden, and a hidden page's timers run once in 20 s or more,
    // which stalls the walk of a list in a window the test is not looking at.
    ...(platform === 'darwin'
      ? [
          '--disable-renderer-backgrounding',
          '--disable-backgrounding-occluded-windows',
          '--disable-background-timer-throttling',
        ]
      : []),
  ];
}

/** The file in which the editor of a launch, started with a debugging port of 0, writes the port it chose. */
export function debuggingPortFile(runFolder: string, launch: Launch): string {
  return path.join(userDataFolderOf(runFolder, launch), 'DevToolsActivePort');
}

/**
 * The script, record and log files of a launch: the run's own, or a failing connect's. `containersLogFile` is the log
 * of Dev Containers, for the launches that install it; `wslTerminalFile` holds what the WSL extension wrote to its
 * terminal, as written; `wslInstallFile` holds what Add a Distro did outside the editor: the terminal it made, the
 * install line it would have typed and the link it would have opened.
 */
export function launchFiles(
  runFolder: string,
  label: string,
): {
  script: string;
  record: string;
  logFile: string;
  containersLogFile: string;
  wslTerminalFile: string;
  wslInstallFile: string;
} {
  return {
    script: path.join(runFolder, `${label}-script.json`),
    record: path.join(runFolder, `${label}-record.jsonl`),
    logFile: path.join(runFolder, `${label}-log.txt`),
    containersLogFile: path.join(runFolder, `${label}-containers-log.txt`),
    wslTerminalFile: path.join(runFolder, `${label}-wsl-terminal.txt`),
    wslInstallFile: path.join(runFolder, `${label}-wsl-install.txt`),
  };
}

/**
 * Packages the window agent into a VSIX in the run's folder: its bundle and its manifest, with the repository and
 * licence fields `vsce` asks for. Returns the VSIX file.
 */
export async function packageWindowAgent(
  root: string,
  runFolder: string,
): Promise<string> {
  const source = path.join(root, 'tests', 'acceptance', 'window-agent');
  const folder = path.join(runFolder, 'window-agent');
  mkdirSync(folder, {recursive: true});
  await build({
    entryPoints: [path.join(source, 'src', 'extension.ts')],
    outfile: path.join(folder, 'extension.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vscode'],
    logLevel: 'warning',
  });
  const manifest = JSON.parse(
    readFileSync(path.join(source, 'package.json'), 'utf8'),
  ) as Record<string, unknown>;
  delete manifest.private;
  writeFileSync(
    path.join(folder, 'package.json'),
    JSON.stringify(
      {
        ...manifest,
        license: 'MIT',
        repository: {type: 'git', url: 'https://example.invalid/agent.git'},
      },
      null,
      2,
    ),
  );
  writeFileSync(path.join(folder, 'LICENSE'), 'MIT\n');
  return packedVsix(folder, path.join(runFolder, 'window-agent.vsix'));
}

/** Packages the folder with `vsce` into the VSIX file `vsix`, and gives the file; it fails with what `vsce` said. */
function packedVsix(folder: string, vsix: string): string {
  const result = spawnSync(
    process.execPath,
    [
      resolveBinary('@vscode/vsce/vsce'),
      'package',
      '--no-dependencies',
      '--skip-license',
      '--allow-missing-repository',
      '--out',
      vsix,
    ],
    {cwd: folder, encoding: 'utf8'},
  );
  if (result.status !== 0) {
    throw new Error(
      `vsce package of ${path.basename(folder)} failed: ${result.stderr.trim()}`,
    );
  }
  return vsix;
}

/** The VSIX file of the fixture language pack for `language` that a launch with a `languagePack` installs. */
export function languagePackVsixOf(
  runFolder: string,
  language: string,
): string {
  return path.join(runFolder, `language-pack-${language}.vsix`);
}

/**
 * Registers the fixture language pack for `language` the way a running editor does when it installs one: the
 * `languagepacks.json` of the launch's user-data folder names the pack's translations, which the editor reads at start.
 * The command-line install, which the harness uses, leaves the file unwritten.
 */
export function registerLanguagePack(
  runFolder: string,
  launch: Launch,
  language: string,
): void {
  const extensionId = `remote-oss-test.language-pack-${language}`;
  const userData = userDataFolderOf(runFolder, launch);
  mkdirSync(userData, {recursive: true});
  writeFileSync(
    path.join(userData, 'languagepacks.json'),
    JSON.stringify({
      [language]: {
        hash: `fixture-${language}`,
        extensions: [
          {extensionIdentifier: {id: extensionId}, version: '0.0.1'},
        ],
        translations: {
          vscode: path.join(
            extensionsFolderOf(runFolder, launch),
            `${extensionId}-0.0.1`,
            'translations',
            'main.i18n.json',
          ),
        },
        label: language,
      },
    }),
  );
}

/**
 * The launch's own argv.json, stood before its editor starts: the editor creates the file on its first run and
 * rewrites it, neither atomically, when the crash-reporter keys are missing, and a launch that starts on a user-data
 * folder its earlier, stopped editor left reads the file as it stands, which a write still in flight leaves invalid,
 * and the launch's window shows the runtime-arguments notice for it. The keys stand in the file, written by temp and
 * rename, so the editor finds them and rewrites nothing, and the file the launch starts on parses whatever it met. A
 * row that edits the file of its own and relaunches the editor stands the seed back over its edit.
 */
export function preSeedArgv(runFolder: string, launch: Launch): void {
  const folder = userDataFolderOf(runFolder, launch);
  mkdirSync(folder, {recursive: true});
  const target = path.join(folder, 'argv.json');
  const pending = `${target}.${String(process.pid)}.tmp`;
  writeFileSync(pending, ARGV_JSON);
  renameSync(pending, target);
}

/**
 * The pre-seeded argv.json: the crash-reporter keys the editor reads, the enable one at the value the editor itself
 * holds, so its rewrite is a no-op, and nothing else the editor parses there.
 */
const ARGV_JSON =
  '{\n\t"enable-crash-reporter": false,\n\t"crash-reporter-id": ""\n}\n';

/**
 * The argv.json file the editor of a launch reads in the home of the launch's own, which the launch's `HOME` is
 * `home`: `$home/<dataFolderName>/argv.json`, the `dataFolderName` the editor at `executable` names in its
 * `product.json`.
 */
export function homeArgvFileOf(executable: string, home: string): string {
  const product = JSON.parse(
    readFileSync(productFileOf(executable), 'utf8'),
  ) as {dataFolderName: string};
  return path.join(home, product.dataFolderName, 'argv.json');
}

/**
 * Stands `ARGV_JSON` in the home-based argv.json file of a launch, before its editor starts and before each of its
 * relaunches: the editor creates the file on its first run and rewrites it, neither atomically, when the
 * crash-reporter keys are missing, and a read of the file in flight shows the runtime-arguments notice in the
 * launch's window. With the keys standing in the file, the editor's rewrite is a no-op, and the file the launch
 * starts on parses whatever it met.
 */
export function preSeedHomeArgv(executable: string, home: string): void {
  const target = homeArgvFileOf(executable, home);
  mkdirSync(path.dirname(target), {recursive: true});
  const pending = `${target}.${String(process.pid)}.tmp`;
  writeFileSync(pending, ARGV_JSON);
  renameSync(pending, target);
}

/**
 * Packages the fixture language pack for `language`, which carries no translation, from the language suite's fixtures
 * into a VSIX file in the run's folder. Returns the file.
 */
export function packageLanguagePack(
  root: string,
  runFolder: string,
  language: string,
): string {
  const folder = path.join(runFolder, `language-pack-${language}`);
  cpSync(
    path.join(
      root,
      'tests',
      'acceptance',
      'extensionpack-language',
      'fixtures',
      `language-pack-${language}`,
    ),
    folder,
    {recursive: true},
  );
  writeFileSync(path.join(folder, 'LICENSE'), 'MIT\n');
  return packedVsix(folder, languagePackVsixOf(runFolder, language));
}

/** A program to start: its file, its arguments and its environment. */
export interface Program {
  file: string;
  programArguments: string[];
  environment: Record<string, string | undefined>;
}

/** The editor of a launch with no runner: the window it opens first, if it has a folder, and the run's folders. */
export function plainEditorOf(
  executable: string,
  runFolder: string,
  launch: Launch,
  environment: Readonly<Record<string, string | undefined>>,
): Program {
  return {
    file: executable,
    programArguments: [
      ...editorArguments(runFolder, launch.proposedApi !== false, launch),
      ...(launch.kind === 'plain' && launch.debuggingPort === true
        ? ['--remote-debugging-port=0']
        : []),
      ...(launch.kind === 'plain' ? (launch.disabledExtensions ?? []) : []).map(
        extensionId => `--disable-extension=${extensionId}`,
      ),
      '--new-window',
      ...(launch.folderUri === undefined
        ? []
        : ['--folder-uri', launch.folderUri]),
    ],
    // The harness may itself run under an extension host, where the editor's program is a plain Node.js.
    environment: {...environment, ELECTRON_RUN_AS_NODE: undefined},
  };
}

/**
 * The Node mocha run of a launch with no runner: the test files of its suite folder it lists, else every one, without the
 * repository's config, reported by the file-times reporter that prints each file's time (tools/acceptance-file-times.ts) —
 * for the ssh-core launch, the display reporter beside it (#3210), which also says the display's windows at each file's end.
 */
export function plainTestsOf(
  root: string,
  launch: Launch,
  environment: Readonly<Record<string, string | undefined>>,
): Program {
  // The ssh-core launch's log says the display's windows after each of its files (#3210).
  const measuresDisplay = launch.label === 'ssh-core';
  return {
    file: process.execPath,
    programArguments: [
      resolveBinary('mocha/bin/mocha.js'),
      '--no-config',
      '--extension',
      'ts',
      '--reporter',
      measuresDisplay
        ? path.join(root, 'tools', 'acceptance-display-reporter.ts')
        : path.join(root, 'tools', 'acceptance-file-times.ts'),
      // A failed row of a Dev Containers launch closes the windows it opened, so that its failure cannot cascade.
      ...(launch.suite.startsWith('containers')
        ? [
            '--require',
            path.join(
              root,
              'tests',
              'acceptance',
              'windows',
              'failed-row-hooks.ts',
            ),
          ]
        : []),
      ...(launch.kind === 'plain' && launch.files !== undefined
        ? launch.files
        : ['*.test.ts']
      ).flatMap(file => [
        '--spec',
        path.join(root, 'tests', 'acceptance', launch.suite, file),
      ]),
    ],
    environment: {
      ...environment,
      // the launch whose entry in the parts table the reporter warns against (#4406)
      [LAUNCH_VARIABLE]: launch.label,
      ...(measuresDisplay ? {[HARNESS_SUITE_VARIABLE]: launch.suite} : {}),
    },
  };
}

/** A started program that can be stopped, with everything it started. */
export interface Started {
  /** Ends the program and its group; resolves once none of the group is left, so the next program never meets it. */
  stop(): Promise<void>;
}

/** How long a stopped program has to end, in milliseconds: after SIGTERM, then after SIGKILL, and how often it's looked at. */
export interface StopTiming {
  graceMilliseconds: number;
  afterKillMilliseconds: number;
  pollMilliseconds: number;
  /** Whether any process of a group is left; a zombie its parent never reaped counts. */
  groupAlive(groupId: number): boolean;
}

/**
 * The editor's own shutdown takes seconds on a loaded machine; one still shutting down holds the user-data folder's
 * main socket, and the next editor on that folder would wait on it forever.
 */
const STOP_TIMING: StopTiming = {
  graceMilliseconds: 10_000,
  afterKillMilliseconds: 5000,
  pollMilliseconds: 100,
  groupAlive: groupId => {
    try {
      process.kill(-groupId, 0);
      return true;
    } catch {
      return false;
    }
  },
};

/** Sends `signal` to the process, or with `group` to its whole group, if it is still there. */
function signal(processId: number, name: NodeJS.Signals, group: boolean): void {
  try {
    process.kill(group ? -processId : processId, name);
  } catch {
    // It is already gone.
  }
}

/** Waits until `done` holds or `milliseconds` have passed; whether `done` held. */
async function waitUntil(
  done: () => boolean,
  milliseconds: number,
  pollMilliseconds: number,
): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (!done()) {
    if (Date.now() >= deadline) {
      return false;
    }
    await new Promise(resolve => setTimeout(resolve, pollMilliseconds));
  }
  return true;
}

/** What stopping a program's process tree takes on Windows, where signals do not reach a group. */
export interface WindowsTree {
  /** The ids of every process below `processId`, as they are now. */
  descendants(processId: number): number[];
  /** Asks `processId` to close its windows and quit, or with `force` ends it at once. */
  end(processId: number, force: boolean): void;
  /** Whether `processId` is still a process. */
  alive(processId: number): boolean;
}

/** The ids and parents of the processes there are, read by PowerShell as `<id> <parent>` lines. */
const PROCESS_LISTING =
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }';

/**
 * The tree over `command`, the runner of programs: `taskkill` and PowerShell's `Get-CimInstance`, which every Windows
 * machine has. A `taskkill` that fails means the process is gone already.
 */
export function windowsTreeOver(
  command: CommandRunner = runCommand,
): WindowsTree {
  return {
    descendants: processId => {
      const listing = command('powershell', [
        '-NoProfile',
        '-Command',
        PROCESS_LISTING,
      ]);
      if (listing.status !== 0) {
        throw new Error(
          `the process listing failed (${String(listing.status)}): ${listing.stderr.trim()}`,
        );
      }
      const parents = new Map<number, number[]>();
      for (const line of listing.stdout.split(/\r?\n/)) {
        const [child, parent] = line.trim().split(' ').map(Number);
        if (
          child !== undefined &&
          parent !== undefined &&
          !Number.isNaN(child)
        ) {
          parents.set(parent, [...(parents.get(parent) ?? []), child]);
        }
      }
      const found: number[] = [];
      const pending = [processId];
      for (const current of pending) {
        for (const child of parents.get(current) ?? []) {
          if (child !== processId && !found.includes(child)) {
            found.push(child);
            pending.push(child);
          }
        }
      }
      return found;
    },
    end: (processId, force) => {
      command('taskkill', [
        '/PID',
        String(processId),
        ...(force ? ['/F'] : []),
      ]);
    },
    alive: processId => {
      try {
        process.kill(processId, 0);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** The tree of this machine. */
const WINDOWS_TREE = windowsTreeOver();

/**
 * Starts a program detached, in a group of its own, so that stopping it stops the processes it started too. Where
 * processes have no group (Windows), the tree below the program as it is when it is stopped stands for the group.
 */
export function startDetached(
  program: Program,
  timing: StopTiming = STOP_TIMING,
  windows: WindowsTree | undefined = process.platform === 'win32'
    ? WINDOWS_TREE
    : undefined,
): Started {
  // The editor's state folder exists before it starts.
  const logsFolder = program.environment.HARNESS_EDITOR_LOGS;
  if (logsFolder !== undefined) {
    mkdirSync(logsFolder, {recursive: true});
  }
  const child = spawn(program.file, program.programArguments, {
    env: program.environment,
    detached: true,
    stdio: 'ignore',
  });
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });
  // A program that cannot start has no process group to stop; the error must not end the harness unhandled.
  child.on('error', () => {
    exited = true;
  });
  child.unref();
  return {
    stop: async () => {
      const groupId = child.pid;
      if (groupId === undefined) {
        return;
      }
      const group: number = groupId;
      // The tree is read while the program is there to be read from: its children outlive it, and nothing then says whose they were.
      const tree = windows?.descendants(group) ?? [];
      // The ones the program left standing are found again before they are ended: a number that is no longer a
      // descendant by then belongs to another process, which the system gave it after its first owner ended.
      let standing = tree;
      function ended(): boolean {
        return (
          exited &&
          (windows === undefined
            ? !timing.groupAlive(group)
            : !standing.some(each => windows.alive(each)))
        );
      }
      // The program first, alone: an editor whose GPU and zygote processes go down with it aborts instead of quitting,
      // and leaves its main socket behind. Its group follows it when it quits.
      if (windows === undefined) {
        signal(groupId, 'SIGTERM', false);
      } else {
        windows.end(groupId, false);
      }
      if (
        await waitUntil(
          ended,
          timing.graceMilliseconds,
          timing.pollMilliseconds,
        )
      ) {
        return;
      }
      if (windows === undefined) {
        signal(groupId, 'SIGKILL', true);
      } else {
        const found = windows.descendants(group);
        standing = tree.filter(each => found.includes(each));
        for (const each of [groupId, ...standing]) {
          windows.end(each, true);
        }
      }
      if (
        !(await waitUntil(
          ended,
          timing.afterKillMilliseconds,
          timing.pollMilliseconds,
        ))
      ) {
        // Zombies nobody reaps keep a group alive for ever; a later editor is safe from them, so the run goes on.
        console.error(
          `acceptance: the process group ${String(groupId)} of ${program.file} was still there after SIGKILL`,
        );
      }
    },
  };
}

/** The folder whose files carry a row's request to relaunch the editor and the harness's answer. */
function relaunchFolderOf(runFolder: string, label: string): string {
  return path.join(runFolder, label, 'relaunch');
}

/** A row's request: restart the editor with `environment` added to the launch's own. */
export interface RelaunchRequest {
  id: string;
  /** The variables to set; a `null` removes the launch's own. */
  environment: Record<string, string | null>;
  /** The entries to write into the extension's entry of the profile's global state, between the stop and the start. */
  globalState?: {extension: string; entries: Record<string, unknown>};
  /** The hosts to seed into the SSH companion's folder history between the stop and the start, in order, each with its entries most recent first, as the store's `stored()` holds them. */
  history?: HostHistory[];
  /** Folder URIs the relaunched editor opens beside its own window, each in a window of its own. */
  reopen?: string[];
}

/**
 * Writes `entries` into the entry `extension` holds in the profile's global state, `state.vscdb` under `userData`,
 * while no editor runs: it reads the entry's JSON (or starts from none), sets the entries, and writes it back in one
 * transaction. It fails when the launch names no user data folder or the state database is not there.
 */
function seedGlobalState(
  userData: string | undefined,
  globalState: {extension: string; entries: Record<string, unknown>},
): void {
  if (userData === undefined) {
    throw new Error('the relaunch names no user data folder to seed');
  }
  const file = path.join(userData, 'User', 'globalStorage', 'state.vscdb');
  if (!existsSync(file)) {
    throw new Error(`the profile's state database ${file} is not there`);
  }
  const database = new DatabaseSync(file);
  try {
    database.exec('BEGIN');
    try {
      const record = database
        .prepare('SELECT value FROM ItemTable WHERE key = ?')
        .get(globalState.extension) as {value: string} | undefined;
      const stored =
        record === undefined
          ? {}
          : (JSON.parse(record.value) as Record<string, unknown>);
      for (const [key, value] of Object.entries(globalState.entries)) {
        stored[key] = value;
      }
      database
        .prepare('INSERT OR REPLACE INTO ItemTable (key, value) VALUES (?, ?)')
        .run(globalState.extension, JSON.stringify(stored));
      database.exec('COMMIT');
    } catch (caught) {
      database.exec('ROLLBACK');
      throw caught;
    }
  } finally {
    database.close();
  }
}

/** The seed of a relaunch's folder history, run in its own process: the process that imports the product's store, which the driver must not. */
const HISTORY_SEED_SCRIPT = path.join(
  REPOSITORY_ROOT,
  'tests',
  'acceptance',
  'windows',
  'history-seed.ts',
);

/**
 * Runs the seed of the companion's folder history in the relaunch's gap: the seed's own process reads the request
 * from `folder` and writes it through the product's own store, keeping or clearing the earlier version's key as the
 * request asks. It fails the answer with the seed's error when the seed does not stand.
 */
function seedFolderHistory(folder: string, userData: string | undefined): void {
  if (userData === undefined) {
    throw new Error(
      'the relaunch names no user data folder to seed the history in',
    );
  }
  const result = spawnSync(
    process.execPath,
    [HISTORY_SEED_SCRIPT, folder, userData],
    {
      stdio: 'pipe',
    },
  );
  if (result.status !== 0) {
    const output = String(result.stderr).trim();
    throw new Error(
      `the history seed failed${output === '' ? '' : `: ${output}`}`,
    );
  }
}

/** The program of a relaunch: `base`, which opens the launch's own window, and a window of its own for each folder the request reopens. */
export function relaunchProgramOf(
  request: RelaunchRequest,
  base: Program,
): Program {
  return {
    ...base,
    programArguments: [
      ...base.programArguments,
      ...(request.reopen ?? []).flatMap(uri => ['--folder-uri', uri]),
    ],
  };
}

/** The harness's answer to a request. */
interface RelaunchAnswer {
  id: string;
  succeeded: boolean;
  /** The name of the launch's own window, which the restarted editor opens first and a row opens its target from. */
  own: string;
  /** When the old editor had stopped, in epoch milliseconds. */
  stoppedAt?: number;
  /** When the new editor was started, in epoch milliseconds. */
  startedAt?: number;
  message?: string;
}

/** What restarting the editor needs besides the start: the launch's own window, how many times a window activated, and the wait's bounds. */
export interface RelaunchSteps {
  start: (program: Program) => Started;
  ownWindow: string;
  activations: (name: string) => number;
  activationMilliseconds: number;
  pollMilliseconds: number;
}

/**
 * Answers the request in `folder` when there is a new one: stops the editor in `current`, starts the program the
 * request makes of the launch's, and waits until the window the request names activates again. Whatever happens, the
 * answer is written for the row.
 */
export async function answerRelaunch(
  folder: string,
  current: {editor: Started},
  programOf: (request: RelaunchRequest) => Program,
  steps: RelaunchSteps,
  handled: Set<string>,
): Promise<void> {
  const file = path.join(folder, 'request.json');
  if (!existsSync(file)) {
    return;
  }
  let request: RelaunchRequest;
  try {
    request = JSON.parse(readFileSync(file, 'utf8')) as RelaunchRequest;
  } catch {
    return;
  }
  if (handled.has(request.id)) {
    return;
  }
  handled.add(request.id);
  const answer: RelaunchAnswer = {
    id: request.id,
    succeeded: true,
    own: steps.ownWindow,
  };
  try {
    const before = steps.activations(steps.ownWindow);
    await current.editor.stop();
    answer.stoppedAt = Date.now();
    const program = programOf(request);
    if (request.globalState !== undefined) {
      seedGlobalState(
        program.environment.HARNESS_USER_DATA,
        request.globalState,
      );
    }
    if (request.history !== undefined) {
      seedFolderHistory(folder, program.environment.HARNESS_USER_DATA);
    }
    current.editor = steps.start(program);
    answer.startedAt = Date.now();
    const activated = await waitUntil(
      () => steps.activations(steps.ownWindow) > before,
      steps.activationMilliseconds,
      steps.pollMilliseconds,
    );
    if (!activated) {
      answer.succeeded = false;
      answer.message = `window ${steps.ownWindow} did not activate within ${String(steps.activationMilliseconds)} ms`;
    }
  } catch (caught) {
    answer.succeeded = false;
    answer.message = String(caught);
  }
  writeFileSync(path.join(folder, 'response.json'), JSON.stringify(answer));
}

/** The ids of the requests `folder` already holds: none when it has no request or one that does not parse. */
function staleRequestIds(folder: string): string[] {
  const file = path.join(folder, 'request.json');
  try {
    return existsSync(file)
      ? [(JSON.parse(readFileSync(file, 'utf8')) as RelaunchRequest).id]
      : [];
  } catch {
    return [];
  }
}

/** How many times the agent of window `name` reported `activated`, from its events file in `agentFolder`. */
export function activationsIn(agentFolder: string, name: string): number {
  const file = path.join(agentFolder, `${windowFileKey(name)}.events.jsonl`);
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(line => line.includes('"event":"activated"')).length
    : 0;
}

/** What a plain launch needs of the run: its folder, the editor's program, and the variables its processes share. */
export interface PlainRun {
  runFolder: string;
  executable: string;
  environment: Readonly<Record<string, string | undefined>>;
}

/** What starting the editor and running the tests are, replaced by a test. */
export interface PlainSteps {
  start: (program: Program) => Started;
  runTests: (program: Program) => Promise<{exitCode: number; output: string}>;
  /** How many times window `name` of the launch activated its agent; the files of its agent folder by default. */
  activations?: (name: string) => number;
}

/** The name the window agent gives the window the launch's own arguments open first: its folder's name, or `local` for none. */
function ownWindowOf(launch: Launch): string {
  return windowNameOf(
    launch.folderUri === undefined
      ? undefined
      : new URL(launch.folderUri).pathname,
  );
}

/** How long a relaunched editor has to activate its window again, in milliseconds. */
const RELAUNCH_ACTIVATION_MILLISECONDS = 120_000;

/** Runs the `security` tool with `home` as its home, and answers what it printed; throws when it fails. */
export type SecurityRunner = (words: readonly string[], home: string) => string;

/** The `security` tool of the machine, run with the given home so that the preferences it writes are that home's. */
function runSecurity(words: readonly string[], home: string): string {
  return execFileSync('security', [...words], {
    encoding: 'utf8',
    env: {...process.env, HOME: home},
  });
}

/** Whether `inner` is a path under `outer`, both as real paths. */
function isUnder(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return (
    relative !== '' &&
    !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' &&
    !path.isAbsolute(relative)
  );
}

/**
 * On macOS, gives a launch that has a home of its own a `Library` of its own: a real folder of the run, never a link
 * to the real home's, holding a fresh keychain made for the run and unlocked for it. The editor keeps its keychain and
 * its caches there, and with no `Library` under the launch's home its first window's commands never finish. The
 * real account's keychain is never on the search list of the editor: `security` runs with the launch's home, and the
 * search lists of both homes are read back, so a keychain of the run in the real account's list, or one of the real
 * account's in the run's, stops the launch. Other platforms and a launch with no home of its own are left as they are.
 * A launch whose home is not inside the run's folder, or whose `Library` is a link, is refused.
 */
export function ownEditorLibrary(options: {
  platform: NodeJS.Platform;
  launchHome: string | undefined;
  runFolder: string;
  realHome: string;
  security?: SecurityRunner;
  password?: string;
}): void {
  const {platform, launchHome, runFolder, realHome} = options;
  if (platform !== 'darwin' || launchHome === undefined) {
    return;
  }
  const security = options.security ?? runSecurity;
  mkdirSync(launchHome, {recursive: true});
  const runReal = realpathSync(runFolder);
  if (!isUnder(runReal, realpathSync(launchHome))) {
    throw new Error(
      `the home of the launch, ${launchHome}, is not inside the run folder ${runFolder}`,
    );
  }
  const library = path.join(launchHome, 'Library');
  const found = lstatSync(library, {throwIfNoEntry: false});
  if (found?.isSymbolicLink() === true) {
    throw new Error(
      `${library} is a link, and the launch's Library is its own`,
    );
  }
  const keychains = path.join(library, 'Keychains');
  mkdirSync(keychains, {recursive: true});
  if (!isUnder(runReal, realpathSync(keychains))) {
    throw new Error(
      `${keychains} resolves outside the run folder ${runFolder}`,
    );
  }
  const keychain = path.join(realpathSync(keychains), 'login.keychain-db');
  /** What `default-keychain` prints for `home`; a home with no default keychain makes `security` exit 1, which reads as none. */
  function defaultOf(home: string): string {
    try {
      return security(['default-keychain', '-d', 'user'], home);
    } catch {
      return '';
    }
  }
  function listed(home: string): string[] {
    return wordsOf(security(['list-keychains', '-d', 'user'], home));
  }
  function stateOf(home: string): KeychainState {
    return {
      list: listed(home),
      defaultKeychain: wordsOf(defaultOf(home)),
    };
  }
  const checksReal = realHome !== '' && realHome !== launchHome;
  /** The real account's state, which must have a keychain list: an empty or unreadable one could not be put back. */
  function realStateOf(): KeychainState {
    let state: KeychainState;
    try {
      state = stateOf(realHome);
    } catch (error) {
      throw new Error(
        `the real account's keychain list could not be read, and no keychain was made: ${error instanceof Error ? error.message : String(error)}`,
        {cause: error},
      );
    }
    if (state.list.length === 0) {
      throw new Error(
        "the real account's keychain list is empty, so it could not be put back, and no keychain was made",
      );
    }
    return state;
  }
  if (lstatSync(keychain, {throwIfNoEntry: false}) === undefined) {
    // Read only, before anything is made: the real account's list and default keychain are recorded, and a launch
    // home that reads the same ones means `security` takes the user domain from the account, not from `HOME`.
    const before = checksReal ? realStateOf() : undefined;
    if (before !== undefined && sameState(before, stateOf(launchHome))) {
      throw new Error(
        'the launch home reads the same keychain list and default keychain as the real account: security does not take its user domain from HOME, and no keychain was made',
      );
    }
    const password = options.password ?? randomUUID();
    let putBack = false;
    try {
      security(['create-keychain', '-p', password, keychain], launchHome);
      security(['unlock-keychain', '-p', password, keychain], launchHome);
      // No lock after a time or on sleep: the run's keychain stays open for the whole run.
      security(['set-keychain-settings', keychain], launchHome);
      security(['default-keychain', '-d', 'user', '-s', keychain], launchHome);
      security(['list-keychains', '-d', 'user', '-s', keychain], launchHome);
    } finally {
      // What the real account has now is read again, and put back at once when it is not what it was: also when a
      // call above failed, so that no error between the first change and this read leaves the account's list changed.
      // A real account with no default keychain has none to put back; its list is.
      if (before !== undefined && !sameState(before, stateOf(realHome))) {
        for (const name of before.defaultKeychain) {
          security(['default-keychain', '-d', 'user', '-s', name], realHome);
        }
        security(
          ['list-keychains', '-d', 'user', '-s', ...before.list],
          realHome,
        );
        putBack = true;
      }
    }
    if (putBack) {
      throw new Error(
        "making the keychain of the run changed the real account's keychain list or default keychain; both are put back",
      );
    }
  }
  const ownList = listed(launchHome).map(name => safeRealpath(name));
  if (ownList.some(name => !isUnder(runReal, name))) {
    throw new Error(
      `the search list of the launch's keychains holds a keychain outside the run folder ${runFolder}`,
    );
  }
  if (
    checksReal &&
    listed(realHome).some(name => isUnder(runReal, safeRealpath(name)))
  ) {
    throw new Error(
      `the search list of the real account holds a keychain of the run folder ${runFolder}`,
    );
  }
}

/** The keychains `security` lists for a home, and its default one. */
interface KeychainState {
  list: string[];
  defaultKeychain: string[];
}

/** The quoted paths in what `security` printed. */
function wordsOf(output: string): string[] {
  return [...output.matchAll(/"([^"]+)"/g)]
    .map(match => match[1])
    .filter((name): name is string => name !== undefined);
}

/** Whether two states hold the same keychains in the same order. */
function sameState(first: KeychainState, second: KeychainState): boolean {
  return (
    first.list.join('\n') === second.list.join('\n') &&
    first.defaultKeychain.join('\n') === second.defaultKeychain.join('\n')
  );
}

/** The real path of a file, or the path itself when the file is not there. */
function safeRealpath(name: string): string {
  try {
    return realpathSync(name);
  } catch {
    return name;
  }
}

/**
 * Runs a launch with no runner: starts the editor, runs the Node tests against it, and stops the editor whatever the
 * tests' outcome. The launch has a script, record and log of its own.
 */
export async function runPlainLaunch(
  root: string,
  session: PlainRun,
  launch: Launch,
  steps: PlainSteps,
): Promise<{exitCode: number; output: string}> {
  const files = launchFiles(session.runFolder, launch.label);
  // The folder a launch names as its Program Files, when it wants Git's default place to be empty.
  mkdirSync(path.join(session.runFolder, 'program-files-empty'), {
    recursive: true,
  });
  const launchEnvironment = withPathExtra(
    withBrowserStandIn(
      withRunTokens(
        withHarnessBases(launch.environment, session.environment),
        session.runFolder,
        session.environment.PATH ?? '',
      ),
      session.runFolder,
      session.environment.PATH ?? '',
    ),
    session.runFolder,
    session.environment.PATH ?? '',
  );
  ownEditorLibrary({
    platform: process.platform,
    launchHome: launchEnvironment.HOME,
    runFolder: session.runFolder,
    realHome: session.environment.HOME ?? '',
  });
  const logs = editorLogsEnvironment(
    stateFolderOf(session.runFolder, launch.label),
    launchEnvironment,
    userDataFolderOf(session.runFolder, launch),
  );
  const environment = {
    ...session.environment,
    ...logs,
    REMOTE_OSS_ACCEPTANCE_SCRIPT: files.script,
    REMOTE_OSS_ACCEPTANCE_RECORD: files.record,
    REMOTE_OSS_ACCEPTANCE_LOG: files.logFile,
    REMOTE_OSS_ACCEPTANCE_WSL_TERMINAL: files.wslTerminalFile,
    REMOTE_OSS_ACCEPTANCE_WSL_INSTALL: files.wslInstallFile,
    ...(needsDevContainerImage(launch)
      ? {REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG: files.containersLogFile}
      : {}),
    REMOTE_OSS_ACCEPTANCE_WINDOWS: path.join(
      session.runFolder,
      launch.label,
      'agent',
      'pids',
    ),
    REMOTE_OSS_ACCEPTANCE_SIGNALS: path.join(session.runFolder, 'signals'),
    HARNESS_EDITOR_EXECUTABLE: session.executable,
    ...(launch.kind === 'plain' &&
    launch.client === 'vscode' &&
    session.environment.HARNESS_GENUINE_VERSION !== undefined
      ? {HARNESS_EDITOR_VERSION: session.environment.HARNESS_GENUINE_VERSION}
      : {}),
    HARNESS_USER_DATA: userDataFolderOf(session.runFolder, launch),
    // The file the launch's mocha writes its outcome to, which the pull request gate reads (tools/known-reds.ts).
    [OUTCOME_VARIABLE]: outcomeFileOf(session.runFolder, launch.label),
    // The extensions folder the editor runs with, which a row reads by this name rather than by the launch's label.
    HARNESS_EXTENSIONS_FOLDER: extensionsFolderOf(session.runFolder, launch),
    REMOTE_OSS_ACCEPTANCE_RELAUNCH: relaunchFolderOf(
      session.runFolder,
      launch.label,
    ),
    ...launchEnvironment,
  };
  withoutVariablesOf(environment, launch.withoutVariables);
  // PROOF ONLY (#3612, #5741): the engine variables of the editor this launch starts, the run's own under the launch's.
  const effective: Record<string, string | undefined> = {
    ...process.env,
    ...environment,
  };
  console.log(
    `TRITON3612 ${launch.label}: editor DOCKER_HOST=${JSON.stringify(effective.DOCKER_HOST)} DOCKER_CONTEXT=${JSON.stringify(effective.DOCKER_CONTEXT)} DOCKER_CONFIG=${JSON.stringify(effective.DOCKER_CONFIG)}`,
  );
  // A port file an earlier attempt left would name a port nobody listens on, and its outcome would be that attempt's.
  rmSync(debuggingPortFile(session.runFolder, launch), {force: true});
  rmSync(outcomeFileOf(session.runFolder, launch.label), {force: true});
  // The launch's script holds the client's defaults from the start, so a question no row has scripted yet is answered
  // as the harness decides (athena's ruling on #5197); a script the run wrote before, a failing connect's, is kept.
  startScript(files.script);
  const relaunchFolder = relaunchFolderOf(session.runFolder, launch.label);
  // A request an earlier attempt left would restart the editor for a row that is gone, so it counts as answered. The
  // folder itself is the row's to make and is not touched here: the run folder may be a path the harness cannot write.
  const handled = new Set<string>(staleRequestIds(relaunchFolder));
  // The launch's own user-data folder, and, for a launch whose home is in the run's folder, the argv.json file the
  // editor reads in that home: the editor's first run creates and rewrites that file, so it is stood before the
  // start and before each relaunch, as the user-data one is.
  function seedArgv(
    environment: Readonly<Record<string, string | undefined>> | undefined,
  ): void {
    preSeedArgv(session.runFolder, launch);
    const home = environment?.HOME;
    if (home?.startsWith(session.runFolder + path.sep)) {
      preSeedHomeArgv(session.executable, home);
    }
  }
  seedArgv(launchEnvironment);
  const current = {
    editor: steps.start(
      plainEditorOf(session.executable, session.runFolder, launch, environment),
    ),
  };
  const agentFolder = path.join(session.runFolder, launch.label, 'agent');
  let answering: Promise<void> | undefined;
  const watching = setInterval(() => {
    if (answering !== undefined) {
      return;
    }
    answering = answerRelaunch(
      relaunchFolder,
      current,
      request => {
        rmSync(debuggingPortFile(session.runFolder, launch), {force: true});
        // The names the stopped editor's windows claimed are free again: its empty window is `local` once more.
        rmSync(path.join(agentFolder, 'claims'), {
          recursive: true,
          force: true,
        });
        const relaunchEnvironment = {
          ...environment,
          ...Object.fromEntries(
            Object.entries(request.environment).map(([key, value]) => [
              key,
              value ?? undefined,
            ]),
          ),
        };
        seedArgv(relaunchEnvironment);
        return relaunchProgramOf(
          request,
          plainEditorOf(
            session.executable,
            session.runFolder,
            launch,
            relaunchEnvironment,
          ),
        );
      },
      {
        start: steps.start,
        ownWindow: ownWindowOf(launch),
        activations:
          steps.activations ?? (name => activationsIn(agentFolder, name)),
        activationMilliseconds: RELAUNCH_ACTIVATION_MILLISECONDS,
        pollMilliseconds: 200,
      },
      handled,
    ).finally(() => {
      answering = undefined;
    });
  }, 200);
  try {
    return await steps.runTests(plainTestsOf(root, launch, environment));
  } finally {
    clearInterval(watching);
    // A relaunch still being answered owns the editor until it has started the next one.
    await answering;
    await current.editor.stop();
  }
}
