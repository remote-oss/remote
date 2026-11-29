/**
 * @fileoverview The server's life on the run's Windows SSH host (card #3333, ruling-3325-windows-start): started through
 * Win32_Process Create, it outlives the connection that started it, a later connect reuses it, and it carries the
 * start session's environment. The rows that end it from a new connection, the start's fallback and the CLI's rows
 * follow on the same card.
 */

import {deepStrictEqual} from 'node:assert';
import {
  connectionLog,
  hostAnswer,
  runShellTask,
  waitFor,
} from '../windows/harness.ts';
import {runWith} from '../windows/maintenance.ts';
import {
  connectedOnWinhost,
  encodedCommand,
  noHelperSsh,
  onWinhost,
  onWinhostScript,
  whileConnectedOnWinhost,
} from './winhost-support.ts';

/** The pid and start ticks the newest server pid file of the host records, or empty. */
async function recordedServer(): Promise<string> {
  return (
    await onWinhost(
      "$File = Get-ChildItem -Path $HOME -Directory -Force | Where-Object { $_.Name -like '.*server*' } | ForEach-Object { Get-ChildItem -Path $_.FullName -File -Force } | Where-Object { $_.Name -match '^\\.[0-9a-f]{40}\\.pid$' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($File) { Get-Content -LiteralPath $File.FullName -TotalCount 1 }",
    )
  ).trim();
}

/** Whether process `processId` runs on the host, as `yes` or `no`. */
async function runs(processId: string): Promise<string> {
  return (
    await onWinhost(
      `if (Get-Process -Id ${processId} -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }`,
    )
  ).trim();
}

/** A line of the run's readout: the time and what was seen. */
function readout(what: string): void {
  process.stdout.write(`readout ${new Date().toISOString()} ${what}\n`);
}

/** Waits `seconds`. */
function wait(seconds: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, seconds * 1000);
  });
}

describe('the server on the run’s Windows SSH host outlives its connection (card #3333)', function () {
  this.timeout(900_000);
  let recorded = '';

  it('F-2302 AC-9: the server is still running 60 s after the last connection ended', async () => {
    await connectedOnWinhost('winhost', 'r3333-life', () => true);
    await noHelperSsh();
    recorded = await recordedServer();
    const processId = recorded.split(' ')[0] ?? '';
    readout(`server pid file after the connection ended: [${recorded}]`);
    const first = await runs(processId);
    await wait(60);
    const later = await runs(processId);
    readout(
      `server ${processId} running: right after ${first}, 60 s later ${later}`,
    );
    deepStrictEqual(
      [/^[0-9]+ [0-9]+$/.test(recorded), first, later],
      [true, 'yes', 'yes'],
    );
  });

  it('F-2302 AC-9: a later connect reuses that server, with the same pid and start time', async () => {
    await connectedOnWinhost('winhost', 'r3333-reuse', () => true);
    const again = await recordedServer();
    readout(
      `server pid file after the second connect: [${again}] (was [${recorded}])`,
    );
    deepStrictEqual(again, recorded);
  });

  it('#3333 (ruling-3333-row5): a task in the window sees an SSH_CONNECTION that is not this session’s and is one of the connections sshd accepted before the row began, the start session’s environment carried whole', async () => {
    const file = '$env:TEMP\\r3333-task-environment.txt';
    const since = new Date().toISOString();
    await onWinhost(
      `if (Test-Path -LiteralPath ${file}) { Remove-Item -LiteralPath ${file} }`,
    );
    const task = encodedCommand(
      `Set-Content -LiteralPath ${file} -Value ('SSH_CONNECTION=' + $env:SSH_CONNECTION)`,
    );
    const seen = await whileConnectedOnWinhost(
      'winhost',
      'r3333-env',
      async name => {
        await runShellTask(name, task);
        return (
          await onWinhost(
            `if (Test-Path -LiteralPath ${file}) { Get-Content -LiteralPath ${file} -TotalCount 1 }`,
          )
        )
          .trim()
          .replace(/^SSH_CONNECTION=/, '');
      },
    );
    const earlier = (
      await onWinhost(
        `Get-WinEvent -FilterHashtable @{LogName = 'OpenSSH/Operational'; EndTime = [datetime]'${since}'} -ErrorAction SilentlyContinue | Where-Object { $_.Message -match 'Accepted' } | ForEach-Object { $_.Message }`,
      )
    )
      .split(/\r?\n/)
      .map(line => /Accepted .* port ([0-9]+) /.exec(line)?.[1] ?? '')
      .filter(port => port !== '');
    const own = (await onWinhost('$env:SSH_CONNECTION')).trim();
    const port = seen.split(' ')[1] ?? '';
    readout(
      `the window's task read [${seen}]; this new session's is [${own}]; sshd accepted ${String(earlier.length)} connections before the row began`,
    );
    deepStrictEqual(
      [
        /^[0-9.]+ [0-9]+ [0-9.]+ [0-9]+$/.test(seen),
        seen !== own,
        earlier.includes(port),
      ],
      [true, true, true],
    );
  });
});

