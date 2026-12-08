/**
 * @fileoverview install-podman: its downloads and the apt step of the packages it builds Podman with. Each row runs
 * the script itself on a PATH of its own, with stand-ins for the network tools and the privileged commands, and stops
 * it at `git`, the first step after apt.
 */

import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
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
const SCRIPT = path.join(REPOSITORY_ROOT, 'tools', 'install-podman');

/** The programs of the machine the script runs, linked into the rows' PATH as they are. */
const MACHINE_PROGRAMS = [
  'bash',
  'basename',
  'cat',
  'cp',
  'grep',
  'mkdir',
  'mktemp',
  'rm',
  'sed',
  'tail',
  'tee',
  'timeout',
  'tr',
  'uname',
];

/**
 * The stand-ins, each a bash script that writes its arguments as one line of the call log. sudo runs a command as
 * itself, except the commands that would write the machine's folders, which are logged and skipped. apt-get fails the
 * first $STAND_IN_FAILED_INSTALLS installs, and takes $STAND_IN_APT_SECONDS seconds when that is set.
 */
const STAND_INS: Readonly<Record<string, string>> = {
  sudo: [
    'while [[ $1 == *=* ]]; do export "$1"; shift; done',
    'case "$1" in',
    '  cp | mkdir | tee | install | chmod | usermod) echo "sudo $*" >>"$STAND_IN_CALLS"; [ "${STAND_IN_CLOSE_STDIN:-}" = 1 ] || cat >/dev/null || true ;;',
    '  *) exec "$@" ;;',
    'esac',
  ].join('\n'),
  'apt-get': [
    'echo "apt-get $*" >>"$STAND_IN_CALLS"',
    'while [ "$SECONDS" -lt "${STAND_IN_APT_SECONDS:-0}" ]; do :; done',
    'if [[ " $* " == *" install "* ]]; then',
    '  count=$(($(cat "$STAND_IN_CALLS.installs" 2>/dev/null || echo 0) + 1))',
    '  echo "$count" >"$STAND_IN_CALLS.installs"',
    '  [ "$count" -gt "${STAND_IN_FAILED_INSTALLS:-0}" ] || { echo "E: Failed to fetch https://security.ubuntu.com/pool/libassuan-dev Connection failed"; exit 100; }',
    'fi',
  ].join('\n'),
  'apt-cache': 'echo "apt-cache $*" >>"$STAND_IN_CALLS"',
  dpkg: 'echo "dpkg $*" >>"$STAND_IN_CALLS"\n[ "$1" != --print-architecture ] || echo amd64',
  sleep: 'echo "sleep $*" >>"$STAND_IN_CALLS"',
  curl: 'echo "curl $*" >>"$STAND_IN_CALLS"',
  sha256sum:
    'echo "sha256sum $*" >>"$STAND_IN_CALLS"\n[ "${STAND_IN_CLOSE_STDIN:-}" = 1 ] || cat >/dev/null',
  // eslint-disable-next-line id-length -- the program's name
  tar: 'echo "tar $*" >>"$STAND_IN_CALLS"',
  // eslint-disable-next-line id-length -- the program's name
  git: 'echo "git $*" >>"$STAND_IN_CALLS"\nexit 1',
};

/** A machine for a row: an Ubuntu runner whose apt folder holds the Ubuntu archive source and a Microsoft one. */
function ubuntuMachine(): Machine {
  return buildMachine(
    'install-podman-',
    MACHINE_PROGRAMS,
    STAND_INS,
    {
      'sources.list.d/ubuntu.sources':
        'Types: deb\nURIs: http://archive.ubuntu.com/ubuntu/\nSuites: noble\nComponents: main\n',
      'sources.list.d/microsoft-prod.list':
        'deb [arch=amd64] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n',
    },
    'ID=ubuntu\nVERSION_CODENAME=noble\n',
  );
}

/** Runs the script on `machine` with the environment `extra` added to the stand-ins'. */
function podmanRun(
  machine: Machine,
  extra: Readonly<Record<string, string>> = {},
): ScriptRun {
  return runOnMachine(SCRIPT, machine, {
    INSTALL_PODMAN_APT_SOURCES: machine.aptFolder,
    INSTALL_PODMAN_OS_RELEASE: machine.release,
    ...extra,
  });
}

/** The text of a BASH_ENV file that makes the script's own printf and echo wait before they write, as a busy machine does. */
const SLOW_WRITERS = [
  '[[ $0 == */install-podman ]] || return 0',
  'wait_a_while() { timeout 0.3 tail -f /dev/null || true; }',
  'printf() { wait_a_while; builtin printf "$@"; }',
  'echo() { wait_a_while; builtin echo "$@"; }',
].join('\n');

/** The apt-get calls and the pauses of a run, in order. */
function aptCalls(outcome: ScriptRun): string[] {
  return outcome.calls.filter(
    call => call.startsWith('apt-get') || call.startsWith('sleep'),
  );
}

