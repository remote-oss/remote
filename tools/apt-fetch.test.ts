/**
 * @fileoverview apt-fetch.sh, the acceptance hosts' apt step (#3406): its attempts and the Ubuntu mirror it points the
 * sources at. Each row runs the script itself, with stand-ins for apt-get and sleep on a PATH of their own; the faults
 * are injected through the apt-get stand-in.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {describeHostScriptRuns} from './platform-scope.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {
  buildMachine,
  type Machine,
  removeMachine,
  runOnMachine,
} from './script-machine.ts';

/** The script the rows run. */
const SCRIPT = path.join(
  REPOSITORY_ROOT,
  'tests',
  'acceptance',
  'host-ubuntu',
  'apt-fetch.sh',
);

/** The programs of the machine the script runs, linked into the rows' PATH as they are. */
const MACHINE_PROGRAMS = ['bash', 'cat', 'grep', 'sed'];

/**
 * The stand-ins. apt-get logs its call; its first $STAND_IN_FAILED_UPDATES updates end 100, and its first
 * $STAND_IN_ERR_UPDATES after those print an index error but end 0, as apt-get does when a mirror is down. sleep logs.
 */
const STAND_INS: Readonly<Record<string, string>> = {
  'apt-get': [
    'echo "apt-get $*" >>"$STAND_IN_CALLS"',
    'if [[ " $* " == *" update "* ]]; then',
    '  count=$(($(cat "$STAND_IN_CALLS.updates" 2>/dev/null || echo 0) + 1))',
    '  echo "$count" >"$STAND_IN_CALLS.updates"',
    '  [ "$count" -gt "${STAND_IN_FAILED_UPDATES:-0}" ] || { echo "E: Failed to fetch"; exit 100; }',
    '  failed=$((${STAND_IN_FAILED_UPDATES:-0} + ${STAND_IN_ERR_UPDATES:-0}))',
    '  [ "$count" -gt "$failed" ] || echo "Err:1 http://archive.ubuntu.com/ubuntu resolute InRelease"',
    'fi',
  ].join('\n'),
  sleep: 'echo "sleep $*" >>"$STAND_IN_CALLS"',
};

/** The deb822 sources of the Ubuntu 26.04 base image. */
const UBUNTU_SOURCES = [
  'Types: deb',
  'URIs: http://archive.ubuntu.com/ubuntu/',
  'Suites: resolute resolute-updates resolute-backports',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
  'Types: deb',
  'URIs: http://security.ubuntu.com/ubuntu/',
  'Suites: resolute-security',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
].join('\n');

/** The one-line sources of the Ubuntu 18.04 base image. */
const BIONIC_LIST =
  'deb http://archive.ubuntu.com/ubuntu/ bionic main\ndeb http://security.ubuntu.com/ubuntu/ bionic-security main\n';

/** The deb822 sources of an arm64 image, on ports.ubuntu.com. */
const PORTS_SOURCES = [
  'Types: deb',
  'URIs: https://ports.ubuntu.com/ubuntu-ports/',
  'Suites: resolute resolute-updates resolute-security',
  'Architectures: arm64',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
].join('\n');

/** A machine whose apt folder holds both images' sources and an arm64 image's ports sources. */
function aptMachine(): Machine {
  return buildMachine(
    'apt-fetch-',
    MACHINE_PROGRAMS,
    STAND_INS,
    {
      'sources.list.d/ubuntu.sources': UBUNTU_SOURCES,
      'sources.list': BIONIC_LIST,
      'sources.list.d/ports.sources': PORTS_SOURCES,
    },
    'ID=ubuntu\n',
  );
}

/** Runs the script on a new machine with `environment`, and gives its outcome with the sources it left. */
function fetchRun(environment: Readonly<Record<string, string>>): {
  status: number | null;
  output: string;
  calls: string[];
  sources: string;
  list: string;
  ports: string;
} {
  const machine = aptMachine();
  try {
    const wrapper = path.join(machine.base, 'fetch-openssh');
    writeFileSync(wrapper, `exec bash '${SCRIPT}' openssh-server\n`);
    const outcome = runOnMachine(wrapper, machine, {
      APT_FETCH_SOURCES: machine.aptFolder,
      TMPDIR: machine.logs,
      ...environment,
    });
    return {
      ...outcome,
      sources: readFileSync(
        path.join(machine.aptFolder, 'sources.list.d', 'ubuntu.sources'),
        'utf8',
      ),
      list: readFileSync(path.join(machine.aptFolder, 'sources.list'), 'utf8'),
      ports: readFileSync(
        path.join(machine.aptFolder, 'sources.list.d', 'ports.sources'),
        'utf8',
      ),
    };
  } finally {
    removeMachine(machine);
  }
}

