# remote-target's Windows side, for Windows PowerShell 5.1. tools/remote-target.ts copies it to the target and runs it
# over SSH; it never runs on a developer's own machine.
#
#   -Phase run     under run.lock: checks the account's environment and the bundle's files, fetches the commit into the
#                  account's clone, registers the run's interactive-only scheduled task from an XML, reads it back, starts
#                  it, streams its console until its exit file appears, and deletes it
#   -Phase task    the task itself, in the account's console session: a fresh WSL distro with the bundle's engine, the
#                  engine stand-in, pnpm, the fidelity block, and the acceptance launches; its exit code goes to a file
#   -Phase cancel  ends a run: its process tree from its pid file, its task, its distro, and its hold on run.lock
#
# The run phase exits with 0 when the launches passed, else with one of its own codes: 1 the launches failed, or the
# task failed before they ended; 65 refused; 75 another run holds run.lock; 124 the run passed its minutes; 126 the task
# ended with no exit file. The launches' own code, a count of failures, is never passed on, since it could read as one
# of these.
param(
  [Parameter(Mandatory = $true)][ValidateSet('run', 'task', 'cancel')][string]$Phase,
  [Parameter(Mandatory = $true)][ValidatePattern('^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$')][string]$RunId,
  [ValidatePattern('^([0-9a-f]{40})?$')][string]$Commit = '',
  [string]$Launches = '',
  [ValidatePattern('^[a-z0-9-]*$')][string]$Target = '',
  [string]$Bundle = '',
  [string]$ImageVersionFile = '',
  [int]$Minutes = 90
)

# Windows PowerShell 5.1 turns a native program's standard error into errors, so failures are checked where they matter.
$ErrorActionPreference = 'Continue'
Set-StrictMode -Version 2.0

$LAUNCHES_FAILED = 1
$REFUSED = 65
$BUSY = 75
$TIMED_OUT = 124
$NO_EXIT_FILE = 126

$Base = Join-Path $env:USERPROFILE 'remote-target'
$Runs = Join-Path $Base 'runs'
$Clone = Join-Path $Base 'remote'
$Distros = Join-Path $Base 'distros'
$LockFile = Join-Path $Base 'run.lock'
$RunFolder = Join-Path $Runs $RunId
$TaskName = "remote-target-$RunId"
$DistroName = "remote-target-$RunId"
$ConsoleFile = Join-Path $RunFolder 'console.log'
$ExitFile = Join-Path $RunFolder 'exit'
$PidFile = Join-Path $RunFolder 'task.pid'
$Utf8 = New-Object System.Text.UTF8Encoding $false
# The account as the scheduler names it; an SSH session has no USERDOMAIN.
$Account = [Security.Principal.WindowsIdentity]::GetCurrent().Name
# The buildx release platform.yml installs for the Windows CLI, and its pin there: a row of remote-target.test.ts
# fails while the two differ.
$BuildxFile = 'win/buildx-v0.38.0.windows-amd64.exe'
$BuildxPin = 'b39784aed5b3f9b24d1971bbcbad8c8206033fa63ed4fea82c9141728fe0ea26'
$RootfsFile = 'ubuntu-24.04.rootfs.tar.gz'
$env:WSL_UTF8 = '1'

function Write-Line([string]$Text) {
  [Console]::Out.WriteLine("remote-target: $Text")
}

# The names of the variables that may hold a token: GH_TOKEN, GITHUB_TOKEN and any *_TOKEN.
function Get-TokenName {
  @(Get-ChildItem env: | Where-Object { $_.Name -like '*_TOKEN' } | ForEach-Object { $_.Name } | Sort-Object)
}

