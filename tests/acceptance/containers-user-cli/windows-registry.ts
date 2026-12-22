/**
 * @fileoverview The user's `Path` of Windows as the rows of Install devcontainer CLI see it (card #5180, F-1201): the raw
 * value of `HKCU\Environment\Path` with its kind, written back exactly. One fixed PowerShell script per operation, run
 * with an argument list; the value travels in environment variables, never in the script's text. No product source is
 * imported.
 */

import {execFileSync} from 'node:child_process';

/** The value of `Path` as the registry holds it: its text with `%VAR%` entries unexpanded, and its kind. */
export interface RawPath {
  kind: 'String' | 'ExpandString';
  value: string;
}

/** The value every row that adds starts from: an entry, and one with a `%VAR%` that expanding would hide. */
export const SEED: RawPath = {
  kind: 'ExpandString',
  // windows-form: a Windows client's own Path value, written to the registry as it is
  value: 'C:\\remote-oss-a;%USERPROFILE%\\remote-oss-b',
};

/** The entries of the seed, in order. */
export const SEED_ENTRIES: readonly string[] = [
  // windows-form: the same entries, compared as written
  'C:\\remote-oss-a',
  '%USERPROFILE%\\remote-oss-b',
];

const OPEN =
  "[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)";

const READ_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$key = ${OPEN}`,
  "if ($key.GetValueNames() -contains 'Path') {",
  "  $value = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "  @{kind = $key.GetValueKind('Path').ToString(); value = $value} | ConvertTo-Json -Compress",
  '} else {',
  "  'null'",
  '}',
  '$key.Close()',
].join('\n');

const WRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$key = ${OPEN}`,
  "$key.SetValue('Path', $env:REMOTE_OSS_ROW_PATH, [Microsoft.Win32.RegistryValueKind]$env:REMOTE_OSS_ROW_KIND)",
  '$key.Close()',
].join('\n');

const DELETE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$key = ${OPEN}`,
  "$key.DeleteValue('Path', $false)",
  '$key.Close()',
].join('\n');

/**
 * Runs `script` in Windows PowerShell 5.1 with no profile, with `variables` added to the environment. `PSModulePath` is
 * left out: a step run by PowerShell 7 would hand its module folders to this child.
 */
function powershell(
  script: string,
  variables: Readonly<Record<string, string>> = {},
): string {
  const environment = {...process.env};
  delete environment.PSModulePath;
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {encoding: 'utf8', env: {...environment, ...variables}},
  ).trim();
}

/** The raw `Path` of the user, or undefined when the registry holds none. */
export function readPath(): RawPath | undefined {
  const text = powershell(READ_SCRIPT);
  return text === 'null' ? undefined : (JSON.parse(text) as RawPath);
}

/** Puts the user's `Path` to `saved`, value and kind, or removes it for undefined. */
export function writePath(saved: RawPath | undefined): void {
  if (saved === undefined) {
    powershell(DELETE_SCRIPT);
    return;
  }
  powershell(WRITE_SCRIPT, {
    REMOTE_OSS_ROW_PATH: saved.value,
    REMOTE_OSS_ROW_KIND: saved.kind,
  });
}

/** Runs `rowBody` with the user's `Path` as it was at its start put back after it, and gives what it gave. */
export async function keepingPath<Result>(
  rowBody: () => Promise<Result>,
): Promise<Result> {
  const saved = readPath();
  try {
    return await rowBody();
  } finally {
    writePath(saved);
  }
}

/** The entries of a raw `Path` value, as the registry splits them. */
export function entriesOf(value: string): string[] {
  return value.split(';').filter(entry => entry !== '');
}
