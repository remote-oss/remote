/**
 * @fileoverview start-display: the apt sources its install reads, and its attempts. Each row runs the script itself,
 * under its own shell options, with stand-ins for sudo, apt-get, apt-cache, dpkg and sleep on a PATH of their own, and
 * with a display socket already served, so only the key driver and xprop are missing.
 */

import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {createServer, type Server} from 'node:net';
import path from 'node:path';
import {describePosixClientPaths} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  buildMachine,
  type Machine,
  removeMachine,
  runOnMachine,
  type ScriptRun,
} from './script-machine.ts';

/** The script the rows run. */
const SCRIPT = path.join(REPOSITORY_ROOT, 'tools', 'start-display');

/** The programs of the machine the script runs, linked into the rows' PATH as they are. */
const MACHINE_PROGRAMS = [
  'bash',
  'basename',
  'cat',
  'cp',
  'grep',
  'mkdir',
  'rm',
  'sed',
  'id',
  'tail',
  'tee',
  'timeout',
  'tr',
];

/**
 * The stand-ins, each a bash script that writes its arguments as one line of the call log. apt-get fails the first
 * $STAND_IN_FAILED_UPDATES updates, refuses an install with no source when $STAND_IN_KEPT_REFUSED is set, and an
 * install that keeps its files in a folder leaves there a fetched file, apt's lock and its partial folder; sleep returns
 * at once.
 */
const STAND_INS: Readonly<Record<string, string>> = {
  sudo: 'while [[ $1 == *=* ]]; do export "$1"; shift; done\nexec "$@"',
  'apt-get': [
    'echo "apt-get $*" >>"$STAND_IN_CALLS"',
    'if [[ " $* " == *" update "* ]]; then',
    '  count=$(($(cat "$STAND_IN_CALLS.updates" 2>/dev/null || echo 0) + 1))',
    '  echo "$count" >"$STAND_IN_CALLS.updates"',
    '  [ "$count" -gt "${STAND_IN_FAILED_UPDATES:-0}" ] || { echo "E: Failed to fetch"; exit 100; }',
    'fi',
    'if [[ " $* " == *"-no-sources "* ]] && [ -n "${STAND_IN_KEPT_REFUSED:-}" ]; then',
    '  echo "E: Unable to correct problems, you have held broken packages."; exit 100',
    'fi',
    'for option in "$@"; do',
    '  if [[ $option == Dir::Cache::Archives=* ]] && [[ " $* " == *" install "* ]]; then',
    '    folder=${option#*=}',
    '    : >"${folder}xdotool_1_amd64.deb"; : >"${folder}lock"; mkdir -p "${folder}partial"',
    '  fi',
    'done',
  ].join('\n'),
  chown: 'echo "chown $*" >>"$STAND_IN_CALLS"',
  'apt-cache': 'echo "apt-cache $*" >>"$STAND_IN_CALLS"',
  dpkg: 'echo "dpkg $*" >>"$STAND_IN_CALLS"\n[ "$1" != --print-architecture ] || echo amd64',
  sleep: 'echo "sleep $*" >>"$STAND_IN_CALLS"',
};

/** The machine of a row, with the files of its apt folder (`sources.list.d/<name>` and the like) as given. */
function machineWith(
  aptFiles: Readonly<Record<string, string>>,
  release = 'ID=ubuntu\nVERSION_CODENAME=noble\n',
): Machine {
  return buildMachine(
    'start-display-',
    MACHINE_PROGRAMS,
    STAND_INS,
    aptFiles,
    release,
  );
}

/** Starts a listener on a socket in the machine's folder, so the script finds its display served. */
async function servedDisplay(machine: Machine): Promise<Server> {
  const server = createServer();
  await new Promise<void>(resolve => {
    server.listen(path.join(machine.base, 'X99'), resolve);
  });
  return server;
}

/** Runs the script with `parameters` on `machine`, with `failedUpdates` updates failing first and `environment` added. */
async function displayRun(
  machine: Machine,
  failedUpdates = 0,
  environment: Readonly<Record<string, string>> = {},
  parameters: readonly string[] = [],
): Promise<ScriptRun> {
  const server = await servedDisplay(machine);
  try {
    return runOnMachine(
      SCRIPT,
      machine,
      {
        START_DISPLAY_SOCKET: path.join(machine.base, 'X99'),
        START_DISPLAY_APT_SOURCES: machine.aptFolder,
        START_DISPLAY_OS_RELEASE: machine.release,
        STAND_IN_FAILED_UPDATES: String(failedUpdates),
        ...environment,
      },
      parameters,
    );
  } finally {
    server.close();
  }
}

