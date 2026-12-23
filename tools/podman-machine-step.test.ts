/**
 * @fileoverview platform.yml's Podman steps for the containers-podman-machine launch (#5640): the macOS step's script,
 * run as the workflow runs it, in bash -e, over stand-ins for the download, the installer, Podman and the socket's
 * link; and the release both clients' steps pin.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {
  runStepScript,
  stepScript,
  workflowText,
  type StepEnd,
} from './workflow-steps.ts';

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** The macOS step's name in platform.yml. */
const MAC_STEP =
  'Podman 5 and its machine on macOS, for the containers-podman-machine launch';

/** The Windows step's name in platform.yml. */
const WINDOWS_STEP =
  'Podman 5 and its WSL machine, for the containers-podman-machine launch';

/** The download the stand-in runs are given, as the step's environment gives its own. */
const DOWNLOAD = 'https://example.invalid/podman-installer-macos-amd64.pkg';

/** The package's path in the runner's temporary folder of the stand-in runs. */
const PACKAGE = '/runner/temp/podman-installer-macos-amd64.pkg';

/** colima's socket, which the default Docker socket leads to before the step and must after it. */
const COLIMA_SOCKET = '/Users/runner/.colima/default/docker.sock';

/**
 * What the stand-ins hold: whether the package has its pin, whether the installer left its helper, the machine action
 * that fails (none: every one succeeds), and where the default Docker socket leads after the machine ran.
 */
interface FakeRunner {
  pinned: boolean;
  helper: boolean;
  failing: string;
  socket: string;
}

/**
 * Stand-ins for the programs the step calls: each records its call; `shasum` reads the line it checks and ends as the
 * pin says; `sudo` fails the helper's removal when the installer left none; `podman` fails the machine action it is
 * told to; `readlink` prints where the socket leads; and `date` gives one second, so the durations read 0 s.
 */
const STAND_INS = [
  'record() { printf \'%s\\n\' "$*" >>"$PROBE_CALLS"; }',
  'curl() { record curl "$@"; }',
  'shasum() { record shasum "$@"; cat >/dev/null; [ "$PROBE_PINNED" = yes ]; }',
  'sudo() {',
  '  record sudo "$@"',
  '  [ "$*" != "/opt/podman/bin/podman-mac-helper uninstall" ] || [ "$PROBE_HELPER" = yes ]',
  '}',
  'podman() { record podman "$@"; [ "$1 $2" != "machine $PROBE_FAILING" ]; }',
  'readlink() { record readlink "$@"; printf \'%s\\n\' "$PROBE_SOCKET"; }',
  'date() { echo 1000; }',
].join('\n');

