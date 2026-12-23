/**
 * @fileoverview The rows of a Windows step of platform.yml that installs a pinned release: the step read by its name,
 * its script run through runPowerShellStepScript over stand-ins, in PowerShell, for the download, its hash and the
 * installer, in a folder of its own for RUNNER_TEMP, GITHUB_PATH and GITHUB_ENV, and the two rows every such step has.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  runPowerShellStepScript,
  stepNamed,
  workflowText,
  type StepEnd,
  type WorkflowStep,
} from './workflow-steps.ts';

/**
 * Each stand-in records its call through Write-Call, which a row's own stand-ins may use too. Invoke-WebRequest
 * writes the file, Get-FileHash gives $env:PROBE_HASH, and Get-CimInstance lists the processes the installer left.
 * Start-Process acts as it does: with -Wait it also waits for the processes the installer leaves running, which never
 * end, and only -PassThru returns the process. The process's WaitForExit lets the installer make the file
 * $env:PROBE_INSTALLED_FILE, when it names one, and end, unless the runner's installer never ends; its ExitCode is
 * $env:PROBE_EXIT only once it has ended and its Handle was read, as a process's exit code is only kept for a handle
 * opened while it ran.
 */
const INSTALLER_STAND_INS = [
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
  '  $process = [pscustomobject]@{Id = [int]$env:PROBE_INSTALLER; Opened = $false; Ended = $false}',
  '  $process | Add-Member ScriptProperty Handle { $this.Opened = $true; 1 }',
  '  $process | Add-Member ScriptProperty ExitCode { if ($this.Ended -and $this.Opened) { [int]$env:PROBE_EXIT } }',
  '  $process | Add-Member ScriptMethod WaitForExit {',
  '    param([int]$Milliseconds)',
  '    Write-Call "wait $Milliseconds"',
  "    if ($env:PROBE_ENDS -ne 'yes') { return $false }",
  '    if ($env:PROBE_INSTALLED_FILE) {',
  '      New-Item -ItemType Directory -Force (Split-Path -Parent $env:PROBE_INSTALLED_FILE) | Out-Null',
  "      Set-Content -LiteralPath $env:PROBE_INSTALLED_FILE -Value ''",
  '    }',
  '    $this.Ended = $true',
  '    $true',
  '  }',
  '  if ($Wait) {',
  '    if ($env:PROBE_LEAVES) { throw "Start-Process -Wait waits for $env:PROBE_LEAVES, which the installer left running" }',
  '    $process.WaitForExit(-1) | Out-Null',
  '    $process.Opened = $true',
  '  }',
  '  if ($PassThru) { $process }',
  '}',
  'function Get-CimInstance {',
  '  [CmdletBinding()] param([Parameter(Position = 0)][string]$ClassName, [string]$Filter)',
  '  Write-Call "processes $ClassName $Filter"',
  "  $env:PROBE_LEAVES -split ',' | Where-Object { $_ } | ForEach-Object { [pscustomobject]@{Name = $_} }",
  '}',
].join('\n');

/** The process id the Start-Process stand-in gives the installer. */
const INSTALLER_PROCESS = '4321';

/** What the installer's stand-ins do on a runner. */
export interface InstallerRunner {
  /** The SHA256 Get-FileHash gives, upper-case as it prints it. */
  hash: string;
  /** The installer's exit code. */
  exitCode: number;
  /** The processes the installer starts and leaves running, by name. */
  leaves: string[];
  /** Whether the installer's own process ends. */
  ends: boolean;
}

/** A runner whose download has the pin `pinnedSha256` and whose installer ends with 0, leaving nothing running. */
export function goodInstaller(pinnedSha256: string): InstallerRunner {
  return {
    hash: pinnedSha256.toUpperCase(),
    exitCode: 0,
    leaves: [],
    ends: true,
  };
}

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** How an install step ended: what runPowerShellStepScript gives, the lines it added to GITHUB_PATH and to GITHUB_ENV, and the folder it ran in, gone since. */
export interface InstallEnd extends StepEnd {
  paths: string[];
  environment: string[];
  folder: string;
}

/** platform.yml's step named `stepName`, with its condition and environment; an empty step when none has that name. */
export function platformStep(stepName: string): WorkflowStep {
  return stepNamed(PLATFORM_WORKFLOW, stepName);
}

/**
 * Runs the script of platform.yml's step `stepName` over the installer's stand-ins, acting as `installer` says, and
 * the row's own `standIns`, in a new folder that is RUNNER_TEMP and holds the GITHUB_PATH and GITHUB_ENV files.
 * `environmentOf` gives the rest of the step's environment for that folder; the folder is removed once the files are
 * read.
 */
