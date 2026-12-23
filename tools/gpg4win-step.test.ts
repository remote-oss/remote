/**
 * @fileoverview platform.yml's Windows step that takes GnuPG out of its pinned installer for the containers-agent
 * launch (#5789), its pin and its condition read from the workflow, and its script run as the workflow runs it, in
 * pwsh with $ErrorActionPreference 'stop', over stand-ins for the download, the hash, 7-Zip and gpgconf.
 */

import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {
  runPowerShellStepScript,
  stepScript,
  workflowText,
  type StepEnd,
} from './workflow-steps.ts';

/** The step's name in platform.yml. */
const STEP_NAME = 'GnuPG, for the containers-agent launch';

/** platform.yml's text. */
const PLATFORM_WORKFLOW = workflowText('platform.yml');

/** The download the stand-in runs give the step, and the sha256 it pins. */
const DOWNLOAD = 'https://example.invalid/gnupg-w32.exe';
const PINNED_SHA256 = 'a'.repeat(64);

/** What a run's lines and calls write for the runner's temporary folder. */
const TEMP = '<temp>';

/** The folder the step takes GnuPG out into, its bin folder, and the agent's home folder and extra socket. */
const GNUPG = path.join(TEMP, 'gnupg');
const GNUPG_BIN = path.join(GNUPG, 'bin');
const HOME_FOLDER = path.join(TEMP, 'home');
const EXTRA_SOCKET = path.join(HOME_FOLDER, 'S.gpg-agent.extra');

/** The process id the Start-Process stand-in gives every command. */
const COMMAND_PROCESS = '4321';

/** What the stand-ins hold: the hash the download has, and what the commands do on this runner. */
interface FakeRunner {
  /** The SHA256 Get-FileHash gives, upper-case as it prints it. */
  hash: string;
  /** The start of the command that never ends, as `<program> <arguments>`, or none. */
  stalls: string;
  /** The start of the command that ends with exit code 2 and an error, or none. */
  fails: string;
  /** The processes a command starts and leaves running, by name. */
  leaves: string[];
  /** Whether the agent's launch makes its extra socket. */
  makesSocket: boolean;
}

/** How the step ended, the folders it put on PATH, and whether the agent's home folder exists. */
interface ExtractEnd extends StepEnd {
  paths: string[];
  home: boolean;
}

/**
 * Stand-ins for the commands the step calls: each records its call; Invoke-WebRequest writes the file, Get-FileHash
 * gives the runner's hash, Get-Command finds 7z.exe, and Get-CimInstance lists the processes a command left.
 * Start-Process acts as it does: it writes the command's output and errors to the files it redirects them to, with
 * -Wait it also waits for the processes the command leaves running, which never end, and only -PassThru returns the
 * process. The process's WaitForExit ends it, unless it is the command that never ends; its ExitCode is the command's
 * only once it has ended and its Handle was read, as a process's exit code is only kept for a handle opened while it
 * ran. The agent's launch makes the extra socket where the runner's does.
 */