/** The calls of a run with the apt-get options left out: `update` and `install <packages>`, and the sleeps. */
function steps(calls: readonly string[]): string[] {
  return calls.map(call =>
    call
      .replace(' -o Acquire::Retries=3', '')
      .replace(' -y --no-install-recommends', ''),
  );
}

describeHostScriptRuns('apt-fetch.sh: the attempts (#3406)', () => {
  it('#3406: two failed updates, then an update that works and the install, with the pauses between', () => {
    const outcome = fetchRun({STAND_IN_FAILED_UPDATES: '2'});
    deepStrictEqual(
      [outcome.status, steps(outcome.calls)],
      [
        0,
        [
          'apt-get update',
          'sleep 15',
          'apt-get update',
          'sleep 60',
          'apt-get update',
          'apt-get install openssh-server',
        ],
      ],
    );
  });

  it('#3406: an update that ends 0 but names an index error is a failed attempt, so the install waits for a whole one', () => {
    const outcome = fetchRun({STAND_IN_ERR_UPDATES: '1'});
    deepStrictEqual(
      [outcome.status, steps(outcome.calls)],
      [
        0,
        [
          'apt-get update',
          'sleep 15',
          'apt-get update',
          'apt-get install openssh-server',
        ],
      ],
    );
  });

  it('#3406: three failed attempts end the step with an error naming the sources, and no install', () => {
    const outcome = fetchRun({STAND_IN_FAILED_UPDATES: '9'});
    deepStrictEqual(
      [
        outcome.status,
        steps(outcome.calls),
        outcome.output.includes(
          'apt-fetch: apt failed in each of 3 attempts, from the default sources',
        ),
      ],
      [
        1,
        [
          'apt-get update',
          'sleep 15',
          'apt-get update',
          'sleep 60',
          'apt-get update',
        ],
        true,
      ],
    );
  });
});

describeHostScriptRuns('apt-fetch.sh: the mirror (#3406)', () => {
  it("#3406: no UBUNTU_MIRROR leaves the image's sources as they are", () => {
    const outcome = fetchRun({});
    deepStrictEqual(
      [outcome.status, outcome.sources, outcome.list],
      [0, UBUNTU_SOURCES, BIONIC_LIST],
    );
  });

  it('#3406: an official mirror replaces archive and security.ubuntu.com in both formats, and keeps every Signed-By', () => {
    const outcome = fetchRun({
      UBUNTU_MIRROR: 'http://azure.archive.ubuntu.com/ubuntu/',
    });
    const azure = 'http://azure.archive.ubuntu.com/ubuntu/';
    deepStrictEqual(
      [outcome.status, outcome.sources, outcome.list],
      [
        0,
        UBUNTU_SOURCES.replaceAll(
          'http://archive.ubuntu.com/ubuntu/',
          azure,
        ).replaceAll('http://security.ubuntu.com/ubuntu/', azure),
        BIONIC_LIST.replaceAll(
          'http://archive.ubuntu.com/ubuntu/',
          azure,
        ).replaceAll('http://security.ubuntu.com/ubuntu/', azure),
      ],
    );
  });

  it("#3406: an archive mirror (/ubuntu) leaves an arm64 image's ports.ubuntu.com line as it is", () => {
    const outcome = fetchRun({
      UBUNTU_MIRROR: 'http://azure.archive.ubuntu.com/ubuntu',
    });
    deepStrictEqual([outcome.status, outcome.ports], [0, PORTS_SOURCES]);
  });

  it('#3406: a ports mirror (/ubuntu-ports) replaces only the ports.ubuntu.com line, and leaves archive and security as they are', () => {
    const outcome = fetchRun({
      UBUNTU_MIRROR: 'http://ports.ubuntu.com/ubuntu-ports/',
    });
    deepStrictEqual(
      [outcome.status, outcome.sources, outcome.list, outcome.ports],
      [
        0,
        UBUNTU_SOURCES,
        BIONIC_LIST,
        PORTS_SOURCES.replace(
          'https://ports.ubuntu.com/ubuntu-ports/',
          'http://ports.ubuntu.com/ubuntu-ports/',
        ),
      ],
    );
  });

  it('#3406: a mirror that is not an official Ubuntu one ends the step before any apt call, with the sources as they were', () => {
    const outcomes = [
      'http://mirror.example.com/ubuntu/',
      'http://example.com/x.archive.ubuntu.com/ubuntu/',
      'ftp://archive.ubuntu.com/ubuntu/',
      'http://azure.archive.ubuntu.com/debian/',
      'http://us.archive.ubuntu.com/ubuntu-ports/',
    ].map(mirror => {
      const outcome = fetchRun({UBUNTU_MIRROR: mirror});
      return [
        outcome.status,
        outcome.calls,
        outcome.sources === UBUNTU_SOURCES,
      ];
    });
    deepStrictEqual(
      outcomes,
      Array.from({length: 5}, () => [1, [], true]),
    );
  });
});
