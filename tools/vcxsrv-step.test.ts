/**
 * @fileoverview platform.yml's Windows step that installs and starts VcXsrv for the ssh-core launch's X11 rows (#5797),
 * its pin and its condition read from the workflow, and its script run as the workflow runs it, in pwsh with
 * $ErrorActionPreference 'stop', over stand-ins for the download, the hash, the installer, WMI's process start and the
 * port's probe.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {INSTALLER_STAND_INS} from './installer-stand-ins.ts';
import {
  runPowerShellStepScript,
  stepNamed,
  stepScript,
  workflowText,
  type StepEnd,
} from './workflow-steps.ts';

/** The step's name in platform.yml. */
const STEP_NAME = "VcXsrv, for the ssh-core launch's X11 rows";

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** The download the stand-in runs give the step, and the sha256 it pins. */
const DOWNLOAD = 'https://example.invalid/vcxsrv.exe';
const PINNED_SHA256 = 'c'.repeat(64);

/** The process id WMI's stand-in gives the server it starts. */
const SERVER_PROCESS = '4242';

/** What the stand-ins hold. */
interface FakeRunner {
  /** The SHA256 Get-FileHash gives, upper-case as it prints it. */
  hash: string;
  /** The installer's exit code. */
  exitCode: number;
  /** Whether the installer leaves VcXsrv\vcxsrv.exe in Program Files. */
  installs: boolean;
  /** The ReturnValue of Win32_Process.Create: 0 when the process started. */
  startValue: number;
  /** The probes of 127.0.0.1:6000 that find nothing before one finds the server; 30 or more: none does. */
  silentProbes: number;
}

/** How the step ended, the lines it added to GITHUB_ENV, and the server it should start. */
interface ServerEnd extends StepEnd {
  environment: string[];
  server: string;
}

/**
 * The installer's stand-ins; Invoke-CimMethod, which records the command line it is asked to start and gives the
 * runner's ReturnValue; Test-NetConnection, which finds the server once the runner's silent probes are spent; and
 * Start-Sleep, which only records its call.
 */
const STAND_INS = [
  INSTALLER_STAND_INS,
  '$global:Probes = 0',
  'function Invoke-CimMethod {',
  '  [CmdletBinding()] param([string]$ClassName, [string]$MethodName, [hashtable]$Arguments)',
  '  Write-Call "start $($Arguments.CommandLine)"',
  '  [pscustomobject]@{ReturnValue = [int]$env:PROBE_START; ProcessId = [int]$env:PROBE_PROCESS}',
  '}',
  'function Test-NetConnection {',
  '  [CmdletBinding()] param([Parameter(Position = 0)][string]$ComputerName, [int]$Port, [string]$InformationLevel)',
  '  Write-Call "probe ${ComputerName}:$Port"',
  '  $global:Probes++',
  '  $global:Probes -gt [int]$env:PROBE_SILENT',
  '}',
  "function Start-Sleep { Write-Call 'sleep' }",
].join('\n');