# The scheduled tasks of earlier runs, by name without the leading backslash.
function Get-RunTaskName {
  $listing = & schtasks.exe /query /fo csv /nh 2>$null
  @($listing | ForEach-Object { ($_ -split '","')[0].Trim('"').TrimStart('\') } |
      Where-Object { $_ -like 'remote-target-*' } | Sort-Object -Unique)
}

# The WSL distros of earlier runs.
function Get-RunDistroName {
  @(& wsl.exe --list --quiet 2>$null | ForEach-Object { ($_ -replace "`0", '').Trim() } |
      Where-Object { $_ -like 'remote-target-*' })
}

# One field of the task's verbose listing, as schtasks prints it in English.
function Get-TaskField([string]$Name, [string]$Field) {
  $listing = & schtasks.exe /query /tn $Name /fo list /v 2>$null
  $line = @($listing | Where-Object { $_ -match "^${Field}:" }) | Select-Object -First 1
  if ($null -eq $line) { return '' }
  ($line -replace "^${Field}:\s*", '').Trim()
}

# Ends a run's process tree from its pid file, then its task, its distro and its copy of this script; each part that is
# already gone is skipped.
function Stop-Run([string]$Id) {
  $folder = Join-Path $Runs $Id
  $pidPath = Join-Path $folder 'task.pid'
  if (Test-Path $pidPath) {
    # the pid and its start time, so that a pid used again by another process is never ended
    $treeRoot, $treeStart = "$(Get-Content $pidPath -Raw)".Trim() -split ' ', 2
    $process = Get-Process -Id ([int]$treeRoot) -ErrorAction SilentlyContinue
    if ($null -ne $process -and $process.StartTime.ToUniversalTime().ToString('o') -eq $treeStart) {
      & taskkill.exe /pid $treeRoot /t /f 2>&1 | ForEach-Object { Write-Line "run $Id`: $_" }
    }
  }
  $name = "remote-target-$Id"
  if ((Get-RunTaskName) -contains $name) {
    & schtasks.exe /end /tn $name 2>$null | Out-Null
    & schtasks.exe /delete /tn $name /f 2>$null | Out-Null
    Write-Line "run $Id`: its scheduled task $name is deleted"
  }
  if ((Get-RunDistroName) -contains $name) {
    & wsl.exe --terminate $name 2>$null | Out-Null
    & wsl.exe --unregister $name 2>$null | Out-Null
    Write-Line "run $Id`: its distro $name is unregistered"
  }
  Remove-Item (Join-Path $Distros $Id) -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $Base "incoming\$Id.ps1") -Force -ErrorAction SilentlyContinue
}

# Whether the process the lock names is still the one that took it.
function Test-Holder($Held) {
  $process = Get-Process -Id ([int]$Held.holder) -ErrorAction SilentlyContinue
  $null -ne $process -and $process.StartTime.ToUniversalTime().ToString('o') -eq $Held.holderStart
}

# Takes run.lock for this run, or returns what holds it. A lock whose holder is gone is a crashed run's: that run's
# tree, task and distro are ended, and every other run's leftover task and distro too, before this run takes it.
function Request-Lock {
  New-Item -ItemType Directory -Force $Base | Out-Null
  $self = Get-Process -Id $PID
  $record = [ordered]@{
    runId = $RunId
    commit = $Commit
    started = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    holder = $PID
    holderStart = $self.StartTime.ToUniversalTime().ToString('o')
  } | ConvertTo-Json -Compress
  for ($attempt = 0; $attempt -lt 2; $attempt++) {
    try {
      $stream = [IO.File]::Open($LockFile, 'CreateNew', 'Write', 'None')
      $bytes = $Utf8.GetBytes($record)
      $stream.Write($bytes, 0, $bytes.Length)
      $stream.Close()
      return $null
    } catch [IO.IOException] {
      $held = Get-Content $LockFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($null -ne $held -and (Test-Holder $held)) {
        return $held
      }
      $name = if ($null -eq $held) { 'an unreadable run' } else { "run $($held.runId) of $($held.commit), started $($held.started)" }
      Write-Line "run.lock names $name, whose holder is gone: its leftovers are ended"
      if ($null -ne $held) { Stop-Run $held.runId }
      Remove-Item $LockFile -Force -ErrorAction SilentlyContinue
    }
  }
  throw 'run.lock could not be taken'
}

function Remove-Lock {
  $held = Get-Content $LockFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
  if ($null -ne $held -and $held.runId -eq $RunId) {
    Remove-Item $LockFile -Force
  }
}

# Every file SHA256SUMS lists, checked against it, and the buildx file against platform.yml's pin; the first file that
# differs is named.
function Test-Bundle {
  $sums = Join-Path $Bundle 'SHA256SUMS'
  if (-not (Test-Path $sums)) { return "the bundle has no SHA256SUMS at $sums" }
  $listed = @{}
  foreach ($line in Get-Content $sums) {
    if ($line -notmatch '^([0-9a-f]{64}) [ *]?(.+)$') { continue }
    $listed[$Matches[2]] = $Matches[1]
  }
  foreach ($needed in @($RootfsFile, $BuildxFile, 'win/docker.exe', 'win/docker-compose.exe')) {
    if (-not $listed.ContainsKey($needed)) { return "SHA256SUMS does not list $needed" }
  }
  if (@($listed.Keys | Where-Object { $_ -like 'debs/*.deb' }).Count -eq 0) { return 'SHA256SUMS lists no debs/*.deb' }
  if ($listed[$BuildxFile] -ne $BuildxPin) { return "SHA256SUMS gives $BuildxFile the sha256 $($listed[$BuildxFile]), not platform.yml's pin $BuildxPin" }
  foreach ($file in $listed.Keys) {
    $full = Join-Path $Bundle ($file -replace '/', '\')
    if (-not (Test-Path $full)) { return "$file, which SHA256SUMS lists, is missing" }
    $hash = (Get-FileHash $full -Algorithm SHA256).Hash.ToLower()
    if ($hash -ne $listed[$file]) { return "$file has the sha256 $hash, not the $($listed[$file]) SHA256SUMS gives" }
  }
  $listedDebs = @($listed.Keys | Where-Object { $_ -like 'debs/*.deb' } | ForEach-Object { $_.Substring(5) })
  $extra = @(Get-ChildItem (Join-Path $Bundle 'debs') -Filter *.deb | Where-Object { $listedDebs -notcontains $_.Name })
  if ($extra.Count -gt 0) { return "debs holds $($extra[0].Name), which SHA256SUMS does not list" }
  Write-Line "the bundle's $($listed.Count) files match SHA256SUMS, and buildx its pin"
  $null
}

# Runs git with its output as lines of this phase's own.
function Invoke-Git([string[]]$Arguments) {
  & git.exe @Arguments 2>&1 | ForEach-Object { Write-Line "git: $_" }
}

# The clone's files whose working copy has CRLF where the repository has LF.
function Get-ConvertedFile {
  @(& git.exe -C $Clone ls-files --eol 2>$null | Where-Object { $_ -match '^i/lf\s+w/crlf\s' } | ForEach-Object { ($_ -split '\t', 2)[1] })
}

# The commit in the account's clone, fetched from the public repository with no credentials.
function Update-Clone {
  if (-not (Test-Path (Join-Path $Clone '.git'))) {
    Invoke-Git @('init', '-q', $Clone)
    Invoke-Git @('-C', $Clone, 'remote', 'add', 'origin', 'https://github.com/remote-oss/remote.git')
  }
  # Under run.lock no other git command works in the clone, so a lock file here is a cancelled run's.
  Get-ChildItem (Join-Path $Clone '.git') -Filter '*.lock' -File -ErrorAction SilentlyContinue | Remove-Item -Force
  Invoke-Git @('-C', $Clone, 'config', 'core.autocrlf', 'false')
  Invoke-Git @('-C', $Clone, 'config', 'core.longpaths', 'true')
  $env:GIT_TERMINAL_PROMPT = '0'
  Invoke-Git @('-C', $Clone, '-c', 'credential.helper=', 'fetch', '-q', '--depth', '1', 'origin', $Commit)
  if ($LASTEXITCODE -ne 0) { return "the clone could not fetch $Commit from the public repository" }
  Invoke-Git @('-C', $Clone, 'checkout', '-q', '-f', '--detach', $Commit)
  Invoke-Git @('-C', $Clone, 'clean', '-q', '-ffdx', '-e', 'node_modules')
  $head = "$(& git.exe -C $Clone rev-parse HEAD)".Trim()
  if ($head -ne $Commit) { return "the clone's HEAD is $head after the checkout, not $Commit" }
  # A file checked out with CRLF where the repository has LF (a clone made before core.autocrlf was set) is checked
  # out again; a CRLF entrypoint ends the host container at once.
  $converted = @(Get-ConvertedFile)
  if ($converted.Count -gt 0) {
    Write-Line "$($converted.Count) files have CRLF where the repository has LF, $($converted[0]) first: they are checked out again"
    Invoke-Git @('-C', $Clone, 'rm', '--cached', '-r', '-q', '.')
    Invoke-Git @('-C', $Clone, 'reset', '-q', '--hard', $Commit)
    $converted = @(Get-ConvertedFile)
    if ($converted.Count -gt 0) { return "$($converted.Count) files still have CRLF where the repository has LF, $($converted[0]) first" }
  }
  Write-Line "the clone is at $head"
  $null
}

function ConvertTo-XmlText([string]$Text) {
  [Security.SecurityElement]::Escape($Text)
}

# The task's definition: the account's interactive token with no stored password, no power condition, the run's own
# time limit, and one instance.
function New-TaskXml([string]$Account, [string]$Script, [string]$Arguments) {
  @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>remote-target run $RunId</Description></RegistrationInfo>
  <Triggers />
  <Principals>
    <Principal id="Author">
      <UserId>$(ConvertTo-XmlText $Account)</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT${Minutes}M</ExecutionTimeLimit>
    <Priority>7</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$(ConvertTo-XmlText $Script)</Command>
      <Arguments>$(ConvertTo-XmlText $Arguments)</Arguments>
      <WorkingDirectory>$(ConvertTo-XmlText $RunFolder)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@
}

# What differs between the registered task and the run's definition, read back from the scheduler; empty when nothing.
function Test-RegisteredTask([string]$Script, [string]$Arguments) {
  [xml]$read = (& schtasks.exe /query /xml /tn $TaskName) -join "`n"
  $namespace = New-Object Xml.XmlNamespaceManager $read.NameTable
  $namespace.AddNamespace('t', 'http://schemas.microsoft.com/windows/2004/02/mit/task')
  function Get-Value([string]$Path, [string]$Default) {
    $node = $read.SelectSingleNode($Path, $namespace)
    if ($null -eq $node) { $Default } else { $node.InnerText.Trim() }
  }
  $problems = @()
  $principals = @($read.SelectNodes('/t:Task/t:Principals/t:Principal', $namespace))
  if ($principals.Count -ne 1) { $problems += "$($principals.Count) principals" }
  $expected = [ordered]@{
    '/t:Task/t:Principals/t:Principal/t:LogonType' = @('InteractiveToken', '')
    '/t:Task/t:Principals/t:Principal/t:RunLevel' = @('LeastPrivilege', 'LeastPrivilege')
    '/t:Task/t:Principals/t:Principal/t:GroupId' = @('', '')
    '/t:Task/t:Settings/t:MultipleInstancesPolicy' = @('IgnoreNew', 'IgnoreNew')
    '/t:Task/t:Settings/t:DisallowStartIfOnBatteries' = @('false', 'true')
    '/t:Task/t:Settings/t:StopIfGoingOnBatteries' = @('false', 'true')
    '/t:Task/t:Settings/t:RunOnlyIfIdle' = @('false', 'false')
    '/t:Task/t:Settings/t:RunOnlyIfNetworkAvailable' = @('false', 'false')
    '/t:Task/t:Actions/t:Exec/t:Command' = @($Script, '')
    '/t:Task/t:Actions/t:Exec/t:Arguments' = @($Arguments, '')
  }
  foreach ($path in $expected.Keys) {
    $value = Get-Value $path $expected[$path][1]
    if ($value -ne $expected[$path][0]) { $problems += "$($path -replace '/t:', '/') is '$value'" }
  }
  $limit = Get-Value '/t:Task/t:Settings/t:ExecutionTimeLimit' 'PT72H'
  if ([Xml.XmlConvert]::ToTimeSpan($limit).TotalMinutes -ne $Minutes) { $problems += "its time limit is $limit" }
  $user = Get-Value '/t:Task/t:Principals/t:Principal/t:UserId' ''
  $sid = ([Security.Principal.WindowsIdentity]::GetCurrent()).User.Value
  if ($user -ne $Account -and $user -ne $sid -and $user -ne $env:USERNAME) { $problems += "its user is '$user'" }
  if (@($read.SelectNodes('/t:Task/t:Actions/*', $namespace)).Count -ne 1) { $problems += 'more than one action' }
  if (@($read.SelectNodes('/t:Task/t:Triggers/*', $namespace)).Count -ne 0) { $problems += 'a trigger' }
  $problems -join '; '
}

# Copies the bytes the console file has past $Offset to this process's output, and returns the new offset.
function Send-Console([long]$Offset) {
  if (-not (Test-Path $ConsoleFile)) { return $Offset }
  $stream = [IO.File]::Open($ConsoleFile, 'Open', 'Read', 'ReadWrite')
  try {
    if ($stream.Length -le $Offset) { return $Offset }
    $stream.Seek($Offset, 'Begin') | Out-Null
    $buffer = New-Object byte[] ($stream.Length - $Offset)
    $read = $stream.Read($buffer, 0, $buffer.Length)
    $out = [Console]::OpenStandardOutput()
    $out.Write($buffer, 0, $read)
    $out.Flush()
    $Offset + $read
  } finally {
    $stream.Close()
  }
}

function Invoke-RunPhase {
  $tokens = @(Get-TokenName)
  if ($tokens.Count -gt 0) {
    Write-Line "refused: the target's environment has $($tokens -join ', ')"
    return $REFUSED
  }
  $held = Request-Lock
  if ($null -ne $held) {
    Write-Line "refused: $Target is busy with run $($held.runId) of $($held.commit), started $($held.started) (run.lock)"
    return $BUSY
  }
  try {
    foreach ($name in Get-RunTaskName) { Stop-Run ($name -replace '^remote-target-', '') }
    foreach ($name in Get-RunDistroName) { Stop-Run ($name -replace '^remote-target-', '') }
    Get-ChildItem (Join-Path $Base 'incoming') -Filter '*.ps1' -File -ErrorAction SilentlyContinue |
      Where-Object { $_.BaseName -ne $RunId } | Remove-Item -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force $RunFolder | Out-Null
    $problem = Test-Bundle
    if ($null -eq $problem) { $problem = Update-Clone }
    if ($null -ne $problem) {
      Write-Line "refused: $problem"
      return $REFUSED
    }
    $script = Join-Path $RunFolder 'windows.ps1'
    Copy-Item $PSCommandPath $script -Force
    $shell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Phase task " +
      "-RunId $RunId -Commit $Commit -Launches `"$Launches`" -Target $Target -Bundle `"$Bundle`" " +
      "-ImageVersionFile `"$ImageVersionFile`" -Minutes $Minutes"
    $xmlFile = Join-Path $RunFolder 'task.xml'
    [IO.File]::WriteAllText($xmlFile, (New-TaskXml $Account $shell $arguments), [Text.Encoding]::Unicode)
    & schtasks.exe /create /xml $xmlFile /tn $TaskName 2>&1 | ForEach-Object { Write-Line "schtasks: $_" }
    if ($LASTEXITCODE -ne 0) {
      Write-Line 'refused: the scheduled task could not be created'
      return $REFUSED
    }
    $differences = Test-RegisteredTask $shell $arguments
    if ($differences -ne '') {
      Write-Line "refused: the registered task differs from the run's definition: $differences"
      return $REFUSED
    }
    Write-Line "the task $TaskName is registered with the account's interactive token and no stored password"
    & schtasks.exe /run /tn $TaskName 2>&1 | ForEach-Object { Write-Line "schtasks: $_" }
    $deadline = (Get-Date).AddMinutes($Minutes)
    $offset = 0L
    $stoppedSince = $null
    while (-not (Test-Path $ExitFile)) {
      $offset = Send-Console $offset
      if ((Get-Date) -gt $deadline) {
        Stop-Run $RunId
        $offset = Send-Console $offset
        Write-Line "the run passed its $Minutes minutes: its process tree, task and distro are ended"
        return $TIMED_OUT
      }
      if ((Get-TaskField $TaskName 'Status') -ne 'Running') {
        if ($null -eq $stoppedSince) { $stoppedSince = Get-Date }
        elseif (((Get-Date) - $stoppedSince).TotalSeconds -gt 30) {
          $offset = Send-Console $offset
          $last = Get-TaskField $TaskName 'Last Result'
          if ($last -eq '') { $last = 'none, since the task is gone' }
          Write-Line "red: the task ended with no exit file; its last result is $last"
          return $NO_EXIT_FILE
        }
      }
      Start-Sleep -Seconds 2
    }
    $offset = Send-Console $offset
    $code = [int]"$(Get-Content $ExitFile -Raw)".Trim()
    for ($wait = 0; $wait -lt 30 -and (Get-TaskField $TaskName 'Status') -eq 'Running'; $wait++) { Start-Sleep -Seconds 2 }
    Write-Line "the task's exit code is $code; its last result is $(Get-TaskField $TaskName 'Last Result')"
    return $code
  } finally {
    Stop-Run $RunId
    Remove-Lock
  }
}

# Appends a line to the run's console, which the run phase streams.
function Add-Console([string]$Text) {
  [IO.File]::AppendAllText($ConsoleFile, "remote-target: $Text`r`n", $Utf8)
}

# Runs a program with each line of its output appended to the console as it comes, and returns its exit code.
function Invoke-Logged([string]$Program, [string[]]$Arguments) {
  & $Program @Arguments 2>&1 | ForEach-Object { [IO.File]::AppendAllText($ConsoleFile, "$_`r`n", $Utf8) }
  $LASTEXITCODE
}

# The distro's path of a Windows path.
function ConvertTo-DistroPath([string]$WindowsPath) {
  "$(& wsl.exe -d $DistroName --exec wslpath -a ($WindowsPath -replace '\\', '/'))".Trim()
}

# Runs a shell script in the distro as root, with the system's search path, and returns its exit code.
function Invoke-DistroScript([string]$Name, [string]$Text) {
  $file = Join-Path $RunFolder $Name
  [IO.File]::WriteAllText($file, "export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`n$Text`n", $Utf8)
  Invoke-Logged wsl.exe @('-d', $DistroName, '-u', 'root', '--exec', 'sh', (ConvertTo-DistroPath $file))
}

# One line of a program's output, trimmed, or what failed.
function Get-Output([string]$Program, [string[]]$Arguments) {
  $ErrorActionPreference = 'Continue'
  try { "$((& $Program @Arguments 2>$null | Select-Object -First 1) -replace "`0", '')".Trim() } catch { "none ($($_.Exception.Message))" }
}

# The account's console session, from `query user`: its id and state.
function Get-ConsoleSession {
  $ErrorActionPreference = 'Continue'
  $line = @(& query.exe user 2>$null | Where-Object { $_ -match "^[ >]$([regex]::Escape($env:USERNAME))\s+console\s+(\d+)\s+(\S+)" }) | Select-Object -First 1
  if ($null -ne $line -and $line -match "\s+console\s+(\d+)\s+(\S+)") { "$($Matches[1]) $($Matches[2])" } else { 'none' }
}

# Text fit to quote in public: the machine's name and any IPv4 address masked.
function Get-PublicText([string]$Text) {
  ($Text -replace [regex]::Escape($env:COMPUTERNAME), '<computer name>') -replace '\b\d{1,3}(\.\d{1,3}){3}\b', '<address>'
}

function Write-Fidelity([string]$Address) {
  $windows = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
  # The desktop as the hosted windows-2025 runner has it: 1024x768 at 96 DPI. A difference is printed, not refused, since
  # the renderer rows' layout depends on it.
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -Namespace RemoteTarget -Name Display -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetDpiForSystem();'
  $screen = [System.Windows.Forms.Screen]::PrimaryScreen
  $systemDpi = [RemoteTarget.Display]::GetDpiForSystem()
  $video = try { @(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object { "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)" }) -join ', ' } catch { "unread ($($_.Exception.Message.Trim()))" }
  $desktop = "$($screen.Bounds.Width)x$($screen.Bounds.Height), working area $($screen.WorkingArea.Width)x$($screen.WorkingArea.Height), system DPI $systemDpi"
  $hosted = if ($screen.Bounds.Width -eq 1024 -and $screen.Bounds.Height -eq 768 -and $systemDpi -eq 96) { 'as the hosted runner' } else { 'differs from the hosted runner, 1024x768 at 96 DPI' }
  # the lines that name a machine or a clone stay out; the file's digest names the version
  $image = if ($ImageVersionFile -ne '' -and (Test-Path $ImageVersionFile)) {
    $digest = (Get-FileHash -Algorithm SHA256 -LiteralPath $ImageVersionFile).Hash.Substring(0, 12).ToLowerInvariant()
    $lines = Get-Content $ImageVersionFile | Where-Object { $_.Trim() -ne '' -and $_ -notmatch '^\s*(image|clone):' } | ForEach-Object { $_.Trim() }
    Get-PublicText ("sha256 $digest; " + ($lines -join ' / '))
  } else { 'none (no image-version file)' }
  $rootfs = Join-Path $Bundle $RootfsFile
  $release = (& wsl.exe -d $DistroName --exec cat /etc/lsb-release 2>$null | Where-Object { $_ -like 'DISTRIB_DESCRIPTION=*' }) -replace '^DISTRIB_DESCRIPTION=', '' -replace '"', ''
  $packages = (& wsl.exe -d $DistroName --exec dpkg-query -W -f '${Package} ${Version}, ' docker.io containerd runc docker-buildx 2>$null) -join ''
  $rule = 'none'
  try {
    $found = Get-NetFirewallRule -DisplayName 'acceptance download host from WSL' -ErrorAction Stop | Get-NetFirewallApplicationFilter
    $rule = (@($found | ForEach-Object { $_.Program }) -join ', ')
  } catch { $rule = "none ($($_.Exception.Message.Trim()))" }
  $lines = @(
    'fidelity',
    "  target: $Target",
    "  image: $image",
    "  windows: $($windows.ProductName) $($windows.DisplayVersion), build $($windows.CurrentBuild).$($windows.UBR)",
    "  console session (id, state): $(Get-ConsoleSession)",
    "  desktop: $desktop; $hosted",
    "  video controller: $video",
    "  node: $(Get-Output node @('--version')) ($((Get-Command node).Source))",
    "  git: $(Get-Output git @('--version'))",
    "  pnpm: $(Get-Output pnpm.cmd @('--version'))",
    "  wsl: $(Get-Output wsl.exe @('--version'))",
    "  distro: $DistroName, $release, from $RootfsFile with the sha256 $((Get-FileHash $rootfs -Algorithm SHA256).Hash.ToLower())",
    "  distro packages: $($packages.TrimEnd(', '))",
    "  engine: $(Get-Output docker.exe @('-H', "tcp://${Address}:2375", 'version', '--format', 'server {{.Server.Version}}, client {{.Client.Version}}'))",
    "  docker cli: $(Get-Output docker.exe @('--version')); $(Get-Output docker.exe @('buildx', 'version')); $(Get-Output docker-compose.exe @('version'))",
    "  download host's firewall rule program: $rule",
    "  commit: $Commit",
    "  started: $((Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))"
  )
  foreach ($line in $lines) { Add-Console $line }
}

# Keeps the logs of every container the run starts in the run's containers folder: a reader follows each container's
# logs from its start event, since the harness removes its containers and their logs with them, and died.txt records
# each container's exit code from its die event. Returns the watcher's process.
function Start-ContainerWatch([string]$Address) {
  $folder = Join-Path $RunFolder 'containers'
  New-Item -ItemType Directory -Force $folder | Out-Null
  $watch = Join-Path $RunFolder 'containers.ps1'
  $text = @(
    '$ErrorActionPreference = ''Continue''',
    "`$engine = 'tcp://${Address}:2375'",
    "`$folder = '$folder'",
    'function Write-Watch([string]$Text) { Add-Content (Join-Path $folder ''watch.log'') "$((Get-Date).ToUniversalTime().ToString(''o'')) $Text" }',
    'Write-Watch "watching the engine''s container start and die events"',
    '& docker.exe -H $engine events --filter type=container --filter event=start --filter event=die --format ''{{.Action}} {{.Actor.ID}} {{.Actor.Attributes.name}} {{.Actor.Attributes.exitCode}}'' 2>&1 | ForEach-Object {',
    '  $line = "$_"',
    '  if ($line -notmatch ''^(start|die) ([0-9a-f]{64}) (\S+) (.*)$'') { Write-Watch $line; return }',
    '  $action, $id, $name, $exitCode = $Matches[1], $Matches[2], $Matches[3], $Matches[4]',
    '  $file = Join-Path $folder "$name-$($id.Substring(0, 12))"',
    '  if ($action -eq ''start'') {',
    '    Write-Watch "$name $id started"',
    '    Start-Process docker.exe -NoNewWindow -RedirectStandardOutput "$file.log" -RedirectStandardError "$file.err.log" -ArgumentList ''-H'', $engine, ''logs'', ''--follow'', ''--timestamps'', $id',
    '  } else {',
    '    Add-Content (Join-Path $folder ''died.txt'') "$((Get-Date).ToUniversalTime().ToString(''o'')) $name $id exit $exitCode"',
    '  }',
    '}',
    'Write-Watch "the events ended with exit code $LASTEXITCODE"'
  ) -join "`r`n"
  [IO.File]::WriteAllText($watch, $text, $Utf8)
  Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$watch`""
}

# Runs the acceptance launches, and returns the task's code for them: 0 when they passed, else $LAUNCHES_FAILED.
function Invoke-Launches {
  Add-Console "pnpm test:acceptance:vscodium --launches $Launches"
  $code = Invoke-Logged pnpm.cmd @('test:acceptance:vscodium', '--launches', $Launches)
  Add-Console "the launches ended with exit code $code"
  if ($code -eq 0) { return 0 }
  return $LAUNCHES_FAILED
}

function Invoke-TaskPhase {
  [Console]::OutputEncoding = [Text.Encoding]::UTF8
  $self = Get-Process -Id $PID
  [IO.File]::WriteAllText($PidFile, "$PID $($self.StartTime.ToUniversalTime().ToString('o'))", $Utf8)
  $code = $LAUNCHES_FAILED
  $standIn = $null
  $watcher = $null
  try {
    $tokens = @(Get-TokenName)
    if ($tokens.Count -gt 0) {
      Add-Console "refused: the task's environment has $($tokens -join ', ')"
      $code = $REFUSED
      return
    }
    if (-not (Test-Path '\\.\pipe\openssh-ssh-agent')) {
      $service = Get-Service ssh-agent -ErrorAction SilentlyContinue
      $state = if ($null -eq $service) { 'no ssh-agent service' } else { "the ssh-agent service is $($service.Status), $($service.StartType)" }
      Add-Console "refused: OpenSSH's agent pipe is missing ($state); the run's keys go into that agent"
      $code = $REFUSED
      return
    }
    $session = Get-ConsoleSession
    if ($session -notmatch ' Active$') {
      Add-Console "refused: the account's console session is $session, not Active"
      $code = $REFUSED
      return
    }
    # A fresh distro from the bundle, its packages from the bundle's files with no apt source.
    $location = Join-Path $Distros $RunId
    New-Item -ItemType Directory -Force $location | Out-Null
    Add-Console "importing $DistroName from $RootfsFile"
    if ((Invoke-Logged wsl.exe @('--import', $DistroName, $location, (Join-Path $Bundle $RootfsFile), '--version', '2')) -ne 0) { throw 'wsl --import failed' }
    $debs = (ConvertTo-DistroPath $Bundle) + '/debs'
    Add-Console "installing the bundle's packages from $debs, with no apt source"
    # policy-rc.d keeps the packages' own scripts from starting the engine, which the run starts itself below
    $install = "printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d && chmod +x /usr/sbin/policy-rc.d && DEBIAN_FRONTEND=noninteractive dpkg -i $debs/*.deb"
    if ((Invoke-DistroScript 'packages.sh' $install) -ne 0) { throw 'dpkg -i failed' }
    # The distro's own address on WSL's virtual switch, in NAT mode only, as platform.yml requires.
    $address = "$(& wsl.exe -d $DistroName --exec hostname -I)".Trim().Split(' ')[0]
    if ($address -notmatch '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)') { throw "the distro's address $address is not private" }
    $networking = "$(& wsl.exe -d $DistroName --exec wslinfo --networking-mode)".Trim()
    if ($networking -ne 'nat') { throw "WSL's networking mode is '$networking', not nat" }
    $engineLog = ConvertTo-DistroPath (Join-Path $RunFolder 'engine.log')
    $engineScript = Join-Path $RunFolder 'engine.sh'
    $engineText = @(
      'export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      # an engine the packages started anyway would hold the pid file
      'if [ -s /var/run/docker.pid ]; then kill "$(cat /var/run/docker.pid)"; while [ -e /var/run/docker.pid ]; do sleep 1; done; fi',
      "exec dockerd -H unix:///var/run/docker.sock -H tcp://${address}:2375 --tls=false >'$engineLog' 2>&1"
    ) -join "`n"
    [IO.File]::WriteAllText($engineScript, "$engineText`n", $Utf8)
    # A wsl.exe that stays, with the engine in it, so the distro and its engine live until the run ends.
    Start-Process wsl.exe -WindowStyle Hidden -ArgumentList '-d', $DistroName, '-u', 'root', '--exec', 'sh', (ConvertTo-DistroPath $engineScript) | Out-Null
    $env:PATH = "$(Join-Path $Bundle 'win');$env:PATH"
    $up = $false
    for ($i = 0; $i -lt 60 -and -not $up; $i++) {
      Start-Sleep -Seconds 2
      # the port first, with a bound on the wait, since the CLI waits as long as the system does for a dead address
      $probe = New-Object Net.Sockets.TcpClient
      $open = try { $probe.ConnectAsync($address, 2375).Wait(2000) } catch { $false }
      $probe.Close()
      if ($open) {
        & docker.exe -H "tcp://${address}:2375" version --format '{{.Server.Version}}' 2>$null | Out-Null
        $up = $LASTEXITCODE -eq 0
      }
    }
    if (-not $up) { throw "the distro's engine did not answer on ${address}:2375 (engine.log)" }
    # The Windows CLI's plugins where platform.yml puts buildx, from the checked files.
    $plugins = Join-Path $env:USERPROFILE '.docker\cli-plugins'
    New-Item -ItemType Directory -Force $plugins | Out-Null
    Copy-Item (Join-Path $Bundle ($BuildxFile -replace '/', '\')) (Join-Path $plugins 'docker-buildx.exe') -Force
    Copy-Item (Join-Path $Bundle 'win\docker-compose.exe') (Join-Path $plugins 'docker-compose.exe') -Force
    # pnpm at the repository's version, in the run's own folder.
    $pnpmFolder = Join-Path $RunFolder 'pnpm'
    $version = "$(Get-Content (Join-Path $Clone 'package.json') -Raw | ConvertFrom-Json | ForEach-Object { $_.packageManager })" -replace '^pnpm@', ''
    if ((Invoke-Logged npm.cmd @('install', '--global', '--prefix', $pnpmFolder, '--no-audit', '--no-fund', "pnpm@$version")) -ne 0) { throw "pnpm $version could not be installed" }
    $env:PATH = "$pnpmFolder;$env:PATH"
    # The engine stand-in in front of the distro's engine, as platform.yml's launches step starts it.
    $addressFile = Join-Path $RunFolder 'engine-stand-in.address'
    $standInLog = Join-Path $RunFolder 'engine-stand-in.log'
    $standIn = Start-Process node -PassThru -NoNewWindow -RedirectStandardOutput $standInLog -RedirectStandardError "$standInLog.err" -ArgumentList "`"$(Join-Path $Clone 'tools\engine-stand-in.ts')`"", '--engine', "tcp://${address}:2375", '--address-file', "`"$addressFile`""
    $standInAddress = ''
    for ($i = 0; $i -lt 30 -and $standInAddress -notmatch '^tcp://127\.0\.0\.1:\d+$' -and -not $standIn.HasExited; $i++) {
      Start-Sleep -Seconds 1
      $standInAddress = "$(Get-Content $addressFile -Raw -ErrorAction SilentlyContinue)".Trim()
    }
    if ($standInAddress -notmatch '^tcp://127\.0\.0\.1:\d+$') { throw "no stand-in address in $addressFile`: '$standInAddress' (the stand-in exited: $($standIn.HasExited))" }
    $env:DOCKER_HOST = $standInAddress
    Add-Console "the engine stand-in: $standInAddress, in front of the distro's engine on its private address"
    Write-Fidelity $address
    Set-Location $Clone
    if ((Invoke-Logged pnpm.cmd @('install', '--frozen-lockfile')) -ne 0) { throw 'pnpm install failed' }
    $harnessBase = Join-Path $RunFolder 'harness'
    New-Item -ItemType Directory -Force $harnessBase | Out-Null
    $env:HARNESS_RUN_BASE = $harnessBase
    # the target's account serves these runs alone, so the run may empty its agent service at its start and end
    $env:REMOTE_OSS_ACCEPTANCE_EMPTY_AGENT = '1'
    $watcher = Start-ContainerWatch $address
    $code = Invoke-Launches
  } catch {
    Add-Console "failed: $($_.Exception.Message)"
    $code = $LAUNCHES_FAILED
  } finally {
    if ($null -ne $standIn -and -not $standIn.HasExited) { Stop-Process -InputObject $standIn -ErrorAction SilentlyContinue }
    if ($null -ne $watcher -and -not $watcher.HasExited) { & taskkill.exe /pid $watcher.Id /t /f 2>&1 | Out-Null }
    & wsl.exe --terminate $DistroName 2>$null | Out-Null
    & wsl.exe --unregister $DistroName 2>$null | Out-Null
    Remove-Item (Join-Path $Distros $RunId) -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $RunFolder 'pnpm') -Recurse -Force -ErrorAction SilentlyContinue
    # A killed harness leaves its run folder, with the run's private keys in it: they never leave the target.
    Get-ChildItem (Join-Path $RunFolder 'harness') -Recurse -File -Filter 'id_*' -ErrorAction SilentlyContinue |
      Where-Object { $_.Extension -ne '.pub' } | Remove-Item -Force -ErrorAction SilentlyContinue
    [IO.File]::WriteAllText("$ExitFile.partial", "$code", $Utf8)
    Move-Item "$ExitFile.partial" $ExitFile -Force
  }
}

switch ($Phase) {
  'run' {
    # the copy of this script the command sent is removed at every end of the run, a refusal included
    try { $code = Invoke-RunPhase } finally { Remove-Item $PSCommandPath -Force -ErrorAction SilentlyContinue }
    exit $code
  }
  'task' { Invoke-TaskPhase; exit 0 }
  'cancel' {
    # The run's own phase first, from the pid and start time its lock names, so that it creates no task after this;
    # then the task's tree, the task and the distro.
    $held = Get-Content $LockFile -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
    if ($null -ne $held -and $held.runId -eq $RunId -and (Test-Holder $held)) {
      & taskkill.exe /pid $held.holder /t /f 2>&1 | ForEach-Object { Write-Line "run $RunId`: $_" }
    }
    Stop-Run $RunId
    Remove-Lock
    Write-Line "run $RunId is cancelled"
    exit 0
  }
}
