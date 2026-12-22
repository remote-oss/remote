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
  statSync,
  writeFileSync,
} from 'node:fs';
import {createServer, type Server} from 'node:net';
import path from 'node:path';
import {
  describeHostScriptRuns,
  describePosixClientPaths,
} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  buildMachine,
  type Machine,
  removeMachine,
  runOnMachine,
  type ScriptRun,
} from './script-machine.ts';

/** The options every apt call carries: none of apt’s own retries, and a fetch ends on its mirror after 15 s without bytes (#3970). */
const STALL_OPTIONS =
  '-o Acquire::Retries=0 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15';

/** The script the rows run. */
const SCRIPT = path.join(REPOSITORY_ROOT, 'tools', 'start-display');

/** The programs of the machine the script runs, linked into the rows' PATH as they are. */
const MACHINE_PROGRAMS = [
  'bash',
  'basename',
  'cat',
  'chmod',
  'cp',
  'grep',
  'mkdir',
  'mktemp',
  'rm',
  'sed',
  'id',
  'tail',
  'tee',
  'timeout',
  'tr',
];

/**
 * The stand-ins, each a bash script that writes its arguments as one line of the call log. apt-get prints
 * $STAND_IN_UPDATE_LOG on each update when it is set, fails the first $STAND_IN_FAILED_UPDATES updates, prints
 * $STAND_IN_INSTALL_LOG and fails the first $STAND_IN_FAILED_INSTALLS installs, or prints it and never returns from the
 * first $STAND_IN_HANGING_INSTALLS, refuses an install with no source when $STAND_IN_KEPT_REFUSED is set, and an
 * install that keeps its files in a folder leaves there a fetched file, apt's lock and its partial folder; sleep
 * returns at once.
 */