/** The processIds of process `processId` and of all its descendants on the host, one per line. */
async function treeIds(processId: string): Promise<string[]> {
  return (
    await onWinhost(
      `$All = Get-CimInstance Win32_Process; function Tree($Id) { $Id; $All | Where-Object { $_.ParentProcessId -eq $Id } | ForEach-Object { Tree $_.ProcessId } }; Tree ${processId}`,
    )
  )
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^[0-9]+$/.test(line));
}

/** Whether any of `processIds` still runs on the host. */
async function anyRuns(processIds: readonly string[]): Promise<boolean> {
  return (
    (
      await onWinhost(
        `@(${processIds.join(',')}) | ForEach-Object { if (Get-Process -Id $_ -ErrorAction SilentlyContinue) { 'yes' } } | Select-Object -First 1`,
      )
    ).trim() === 'yes'
  );
}

describe('Kill VS Code Server on the Windows host, from a new connection (card #3333)', function () {
  this.timeout(900_000);

  it('#3333: the server and its whole tree are gone within 5 s of the kill, and the next connect starts a new one', async () => {
    await connectedOnWinhost('winhost', 'r3333-kill', () => true);
    await noHelperSsh();
    const before = await recordedServer();
    const processId = before.split(' ')[0] ?? '';
    const tree = await treeIds(processId);
    readout(
      `before the kill: server pid file [${before}], tree [${tree.join(',')}]`,
    );
    await runWith('local', 'opensshremotes.cleanRemoteServer', [
      hostAnswer('local', {label: 'winhost'}),
    ]);
    const ended = Date.now();
    await waitFor(
      'the server and its tree to end',
      async () => !(await anyRuns(tree)),
      5_000,
    ).catch(() => undefined);
    const gone = !(await anyRuns(tree));
    readout(
      `the tree is gone ${String(Date.now() - ended)} ms after the kill finished: ${String(gone)}`,
    );
    await connectedOnWinhost('winhost', 'r3333-after-kill', () => true);
    await noHelperSsh();
    const after = await recordedServer();
    readout(`after the next connect: server pid file [${after}]`);
    deepStrictEqual(
      [tree.length > 0, gone, after !== '' && after !== before],
      [true, true, true],
    );
  });
});

describe('the start without WMI on the Windows host (card #3333)', function () {
  this.timeout(900_000);
  let kept = {start: '', status: ''};

  /** The service's start type and status, as the host reads them. */
  async function winmgmt(): Promise<{start: string; status: string}> {
    const [start = '', status = ''] = (
      await onWinhost(
        '$Service = Get-Service winmgmt; [string]$Service.StartType; [string]$Service.Status',
      )
    )
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean);
    return {start, status};
  }

  afterEach(async () => {
    if (kept.start === '') {
      return;
    }
    await onWinhost(
      `Set-Service -Name winmgmt -StartupType ${kept.start}; if ('${kept.status}' -eq 'Running') { Start-Service -Name winmgmt }`,
    );
    await waitFor(
      'CIM to answer again',
      async () => {
        try {
          return (
            (
              await onWinhost(
                "if (Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue) { 'yes' }",
              )
            ).trim() === 'yes'
          );
        } catch {
          return false;
        }
      },
      120_000,
    );
    kept = {start: '', status: ''};
  });

  it('#3333: with WMI stopped and disabled the connect still succeeds, the log tells once that the server started inside the session, and the server ends with the connection', async () => {
    await runWith('local', 'opensshremotes.cleanRemoteServer', [
      hostAnswer('local', {label: 'winhost'}),
    ]);
    kept = await winmgmt();
    await onWinhost(
      'Set-Service -Name winmgmt -StartupType Disabled; Stop-Service -Name winmgmt -Force',
    );
    const disabled = await winmgmt();
    const mark = connectionLog().length;
    await whileConnectedOnWinhost(
      'winhost',
      'r3333-fallback',
      () => Promise.resolve(undefined),
      false,
    );
    const recorded = await recordedServer();
    const processId = recorded.split(' ')[0] ?? '';
    const lines = connectionLog()
      .slice(mark)
      .filter(line =>
        line.includes("the server was started inside the connection's session"),
      );
    await waitFor(
      'the server to end with its connection',
      async () => (await runs(processId)) === 'no',
      60_000,
    ).catch(() => undefined);
    const after = await runs(processId);
    readout(
      `WMI ${JSON.stringify(disabled)}; fallback lines ${JSON.stringify(lines)}; server ${processId} running after the connection ended: ${after}`,
    );
    deepStrictEqual(
      [disabled, lines.length, after],
      [{start: 'Disabled', status: 'Stopped'}, 1, 'no'],
    );
  });
});