/** Runs the macOS step over the stand-ins holding `runner`, with the lines it added to the job's PATH. */
function runMacStep(runner: FakeRunner): StepEnd & {paths: string[]} {
  const folder = mkdtempSync(path.join(tmpdir(), 'podman-step-'));
  const pathFile = path.join(folder, 'path.txt');
  writeFileSync(pathFile, '');
  try {
    const ended = runStepScript(
      STAND_INS,
      stepScript(PLATFORM_WORKFLOW, MAC_STEP),
      {
        PODMAN_URL: DOWNLOAD,
        PODMAN_SHA256: 'f'.repeat(64),
        RUNNER_TEMP: '/runner/temp',
        GITHUB_PATH: pathFile,
        HOME: '/Users/runner',
        PROBE_PINNED: runner.pinned ? 'yes' : 'no',
        PROBE_HELPER: runner.helper ? 'yes' : 'no',
        PROBE_FAILING: runner.failing,
        PROBE_SOCKET: runner.socket,
      },
    );
    return {
      ...ended,
      paths: readFileSync(pathFile, 'utf8').split('\n').filter(Boolean),
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** A runner on which every call succeeds. */
const GOOD_RUNNER: FakeRunner = {
  pinned: true,
  helper: true,
  failing: '',
  socket: COLIMA_SOCKET,
};

/** The calls before the machine's actions, in order. */
const INSTALL_CALLS = [
  `curl -fsSL -o ${PACKAGE} ${DOWNLOAD}`,
  'shasum -a 256 -c -',
  `sudo installer -pkg ${PACKAGE} -target /`,
  'sudo /opt/podman/bin/podman-mac-helper uninstall',
  'podman --version',
];

/** The machine's actions, in order. */
const MACHINE_CALLS = [
  'podman machine init --cpus 1 --memory 2048',
  'podman machine start',
  'podman machine stop',
];

/** The lines a run whose actions all succeed prints. */
const TOOK_LINES = [
  'podman machine init took 0 s',
  'podman machine start took 0 s',
  'podman machine stop took 0 s',
];

/** The calls of a run that reaches its end. */
const ALL_CALLS = [
  ...INSTALL_CALLS,
  ...MACHINE_CALLS,
  'podman machine list',
  'readlink /var/run/docker.sock',
];

/** The env of the step named `stepName` in platform.yml. */
function stepEnvironment(stepName: string): Record<string, string> {
  const workflow = parseYaml(PLATFORM_WORKFLOW) as {
    jobs: Record<
      string,
      {steps?: Array<{name?: string; env?: Record<string, string>}>}
    >;
  };
  return (
    Object.values(workflow.jobs)
      .flatMap(definition => definition.steps ?? [])
      .find(step => step.name === stepName)?.env ?? {}
  );
}

/** The release tag, the asset and whether the sha256 is a full one, of a step's download. */
function pinOf(stepName: string): [string, string, boolean] {
  const environment = stepEnvironment(stepName);
  const download =
    /^https:\/\/github\.com\/containers\/podman\/releases\/download\/(?<tag>v5\.[\d.]+)\/(?<asset>[^/]+)$/u.exec(
      environment.PODMAN_URL ?? '',
    );
  return [
    download?.groups?.tag ?? '',
    download?.groups?.asset ?? '',
    /^[0-9a-f]{64}$/u.test(environment.PODMAN_SHA256 ?? ''),
  ];
}

describe("the Podman steps of platform.yml's macOS and Windows jobs (#5640)", function () {
  this.timeout(30_000);

  it('both steps pin one Podman 5 release, each its own installer with a full sha256', () => {
    const macos = pinOf(MAC_STEP);
    const windows = pinOf(WINDOWS_STEP);
    deepStrictEqual(
      [
        macos.slice(1),
        windows.slice(1),
        macos[0] === windows[0],
        macos[0] !== '',
      ],
      [
        ['podman-installer-macos-amd64.pkg', true],
        ['podman-installer-windows-amd64.msi', true],
        true,
        true,
      ],
    );
  });

  it('a runner that installs and runs the machine passes: init, start and stop in order, the PATH, the socket still colima’s', () => {
    deepStrictEqual(runMacStep(GOOD_RUNNER), {
      status: 0,
      lines: TOOK_LINES,
      calls: ALL_CALLS,
      paths: ['/opt/podman/bin'],
    });
  });

  it('a package without its pin fails before anything is installed', () => {
    deepStrictEqual(runMacStep({...GOOD_RUNNER, pinned: false}), {
      status: 1,
      lines: [
        `::error::the Podman installer from ${DOWNLOAD} doesn't have its pinned sha256 (#5640)`,
      ],
      calls: INSTALL_CALLS.slice(0, 2),
      paths: [],
    });
  });

  it('an installer that left no helper is no failure: the socket check holds', () => {
    deepStrictEqual(runMacStep({...GOOD_RUNNER, helper: false}), {
      status: 0,
      lines: ['no Podman helper to take out', ...TOOK_LINES],
      calls: ALL_CALLS,
      paths: ['/opt/podman/bin'],
    });
  });

  for (const [index, action] of ['init', 'start', 'stop'].entries()) {
    it(`a machine whose ${action} fails on this runner fails the step naming it, as the runner's limitation, and goes no further`, () => {
      deepStrictEqual(runMacStep({...GOOD_RUNNER, failing: action}), {
        status: 1,
        lines: [
          ...TOOK_LINES.slice(0, index),
          `::error::podman machine ${action} failed on this runner after 0 s: a limitation of the hosted runner, for its issue (#5640)`,
        ],
        calls: [...INSTALL_CALLS, ...MACHINE_CALLS.slice(0, index + 1)],
        paths: ['/opt/podman/bin'],
      });
    });
  }

  it('a machine that took the default Docker socket from colima fails the step, naming where the socket leads', () => {
    const taken =
      '/Users/runner/.local/share/containers/podman/machine/podman.sock';
    deepStrictEqual(runMacStep({...GOOD_RUNNER, socket: taken}), {
      status: 1,
      lines: [
        ...TOOK_LINES,
        `::error::the default Docker socket leads to '${taken}' after Podman's machine ran, not to colima's (#5640)`,
      ],
      calls: ALL_CALLS,
      paths: ['/opt/podman/bin'],
    });
  });
});