/** The files of the install's own sources folder. */
function ownSources(machine: Machine): string[] {
  return readdirSync(
    path.join(machine.logs, 'start-display-apt', 'sources.list.d'),
  ).sort();
}

/** The `-o` options that point apt at the install's own folder, as the calls carry them. */
function ownOptions(machine: Machine): string {
  const folder = path.join(machine.logs, 'start-display-apt');
  return [
    `-o Dir::Etc::sourcelist=${folder}/sources.list`,
    `-o Dir::Etc::sourceparts=${folder}/sources.list.d`,
  ].join(' ');
}

/**
 * The apt-get call of `command` as the script makes it, with the options that point at the install's own folder, and
 * those that keep the fetched files in `packageFiles` when it names that folder.
 */
function aptCall(machine: Machine, command: string, packageFiles = ''): string {
  const fixed =
    '-o DPkg::Lock::Timeout=300 -o Acquire::Retries=3 -o Dpkg::Use-Pty=0';
  const kept =
    packageFiles === ''
      ? ''
      : ` -o Dir::Cache::Archives=${packageFiles}/ -o APT::Keep-Downloaded-Packages=true`;
  return `apt-get ${command} ${fixed} ${ownOptions(machine)}${kept}${command === 'install' ? ' -y xdotool x11-utils wmctrl' : ''}`;
}

/** A hosted image's Ubuntu source, which names its archive through the mirror list in the machine's folder. */
const MIRROR_SOURCE = [
  'Types: deb',
  'URIs: mirror+file:<base>/apt-mirrors.txt',
  'Suites: noble noble-updates noble-backports',
  'Components: main universe restricted multiverse',
].join('\n');

/** The image's packages.microsoft.com source, which the display needs nothing from. */
const MICROSOFT_SOURCE =
  'deb [arch=amd64,arm64,armhf signed-by=/usr/share/keyrings/microsoft-prod.gpg] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n';

