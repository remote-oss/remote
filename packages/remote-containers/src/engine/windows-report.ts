/**
 * @fileoverview What the log says of this Windows machine once a Docker program was not found: its build, and WSL's
 * status as `wsl.exe --status` reports it, or why it could not be read. It changes nothing the user sees.
 */

import {
  type ManageRan,
  parseStatus,
  type RunFailed,
  type WslRunner,
} from 'lib-wsl';

/** The lines for a machine of build `windowsBuild` whose WSL status read ended in `status`. */
export function windowsReportLines(
  windowsBuild: number | undefined,
  status: ManageRan | RunFailed,
): string[] {
  const build = `Windows build: ${windowsBuild === undefined ? 'unknown' : String(windowsBuild)}`;
  if (status.kind === 'failed') {
    return [build, `WSL status: wsl.exe did not run: ${status.failure.detail}`];
  }
  if (status.status !== 0) {
    return [
      build,
      `WSL status: not installed (exit ${String(status.status)}): ${status.text.trim().replace(/\s+/gu, ' ')}`,
    ];
  }
  const {defaultDistro, defaultVersion} = parseStatus(status.text);
  return [
    build,
    `WSL status: installed, default distribution ${defaultDistro ?? 'none'}, default version ${defaultVersion === undefined ? 'unknown' : String(defaultVersion)}`,
  ];
}

/** Reads WSL's status through `reads.runner` and gives the report's lines. */
export async function windowsReportOf(
  reads: {runner: Pick<WslRunner, 'manage'>; windowsBuild: number | undefined},
  cancellation: AbortSignal,
): Promise<string[]> {
  const status = await reads.runner.manage({
    verb: 'status',
    operands: [],
    cancellation,
  });
  return windowsReportLines(reads.windowsBuild, status);
}
