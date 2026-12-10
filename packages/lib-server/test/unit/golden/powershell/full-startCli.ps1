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
function Find-ChildProgram([int]$ParentId, [string]$Path) {
  for ($Waited = 0; $Waited -lt 25; $Waited++) {
    $Child = @(Get-CimInstance -ClassName Win32_Process -Filter ('ParentProcessId=' + [string]$ParentId) -ErrorAction SilentlyContinue | Where-Object { [string]::Equals([string]$_.Name, [System.IO.Path]::GetFileName($Path), [System.StringComparison]::OrdinalIgnoreCase) })
    if ($Child.Count -gt 0) {
      return Get-Process -Id ([int]$Child[0].ProcessId) -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 200
  }
  return $null
}
function Get-CliReadyPort {
  $Found = Select-String -LiteralPath $CliLog -Pattern '^Listening on 127\.0\.0\.1:([0-9]+)$' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($null -eq $Found) {
    return ''
  }
  return $Found.Matches[0].Groups[1].Value
}
function Get-ParentProcessId {
  try {
    Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RemoteOssParentProcess {
  [StructLayout(LayoutKind.Sequential)]
  private struct BasicInformation {
    public IntPtr ExitStatus;
    public IntPtr PebBaseAddress;
    public IntPtr AffinityMask;
    public IntPtr BasePriority;
    public IntPtr UniqueProcessId;
    public IntPtr InheritedFromUniqueProcessId;
  }
  [DllImport("ntdll.dll")]
  private static extern int NtQueryInformationProcess(IntPtr process, int informationClass, ref BasicInformation information, int length, out int returned);
  public static long Of(IntPtr process) {
    BasicInformation information = new BasicInformation();
    int returned;
    int status = NtQueryInformationProcess(process, 0, ref information, Marshal.SizeOf(information), out returned);
    return status == 0 ? information.InheritedFromUniqueProcessId.ToInt64() : 0;
  }
}
'@
    return [long][RemoteOssParentProcess]::Of((Get-Process -Id $PID).Handle)
  } catch {
    return 0
  }
}
function Get-CurrentUserSid {
  return [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
}
function Get-TokenPrincipals {
  return @((Get-CurrentUserSid), 'S-1-5-18', 'S-1-5-32-544')
}
function Test-TokenAccess([string]$File) {
  $Allowed = Get-TokenPrincipals
  foreach ($Entry in @((Get-Acl -LiteralPath $File).Access)) {
    if ([string]$Entry.AccessControlType -ne 'Allow' -or ([long]$Entry.FileSystemRights -band 0xD00C0007) -eq 0) {
      continue
    }
    if ($Allowed -notcontains $Entry.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value) {
      return $false
    }
  }
  return $true
}
function Set-TokenAcl([string]$File) {
  $Security = New-Object System.Security.AccessControl.FileSecurity
  $Security.SetAccessRuleProtection($true, $false)
  foreach ($Principal in Get-TokenPrincipals) {
    $Security.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule((New-Object System.Security.Principal.SecurityIdentifier $Principal), 'FullControl', 'Allow')))
  }
  Set-Acl -LiteralPath $File -AclObject $Security
}
function Test-ConnectionToken([string]$File) {
  $Item = Get-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
  if ($null -eq $Item -or $Item.PSIsContainer -or ($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
    return $false
  }
  if ([System.IO.File]::ReadAllText($File) -cnotmatch '^[0-9A-Za-z_-]{1,128}$') {
    return $false
  }
  try {
    return (Test-TokenAccess $File)
  } catch {
    return $false
  }
}
function Write-ConnectionToken([string]$File) {
  $Part = $File + '.' + $PID
  [System.IO.File]::WriteAllText($Part, '')
  Set-TokenAcl $Part
  [System.IO.File]::WriteAllText($Part, (New-Secret))
  if (Test-Path -LiteralPath $File) {
    Remove-Item -LiteralPath $File -Force -ErrorAction Stop
  }
  Move-Item -LiteralPath $Part -Destination $File -ErrorAction Stop
}
if (-not (Test-Path -LiteralPath $CLI_FILE -PathType Leaf)) {
  Complete-Step 'ServerFailedToStart'
}
if (-not $env:VSCODE_CLI_REQUIRE_TOKEN) {
  Add-Fact 'cli.tokenMissing' 'yes'
  Complete-Step 'ServerFailedToStart'
}
$TokenFile = [System.IO.Path]::Combine($CLI_DATA, 'connection-token')
try {
  New-Folder $CLI_DATA
  if (-not (Test-ConnectionToken $TokenFile)) {
    Write-ConnectionToken $TokenFile
  }
} catch {
  Complete-Step 'ServerFailedToStart'
}
if (-not (Test-ConnectionToken $TokenFile)) {
  Add-Fact 'cli.tokenInvalid' 'yes'
  Complete-Step 'ServerFailedToStart'
}
Add-Fact 'cli.connectionToken' ([System.IO.File]::ReadAllText($TokenFile))
$CliLog = [System.IO.Path]::Combine($DATA_DIR, '.cli.' + $COMMIT + '.log')
$CliArguments = 'command-shell --on-host 127.0.0.1 --on-port 0 --cli-data-dir ' + (ConvertTo-WindowsArgument $CLI_DATA)
$Parent = Get-ParentProcessId
if ($Parent -gt 0) {
  $CliArguments = $CliArguments + ' --parent-process-id ' + $Parent
  Add-Fact 'cli.parent' 'native'
} else {
  Add-Fact 'cli.parent' 'none'
}
try {
  Set-Content -LiteralPath $CliLog -Value '' -NoNewline
  $CliProcess = $null
  $Detached = Start-Detached $CLI_FILE $CliArguments $CliLog ($CliLog + '.err') $PWD.ProviderPath
  if ($Detached.Id -ne 0) {
    $CliProcess = Find-ChildProgram $Detached.Id $CLI_FILE
    if ($null -eq $CliProcess) {
      Stop-ServerTree $Detached.Id
      $Detached = @{Id = 0; Reason = 'the CLI did not start under process ' + [string]$Detached.Id + ' within 5 s'}
    }
  }
  if ($null -eq $CliProcess) {
    Add-Fact 'cli.startDetached' $Detached.Reason
    $CliProcess = Start-Program @{FilePath = $CLI_FILE; ArgumentList = $CliArguments; PassThru = $true; RedirectStandardOutput = $CliLog; RedirectStandardError = ($CliLog + '.err')}
  }
} catch {
  Complete-Step 'ServerFailedToStart'
}
for ($Waited = 0; $Waited -lt ([int]$READY_SECONDS * 5); $Waited++) {
  $CliPort = Get-CliReadyPort
  if ($CliPort -ne '') {
    Add-Fact 'cli.port' $CliPort
    Add-Fact 'cli.pid' ([string]$CliProcess.Id)
    Add-Fact 'cli.log' $CliLog
    Complete-Step 'Ok'
  }
  if ($CliProcess.HasExited) {
    Complete-Step 'ServerFailedToStart'
  }
  Start-Sleep -Milliseconds 200
}
Stop-Process -Id $CliProcess.Id -Force -ErrorAction SilentlyContinue
Complete-Step 'ServerFailedToStart'