describePosixClientPaths('start-display (card #3235)', () => {
  let machine: Machine | undefined;

  afterEach(() => {
    if (machine !== undefined) {
      removeMachine(machine);
      machine = undefined;
    }
  });

  it("#3235: on a hosted image the install reads the Ubuntu mirror's source alone, not packages.microsoft.com, from a folder of its own", async () => {
    machine = machineWith({
      'sources.list.d/ubuntu.sources': MIRROR_SOURCE,
      'sources.list.d/microsoft-prod.list': MICROSOFT_SOURCE,
    });
    writeFileSync(
      path.join(machine.base, 'apt-mirrors.txt'),
      'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n',
    );
    const outcome = await displayRun(machine);
    deepStrictEqual(
      {
        status: outcome.status,
        sources: ownSources(machine),
        calls: outcome.calls.filter(call => call.startsWith('apt-get')),
        imageSources: readdirSync(
          path.join(machine.aptFolder, 'sources.list.d'),
        ).sort(),
      },
      {
        status: 0,
        sources: ['ubuntu.sources'],
        calls: [aptCall(machine, 'update'), aptCall(machine, 'install')],
        imageSources: ['microsoft-prod.list', 'ubuntu.sources'],
      },
    );
  });

  it("#2832, #3235: with packages.microsoft.com alone, or a mirror list that names no Ubuntu archive, the release's standard sources are written into the install's own folder, never the image's", async () => {
    const written: unknown[] = [];
    for (const files of [
      {'sources.list.d/microsoft-prod.list': MICROSOFT_SOURCE},
      {'sources.list.d/other.sources': MIRROR_SOURCE},
    ]) {
      machine = machineWith(files);
      writeFileSync(
        path.join(machine.base, 'apt-mirrors.txt'),
        'https://mirror.example.com/debian/\n',
      );
      const outcome = await displayRun(machine);
      written.push({
        status: outcome.status,
        sources: ownSources(machine),
        suites: readFileSync(
          path.join(
            machine.logs,
            'start-display-apt',
            'sources.list.d',
            'start-display-ubuntu.sources',
          ),
          'utf8',
        )
          .split('\n')
          .filter(
            line => line.startsWith('URIs:') || line.startsWith('Suites:'),
          ),
        imageSources: readdirSync(
          path.join(machine.aptFolder, 'sources.list.d'),
        ),
      });
      removeMachine(machine);
      machine = undefined;
    }
    const standard = {
      status: 0,
      sources: ['start-display-ubuntu.sources'],
      suites: [
        'URIs: http://archive.ubuntu.com/ubuntu/',
        'Suites: noble noble-updates noble-security',
      ],
    };
    deepStrictEqual(written, [
      {...standard, imageSources: ['microsoft-prod.list']},
      {...standard, imageSources: ['other.sources']},
    ]);
  });

  it('#3235: an update that fails is tried again after 15 s, then a third time after 180 s', async () => {
    machine = machineWith({
      'sources.list':
        'deb http://archive.ubuntu.com/ubuntu noble main universe\n',
    });
    const outcome = await displayRun(machine, 2);
    deepStrictEqual(
      {
        status: outcome.status,
        sources: ownSources(machine),
        calls: outcome.calls.filter(
          call => call.startsWith('apt-get') || call.startsWith('sleep'),
        ),
        attempts: outcome.output
          .split('\n')
          .filter(line => line.includes('(attempt')),
      },
      {
        status: 0,
        sources: ['sources.list'],
        calls: [
          aptCall(machine, 'update'),
          'sleep 15',
          aptCall(machine, 'update'),
          'sleep 180',
          aptCall(machine, 'update'),
          aptCall(machine, 'install'),
        ],
        attempts: [
          'start-display: installing xdotool x11-utils wmctrl failed (attempt 1 of 3)',
          'start-display: installing xdotool x11-utils wmctrl failed (attempt 2 of 3)',
        ],
      },
    );
  });

  it("#3235: when the third attempt fails too, the step fails and prints the candidates from the install's own sources", async () => {
    machine = machineWith({
      'sources.list.d/ubuntu.sources':
        'Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n',
    });
    const outcome = await displayRun(machine, 3);
    deepStrictEqual(
      {
        status: outcome.status,
        updates: outcome.calls.filter(call => call.startsWith('apt-get update'))
          .length,
        policy: outcome.calls.filter(call => call.startsWith('apt-cache')),
        last: outcome.output.includes(
          'start-display: could not install xdotool x11-utils wmctrl; their candidates and the sources:',
        ),
      },
      {
        status: 1,
        updates: 3,
        policy: [
          `apt-cache ${ownOptions(machine)} policy xdotool x11-utils wmctrl`,
        ],
        last: true,
      },
    );
  });

  it('#3235: a machine that is not Ubuntu keeps its own sources', async () => {
    machine = machineWith(
      {'sources.list.d/microsoft-prod.list': MICROSOFT_SOURCE},
      'ID=debian\nVERSION_CODENAME=trixie\n',
    );
    const outcome = await displayRun(machine);
    deepStrictEqual(
      {
        status: outcome.status,
        calls: outcome.calls.filter(call => call.startsWith('apt-get')),
        ownFolder: existsSync(path.join(machine.logs, 'start-display-apt')),
      },
      {
        status: 0,
        calls: [
          'apt-get update -o DPkg::Lock::Timeout=300 -o Acquire::Retries=3 -o Dpkg::Use-Pty=0',
          'apt-get install -o DPkg::Lock::Timeout=300 -o Acquire::Retries=3 -o Dpkg::Use-Pty=0 -y xdotool x11-utils wmctrl',
        ],
        ownFolder: false,
      },
    );
  });
});

/** The Ubuntu archive in the apt folder's sources.list. */
const ARCHIVE_LIST = {
  'sources.list': 'deb http://archive.ubuntu.com/ubuntu noble main universe\n',
};

/** The install the script makes from the files of the cache's folder, with no update and no source to fetch from. */
function keptCall(machine: Machine, files: readonly string[]): string {
  const none = path.join(machine.logs, 'start-display-no-sources');
  return `${aptCall(machine, 'install').replace(' -y ', ` -o Dir::Etc::sourcelist=${none}/sources.list -o Dir::Etc::sourceparts=${none} -y `)} ${files.join(' ')}`;
}

/** The call that gives the folder `packageFiles` to the job's user. */
function userCall(packageFiles: string): string {
  return `chown -R ${String(process.getuid?.())}:${String(process.getgid?.())} ${packageFiles}`;
}

