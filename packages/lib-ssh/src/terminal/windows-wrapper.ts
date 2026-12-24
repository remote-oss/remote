/**
 * @fileoverview What a login terminal runs on Windows in place of `ssh`: a PowerShell script that runs `ssh` with the
 * arguments it reads from a file, writes the exit status of `ssh` to another and exits 0, so that the editor shows no
 * exit alert for the terminal process. The arguments never pass through a parser of ours or of PowerShell's: they are
 * written as JSON, read back as strings and joined with the quoting that Windows programs split their command line by,
 * and `Start-Process` hands that line over as it is. The script runs from `-EncodedCommand`, which the execution policy
 * does not apply to, and uses only cmdlets and members that Constrained Language mode allows (no .NET static call, no `New-Object`).
 */

import {type ProgramEnvironment, systemProgramPath} from 'lib-host';

/** The script's lines, with `{ARGV}` and `{STATUS}` for the two paths as single-quoted literals. */
const SCRIPT = `$ErrorActionPreference = 'Stop'
$argvFile = {ARGV}
$statusFile = {STATUS}
function Stamp([string]$text) {
  try { Add-Content -LiteralPath ($statusFile + '.times') -Value ((Get-Date -Format 'HH:mm:ss.fff') + ' ' + $text) } catch { }
}
Stamp ('wrapper-start zone ' + (Get-Date -Format 'zzz'))
function ToCommandLine([string[]]$items) {
  $parts = @()
  foreach ($item in $items) {
    if ($item.Length -eq 0) {
      $parts += '""'
    } elseif ($item -notmatch '[\\s"]') {
      $parts += $item
    } else {
      $quoted = '"'
      $slashes = 0
      foreach ($character in $item.ToCharArray()) {
        if ($character -eq '\\') {
          $slashes++
        } elseif ($character -eq '"') {
          $quoted += ('\\' * ($slashes * 2 + 1)) + '"'
          $slashes = 0
        } else {
          $quoted += ('\\' * $slashes) + $character
          $slashes = 0
        }
      }
      $parts += $quoted + ('\\' * ($slashes * 2)) + '"'
    }
  }
  return $parts -join ' '
}
$status = 127
try {
  $text = Get-Content -LiteralPath $argvFile -Raw -Encoding UTF8
  $items = [string[]]@(ConvertFrom-Json -InputObject $text | ForEach-Object { $_ })
  $line = ToCommandLine ($items | Select-Object -Skip 1)
  $probe = $items[0]
  foreach ($variant in @('E-call-operator', 'A-wait-passthru', 'B-passthru-waitprocess', 'C-waitforexit', 'D-poll-hasexited')) {
    Stamp ('variant ' + $variant + ' begin')
    $code = ''
    try {
      if ($variant -eq 'A-wait-passthru') {
        $q = Start-Process -FilePath $probe -ArgumentList '-V' -NoNewWindow -Wait -PassThru
        $code = $q.ExitCode
      } elseif ($variant -eq 'B-passthru-waitprocess') {
        $q = Start-Process -FilePath $probe -ArgumentList '-V' -NoNewWindow -PassThru
        $null = $q.Handle
        Wait-Process -Id $q.Id
        $code = $q.ExitCode
      } elseif ($variant -eq 'C-waitforexit') {
        $q = Start-Process -FilePath $probe -ArgumentList '-V' -NoNewWindow -PassThru
        $q.WaitForExit()
        $code = $q.ExitCode
      } elseif ($variant -eq 'D-poll-hasexited') {
        $q = Start-Process -FilePath $probe -ArgumentList '-V' -NoNewWindow -PassThru
        $null = $q.Handle
        while (-not $q.HasExited) { Start-Sleep -Milliseconds 10 }
        $code = $q.ExitCode
      } else {
        & $probe -V
        $code = $LASTEXITCODE
      }
    } catch { $code = 'error ' + $_.Exception.Message }
    Stamp ('variant ' + $variant + ' end exit ' + [string]$code)
  }
  Stamp 'before-start-process'
  if ($line.Length -eq 0) {
    $process = Start-Process -FilePath $items[0] -NoNewWindow -Wait -PassThru
  } else {
    $process = Start-Process -FilePath $items[0] -ArgumentList $line -NoNewWindow -Wait -PassThru
  }
  Stamp 'after-start-process'
  $status = $process.ExitCode
} catch {
  $status = 127
  Set-Content -LiteralPath ($statusFile + '.error') -Value ([string]$_.Exception.Message) -NoNewline -Encoding UTF8
}
Set-Content -LiteralPath $statusFile -Value ([string]$status) -NoNewline -Encoding ASCII
Stamp 'after-status-write'
exit 0
`;

/** `text` as a PowerShell single-quoted literal. */
function literalOf(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** The script that runs the program of the JSON array in `argvFile` and writes its exit status to `statusFile`. */
export function windowsWrapperScript(
  argvFile: string,
  statusFile: string,
): string {
  return SCRIPT.replace(/\{(ARGV|STATUS)\}/g, (whole: string, name: string) =>
    literalOf(name === 'ARGV' ? argvFile : statusFile),
  );
}

/**
 * The process a login terminal runs: Windows PowerShell, by its full path under the SystemRoot of `environment` since
 * a bare name is looked for in the current folder first (ADR-0018), on the encoded script, the files named as it needs
 * them.
 */
export function windowsWrapperCommand(
  argvFile: string,
  statusFile: string,
  environment: ProgramEnvironment = process.env,
): {shellPath: string; shellArgs: string[]} {
  return {
    shellPath: systemProgramPath(
      'WindowsPowerShell\\v1.0\\powershell.exe',
      environment,
    ),
    shellArgs: [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(
        windowsWrapperScript(argvFile, statusFile),
        'utf16le',
      ).toString('base64'),
    ],
  };
}