/** The apt-get call of `command` as the script makes it, with the options that point at the install's own folder. */
function aptCall(machine: Machine, command: string): string {
  const folder = path.join(machine.logs, 'install-podman-apt');
  const packages =
    command === 'install' ? ' -y libseccomp-dev libgpgme-dev pkg-config' : '';
  return `apt-get ${command} -o DPkg::Lock::Timeout=300 -o Acquire::Retries=0 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o Dpkg::Use-Pty=0 -o Dir::Etc::sourcelist=${folder}/sources.list -o Dir::Etc::sourceparts=${folder}/sources.list.d${packages}`;
}

describePosixClientPaths(
  'install-podman (the hardening of release train 130’s gate)',
  () => {
    let machine: Machine | undefined;

    afterEach(() => {
      if (machine !== undefined) {
        removeMachine(machine);
        machine = undefined;
      }
    });

    it('installs the build packages from the runner’s Ubuntu source alone, each file given up on a mirror after 15 s without bytes, with none of apt’s own retries there, before it fetches the source', () => {
      machine = ubuntuMachine();
      const outcome = podmanRun(machine);
      deepStrictEqual(
        {
          aptCalls: aptCalls(outcome),
          sources: readFileSync(
            path.join(
              machine.logs,
              'install-podman-apt',
              'sources.list.d',
              'ubuntu.sources',
            ),
            'utf8',
          ).includes('archive.ubuntu.com'),
          microsoft: existsSync(
            path.join(
              machine.logs,
              'install-podman-apt',
              'sources.list.d',
              'microsoft-prod.list',
            ),
          ),
          reachedGit: outcome.calls.some(call => call.startsWith('git init')),
        },
        {
          aptCalls: [aptCall(machine, 'update'), aptCall(machine, 'install')],
          sources: true,
          microsoft: false,
          reachedGit: true,
        },
      );
    });

    it('tries a failed install again from a fresh update after 15 s, and a third time after 180 s', () => {
      machine = ubuntuMachine();
      const outcome = podmanRun(machine, {STAND_IN_FAILED_INSTALLS: '2'});
      deepStrictEqual(
        {
          status: outcome.status,
          aptCalls: aptCalls(outcome),
          reachedGit: outcome.calls.some(call => call.startsWith('git init')),
        },
        {
          status: 1,
          aptCalls: [
            aptCall(machine, 'update'),
            aptCall(machine, 'install'),
            'sleep 15',
            aptCall(machine, 'update'),
            aptCall(machine, 'install'),
            'sleep 180',
            aptCall(machine, 'update'),
            aptCall(machine, 'install'),
          ],
          reachedGit: true,
        },
      );
    });

    it('fails, naming the packages and printing their candidates, when the third attempt fails too, and fetches no source', () => {
      machine = ubuntuMachine();
      const outcome = podmanRun(machine, {STAND_IN_FAILED_INSTALLS: '3'});
      deepStrictEqual(
        {
          status: outcome.status,
          installs: outcome.calls.filter(call =>
            call.startsWith('apt-get install'),
          ).length,
          named: outcome.output.includes(
            'install-podman: could not install libseccomp-dev libgpgme-dev pkg-config; their candidates and the sources:',
          ),
          policy: outcome.calls.filter(call => call.startsWith('apt-cache'))
            .length,
          reachedGit: outcome.calls.some(call => call.startsWith('git init')),
        },
        {status: 1, installs: 3, named: true, policy: 1, reachedGit: false},
      );
    });

    it('makes no attempt after the apt step has used its time budget, and says so', () => {
      machine = ubuntuMachine();
      const outcome = podmanRun(machine, {
        APT_BUDGET_SECONDS: '1',
        STAND_IN_APT_SECONDS: '3',
        STAND_IN_FAILED_INSTALLS: '3',
      });
      deepStrictEqual(
        {
          status: outcome.status,
          calls: aptCalls(outcome).length,
          said: outcome.output.includes('so there is no attempt 2'),
          reachedGit: outcome.calls.some(call => call.startsWith('git init')),
        },
        {status: 1, calls: 1, said: true, reachedGit: false},
      );
    });

    it('writes nothing through a pipe whose reader can end first: stand-ins that read no input, behind a slow writer, fail no step before apt', () => {
      machine = ubuntuMachine();
      const slow = path.join(machine.base, 'slow-writers.sh');
      writeFileSync(slow, SLOW_WRITERS);
      const outcome = podmanRun(machine, {
        BASH_ENV: slow,
        STAND_IN_CLOSE_STDIN: '1',
      });
      deepStrictEqual(
        {
          status: outcome.status,
          installs: outcome.calls.filter(call =>
            call.startsWith('apt-get install'),
          ).length,
          reachedGit: outcome.calls.some(call => call.startsWith('git init')),
        },
        {status: 1, installs: 1, reachedGit: true},
      );
    });

    it('tries each archive download again, as the release network’s 5xx answers pass in a few seconds', () => {
      machine = ubuntuMachine();
      const outcome = podmanRun(machine);
      deepStrictEqual(
        outcome.calls
          .filter(call => call.startsWith('curl'))
          .map(call => call.includes('--retry 6 --retry-all-errors')),
        [true, true],
      );
    });
  },
);