const STAND_INS = [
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
  'function Get-Command {',
  '  [CmdletBinding()] param([Parameter(Position = 0)][string]$Name)',
  '  [pscustomobject]@{Source = (Join-Path $env:PROBE_TOOLS $Name)}',
  '}',
  'function Write-Output-Of([string]$Command, [string]$File) {',
  '  $lines = switch -Wildcard ($Command) {',
  "    'gpgconf.exe --version' { 'gpgconf (GnuPG) 2.5.25'; 'libgcrypt 1.11.2' }",
  "    'gpgconf.exe --list-dirs homedir' { $env:PROBE_HOME }",
  "    'gpgconf.exe --list-dirs agent-extra-socket' { $env:PROBE_SOCKET }",
  "    default { 'Everything is Ok' }",
  '  }',
  '  Set-Content -LiteralPath $File -Value $lines',
  '}',
  'function Start-Process {',
  '  [CmdletBinding()] param([string]$FilePath, [string[]]$ArgumentList, [switch]$NoNewWindow, [switch]$Wait, [switch]$PassThru, [string]$RedirectStandardOutput, [string]$RedirectStandardError)',
  '  $command = "$(Split-Path -Leaf $FilePath) $($ArgumentList -join \' \')"',
  '  Write-Call "run $command"',
  '  Write-Output-Of $command $RedirectStandardOutput',
  '  $failing = $env:PROBE_FAILS -and $command.StartsWith($env:PROBE_FAILS)',
  "  Set-Content -LiteralPath $RedirectStandardError -Value $(if ($failing) { 'ERROR: the stand-in fails'; 'here' } else { @() })",
  '  $process = [pscustomobject]@{Id = [int]$env:PROBE_PROCESS; Opened = $false; Ended = $false; Code = $(if ($failing) { 2 } else { 0 }); Command = $command}',
  '  $process | Add-Member ScriptProperty Handle { $this.Opened = $true; 1 }',
  '  $process | Add-Member ScriptProperty ExitCode { if ($this.Ended -and $this.Opened) { $this.Code } }',
  '  $process | Add-Member ScriptMethod WaitForExit {',
  '    param([int]$Milliseconds)',
  '    Write-Call "wait $Milliseconds"',
  '    if ($env:PROBE_STALLS -and $this.Command.StartsWith($env:PROBE_STALLS)) { return $false }',
  "    if ($this.Command -eq 'gpgconf.exe --launch gpg-agent' -and $env:PROBE_MAKES_SOCKET -eq 'yes') { Set-Content -LiteralPath $env:PROBE_SOCKET -Value '' }",
  '    $this.Ended = $true',
  '    $true',
  '  }',
  '  if ($Wait) {',
  '    if ($env:PROBE_LEAVES) { throw "Start-Process -Wait waits for $env:PROBE_LEAVES, which $command left running" }',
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

/** `lines` with the runner's temporary folder `folder` written as `TEMP`. */
function inTemp(lines: string[], folder: string): string[] {
  return lines.map(line => line.replaceAll(folder, TEMP));
}

/** Runs the step over the stand-ins, on `runner`, in a temporary folder of its own that its lines and calls write as `TEMP`. */
function runStep(runner: FakeRunner): ExtractEnd {
  const folder = mkdtempSync(path.join(tmpdir(), 'gpg4win-step-'));
  const pathFile = path.join(folder, 'path.txt');
  const home = path.join(folder, 'home');
  writeFileSync(pathFile, '');
  try {
    const ended = runPowerShellStepScript(
      STAND_INS,
      stepScript(PLATFORM_WORKFLOW, STEP_NAME),
      {
        GNUPG_URL: DOWNLOAD,
        GNUPG_SHA256: PINNED_SHA256,
        RUNNER_TEMP: folder,
        GITHUB_PATH: pathFile,
        PROBE_TOOLS: path.join(folder, 'tools'),
        PROBE_HASH: runner.hash,
        PROBE_HOME: home,
        PROBE_SOCKET: path.join(home, 'S.gpg-agent.extra'),
        PROBE_PROCESS: COMMAND_PROCESS,
        PROBE_STALLS: runner.stalls,
        PROBE_FAILS: runner.fails,
        PROBE_LEAVES: runner.leaves.join(','),
        PROBE_MAKES_SOCKET: runner.makesSocket ? 'yes' : 'no',
      },
    );
    return {
      status: ended.status,
      lines: inTemp(ended.lines, folder),
      calls: inTemp(ended.calls, folder),
      paths: inTemp(
        readFileSync(pathFile, 'utf8').split('\n').filter(Boolean),
        folder,
      ),
      home: existsSync(home),
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** A runner whose download has its pin and whose commands all end at once and do their work. */
const GOOD_RUNNER: FakeRunner = {
  hash: PINNED_SHA256.toUpperCase(),
  stalls: '',
  fails: '',
  leaves: [],
  makesSocket: true,
};

/** The calls before 7-Zip runs, in order. */
const DOWNLOAD_CALLS = [`download ${DOWNLOAD}`, 'hash SHA256'];

/** The call that starts `command` and the wait for its own process, at most 2 minutes. */
function boundedCalls(command: string): string[] {
  return [`run ${command}`, 'wait 120000'];
}

/** The 7-Zip command that takes GnuPG out of the installer. */
const EXTRACT = `7z.exe x -y -o${GNUPG} ${path.join(TEMP, 'gnupg-w32.exe')}`;

/** The gpgconf commands, in the order the step runs them. */
const GPGCONF_COMMANDS = [
  'gpgconf.exe --version',
  'gpgconf.exe --list-dirs homedir',
  'gpgconf.exe --launch gpg-agent',
  'gpgconf.exe --list-dirs agent-extra-socket',
];

/** The calls up to the end of the `count` first gpgconf commands. */
function callsThrough(count: number): string[] {
  return [
    ...DOWNLOAD_CALLS,
    ...boundedCalls(EXTRACT),
    ...GPGCONF_COMMANDS.slice(0, count).flatMap(boundedCalls),
  ];
}

/** The line a run prints once 7-Zip took GnuPG out of the installer. */
const EXTRACTED_LINE = `GnuPG's installer from ${DOWNLOAD} has its pin, and 7-Zip took GnuPG out of it into ${GNUPG}`;

/** The lines a run that reaches its end prints. */
const GOOD_LINES = [
  EXTRACTED_LINE,
  'gpgconf (GnuPG) 2.5.25',
  `the agent's extra socket: ${EXTRA_SOCKET}`,
];

/** The end of a run that reaches its end. */
const GOOD_END: ExtractEnd = {
  status: 0,
  lines: GOOD_LINES,
  calls: callsThrough(GPGCONF_COMMANDS.length),
  paths: [GNUPG_BIN],
  home: true,
};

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

describe("platform.yml's Windows step that takes GnuPG out of its installer for the containers-agent launch (#5789)", function () {
  this.timeout(60_000);

  it("runs in the Windows job for the containers-agent launch, and pins one GnuPG Windows release's installer with a full sha256", () => {
    const definition = stepDefinition();
    deepStrictEqual(
      [
        definition.if,
        /^https:\/\/gnupg\.org\/ftp\/gcrypt\/binary\/gnupg-w32-\d+\.\d+\.\d+_\d{8}\.exe$/u.test(
          definition.env?.GNUPG_URL ?? '',
        ),
        /^[0-9a-f]{64}$/u.test(definition.env?.GNUPG_SHA256 ?? ''),
      ],
      ["contains(env.LAUNCHES, 'containers-agent')", true, true],
    );
  });

  it("passes when every command ends: GnuPG's bin on PATH, the agent's home made and its extra socket a file, the version and the socket printed", () => {
    deepStrictEqual(runStep(GOOD_RUNNER), GOOD_END);
  });

  it('passes when the launch leaves gpg-agent running, once its own process has ended', () => {
    deepStrictEqual(
      runStep({...GOOD_RUNNER, leaves: ['gpg-agent.exe']}),
      GOOD_END,
    );
  });

  it('a download without its pin fails before 7-Zip runs, naming the hash it has', () => {
    deepStrictEqual(runStep({...GOOD_RUNNER, hash: 'B'.repeat(64)}), {
      status: 1,
      lines: [
        `::error::GnuPG's installer from ${DOWNLOAD} has sha256 ${'b'.repeat(64)}, not its pin (#5789)`,
      ],
      calls: DOWNLOAD_CALLS,
      paths: [],
      home: false,
    });
  });

  it("a 7-Zip that has not ended after 2 minutes fails the step naming its command, its process and the processes it started, as the runner's limitation", () => {
    deepStrictEqual(
      runStep({...GOOD_RUNNER, stalls: '7z.exe', leaves: ['7zG.exe']}),
      {
        status: 1,
        lines: [
          `::error::${EXTRACT}, process ${COMMAND_PROCESS}, had not ended after 2 minutes on this runner, with the child processes [7zG.exe]: a limitation of the hosted runner, for its issue (#5789)`,
        ],
        calls: [
          ...callsThrough(0),
          `processes Win32_Process ParentProcessId = ${COMMAND_PROCESS}`,
        ],
        paths: [],
        home: false,
      },
    );
  });

  it("an agent's launch that has not ended after 2 minutes fails the step naming its command and the processes it started, as the runner's limitation", () => {
    deepStrictEqual(
      runStep({
        ...GOOD_RUNNER,
        stalls: 'gpgconf.exe --launch',
        leaves: ['gpg-connect-agent.exe', 'gpg-agent.exe'],
      }),
      {
        status: 1,
        lines: [
          EXTRACTED_LINE,
          'gpgconf (GnuPG) 2.5.25',
          `::error::gpgconf.exe --launch gpg-agent, process ${COMMAND_PROCESS}, had not ended after 2 minutes on this runner, with the child processes [gpg-connect-agent.exe, gpg-agent.exe]: a limitation of the hosted runner, for its issue (#5789)`,
        ],
        calls: [
          ...callsThrough(3),
          `processes Win32_Process ParentProcessId = ${COMMAND_PROCESS}`,
        ],
        paths: [GNUPG_BIN],
        home: true,
      },
    );
  });

  it("a 7-Zip that fails on this runner fails the step with its command, exit code and errors, as the runner's limitation", () => {
    deepStrictEqual(runStep({...GOOD_RUNNER, fails: '7z.exe'}), {
      status: 1,
      lines: [
        `::error::${EXTRACT} ended with exit code 2 on this runner, with the errors [ERROR: the stand-in fails here]: a limitation of the hosted runner, for its issue (#5789)`,
      ],
      calls: callsThrough(0),
      paths: [],
      home: false,
    });
  });

  it("an agent's launch that fails on this runner fails the step with its command, exit code and errors, as the runner's limitation", () => {
    deepStrictEqual(runStep({...GOOD_RUNNER, fails: 'gpgconf.exe --launch'}), {
      status: 1,
      lines: [
        EXTRACTED_LINE,
        'gpgconf (GnuPG) 2.5.25',
        '::error::gpgconf.exe --launch gpg-agent ended with exit code 2 on this runner, with the errors [ERROR: the stand-in fails here]: a limitation of the hosted runner, for its issue (#5789)',
      ],
      calls: callsThrough(3),
      paths: [GNUPG_BIN],
      home: true,
    });
  });

  it("an agent's launch that leaves its extra socket no file fails the step naming the socket, as the runner's limitation", () => {
    deepStrictEqual(runStep({...GOOD_RUNNER, makesSocket: false}), {
      status: 1,
      lines: [
        EXTRACTED_LINE,
        'gpgconf (GnuPG) 2.5.25',
        `::error::the agent's extra socket ${EXTRA_SOCKET} is no file after gpgconf --launch gpg-agent on this runner: a limitation of the hosted runner, for its issue (#5789)`,
      ],
      calls: callsThrough(4),
      paths: [GNUPG_BIN],
      home: true,
    });
  });
});
