/**
 * @fileoverview Stand-ins, in PowerShell, for what a Windows step of platform.yml calls when it installs a pinned
 * release: the download, its hash and the installer, for the rows that run such a step through
 * runPowerShellStepScript.
 */

/**
 * Each stand-in records its call through Write-Call, which a row's own stand-ins may use too. Invoke-WebRequest
 * writes the file and Get-FileHash gives $env:PROBE_HASH. Start-Process acts as it does: without -Wait it returns
 * before the installer has made anything or ended, and only -PassThru returns the process; waited for, the
 * installer makes the file $env:PROBE_INSTALLED_FILE when it names one, and ends with $env:PROBE_EXIT.
 */
export const INSTALLER_STAND_INS = [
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
