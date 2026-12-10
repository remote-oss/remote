$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$INSTALL_ROOT = '/opt/root dir'
$DATA_FOLDER = '.server-data'
$LAUNCHER = 'bin/launcher'
$COMMIT = 'abc1230000000000000000000000000000000000'
$ARCHIVE_URL = 'https://example.invalid/server.tar.gz'
$ARCHIVE_PATH = '/tmp/a b.tar.gz'
$ARCHIVE_REMOVE = 'yes'
$ARCHIVE_INTO_INSTALL = 'no'
$ARCHIVE_FORMAT = 'tar.gz'
$STAGING_SUFFIX = '1700000000000'
$INSTALL_TREE = '/srv/tree'
$PROXY_HTTP = 'http://proxy:3128'
$PROXY_HTTPS = 'http://it''s:3129'
$USE_CONFIGURATION_FILES = 'yes'
$WGET_ONLY = 'no'
$ALPINE_PROBE = 'no'
$DOWNLOAD_SECONDS = '45'
$LOCK_METHOD = 'flock'
$LOCK_IN_TEMPORARY = 'yes'
$LOCK_PREFIX = 'lock.u'
$ENVIRONMENT_SETUP = '/etc/profile.d/x.sh'
$INSTALL_UMASK = '022'
$CLEANUP_KIND = 'keepNewest'
$KEEP_COUNT = '2'
$BIND_HOST = '127.0.0.1'
$SERVER_PORT = '8000-9000'
$REQUIREMENTS_HELPER = 'yes'
$READY_SECONDS = '3'
$SOCKET_MODE = 'yes'
$DEBUG_TRACE = 'no'
$CLI_NAME = 'codium-abc1230000000000000000000000000000000000'
$CLI_DATA = '/home/u/.cli'
$CLI_STOP_PID = '4242'
$ResultFacts = New-Object -TypeName 'System.Collections.Generic.List[string]'
function Write-Line([string]$Text) {
  [Console]::Out.Write($Text + "`n")
}
function Add-Fact([string]$Name, [string]$Value) {
  $ResultFacts.Add($Name + '=' + ($Value -replace "[`r`n]", ' '))
}
function Write-Result([string]$Status) {
  Write-Line ''
  Write-Line 'remote-oss-server-result-begin'
  Write-Line ('status=' + $Status)
  foreach ($Line in $ResultFacts) {
    Write-Line $Line
  }
  Write-Line 'remote-oss-server-result-end'
}
function Complete-Step([string]$Status) {
  if ($ARCHIVE_REMOVE -eq 'yes' -and $ARCHIVE_PATH -ne '' -and $Status -ne 'LockBusy') {
    Remove-Item -LiteralPath $ARCHIVE_PATH -Force -ErrorAction SilentlyContinue
  }
  Write-Result $Status
  exit 0
}
function Test-Program([string]$Name) {
  return $null -ne (Get-Command -Name $Name -CommandType Application -ErrorAction SilentlyContinue)
}
function Stop-ServerTree([int]$ServerId) {
  if (Test-Program 'taskkill.exe') {
    & taskkill.exe /PID $ServerId /T /F *> $null
  } else {
    Stop-Process -Id $ServerId -Force -ErrorAction SilentlyContinue
  }
}
function New-Folder([string]$Path) {
  [void][System.IO.Directory]::CreateDirectory($Path)
}
function Get-FailureMessage($Failure) {
  $Exception = $Failure.Exception
  if ($null -ne $Exception.InnerException) {
    $Exception = $Exception.InnerException
  }
  return $Exception.Message
}
function New-Secret {
  $Characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $Bytes = New-Object byte[] 32
  $Generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $Generator.GetBytes($Bytes)
  $Generator.Dispose()
  return -join ($Bytes | ForEach-Object { $Characters[$_ % 62] })
}
function Start-Program([hashtable]$Launch) {
  if ([System.Environment]::OSVersion.Platform -eq 'Win32NT') {
    $Launch.WindowStyle = 'Hidden'
  }
  return Start-Process @Launch
}
function Start-Detached([string]$Program, [string]$Arguments, [string]$OutputFile, [string]$ErrorFile, [string]$Folder) {
  try {
    $Line = '"' + $env:ComSpec + '" /d /s /c "' + (ConvertTo-WindowsArgument $Program) + ' ' + $Arguments + ' > ' + (ConvertTo-WindowsArgument $OutputFile) + ' 2> ' + (ConvertTo-WindowsArgument $ErrorFile) + '"'
    $Block = [string[]]@(Get-ChildItem Env: | ForEach-Object { $_.Name + '=' + $_.Value })
    $Startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{EnvironmentVariables = $Block; ShowWindow = [uint16]0}
    $Created = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine = $Line; CurrentDirectory = $Folder; ProcessStartupInformation = $Startup} -ErrorAction Stop
    if ($Created.ReturnValue -ne 0) {
      return @{Id = 0; Reason = 'Win32_Process.Create returned ' + [string]$Created.ReturnValue}
    }
    return @{Id = [int]$Created.ProcessId; Reason = ''}
  } catch {
    return @{Id = 0; Reason = Get-FailureMessage $_}
  }
}
function ConvertTo-WindowsArgument([string]$Value) {
  return '"' + ([regex]::Replace($Value, '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
function Get-NowSeconds {
  return [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}
function Get-ElapsedMilliseconds([long]$Since) {
  return ((Get-NowSeconds) - $Since) * 1000
}
if ($INSTALL_ROOT -eq '~') {
  $INSTALL_ROOT = $HOME
} elseif ($INSTALL_ROOT.StartsWith('~/') -or $INSTALL_ROOT.StartsWith('~\')) {
  $INSTALL_ROOT = [System.IO.Path]::Combine($HOME, $INSTALL_ROOT.Substring(2))
}
if ($INSTALL_ROOT -ne '') {
  $DATA_ROOT = $INSTALL_ROOT
} else {
  $DATA_ROOT = $HOME
}
$DATA_DIR = [System.IO.Path]::Combine($DATA_ROOT, $DATA_FOLDER)
$INSTALL_DIR = [System.IO.Path]::Combine($DATA_DIR, 'bin', $COMMIT)
$CLI_STAGING = [System.IO.Path]::Combine($DATA_DIR, 'cli-bin', $COMMIT + '.' + $STAGING_SUFFIX + '.' + $PID)
$CLI_FILE = [System.IO.Path]::Combine($DATA_DIR, $CLI_NAME)
$BOOT_PREFIX = [System.IO.Path]::Combine($DATA_DIR, '.' + $COMMIT)
if ($INSTALL_TREE -ne '') {
  $LOCK_IN_TEMPORARY = 'yes'
}
function Initialize-Environment {
  if ($ENVIRONMENT_SETUP -ne '' -and (Test-Path -LiteralPath $ENVIRONMENT_SETUP -PathType Leaf)) {
    . $ENVIRONMENT_SETUP
  }
  if ($PROXY_HTTP -ne '' -and -not $env:http_proxy) {
    $env:http_proxy = $PROXY_HTTP
  }
  if ($PROXY_HTTPS -ne '' -and -not $env:https_proxy) {
    $env:https_proxy = $PROXY_HTTPS
  }
}
$LockStream = $null
$LockCandidate = ''
$LockError = ''
function Get-LockPath([string]$Commit) {
  if ($LOCK_IN_TEMPORARY -eq 'yes') {
    return [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), $LOCK_PREFIX + '.' + $Commit)
  }
  return [System.IO.Path]::Combine($DATA_DIR, 'bin', $Commit, $LOCK_PREFIX + '.' + $Commit)
}
function Enter-Lock([string]$Commit) {
  $script:LockCandidate = Get-LockPath $Commit
  $script:LockError = ''
  try {
    $script:LockStream = [System.IO.File]::Open($script:LockCandidate, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
  } catch [System.IO.IOException] {
    if ($_.Exception.GetType() -eq [System.IO.IOException]) {
      return 1
    }
    $script:LockError = Get-FailureMessage $_
    return 2
  } catch {
    $script:LockError = Get-FailureMessage $_
    return 2
  }
  return 0
}
function Exit-Lock {
  if ($null -ne $script:LockStream) {
    $script:LockStream.Dispose()
    $script:LockStream = $null
    Remove-Item -LiteralPath $script:LockCandidate -Force -ErrorAction SilentlyContinue
  }
}
function Write-Failed([string]$Path, [string]$Message) {
  Add-Fact 'server.writeFailedPath' $Path
  Add-Fact 'server.writeFailedError' $Message
  Complete-Step 'CreateInstallDirFailed'
}
function Enter-LockOrComplete([string]$Commit) {
  $Taken = Enter-Lock $Commit
  if ($Taken -eq 1) {
    Add-Fact 'server.lockPath' $script:LockCandidate
    Complete-Step 'LockBusy'
  }
  if ($Taken -eq 2) {
    Add-Fact 'server.lockPath' $script:LockCandidate
    Add-Fact 'server.lockInTemporary' $LOCK_IN_TEMPORARY
    Write-Failed $script:LockCandidate $script:LockError
  }
}
function Save-Archive([string]$Address, [string]$Archive, [bool]$ReportProgress = $false) {
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
  $Request = @{Uri = $Address; OutFile = $Archive; UseBasicParsing = $true; TimeoutSec = [int]$DOWNLOAD_SECONDS; ErrorAction = 'Stop'}
  if ($Address.StartsWith('https:') -and $env:https_proxy) {
    $Request.Proxy = $env:https_proxy
  } elseif ($Address.StartsWith('http:') -and $env:http_proxy) {
    $Request.Proxy = $env:http_proxy
  }
  if (-not $ReportProgress) {
    try {
      Invoke-WebRequest @Request
      return 0
    } catch {
      $Response = $_.Exception.Response
      if ($null -ne $Response -and [int]$Response.StatusCode -eq 404) {
        Add-Fact 'server.downloadStatus' '404'
      }
      return 1
    }
  }
  Write-StepProgress 'download' 0
  $Total = 0
  try {
    $Head = @{Uri = $Address; UseBasicParsing = $true; Method = 'Head'; TimeoutSec = [int]$DOWNLOAD_SECONDS; ErrorAction = 'Stop'}
    if ($Address.StartsWith('https:') -and $env:https_proxy) {
      $Head.Proxy = $env:https_proxy
    } elseif ($Address.StartsWith('http:') -and $env:http_proxy) {
      $Head.Proxy = $env:http_proxy
    }
    $Length = (Invoke-WebRequest @Head).Headers['Content-Length']
    if ($null -ne $Length) {
      $Total = [long]@($Length)[0]
    }
  } catch {
    $Total = 0
  }
  try {
    $Job = Start-Job -ScriptBlock {
      param($Download)
      $ProgressPreference = 'SilentlyContinue'
      try {
        Invoke-WebRequest @Download | Out-Null
        0
      } catch {
        $Response = $_.Exception.Response
        if ($null -ne $Response -and [int]$Response.StatusCode -eq 404) {
          404
        } else {
          1
        }
      }
    } -ArgumentList $Request
    $Last = 0
    while ((Get-Job -Id $Job.Id).State -eq 'Running') {
      Start-Sleep -Seconds 1
      $Item = Get-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
      if ($Total -gt 0 -and $null -ne $Item) {
        $Percent = [int][math]::Floor($Item.Length * 100 / $Total)
        if ($Percent -le 95 -and ($Percent - $Last) -ge 5) {
          Write-StepProgress 'download' $Percent
          $Last = $Percent
        }
      }
    }
    $Status = Receive-Job -Job $Job -Wait
    if ($Status -eq 0) {
      Write-StepProgress 'download' 100
      return 0
    }
    if ($Status -eq 404) {
      Add-Fact 'server.downloadStatus' '404'
    }
    return 1
  } catch {
    return 1
  }
}
function Write-StepProgress([string]$Phase, [int]$Percent) {
  Write-Line ('remote-oss-server-progress ' + $Phase + ' ' + $Percent)
}
function Move-ArchiveTop([string]$Stage, [string]$Target) {
  $Entries = @(Get-ChildItem -LiteralPath $Stage -Force)
  $Source = $Stage
  if ($Entries.Count -eq 1 -and $Entries[0].PSIsContainer -and -not ($Entries[0].Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
    $Source = $Entries[0].FullName
  }
  $Moved = $false
  foreach ($Entry in @(Get-ChildItem -LiteralPath $Source -Force)) {
    try {
      Move-Item -LiteralPath $Entry.FullName -Destination $Target -Force -ErrorAction Stop
    } catch {
      return $false
    }
    $Moved = $true
  }
  Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue
  return $Moved
}
function Expand-ServerArchive([string]$Archive, [string]$Target) {
  $Stage = $Target + '.stage.' + $PID
  Remove-Item -LiteralPath $Stage -Recurse -Force -ErrorAction SilentlyContinue
  try {
    New-Folder $Stage
    New-Folder $Target
    Write-StepProgress 'unpack' 0
    if ($ARCHIVE_FORMAT -eq 'zip') {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      [System.IO.Compression.ZipFile]::ExtractToDirectory($Archive, $Stage)
    } else {
      & tar.exe -xzf $Archive -C $Stage
      if ($LASTEXITCODE -ne 0) {
        return $false
      }
    }
  } catch {
    return $false
  }
  Write-StepProgress 'unpack' 100
  return (Move-ArchiveTop $Stage $Target)
}
function Exit-Step([string]$Status) {
  Exit-Lock
  Complete-Step $Status
}
function Clear-Staging {
  Remove-Item -LiteralPath $CLI_STAGING -Recurse -Force -ErrorAction SilentlyContinue
  Get-ChildItem -Path ($CLI_STAGING + '.stage.*') -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  $CliBin = [System.IO.Path]::Combine($DATA_DIR, 'cli-bin')
  if (@(Get-ChildItem -LiteralPath $CliBin -Force -ErrorAction SilentlyContinue).Count -eq 0) {
    Remove-Item -LiteralPath $CliBin -Force -ErrorAction SilentlyContinue
  }
}
$StartedAt = Get-NowSeconds
if ($DATA_ROOT -eq '' -or $CLI_NAME -eq '') {
  Complete-Step 'CreateInstallDirFailed'
}
try {
  New-Folder $DATA_DIR
} catch {
  Write-Failed $DATA_DIR (Get-FailureMessage $_)
}
if (Test-Path -LiteralPath $CLI_FILE -PathType Leaf) {
  Add-Fact 'cli.path' $CLI_FILE
  Exit-Step 'Ok'
}
try {
  New-Folder $CLI_STAGING
} catch {
  Write-Failed $CLI_STAGING (Get-FailureMessage $_)
}
Initialize-Environment
if ($ARCHIVE_PATH -ne '') {
  $Archive = $ARCHIVE_PATH
} else {
  $Archive = $CLI_STAGING + '.archive.' + $PID
  if ((Save-Archive $ARCHIVE_URL $Archive $true) -ne 0) {
    Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
    Clear-Staging
    Exit-Step 'ServerDownloadFailed'
  }
}
$DownloadedAt = Get-NowSeconds
$Unpacked = Expand-ServerArchive $Archive $CLI_STAGING
if ($ARCHIVE_PATH -eq '') {
  Remove-Item -LiteralPath $Archive -Force -ErrorAction SilentlyContinue
}
$Staged = [System.IO.Path]::Combine($CLI_STAGING, $LAUNCHER)
if (-not $Unpacked -or -not (Test-Path -LiteralPath $Staged -PathType Leaf)) {
  Clear-Staging
  Exit-Step 'UnpackFailed'
}
if (Test-Path -LiteralPath $CLI_FILE -PathType Leaf) {
  Clear-Staging
  Add-Fact 'cli.path' $CLI_FILE
  Exit-Step 'Ok'
}
try {
  Move-Item -LiteralPath $Staged -Destination $CLI_FILE -Force -ErrorAction Stop
} catch {
  Clear-Staging
  Exit-Step 'UnpackFailed'
}
Clear-Staging
Add-Fact 'cli.path' $CLI_FILE
Add-Fact 'timing.download' ([string](($DownloadedAt - $StartedAt) * 1000))
Add-Fact 'timing.install' ([string](Get-ElapsedMilliseconds $DownloadedAt))
Exit-Step 'Ok'
