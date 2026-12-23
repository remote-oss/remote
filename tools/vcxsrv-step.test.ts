/**
 * @fileoverview platform.yml's Windows step that installs and starts VcXsrv for the ssh-core launch's X11 rows (#5797),
 * its pin and its condition read from the workflow, and its script run as the workflow runs it, in pwsh with
 * $ErrorActionPreference 'stop', over stand-ins for the download, the hash, the installer, WMI's process start and the
 * port's probe.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {
  goodInstaller,
  installCallsOf,
  installerFaultRows,
  platformStep,
  runInstallStep,
  startedLineOf,
  type InstallEnd,
  type InstallerRunner,
} from './install-step-rows.ts';

/** The step's name in platform.yml. */
const STEP_NAME = "VcXsrv, for the ssh-core launch's X11 rows";

/** The download the stand-in runs give the step, and the sha256 it pins. */
const DOWNLOAD = 'https://example.invalid/vcxsrv.exe';
const PINNED_SHA256 = 'c'.repeat(64);

/** The release the step installs, as its lines name it. */
const RELEASE = {product: 'VcXsrv', download: DOWNLOAD, issue: '#5797'};

/** The line a run prints once the installer has its pin and has started. */
const STARTED_LINE = startedLineOf(RELEASE);

/** The process id WMI's stand-in gives the server it starts. */
const SERVER_PROCESS = '4242';

/** What the stand-ins hold: what the installer does, what it leaves, and how the server starts. */
interface FakeRunner extends InstallerRunner {
  /** Whether the installer leaves VcXsrv\vcxsrv.exe in Program Files. */
  installs: boolean;
  /** The ReturnValue of Win32_Process.Create: 0 when the process started. */
  startValue: number;
  /** The probes of 127.0.0.1:6000 that find nothing before one finds the server; 30 or more: none does. */
  silentProbes: number;
}

/** The server the installer leaves, for a run in `folder`. */
function serverOf(folder: string): string {
  return path.join(folder, 'programs', 'VcXsrv', 'vcxsrv.exe');
}

/**
 * Invoke-CimMethod, which records the command line it is asked to start and gives the
 * runner's ReturnValue; Test-NetConnection, which finds the server once the runner's silent probes are spent; and
 * Start-Sleep, which only records its call.
 */
const SERVER_STAND_INS = [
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

/** Runs the step over the stand-ins, on `runner`, with Program Files in the run's folder. */
function runStep(runner: FakeRunner): InstallEnd {
  return runInstallStep(STEP_NAME, SERVER_STAND_INS, runner, folder => ({
    VCXSRV_URL: DOWNLOAD,
    VCXSRV_SHA256: PINNED_SHA256,
    ProgramFiles: path.join(folder, 'programs'),
    PROBE_INSTALLED_FILE: runner.installs ? serverOf(folder) : '',
    PROBE_START: String(runner.startValue),
    PROBE_PROCESS: SERVER_PROCESS,
    PROBE_SILENT: String(runner.silentProbes),
  }));
}

/** A runner whose download has its pin, whose installer leaves the server, and whose server listens at once. */
const GOOD_RUNNER: FakeRunner = {
  ...goodInstaller(PINNED_SHA256),
  installs: true,
  startValue: 0,
  silentProbes: 0,
};

/** The calls up to the server's start, for the server `server`. */
function startCalls(server: string): string[] {
  return [
    ...installCallsOf(RELEASE),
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
    const definition = platformStep(STEP_NAME);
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
        STARTED_LINE,
        `VcXsrv is process ${SERVER_PROCESS}, listening on 127.0.0.1:6000`,
      ],
      calls: [...startCalls(serverOf(ended.folder)), ...probeCalls(1)],
      environment: ['DISPLAY=localhost:0.0'],
      paths: [],
      folder: ended.folder,
    });
  });

  it('a server that listens on the third probe passes after two sleeps', () => {
    const ended = runStep({...GOOD_RUNNER, silentProbes: 2});
    deepStrictEqual(ended, {
      status: 0,
      lines: [
        STARTED_LINE,
        `VcXsrv is process ${SERVER_PROCESS}, listening on 127.0.0.1:6000`,
      ],
      calls: [...startCalls(serverOf(ended.folder)), ...probeCalls(3)],
      environment: ['DISPLAY=localhost:0.0'],
      paths: [],
      folder: ended.folder,
    });
  });

  it("a server that never listens fails the step after 30 probes, naming its process, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, silentProbes: 30});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        STARTED_LINE,
        `::error::VcXsrv, process ${SERVER_PROCESS}, isn't listening on 127.0.0.1:6000 after 30 s on this runner: a limitation of the hosted runner, for its issue (#5797)`,
      ],
      calls: [
        ...startCalls(serverOf(ended.folder)),
        ...probeCalls(30),
        'sleep',
      ],
      environment: [],
      paths: [],
      folder: ended.folder,
    });
  });

  installerFaultRows(RELEASE, fault => runStep({...GOOD_RUNNER, ...fault}));

  it("an installer that leaves no server fails the step naming the path, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, installs: false});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        STARTED_LINE,
        `::error::VcXsrv's installer left no ${serverOf(ended.folder)} on this runner: a limitation of the hosted runner, for its issue (#5797)`,
      ],
      calls: installCallsOf(RELEASE),
      environment: [],
      paths: [],
      folder: ended.folder,
    });
  });

  it("a server WMI can't start fails the step with Create's return value, as the runner's limitation", () => {
    const ended = runStep({...GOOD_RUNNER, startValue: 9});
    deepStrictEqual(ended, {
      status: 1,
      lines: [
        STARTED_LINE,
        "::error::VcXsrv didn't start on this runner, Win32_Process.Create returned 9: a limitation of the hosted runner, for its issue (#5797)",
      ],
      calls: startCalls(serverOf(ended.folder)),
      environment: [],
      paths: [],
      folder: ended.folder,
    });
  });
});