const STAND_INS: Readonly<Record<string, string>> = {
  sudo: 'while [[ $1 == *=* ]]; do export "$1"; shift; done\nexec "$@"',
  'apt-get': [
    'echo "apt-get $*" >>"$STAND_IN_CALLS"',
    'if [[ " $* " == *" update "* ]]; then',
    '  count=$(($(cat "$STAND_IN_CALLS.updates" 2>/dev/null || echo 0) + 1))',
    '  echo "$count" >"$STAND_IN_CALLS.updates"',
    '  [ -z "${STAND_IN_UPDATE_LOG:-}" ] || echo "$STAND_IN_UPDATE_LOG"',
    '  [ "$count" -gt "${STAND_IN_FAILED_UPDATES:-0}" ] || { echo "E: Failed to fetch"; exit 100; }',
    'fi',
    'if [[ " $* " == *" -y xdotool "* ]]; then',
    '  count=$(($(cat "$STAND_IN_CALLS.installs" 2>/dev/null || echo 0) + 1))',
    '  echo "$count" >"$STAND_IN_CALLS.installs"',
    '  [ "$count" -gt "${STAND_IN_HANGING_INSTALLS:-0}" ] || { echo "${STAND_IN_INSTALL_LOG:-}"; exec tail -f /dev/null; }',
    '  [ "$count" -gt "${STAND_IN_FAILED_INSTALLS:-0}" ] || { echo "${STAND_IN_INSTALL_LOG:-}"; exit 100; }',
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
        APT_MIRROR_TEMP: machine.base,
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
  const fixed = `-o DPkg::Lock::Timeout=300 ${STALL_OPTIONS} -o Dpkg::Use-Pty=0`;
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

  it('#3970: when the third attempt fails too, each mirror list the sources name is printed once, and one that cannot be read is named', async () => {
    machine = machineWith({
      'sources.list.d/ubuntu.sources': `${MIRROR_SOURCE}\n\n${MIRROR_SOURCE}\n`,
      'sources.list.d/gone.sources': MIRROR_SOURCE.replace(
        'apt-mirrors.txt',
        'gone-mirrors.txt',
      ),
    });
    writeFileSync(
      path.join(machine.base, 'apt-mirrors.txt'),
      'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n',
    );
    const {base} = machine;
    const outcome = await displayRun(machine, 3);
    deepStrictEqual(
      {
        status: outcome.status,
        mirrors: outcome.output
          .split('\n')
          .filter(line =>
            /^(start-display: the mirror list |start-display: .* cannot be read$|https?:\/\/)/.test(
              line,
            ),
          )
          .map(line => line.replaceAll(base, '<base>')),
      },
      {
        status: 1,
        mirrors: [
          'start-display: the mirror list <base>/gone-mirrors.txt:',
          'start-display: <base>/gone-mirrors.txt cannot be read',
          'start-display: the mirror list <base>/apt-mirrors.txt:',
          'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1',
          'https://archive.ubuntu.com/ubuntu/\tpriority:2',
        ],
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
          `apt-get update -o DPkg::Lock::Timeout=300 ${STALL_OPTIONS} -o Dpkg::Use-Pty=0`,
          `apt-get install -o DPkg::Lock::Timeout=300 ${STALL_OPTIONS} -o Dpkg::Use-Pty=0 -y xdotool x11-utils wmctrl`,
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

/** The calls of a run that install, configure what dpkg left unpacked, or give files to the job's user. */
function installCalls(scriptRun: ScriptRun): string[] {
  return scriptRun.calls.filter(
    call =>
      call.startsWith('apt-get') ||
      call.startsWith('chown') ||
      call === 'dpkg --configure -a',
  );
}

describeHostScriptRuns(
  "start-display: the display's packages that a job's cache keeps (#3880)",
  () => {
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
        writeFileSync(
          path.join(machine.base, 'bin', program),
          '#!/bin/bash\n',
          {
            mode: 0o755,
          },
        );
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

    it("an install from the cache's files that is ended at its limit is followed by dpkg --configure -a before the first attempt's update, since dpkg may have been unpacking", async () => {
      machine = machineWith(ARCHIVE_LIST);
      const packageFiles = path.join(machine.base, 'display-packages');
      const file = path.join(packageFiles, 'wmctrl_1_amd64.deb');
      mkdirSync(packageFiles);
      writeFileSync(file, '');
      const outcome = await displayRun(machine, 0, {
        START_DISPLAY_PACKAGE_FILES: packageFiles,
        APT_CALL_SECONDS: '1',
        STAND_IN_HANGING_INSTALLS: '1',
      });
      deepStrictEqual(
        {status: outcome.status, calls: installCalls(outcome)},
        {
          status: 0,
          calls: [
            keptCall(machine, [file]),
            'dpkg --configure -a',
            aptCall(machine, 'update', packageFiles),
            aptCall(machine, 'install', packageFiles),
            userCall(packageFiles),
          ],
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
  },
);

/** A mirror list of three mirrors, each tagged with its priority. */
const MIRRORS = [
  'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1',
  'https://archive.ubuntu.com/ubuntu/\tpriority:2',
  'https://security.ubuntu.com/ubuntu/\tpriority:3',
  '',
].join('\n');

/** The order in which MIRRORS are read before any call failed, as an attempt prints it. */
const FIRST_ORDER =
  'http://azure.archive.ubuntu.com/ubuntu/ priority:1, https://archive.ubuntu.com/ubuntu/ priority:2, https://security.ubuntu.com/ubuntu/ priority:3';

/** The order in which MIRRORS are read once the azure mirror was moved last. */
const AZURE_LAST_ORDER =
  'https://archive.ubuntu.com/ubuntu/ priority:1, https://security.ubuntu.com/ubuntu/ priority:2, http://azure.archive.ubuntu.com/ubuntu/ priority:3';

/** The log a failed install leaves: a file fetched from the security mirror, one given up on each of the other two. */
const STOPPED_LOG = [
  'Get:5 https://security.ubuntu.com/ubuntu noble-security/main amd64 libxau6 amd64 1:1.0.9-1build6 [7160 B]',
  'Ign:6 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 xdotool amd64 1:3.20160805.1-5build1',
  'Err:7 https://archive.ubuntu.com/ubuntu noble/main amd64 wmctrl amd64 1.07-7build1',
  '  Connection timed out',
].join('\n');

/** The files under `folder`, by their path below it, with their bytes. */
function filesUnder(folder: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(folder, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => {
        const file = path.join(entry.parentPath, entry.name);
        return [path.relative(folder, file), readFileSync(file, 'base64')];
      }),
  );
}

describeHostScriptRuns(
  'start-display: the mirrors a failed call stopped on (#3970)',
  () => {
    let machine: Machine | undefined;

    afterEach(() => {
      if (machine !== undefined) {
        removeMachine(machine);
        machine = undefined;
      }
    });

    /** A hosted machine whose image's source reads the mirror list `mirrors`. */
    function mirrorMachine(mirrors: string): Machine {
      const built = machineWith({
        'sources.list.d/ubuntu.sources': MIRROR_SOURCE,
      });
      writeFileSync(path.join(built.base, 'apt-mirrors.txt'), mirrors);
      return built;
    }

    /** The order in which each attempt of a run read the mirrors, as it printed it. */
    function orders(outcome: ScriptRun): string[] {
      return outcome.output
        .split('\n')
        .filter(line => line.includes(' reads the mirrors of '))
        .map(line => line.replace(/^.* in this order: /, ''));
    }

    /** The folder the install made for its copies of the mirror lists, in the machine's folder. */
    function copiesFolder(built: Machine): string {
      return path.join(
        built.base,
        String(
          readdirSync(built.base).find(entry =>
            entry.startsWith('start-display-mirror-lists.'),
          ),
        ),
      );
    }

    /** The install's own copy of the machine's mirror list `name`. */
    function mirrorCopy(built: Machine, name = 'apt-mirrors.txt'): string {
      return path.join(copiesFolder(built), built.base, name);
    }

    /** The install's own copy of the image's source, which reads the mirror lists. */
    function ownSource(built: Machine): string {
      return readFileSync(
        path.join(
          built.logs,
          'start-display-apt',
          'sources.list.d',
          'ubuntu.sources',
        ),
        'utf8',
      );
    }

    /**
     * A run on a machine whose mirror list is `mirrors`, where the first install fails and leaves `installLog`, with
     * `environment` added: its status, the order each attempt read the mirrors in, and the install's copy of the list
     * after it.
     */
    async function stoppedRun(
      mirrors: string,
      installLog: string,
      environment: Readonly<Record<string, string>> = {},
    ): Promise<{status: number | null; orders: string[]; copy: string}> {
      machine = mirrorMachine(mirrors);
      const outcome = await displayRun(machine, 0, {
        STAND_IN_FAILED_INSTALLS: '1',
        STAND_IN_INSTALL_LOG: installLog,
        ...environment,
      });
      return {
        status: outcome.status,
        orders: orders(outcome),
        copy: readFileSync(mirrorCopy(machine), 'utf8'),
      };
    }

    /**
     * A run on a machine whose mirror list is MIRRORS, where the first install leaves `installLog` and never returns, so
     * that it is ended at a limit of 1 s, with `environment` added: its status and the order each attempt read the
     * mirrors in.
     */
    async function endedRun(
      installLog: string,
      environment: Readonly<Record<string, string>> = {},
    ): Promise<{status: number | null; orders: string[]}> {
      machine = mirrorMachine(MIRRORS);
      const outcome = await displayRun(machine, 0, {
        APT_CALL_SECONDS: '1',
        STAND_IN_HANGING_INSTALLS: '1',
        STAND_IN_INSTALL_LOG: installLog,
        ...environment,
      });
      return {status: outcome.status, orders: orders(outcome)};
    }

    it('#3970: every apt call gives a file up on a mirror after 15 s without bytes, with none of apt’s own retries there', async () => {
      machine = mirrorMachine(MIRRORS);
      const outcome = await displayRun(machine, 1, {
        STAND_IN_FAILED_INSTALLS: '1',
      });
      deepStrictEqual(
        outcome.calls
          .filter(call => call.startsWith('apt-get'))
          .map(call => call.includes(` ${STALL_OPTIONS} `)),
        [true, true, true, true, true],
      );
    });

    it("#3970: after a failed call, the mirror of its Ign: and Err: lines is read last by the next attempts, retagged in the new order, and the first mirror, its last Get: line's, keeps its place", async () => {
      const failedLog = [
        'Ign:6 https://archive.ubuntu.com/ubuntu noble/main amd64 xdotool amd64 1:3.20160805.1-5build1',
        'Err:7 https://archive.ubuntu.com/ubuntu noble/main amd64 wmctrl amd64 1.07-7build1',
        '  Connection timed out',
        'Get:8 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxau6 amd64 1:1.0.9-1build6 [7160 B]',
      ].join('\n');
      deepStrictEqual(await stoppedRun(MIRRORS, failedLog), {
        status: 0,
        orders: [
          FIRST_ORDER,
          'http://azure.archive.ubuntu.com/ubuntu/ priority:1, https://security.ubuntu.com/ubuntu/ priority:2, https://archive.ubuntu.com/ubuntu/ priority:3',
        ],
        copy: [
          'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1',
          'https://security.ubuntu.com/ubuntu/\tpriority:2',
          'https://archive.ubuntu.com/ubuntu/\tpriority:3',
          '',
        ].join('\n'),
      });
    });

    it('#3970: after a call ended at its limit, the mirror of its last Get: line, a file that never finished, is read last by the next attempts', async () => {
      deepStrictEqual(
        await endedRun(
          [
            'Get:6 https://security.ubuntu.com/ubuntu noble-security/main amd64 libxau6 amd64 1:1.0.9-1build6 [7160 B]',
            'Get:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 fonts-urw-base35 all 20200910-8 [11.0 MB]',
          ].join('\n'),
        ),
        {
          status: 0,
          orders: [FIRST_ORDER, AZURE_LAST_ORDER],
        },
      );
    });

    it("#3970: after a call ended at its limit, its last Get: line's mirror, whose file may have come whole, is read ahead of the mirrors its Ign: lines gave files up on", async () => {
      deepStrictEqual(
        await endedRun(
          [
            'Ign:6 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxau6 amd64 1:1.0.9-1build6',
            'Get:6 https://archive.ubuntu.com/ubuntu noble/main amd64 libxau6 amd64 1:1.0.9-1build6 [7160 B]',
          ].join('\n'),
        ),
        {
          status: 0,
          orders: [
            FIRST_ORDER,
            'https://security.ubuntu.com/ubuntu/ priority:1, https://archive.ubuntu.com/ubuntu/ priority:2, http://azure.archive.ubuntu.com/ubuntu/ priority:3',
          ],
        },
      );
    });

    it('#3970: a mirror list of one mirror stays as it is after a failed call stopped on that mirror', async () => {
      deepStrictEqual(
        await stoppedRun(
          'http://azure.archive.ubuntu.com/ubuntu/\n',
          STOPPED_LOG,
        ),
        {
          status: 0,
          orders: [
            'http://azure.archive.ubuntu.com/ubuntu/',
            'http://azure.archive.ubuntu.com/ubuntu/',
          ],
          copy: 'http://azure.archive.ubuntu.com/ubuntu/\n',
        },
      );
    });

    it('#3970: a mirror list whose every mirror a failed call stopped on keeps every mirror, in its order', async () => {
      deepStrictEqual(
        await stoppedRun(MIRRORS, STOPPED_LOG.replace('Get:5', 'Ign:5')),
        {status: 0, orders: [FIRST_ORDER, FIRST_ORDER], copy: MIRRORS},
      );
    });

    it("#3970: the copies of the mirror lists are in a folder of their own outside the run's temporary folder, which apt's download user may enter and read at every depth", async () => {
      machine = mirrorMachine(MIRRORS);
      await displayRun(machine);
      const folder = copiesFolder(machine);
      const parts = path.relative(folder, mirrorCopy(machine)).split(path.sep);
      const entries = [
        folder,
        ...parts.map((part, index) =>
          path.join(folder, ...parts.slice(0, index), part),
        ),
      ];
      deepStrictEqual(
        {
          outside: path.relative(machine.logs, folder).startsWith('..'),
          readable: entries.map(
            entry =>
              statSync(entry).mode &
              (statSync(entry).isDirectory() ? 0o005 : 0o004),
          ),
        },
        {
          outside: true,
          readable: [...entries.slice(0, -1).map(() => 0o005), 0o004],
        },
      );
    });

    it("#2944, #3970: after a run that moved a mirror, the machine's apt files and its mirror list are the same byte for byte, and the install's own source reads the install's copy of the list", async () => {
      machine = mirrorMachine(MIRRORS);
      const before = filesUnder(machine.aptFolder);
      await displayRun(machine, 0, {
        STAND_IN_FAILED_INSTALLS: '1',
        STAND_IN_INSTALL_LOG: STOPPED_LOG,
      });
      deepStrictEqual(
        {
          aptFiles: filesUnder(machine.aptFolder),
          mirrors: readFileSync(
            path.join(machine.base, 'apt-mirrors.txt'),
            'utf8',
          ),
          ownSource: ownSource(machine).includes(
            `URIs: mirror+file:${mirrorCopy(machine)}\n`,
          ),
        },
        {aptFiles: before, mirrors: MIRRORS, ownSource: true},
      );
    });

    it("#4007: after a failed attempt whose update succeeded, the mirror its update's Ign: lines gave files up on is read last, though the install's log names no mirror", async () => {
      deepStrictEqual(
        await stoppedRun(MIRRORS, 'E: Unable to locate package xdotool', {
          STAND_IN_UPDATE_LOG:
            'Ign:1 http://azure.archive.ubuntu.com/ubuntu noble InRelease',
        }),
        {
          status: 0,
          orders: [FIRST_ORDER, AZURE_LAST_ORDER],
          copy: [
            'https://archive.ubuntu.com/ubuntu/\tpriority:1',
            'https://security.ubuntu.com/ubuntu/\tpriority:2',
            'http://azure.archive.ubuntu.com/ubuntu/\tpriority:3',
            '',
          ].join('\n'),
        },
      );
    });

    it("#4007: after an attempt whose install was ended at its limit with no Get: line, the mirror of its update's last Get: line keeps its place", async () => {
      deepStrictEqual(
        await endedRun('', {
          STAND_IN_UPDATE_LOG:
            'Get:1 http://azure.archive.ubuntu.com/ubuntu noble InRelease [256 kB]',
        }),
        {status: 0, orders: [FIRST_ORDER, FIRST_ORDER]},
      );
    });

    it("#4007: a URIs: line that names two mirror lists, the path of the second the start of the first's, reads each through the install's own copy, and a failed call moves the mirror it stopped on last in each copy", async () => {
      const second = [
        'http://mirror.example/ubuntu/\tpriority:1',
        'https://security.ubuntu.com/ubuntu/\tpriority:2',
        '',
      ].join('\n');
      machine = machineWith({
        'sources.list.d/ubuntu.sources': MIRROR_SOURCE.replace(
          'mirror+file:<base>/apt-mirrors.txt',
          'mirror+file:<base>/apt-mirrors.txt2 mirror+file:<base>/apt-mirrors.txt',
        ),
      });
      writeFileSync(path.join(machine.base, 'apt-mirrors.txt'), MIRRORS);
      writeFileSync(path.join(machine.base, 'apt-mirrors.txt2'), second);
      await displayRun(machine, 0, {
        STAND_IN_FAILED_INSTALLS: '1',
        STAND_IN_INSTALL_LOG: [
          'Ign:6 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 xdotool amd64 1:3.20160805.1-5build1',
          'Ign:7 http://mirror.example/ubuntu noble/main amd64 wmctrl amd64 1.07-7build1',
        ].join('\n'),
      });
      deepStrictEqual(
        {
          uris: ownSource(machine)
            .split('\n')
            .filter(line => line.startsWith('URIs:')),
          copies: [
            readFileSync(mirrorCopy(machine, 'apt-mirrors.txt2'), 'utf8'),
            readFileSync(mirrorCopy(machine), 'utf8'),
          ],
        },
        {
          uris: [
            `URIs: mirror+file:${mirrorCopy(machine, 'apt-mirrors.txt2')} mirror+file:${mirrorCopy(machine)}`,
          ],
          copies: [
            [
              'https://security.ubuntu.com/ubuntu/\tpriority:1',
              'http://mirror.example/ubuntu/\tpriority:2',
              '',
            ].join('\n'),
            [
              'https://archive.ubuntu.com/ubuntu/\tpriority:1',
              'https://security.ubuntu.com/ubuntu/\tpriority:2',
              'http://azure.archive.ubuntu.com/ubuntu/\tpriority:3',
              '',
            ].join('\n'),
          ],
        },
      );
    });

    it("#4007: a source whose two stanzas name two mirror lists, the path of the first the start of the second's, reads each through the install's own copy of that list", async () => {
      const second = 'https://security.ubuntu.com/ubuntu/\n';
      machine = machineWith({
        'sources.list.d/ubuntu.sources': `${MIRROR_SOURCE}\n\n${MIRROR_SOURCE.replace('apt-mirrors.txt', 'apt-mirrors.txt2')}`,
      });
      writeFileSync(path.join(machine.base, 'apt-mirrors.txt'), MIRRORS);
      writeFileSync(path.join(machine.base, 'apt-mirrors.txt2'), second);
      await displayRun(machine);
      deepStrictEqual(
        {
          ownSource: ownSource(machine),
          copies: [
            readFileSync(mirrorCopy(machine), 'utf8'),
            readFileSync(mirrorCopy(machine, 'apt-mirrors.txt2'), 'utf8'),
          ],
        },
        {
          ownSource: `${MIRROR_SOURCE.replace('<base>/apt-mirrors.txt', mirrorCopy(machine))}\n\n${MIRROR_SOURCE.replace('<base>/apt-mirrors.txt', mirrorCopy(machine, 'apt-mirrors.txt2'))}\n`,
          copies: [MIRRORS, second],
        },
      );
    });
  },
);