describe('what Win32_Process Create gives the created process (card #3333, readout for ruling-3325-windows-start)', function () {
  this.timeout(300_000);

  it('readout: from a plain ssh session, with the block Start-Detached builds and with none, the process sees SSH_CONNECTION, PATH, a probe-only variable and a registry-only one', async () => {
    const output = await onWinhostScript(
      [
        "$ErrorActionPreference = 'Stop'",
        "$env:REMOTE_OSS_PROBE = 'probe-' + [guid]::NewGuid().ToString('N')",
        "[Environment]::SetEnvironmentVariable('REMOTE_OSS_REGISTRY_ONLY', 'registry', 'User')",
        'function Get-Short([string]$Text) { return [BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Text))).Replace("-", "").Substring(0, 16) }',
        'try {',
        "  'session SSH_CONNECTION=' + $env:SSH_CONNECTION",
        "  'session PATH ' + (Get-Short $env:PATH)",
        "  'session probe=' + $env:REMOTE_OSS_PROBE + ' registry-only seen by the session=' + [bool]$env:REMOTE_OSS_REGISTRY_ONLY",
        "  foreach ($Mode in 'block', 'none') {",
        "    $File = Join-Path $env:TEMP ('r3333-environment-' + $Mode + '.txt')",
        '    Remove-Item -LiteralPath $File -ErrorAction SilentlyContinue',
        '    $Arguments = @{CommandLine = (\'"\' + $env:ComSpec + \'" /d /s /c "set > "\' + $File + \'""\'); CurrentDirectory = $HOME}',
        "    if ($Mode -eq 'block') {",
        "      $Block = [string[]]@(Get-ChildItem Env: | ForEach-Object { $_.Name + '=' + $_.Value })",
        '      $Arguments.ProcessStartupInformation = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{EnvironmentVariables = $Block; ShowWindow = [uint16]0}',
        '    }',
        '    $Created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments $Arguments',
        "    $Mode + ' create returned ' + $Created.ReturnValue",
        '    for ($Waited = 0; $Waited -lt 50 -and -not (Test-Path -LiteralPath $File); $Waited++) { Start-Sleep -Milliseconds 200 }',
        '    Start-Sleep -Milliseconds 500',
        '    $Lines = @(Get-Content -LiteralPath $File -ErrorAction SilentlyContinue)',
        "    $Mode + ' lines: ' + $Lines.Count",
        "    foreach ($Name in 'SSH_CONNECTION', 'REMOTE_OSS_PROBE', 'REMOTE_OSS_REGISTRY_ONLY') {",
        "      $Mode + ' ' + $Name + ': [' + (($Lines | Where-Object { $_ -like ($Name + '=*') } | Select-Object -First 1) -replace '^[^=]*=', '') + ']'",
        '    }',
        "    $PathLine = $Lines | Where-Object { $_ -like 'Path=*' -or $_ -like 'PATH=*' } | Select-Object -First 1",
        "    $Mode + ' PATH ' + (Get-Short ($PathLine -replace '^[^=]*=', ''))",
        '  }',
        '} finally {',
        "  [Environment]::SetEnvironmentVariable('REMOTE_OSS_REGISTRY_ONLY', $null, 'User')",
        '}',
      ].join('\n'),
    );
    for (const line of output.split(/\r?\n/).filter(Boolean)) {
      readout(`probe ${line}`);
    }
    const fields = new Map(
      output
        .split(/\r?\n/)
        .map(line =>
          /^(block|none|session) (SSH_CONNECTION|REMOTE_OSS_PROBE|REMOTE_OSS_REGISTRY_ONLY)[:=] ?\[?([^\]]*)\]?$/.exec(
            line,
          ),
        )
        .flatMap(match =>
          match === null
            ? []
            : [[`${match[1] ?? ''} ${match[2] ?? ''}`, match[3] ?? '']],
        ),
    );
    const sessionProbe =
      /^session probe=(probe-[0-9a-f]+) /m.exec(output)?.[1] ?? '';
    function pathHash(subject: 'block' | 'none' | 'session'): string {
      return (
        new RegExp(`^${subject} PATH ([0-9A-F]{16})$`, 'm').exec(output)?.[1] ??
        ''
      );
    }
    deepStrictEqual(
      [
        [
          fields.get('block SSH_CONNECTION') ===
            fields.get('session SSH_CONNECTION'),
          fields.get('block SSH_CONNECTION') !== '',
          fields.get('block REMOTE_OSS_PROBE') === sessionProbe,
          sessionProbe !== '',
          fields.get('block REMOTE_OSS_REGISTRY_ONLY'),
          pathHash('block') === pathHash('session'),
          pathHash('session') !== '',
        ],
        [
          fields.get('none SSH_CONNECTION'),
          fields.get('none REMOTE_OSS_PROBE'),
          fields.get('none REMOTE_OSS_REGISTRY_ONLY'),
          pathHash('none') !== pathHash('session'),
          pathHash('none') !== '',
        ],
      ],
      [
        [true, true, true, true, '', true, true],
        ['', '', 'registry', true, true],
      ],
    );
  });
});
