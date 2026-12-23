/**
 * @fileoverview platform.yml's Windows step that installs Gpg4win for the containers-agent launch (#5789), its pin
 * and its condition read from the workflow, and its script run as the workflow runs it, in pwsh with
 * $ErrorActionPreference 'stop', over stand-ins for the download, the hash, the installer and gpgconf.
 */

import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {stepScript, workflowText} from './workflow-steps.ts';

/** The step's name in platform.yml. */
const STEP_NAME = 'Gpg4win, for the containers-agent launch';

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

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

/** How the step ended, what it printed, the calls it made, in order, and the folders it put on PATH. */
interface StepEnd {
  status: number | null;
  lines: string[];
  calls: string[];
  paths: string[];
}

/**
 * Stand-ins for the commands the step calls: each records its call; Invoke-WebRequest writes the file, Get-FileHash
 * gives the runner's hash, Start-Process makes GnuPG\bin\gpgconf.exe where the runner says and ends with its exit
 * code, and gpgconf prints its version or the extra socket.
 */
const STAND_INS = [
  "$ErrorActionPreference = 'stop'",
  'function Write-Call([string]$Text) { Add-Content -LiteralPath $env:PROBE_CALLS -Value $Text }',
  'function Invoke-WebRequest {',
  '  [CmdletBinding()] param([Parameter(Position = 0)][string]$Uri, [string]$OutFile)',
  '  Write-Call "download $Uri"',
  "  Set-Content -LiteralPath $OutFile -Value 'installer'",
  '}',
  'function Get-FileHash {',
  '  [CmdletBinding()] param([Parameter(Position = 0)][string]$Path, [string]$Algorithm)',
  '  Write-Call "hash $Algorithm"',
  '  [pscustomobject]@{Hash = $env:PROBE_HASH}',
  '}',
  'function Start-Process {',
  '  [CmdletBinding()] param([string]$FilePath, [string[]]$ArgumentList, [switch]$Wait, [switch]$PassThru)',
  '  Write-Call "install $($ArgumentList -join \' \')"',
  '  if ($env:PROBE_INSTALLS_IN) {',
  "    $bin = Join-Path $env:PROBE_INSTALLS_IN 'GnuPG\\bin'",
  '    New-Item -ItemType Directory -Force $bin | Out-Null',
  "    Set-Content -LiteralPath (Join-Path $bin 'gpgconf.exe') -Value ''",
  '  }',
  '  [pscustomobject]@{ExitCode = [int]$env:PROBE_EXIT}',
  '}',
  'function gpgconf {',
  '  Write-Call "gpgconf $($args -join \' \')"',
  "  if ($args[0] -eq '--version') { 'gpgconf (GnuPG) 2.5.14'; 'libgcrypt 1.11.2' } else { $env:PROBE_SOCKET }",
  '}',
].join('\n');

/** The non-empty lines of `file`, or none when the step never wrote it. */
function linesOf(file: string): string[] {
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .split(/\r?\n/u)
        .filter(line => line !== '')
    : [];
}

/** Runs the step over the stand-ins, on `runner`, with its Program Files folders under a folder of its own. */
function runStep(runner: FakeRunner): StepEnd & {folders: string[]} {
  const folder = mkdtempSync(path.join(tmpdir(), 'gpg4win-step-'));
  const callsFile = path.join(folder, 'calls.txt');
  const pathFile = path.join(folder, 'path.txt');
  const programFolders = {
    ProgramFiles: path.join(folder, 'programs'),
    'ProgramFiles(x86)': path.join(folder, 'programs86'),
  };
  try {
    const ended = spawnSync(
      'pwsh',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `${STAND_INS}\n${stepScript(PLATFORM_WORKFLOW, STEP_NAME)}`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          GPG4WIN_URL: DOWNLOAD,
          GPG4WIN_SHA256: PINNED_SHA256,
          RUNNER_TEMP: folder,
          GITHUB_PATH: pathFile,
          ...programFolders,
          PROBE_HASH: runner.hash,
          PROBE_EXIT: String(runner.exitCode),
          PROBE_INSTALLS_IN: runner.installsIn
            ? programFolders[runner.installsIn]
            : '',
          PROBE_SOCKET: EXTRA_SOCKET,
          PROBE_CALLS: callsFile,
        },
      },
    );
    return {
      status: ended.status,
      lines: ended.stdout.split(/\r?\n/u).filter(line => line !== ''),
      calls: linesOf(callsFile),
      paths: linesOf(pathFile),
      folders: Object.values(programFolders).map(programFiles =>
        path.join(programFiles, 'GnuPG', 'bin'),
      ),
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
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

/** The step's condition and env, as platform.yml's Windows job gives them. */
function stepDefinition(): {if?: string; env?: Record<string, string>} {
  const workflow = parseYaml(PLATFORM_WORKFLOW) as {
    jobs: Record<
      string,
      {
        steps?: Array<{
          name?: string;
          if?: string;
          env?: Record<string, string>;
        }>;
      }
    >;
  };
  return (
    workflow.jobs.windows?.steps?.find(step => step.name === STEP_NAME) ?? {}
  );
}

describe("platform.yml's Windows step that installs Gpg4win for the containers-agent launch (#5789)", function () {
  this.timeout(60_000);

  it("runs in the Windows job for the containers-agent launch, and pins one Gpg4win release's installer with a full sha256", () => {
    const definition = stepDefinition();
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
      paths: [ended.folders[0]],
      folders: ended.folders,
    });
  });

  it('an installer that puts GnuPG in Program Files (x86) passes with that bin on PATH', () => {
    const ended = runStep({...GOOD_RUNNER, installsIn: 'ProgramFiles(x86)'});
    deepStrictEqual(ended, {
      status: 0,
      lines: GOOD_LINES,
      calls: ALL_CALLS,
      paths: [ended.folders[1]],
      folders: ended.folders,
    });
  });

  it('a download without its pin fails before the installer runs, naming the hash it has', () => {
    const ended = runStep({...GOOD_RUNNER, hash: 'B'.repeat(64)});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::the Gpg4win installer from ${DOWNLOAD} has sha256 ${'b'.repeat(64)}, not its pin (#5789)`,
      ],
      calls: DOWNLOAD_CALLS,
      paths: [],
      folders: ended.folders,
    });
  });

  it("an installer that fails on this runner fails the step with its exit code, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, exitCode: 2});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        "::error::Gpg4win's installer ended with exit code 2 on this runner: a limitation of the hosted runner, for its issue (#5789)",
      ],
      calls: [...DOWNLOAD_CALLS, 'install /S'],
      paths: [],
      folders: ended.folders,
    });
  });

  it("an installer that leaves no gpgconf.exe fails the step naming both folders, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, installsIn: ''});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::Gpg4win's installer left no gpgconf.exe in ${ended.folders.join(' or ')} on this runner: a limitation of the hosted runner, for its issue (#5789)`,
      ],
      calls: [...DOWNLOAD_CALLS, 'install /S'],
      paths: [],
      folders: ended.folders,
    });
  });
});
