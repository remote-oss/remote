/**
 * @fileoverview The user's `Path` of Windows: whether the `cli-bin` folder is on it and adding it. One
 * fixed PowerShell script is run with an argument list; the folder and the operation reach it in environment variables,
 * never in its text, so a `'`, `$` or backtick in a path cannot change the command.
 */

import {type ProgramEnvironment, systemProgramPath} from 'lib-host';

/** What a program run on the machine ended with, or none when it did not run. */
export type PathProgram = (
  program: string,
  argv: readonly string[],
  environment: Readonly<Record<string, string>>,
) => Promise<
  {status: number | undefined; stdout: string; stderr: string} | undefined
>;

/** The operations of the script. */
type PathOperation = 'has' | 'add';

/**
 * The script: reads `HKCU\Environment\Path` raw, so `%VAR%` entries stay as written, decides whether an entry equals
 * the folder (case does not matter on Windows), appends the folder with the value's own kind and tells the system.
 * It prints `present`, `absent` or `added`.
 */
export const PATH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$folder = $env:REMOTE_OSS_CLI_BIN',
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
  "if ($key.GetValueNames() -contains 'Path') {",
  "  $value = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "  $kind = $key.GetValueKind('Path')",
  '} else {',
  "  $value = ''",
  '  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString',
  '}',
  "$present = @($value -split ';' | Where-Object { $_ -ieq $folder }).Count -gt 0",
  "if ($env:REMOTE_OSS_PATH_OPERATION -eq 'has') {",
  "  if ($present) { 'present' } else { 'absent' }",
  '  exit 0',
  '}',
  'if ($present) {',
  "  'present'",
  '  exit 0',
  '}',
  "$joined = if ($value -eq '' -or $value.EndsWith(';')) { $value + $folder } else { $value + ';' + $folder }",
  "$key.SetValue('Path', $joined, $kind)",
  '$key.Close()',
  'Add-Type -Namespace RemoteOss -Name Broadcast -MemberDefinition \'[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)] public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wide, string narrow, uint flags, uint timeout, out UIntPtr result);\'',
  '$result = [UIntPtr]::Zero',
  "[void][RemoteOss.Broadcast]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)",
  "'added'",
].join('\n');

/** What the script printed for `operation`, or why it could not be read. */
function resultOf(
  operation: PathOperation,
  outcome: Awaited<ReturnType<PathProgram>>,
): 'present' | 'absent' | 'added' {
  const expected =
    operation === 'has' ? ['present', 'absent'] : ['present', 'added'];
  if (outcome?.status !== 0 || !expected.includes(outcome.stdout.trim())) {
    throw new Error(
      outcome === undefined
        ? 'powershell did not run'
        : `powershell ended ${String(outcome.status)} printing "${outcome.stdout.trim().slice(0, 200)}" and "${outcome.stderr.trim().slice(0, 200)}"`,
    );
  }
  return outcome.stdout.trim() as 'present' | 'absent' | 'added';
}

/** The user's `Path` over `run`, which starts the PowerShell of the system folder named by `environment`: whether `folder` is on it, and putting it on. */
export function userPathOf(
  run: PathProgram,
  environment: ProgramEnvironment = process.env,
): {
  contains(folder: string): Promise<boolean>;
  append(folder: string): Promise<void>;
} {
  async function operate(operation: PathOperation, folder: string) {
    return resultOf(
      operation,
      await run(
        systemProgramPath(
          'WindowsPowerShell\\v1.0\\powershell.exe',
          environment,
        ),
        ['-NoProfile', '-NonInteractive', '-Command', PATH_SCRIPT],
        {REMOTE_OSS_CLI_BIN: folder, REMOTE_OSS_PATH_OPERATION: operation},
      ),
    );
  }
  return {
    contains: async folder => (await operate('has', folder)) === 'present',
    append: async folder => {
      await operate('add', folder);
    },
  };
}