/** The calls of a run that install or give files to the job's user. */
function installCalls(scriptRun: ScriptRun): string[] {
  return scriptRun.calls.filter(
    call => call.startsWith('apt-get') || call.startsWith('chown'),
  );
}

describe("start-display: the display's packages that a job's cache keeps (#3880)", () => {
  let machine: Machine | undefined;

  afterEach(() => {
    if (machine !== undefined) {
      removeMachine(machine);
      machine = undefined;
    }
  });

  it('--cache-key prints the image, its version and the packages the machine lacks, and an empty key when it names no version or lacks no package', async () => {
    machine = machineWith(ARCHIVE_LIST);
    const image = {ImageOS: 'ubuntu24', ImageVersion: '20261130.1'};
    const runs = [
      await displayRun(machine, 0, image, ['--cache-key']),
      await displayRun(machine, 0, {ImageOS: 'ubuntu24'}, ['--cache-key']),
    ];
    for (const program of ['xdotool', 'xprop', 'wmctrl']) {
      writeFileSync(path.join(machine.base, 'bin', program), '#!/bin/bash\n', {
        mode: 0o755,
      });
    }
    runs.push(await displayRun(machine, 0, image, ['--cache-key']));
    deepStrictEqual(
      runs.map(each => [each.status, each.output, each.calls]),
      [
        [0, 'key=ubuntu24-20261130.1-xdotool+x11-utils+wmctrl\n', []],
        [0, 'key=\n', []],
        [0, 'key=\n', []],
      ],
    );
  });

  it("with the cache's files in its folder, the packages are installed from those files alone, with no update and no fetch", async () => {
    machine = machineWith(ARCHIVE_LIST);
    const packageFiles = path.join(machine.base, 'display-packages');
    const files = ['wmctrl_1_amd64.deb', 'xdotool_1_amd64.deb'].map(name =>
      path.join(packageFiles, name),
    );
    mkdirSync(packageFiles);
    for (const file of files) {
      writeFileSync(file, '');
    }
    const outcome = await displayRun(machine, 0, {
      START_DISPLAY_PACKAGE_FILES: packageFiles,
    });
    deepStrictEqual(
      {
        status: outcome.status,
        calls: installCalls(outcome),
        installed:
          /^start-display: installed xdotool x11-utils wmctrl from the 2 files of the cache in \d+ s$/mu.test(
            outcome.output,
          ),
      },
      {status: 0, calls: [keptCall(machine, files)], installed: true},
    );
  });

  it("files that don't install are fetched again into the folder, which then holds the fetched files, the job's user's, without apt's lock and partial folder", async () => {
    machine = machineWith(ARCHIVE_LIST);
    const packageFiles = path.join(machine.base, 'display-packages');
    const stale = path.join(packageFiles, 'wmctrl_0_amd64.deb');
    mkdirSync(packageFiles);
    writeFileSync(stale, '');
    const outcome = await displayRun(machine, 0, {
      START_DISPLAY_PACKAGE_FILES: packageFiles,
      STAND_IN_KEPT_REFUSED: '1',
    });
    deepStrictEqual(
      {
        status: outcome.status,
        calls: installCalls(outcome),
        refused: outcome.output.includes(
          "start-display: the cache's files did not install xdotool x11-utils wmctrl, so they are fetched",
        ),
        folder: readdirSync(packageFiles).sort(),
      },
      {
        status: 0,
        calls: [
          keptCall(machine, [stale]),
          aptCall(machine, 'update', packageFiles),
          aptCall(machine, 'install', packageFiles),
          userCall(packageFiles),
        ],
        refused: true,
        folder: ['wmctrl_0_amd64.deb', 'xdotool_1_amd64.deb'],
      },
    );
  });

  it('with no folder yet, as on a cache miss, the packages are fetched into it, and the folder is made', async () => {
    machine = machineWith(ARCHIVE_LIST);
    const packageFiles = path.join(machine.base, 'display-packages');
    const outcome = await displayRun(machine, 0, {
      START_DISPLAY_PACKAGE_FILES: packageFiles,
    });
    deepStrictEqual(
      {
        status: outcome.status,
        calls: installCalls(outcome),
        folder: readdirSync(packageFiles),
      },
      {
        status: 0,
        calls: [
          aptCall(machine, 'update', packageFiles),
          aptCall(machine, 'install', packageFiles),
          userCall(packageFiles),
        ],
        folder: ['xdotool_1_amd64.deb'],
      },
    );
  });
});