export function runInstallStep(
  stepName: string,
  standIns: string,
  installer: InstallerRunner,
  environmentOf: (folder: string) => Record<string, string>,
): InstallEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'install-step-'));
  const pathFile = path.join(folder, 'path.txt');
  const environmentFile = path.join(folder, 'environment.txt');
  writeFileSync(pathFile, '');
  writeFileSync(environmentFile, '');
  try {
    const ended = runPowerShellStepScript(
      [INSTALLER_STAND_INS, standIns].join('\n'),
      platformStep(stepName).run ?? '',
      {
        ...environmentOf(folder),
        PROBE_HASH: installer.hash,
        PROBE_EXIT: String(installer.exitCode),
        PROBE_LEAVES: installer.leaves.join(','),
        PROBE_ENDS: installer.ends ? 'yes' : 'no',
        PROBE_INSTALLER: INSTALLER_PROCESS,
        RUNNER_TEMP: folder,
        GITHUB_PATH: pathFile,
        GITHUB_ENV: environmentFile,
      },
    );
    return {
      ...ended,
      paths: readFileSync(pathFile, 'utf8').split('\n').filter(Boolean),
      environment: readFileSync(environmentFile, 'utf8')
        .split('\n')
        .filter(Boolean),
      folder,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** The step's names in its lines: the release's, the download's address in the rows, and the step's issue. */
export interface InstalledRelease {
  product: string;
  download: string;
  issue: string;
}

/** The calls of a run of `release`'s step up to its installer's end: the download, its hash, its start and the wait for its own process, at most 10 minutes. */
export function installCallsOf(release: InstalledRelease): string[] {
  return [
    `download ${release.download}`,
    'hash SHA256',
    'install /S',
    'wait 600000',
  ];
}

/** The line a run of `release`'s step prints once the installer has its pin and has started. */
export function startedLineOf(release: InstalledRelease): string {
  return `the ${release.product} installer from ${release.download} has its pin, and runs as process ${INSTALLER_PROCESS}`;
}

/** `ended` with its folder's path, wherever it appears, as `<folder>`, so that two runs' ends compare. */
function withoutFolder(ended: InstallEnd): InstallEnd {
  const folder = JSON.stringify(ended.folder).slice(1, -1);
  return JSON.parse(
    JSON.stringify(ended).replaceAll(folder, '<folder>'),
  ) as InstallEnd;
}

/**
 * The rows every install step has, for `release`: a download without its pin fails before the installer runs, naming
 * the hash it has; an installer that leaves a process running ends the step as one that leaves none; an installer
 * that has not ended after 10 minutes fails the step naming its process and the processes it started; and an
 * installer that fails ends the step with its exit code. The last two are the runner's limitation. `runWith` runs the
 * step on a runner whose installer acts as the row says, and as a good runner's otherwise.
 */
export function installerFaultRows(
  release: InstalledRelease,
  runWith: (fault: Partial<InstallerRunner>) => InstallEnd,
): void {
  const {product, download, issue} = release;
  const installCalls = installCallsOf(release);
  const limitation = `on this runner: a limitation of the hosted runner, for its issue (${issue})`;
  it('a download without its pin fails before the installer runs, naming the hash it has', () => {
    const ended = runWith({hash: 'D'.repeat(64)});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::the ${product} installer from ${download} has sha256 ${'d'.repeat(64)}, not its pin (${issue})`,
      ],
      calls: installCalls.slice(0, 2),
      paths: [],
      environment: [],
      folder: ended.folder,
    });
  });

  it('an installer that leaves a process running ends the step as one that leaves none, once its own process has ended', () => {
    const left = runWith({leaves: ['agent.exe']});
    deepStrictEqual(
      [left.status, withoutFolder(left)],
      [0, withoutFolder(runWith({}))],
    );
  });

  it("an installer that has not ended after 10 minutes fails the step naming its process and the processes it started, as the runner's limitation", () => {
    const ended = runWith({leaves: ['setup.exe', 'agent.exe'], ends: false});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        startedLineOf(release),
        `::error::${product}'s installer, process ${INSTALLER_PROCESS}, had not ended after 10 minutes ${limitation.replace('on this runner:', 'on this runner, with the child processes [setup.exe, agent.exe]:')}`,
      ],
      calls: [
        ...installCalls,
        `processes Win32_Process ParentProcessId = ${INSTALLER_PROCESS}`,
      ],
      paths: [],
      environment: [],
      folder: ended.folder,
    });
  });

  it("an installer that fails on this runner fails the step with its exit code, as the runner's limitation", () => {
    const ended = runWith({exitCode: 2});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        startedLineOf(release),
        `::error::${product}'s installer ended with exit code 2 ${limitation}`,
      ],
      calls: installCalls,
      paths: [],
      environment: [],
      folder: ended.folder,
    });
  });
}
