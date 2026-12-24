/**
 * @fileoverview What a login terminal runs on Windows in place of `ssh`: a PowerShell script that runs `ssh` with the
 * arguments it reads from a file, writes the exit status of `ssh` to another and exits 0, so that the editor shows no
 * exit alert for the terminal process. The arguments never pass through a parser of ours or of PowerShell's: the file
 * holds each of them followed by a NUL, which no Windows command line can carry, so that nothing is escaped; the script
 * splits the text at the NULs, refuses a file that does not end in one, joins the arguments with the quoting that Windows
 * programs split their command line by, and `Start-Process` hands that line over as it is. It waits for `ssh` alone, on the
 * process object: `Start-Process -Wait` returns only about a second after the process is gone, and a process id could be
 * gone or reused by the time of the wait. The handle is read first, without which the exit status is empty. The script runs
 * from `-EncodedCommand`, which the execution policy does not apply to, and uses only the cmdlets `Get-Content`,
 * `Start-Process`, `Wait-Process` and `Set-Content`, which come with PowerShell's core and need no module to load, and members that
 * Constrained Language mode allows (no .NET static call, no `New-Object`): a cmdlet of a module that loads on its first use,
 * such as `ConvertFrom-Json`, costs about 0.9 s on a first start of Windows PowerShell.
 */

import {type ProgramEnvironment, systemProgramPath} from 'lib-host';

/** The script's lines, with `{ARGV}` and `{STATUS}` for the two paths as single-quoted literals. */
const SCRIPT = `$ErrorActionPreference = 'Stop'
$argvFile = {ARGV}
$statusFile = {STATUS}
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
  $text = [string](Get-Content -LiteralPath $argvFile -Raw -Encoding UTF8)
  if ($text -notmatch '\\x00\\z') {
    throw 'the argument file is empty or cut short'
  }
  $parts = $text -split '\\x00'
  $items = [string[]]@($parts[0..($parts.Count - 2)])
  $rest = [string[]]@()
  if ($items.Count -gt 1) {
    $rest = [string[]]@($items[1..($items.Count - 1)])
  }
  $line = ToCommandLine $rest
  if ($line.Length -eq 0) {
    $process = Start-Process -FilePath $items[0] -NoNewWindow -PassThru
  } else {
    $process = Start-Process -FilePath $items[0] -ArgumentList $line -NoNewWindow -PassThru
  }
  $null = $process.Handle
  Wait-Process -InputObject $process
  $status = $process.ExitCode
} catch {
  $status = 127
  Set-Content -LiteralPath ($statusFile + '.error') -Value ([string]$_.Exception.Message) -NoNewline -Encoding UTF8
}
Set-Content -LiteralPath $statusFile -Value ([string]$status) -NoNewline -Encoding ASCII
exit 1
`;

/** The text of the argument file for `items`, the program first: each one followed by a NUL; an item that holds a NUL is refused. */
export function argumentsFileText(items: readonly string[]): string {
  if (items.some(item => item.includes('\0'))) {
    throw new Error(
      'an argument of ssh holds a NUL, which a Windows command line cannot carry',
    );
  }
  return items.map(item => `${item}\0`).join('');
}

/** `text` as a PowerShell single-quoted literal. */
function literalOf(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/** The script that runs the program of the NUL-ended text in `argvFile` and writes its exit status to `statusFile`. */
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
