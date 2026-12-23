/**
 * @fileoverview platform.yml's Windows step that installs Gpg4win for the containers-agent launch (#5789), its pin
 * and its condition read from the workflow, and its script run as the workflow runs it, in pwsh with
 * $ErrorActionPreference 'stop', over stand-ins for the download, the hash, the installer and gpgconf.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  installerFaultRows,
  platformStep,
  runInstallStep,
  type InstallEnd,
} from './install-step-rows.ts';

/** The step's name in platform.yml. */
const STEP_NAME = 'Gpg4win, for the containers-agent launch';

/** The download the stand-in runs give the step, and the sha256 it pins. */
const DOWNLOAD = 'https://example.invalid/gpg4win.exe';
const PINNED_SHA256 = 'a'.repeat(64);

/** The agent's extra socket the gpgconf stand-in names. */
const EXTRA_SOCKET = 'C:\\runner\\gnupg\\S.gpg-agent.extra';

/** What the stand-ins hold: the hash the download has, the installer's exit code and where it puts GnuPG. */
interface FakeRunner {
  /** The SHA256 Get-FileHash gives, upper-case as it prints it. */
  hash: string;
  /** The installer's exit code. */
  exitCode: number;
  /** The variable naming the Program Files folder the installer puts GnuPG\bin\gpgconf.exe in, or none. */
  installsIn: 'ProgramFiles' | 'ProgramFiles(x86)' | '';
}

/** The Program Files folders of a run in `folder`, by the variable that names each. */
function programFoldersOf(folder: string): Record<string, string> {
  return {
    ProgramFiles: path.join(folder, 'programs'),
    'ProgramFiles(x86)': path.join(folder, 'programs86'),
  };
}

/** The two GnuPG bin folders the step looks in, in the order it looks, for a run in `folder`. */
function gnupgBinsOf(folder: string): string[] {
  return Object.values(programFoldersOf(folder)).map(programFiles =>
    path.join(programFiles, 'GnuPG', 'bin'),
  );
}

/** gpgconf's stand-in, which prints its version or the extra socket. */
const GPGCONF_STAND_IN = [
  'function gpgconf {',
  '  Write-Call "gpgconf $($args -join \' \')"',
  "  if ($args[0] -eq '--version') { 'gpgconf (GnuPG) 2.5.14'; 'libgcrypt 1.11.2' } else { $env:PROBE_SOCKET }",
  '}',
].join('\n');

/** Runs the step over the stand-ins, on `runner`, with its Program Files folders in the run's folder. */
function runStep(runner: FakeRunner): InstallEnd {
  return runInstallStep(STEP_NAME, GPGCONF_STAND_IN, folder => {
    const programFolders = programFoldersOf(folder);
    return {
      GPG4WIN_URL: DOWNLOAD,
      GPG4WIN_SHA256: PINNED_SHA256,
      ...programFolders,
      PROBE_HASH: runner.hash,
      PROBE_EXIT: String(runner.exitCode),
      PROBE_INSTALLED_FILE: runner.installsIn
        ? path.join(
            programFolders[runner.installsIn] ?? '',
            'GnuPG',
            'bin',
            'gpgconf.exe',
          )
        : '',
      PROBE_SOCKET: EXTRA_SOCKET,
    };
  });
}

/** A runner whose download has its pin and whose installer puts the 64-bit GnuPG in Program Files. */
const GOOD_RUNNER: FakeRunner = {
  hash: PINNED_SHA256.toUpperCase(),
  exitCode: 0,
  installsIn: 'ProgramFiles',
};

/** The calls before the installer runs, in order. */
const DOWNLOAD_CALLS = [`download ${DOWNLOAD}`, 'hash SHA256'];

/** The calls of a run that reaches its end. */
const ALL_CALLS = [
  ...DOWNLOAD_CALLS,
  'install /S',
  'gpgconf --version',
  'gpgconf --list-dirs agent-extra-socket',
];

/** The lines a run that reaches its end prints. */
const GOOD_LINES = [
  'gpgconf (GnuPG) 2.5.14',
  `the agent's extra socket: ${EXTRA_SOCKET}`,
];

describe("platform.yml's Windows step that installs Gpg4win for the containers-agent launch (#5789)", function () {
  this.timeout(60_000);

  it("runs in the Windows job for the containers-agent launch, and pins one Gpg4win release's installer with a full sha256", () => {
    const definition = platformStep(STEP_NAME);
    deepStrictEqual(
      [
        definition.if,
        /^https:\/\/files\.gpg4win\.org\/gpg4win-\d+\.\d+\.\d+\.exe$/u.test(
          definition.env?.GPG4WIN_URL ?? '',
        ),
        /^[0-9a-f]{64}$/u.test(definition.env?.GPG4WIN_SHA256 ?? ''),
      ],
      ["contains(env.LAUNCHES, 'containers-agent')", true, true],
    );
  });

  it('an installer that puts GnuPG in Program Files passes: its bin on PATH, the version and the extra socket printed', () => {
    const ended = runStep(GOOD_RUNNER);
    deepStrictEqual(ended, {
      status: 0,
      lines: GOOD_LINES,
      calls: ALL_CALLS,
      paths: [gnupgBinsOf(ended.folder)[0]],
      environment: [],
      folder: ended.folder,
    });
  });

  it('an installer that puts GnuPG in Program Files (x86) passes with that bin on PATH', () => {
    const ended = runStep({...GOOD_RUNNER, installsIn: 'ProgramFiles(x86)'});
    deepStrictEqual(ended, {
      status: 0,
      lines: GOOD_LINES,
      calls: ALL_CALLS,
      paths: [gnupgBinsOf(ended.folder)[1]],
      environment: [],
      folder: ended.folder,
    });
  });

  installerFaultRows(
    {product: 'Gpg4win', download: DOWNLOAD, issue: '#5789'},
    fault => runStep({...GOOD_RUNNER, ...fault}),
  );

  it("an installer that leaves no gpgconf.exe fails the step naming both folders, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, installsIn: ''});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::Gpg4win's installer left no gpgconf.exe in ${gnupgBinsOf(ended.folder).join(' or ')} on this runner: a limitation of the hosted runner, for its issue (#5789)`,
      ],
      calls: [...DOWNLOAD_CALLS, 'install /S'],
      paths: [],
      environment: [],
      folder: ended.folder,
    });
  });
});