/** Runs the step over the stand-ins, on `runner`, with Program Files under a folder of its own. */
function runStep(runner: FakeRunner): ServerEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'vcxsrv-step-'));
  const environmentFile = path.join(folder, 'environment.txt');
  const programs = path.join(folder, 'programs');
  const server = path.join(programs, 'VcXsrv', 'vcxsrv.exe');
  writeFileSync(environmentFile, '');
  try {
    const ended = runPowerShellStepScript(
      STAND_INS,
      stepScript(PLATFORM_WORKFLOW, STEP_NAME),
      {
        VCXSRV_URL: DOWNLOAD,
        VCXSRV_SHA256: PINNED_SHA256,
        RUNNER_TEMP: folder,
        GITHUB_ENV: environmentFile,
        ProgramFiles: programs,
        PROBE_HASH: runner.hash,
        PROBE_EXIT: String(runner.exitCode),
        PROBE_INSTALLED_FILE: runner.installs ? server : '',
        PROBE_START: String(runner.startValue),
        PROBE_PROCESS: SERVER_PROCESS,
        PROBE_SILENT: String(runner.silentProbes),
      },
    );
    return {
      ...ended,
      environment: readFileSync(environmentFile, 'utf8')
        .split('\n')
        .filter(Boolean),
      server,
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** A runner whose download has its pin, whose installer leaves the server, and whose server listens at once. */
const GOOD_RUNNER: FakeRunner = {
  hash: PINNED_SHA256.toUpperCase(),
  exitCode: 0,
  installs: true,
  startValue: 0,
  silentProbes: 0,
};

/** The calls before the installer runs, in order. */
const DOWNLOAD_CALLS = [`download ${DOWNLOAD}`, 'hash SHA256'];

/** The calls up to the server's start, for the server `server`. */
function startCalls(server: string): string[] {
  return [
    ...DOWNLOAD_CALLS,
    'install /S',
    `start "${server}" :0 -multiwindow -clipboard -ac -listen tcp`,
  ];
}

/** `count` probes of the server's port, each but the last followed by a sleep. */
function probeCalls(count: number): string[] {
  return [...Array(count).keys()].flatMap(index =>
    index === count - 1
      ? ['probe 127.0.0.1:6000']
      : ['probe 127.0.0.1:6000', 'sleep'],
  );
}

describe("platform.yml's Windows step that installs and starts VcXsrv for the ssh-core launch's X11 rows (#5797)", function () {
  this.timeout(60_000);

  it("runs in the Windows job for the ssh-core launch, and pins one VcXsrv release's 64-bit installer with a full sha256", () => {
    const definition = stepNamed(PLATFORM_WORKFLOW, STEP_NAME);
    deepStrictEqual(
      [
        definition.if,
        /^https:\/\/github\.com\/marchaesen\/vcxsrv\/releases\/download\/(?<tag>[\d.]+)\/vcxsrv-64\.\k<tag>\.installer\.exe$/u.test(
          definition.env?.VCXSRV_URL ?? '',
        ),
        /^[0-9a-f]{64}$/u.test(definition.env?.VCXSRV_SHA256 ?? ''),
      ],
      ["contains(env.LAUNCHES, 'ssh-core')", true, true],
    );
  });

  it('a server that listens at once passes: started outside the step, DISPLAY set for the later steps', () => {
    const ended = runStep(GOOD_RUNNER);
    deepStrictEqual(ended, {
      status: 0,
      lines: [
        `VcXsrv is process ${SERVER_PROCESS}, listening on 127.0.0.1:6000`,
      ],
      calls: [...startCalls(ended.server), ...probeCalls(1)],
      environment: ['DISPLAY=localhost:0.0'],
      server: ended.server,
    });
  });

  it('a server that listens on the third probe passes after two sleeps', () => {
    const ended = runStep({...GOOD_RUNNER, silentProbes: 2});
    deepStrictEqual(ended, {
      status: 0,
      lines: [
        `VcXsrv is process ${SERVER_PROCESS}, listening on 127.0.0.1:6000`,
      ],
      calls: [...startCalls(ended.server), ...probeCalls(3)],
      environment: ['DISPLAY=localhost:0.0'],
      server: ended.server,
    });
  });

  it("a server that never listens fails the step after 30 probes, naming its process, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, silentProbes: 30});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::VcXsrv, process ${SERVER_PROCESS}, isn't listening on 127.0.0.1:6000 after 30 s on this runner: a limitation of the hosted runner, for its issue (#5797)`,
      ],
      calls: [...startCalls(ended.server), ...probeCalls(30), 'sleep'],
      environment: [],
      server: ended.server,
    });
  });

  it('a download without its pin fails before the installer runs, naming the hash it has', () => {
    const ended = runStep({...GOOD_RUNNER, hash: 'D'.repeat(64)});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::the VcXsrv installer from ${DOWNLOAD} has sha256 ${'d'.repeat(64)}, not its pin (#5797)`,
      ],
      calls: DOWNLOAD_CALLS,
      environment: [],
      server: ended.server,
    });
  });

  it("an installer that fails on this runner fails the step with its exit code, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, exitCode: 2});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        "::error::VcXsrv's installer ended with exit code 2 on this runner: a limitation of the hosted runner, for its issue (#5797)",
      ],
      calls: [...DOWNLOAD_CALLS, 'install /S'],
      environment: [],
      server: ended.server,
    });
  });

  it("an installer that leaves no server fails the step naming the path, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, installs: false});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        `::error::VcXsrv's installer left no ${ended.server} on this runner: a limitation of the hosted runner, for its issue (#5797)`,
      ],
      calls: [...DOWNLOAD_CALLS, 'install /S'],
      environment: [],
      server: ended.server,
    });
  });

  it("a server WMI can't start fails the step with Create's return value, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, startValue: 9});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        "::error::VcXsrv didn't start on this runner, Win32_Process.Create returned 9: a limitation of the hosted runner, for its issue (#5797)",
      ],
      calls: startCalls(ended.server),
      environment: [],
      server: ended.server,
    });
  });
});
