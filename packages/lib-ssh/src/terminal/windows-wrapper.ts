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
$marks = @()
function Stamp([string]$text) {
  $script:marks += ([DateTime]::UtcNow.ToString('HH:mm:ss.fff') + ' ' + $text)
}
Stamp ('powershell-process-start ' + [System.Diagnostics.Process]::GetCurrentProcess().StartTime.ToUniversalTime().ToString('HH:mm:ss.fff'))
Stamp 'wrapper-start'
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
  Stamp 'in-try'
  $text = Get-Content -LiteralPath $argvFile -Raw -Encoding UTF8
  Stamp 'after-get-content'
  $parts = $text -split '\\x00'
  Stamp 'after-split'
  $items = [string[]]@($parts[0..($parts.Count - 2)])
  Stamp 'after-items'
  if ($items.Count -gt 1) {
    $rest = [string[]]@($items[1..($items.Count - 1)])
  } else {
    $rest = [string[]]@()
  }
  Stamp 'after-rest'
  $line = ToCommandLine $rest
  Stamp 'after-tocommandline'
  Stamp 'before-start-process'
  if ($line.Length -eq 0) {
    $process = Start-Process -FilePath $items[0] -NoNewWindow -PassThru
  } else {
    $process = Start-Process -FilePath $items[0] -ArgumentList $line -NoNewWindow -PassThru
  }
  Stamp 'after-start-process-call'
  $null = $process.Handle
  Stamp 'after-handle'
  Wait-Process -InputObject $process
  Stamp 'after-wait-process'
  $status = $process.ExitCode
} catch {
  $status = 127
  Set-Content -LiteralPath ($statusFile + '.error') -Value ([string]$_.Exception.Message) -NoNewline -Encoding UTF8
}
Stamp 'before-times-write'
Set-Content -LiteralPath ($statusFile + '.times') -Value $marks
Set-Content -LiteralPath $statusFile -Value ([string]$status) -NoNewline -Encoding ASCII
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
