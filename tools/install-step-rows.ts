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
 * writes the file and Get-FileHash gives $env:PROBE_HASH. Start-Process acts as it does: without -Wait it returns
 * before the installer has made anything or ended, and only -PassThru returns the process; waited for, the
 * installer makes the file $env:PROBE_INSTALLED_FILE when it names one, and ends with $env:PROBE_EXIT.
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
  '  $exitCode = $null',
  '  if ($Wait) {',
  '    if ($env:PROBE_INSTALLED_FILE) {',
  '      New-Item -ItemType Directory -Force (Split-Path -Parent $env:PROBE_INSTALLED_FILE) | Out-Null',
  "      Set-Content -LiteralPath $env:PROBE_INSTALLED_FILE -Value ''",
  '    }',
  '    $exitCode = [int]$env:PROBE_EXIT',
  '  }',
  '  if ($PassThru) { [pscustomobject]@{ExitCode = $exitCode} }',
  '}',
].join('\n');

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
 * Runs the script of platform.yml's step `stepName` over the installer's stand-ins and the row's own `standIns`, in a
 * new folder that is RUNNER_TEMP and holds the GITHUB_PATH and GITHUB_ENV files. `environmentOf` gives the rest of
 * the step's environment for that folder; the folder is removed once the files are read.
 */
export function runInstallStep(
  stepName: string,
  standIns: string,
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

/** What a row changes in a runner whose download has its pin and whose installer ends with 0. */
export interface InstallerFault {
  /** The SHA256 Get-FileHash gives instead of the pin. */
  hash?: string;
  /** The installer's exit code. */
  exitCode?: number;
}

/** The step's names in its error lines: the release's, the download's address in the rows, and the step's issue. */
export interface InstalledRelease {
  product: string;
  download: string;
  issue: string;
}

/**
 * The two rows every install step has, for `release`: a download without its pin fails before the installer runs,
 * naming the hash it has, and an installer that fails ends the step with its exit code as the runner's limitation.
 * `runWith` runs the step on a runner with the fault.
 */
export function installerFaultRows(
  release: InstalledRelease,
  runWith: (fault: InstallerFault) => InstallEnd,
): void {
  const {product, download, issue} = release;
  const downloadCalls = [`download ${download}`, 'hash SHA256'];
  it('a download without its pin fails before the installer runs, naming the hash it has', () => {
    const ended = runWith({hash: 'D'.repeat(64)});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::the ${product} installer from ${download} has sha256 ${'d'.repeat(64)}, not its pin (${issue})`,
      ],
      calls: downloadCalls,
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
        `::error::${product}'s installer ended with exit code 2 on this runner: a limitation of the hosted runner, for its issue (${issue})`,
      ],
      calls: [...downloadCalls, 'install /S'],
      paths: [],
      environment: [],
      folder: ended.folder,
    });
  });
}
