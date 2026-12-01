# Measure (#2828, PR #3463, never merges): for engine paths holding an apostrophe, a typographic apostrophe and a
# backtick, builds the real Windows log command (ps51-command.ts) and runs it in Windows PowerShell 5.1 for five
# seconds. The engine is a .bat that echoes its arguments, so "engine got: logs --follow c3463abc" means the path and
# the id reached it whole. Run from the repository root at the commit under test: powershell -File measure\2828\ps51-quoting.ps1
$ErrorActionPreference = 'Stop'
$env:NODE_NO_WARNINGS = '1'
$root = Join-Path $env:TEMP 'ps51-quoting'
Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
$folders = @("it's", "O$([char]0x2019)Brien", "back``tick", "plain")
"Windows PowerShell $($PSVersionTable.PSVersion) on build $([Environment]::OSVersion.Version)"
foreach ($folder in $folders) {
  $dir = Join-Path $root $folder
  New-Item -ItemType Directory -Force -LiteralPath $dir | Out-Null
  $engine = Join-Path $dir 'engine.bat'
  Set-Content -LiteralPath $engine -Value '@echo engine got: %*' -Encoding Ascii
  $json = node measure/2828/ps51-command.ts $engine
  $command = $json | ConvertFrom-Json
  $out = Join-Path $root "out-$($folders.IndexOf($folder)).txt"
  $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $command.shellArgs -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError "$out.err"
  Start-Sleep -Seconds 5
  $stillRunning = -not $process.HasExited
  if ($stillRunning) { Stop-Process -Id $process.Id -Force }
  $printed = (Get-Content -LiteralPath $out -Raw) -replace "`r?`n", ' '
  $errors = (Get-Content -LiteralPath "$out.err" -Raw) -replace "`r?`n", ' '
  "[$folder] shellPath=$($command.shellPath) stillRunningAfter5s=$stillRunning printed=[$printed] errors=[$errors]"
}
