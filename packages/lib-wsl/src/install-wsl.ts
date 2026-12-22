/**
 * @fileoverview The elevated install of Windows Subsystem for Linux: PowerShell asks Windows for elevation and, once
 * it is granted, runs `wsl.exe --install` in a command prompt of its own, without waiting for the install to end.
 */

import {systemProgramPath} from 'lib-host';
import {wslSystemProgram} from './runner.ts';
import type {
  WslProcess,
  WslProcessSpawner,
  WslSession,
} from './process-port.ts';

/** What the install is started through. */
export interface InstallWslPorts {
  spawner: WslProcessSpawner;
  session: WslSession;
}

/** How the start ended: PowerShell's exit status, or why nothing started. */
export type InstallWslOutcome =
  | {readonly kind: 'exited'; readonly status: number | undefined}
  | {readonly kind: 'failed'; readonly detail: string};

/** `text` as a PowerShell single-quoted string. */
function quoted(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

/**
 * Starts `wsl.exe --install` elevated, from the `wsl.exe` of the one system folder, even when that file is missing. A
 * declined elevation ends PowerShell with a status that is not zero. Without a system root nothing starts.
 */
export async function installWslElevated(
  ports: InstallWslPorts,
  cancellation: AbortSignal,
): Promise<InstallWslOutcome> {
  const {session} = ports;
  const {environment} = session;
  const wslProgram = wslSystemProgram(environment, 'wsl.exe');
  if (wslProgram.kind === 'missing') {
    return {kind: 'failed', detail: wslProgram.detail};
  }
  const command = `Start-Process -FilePath ${quoted(systemProgramPath('cmd.exe', environment))} -ArgumentList '/c',${quoted(`"${wslProgram.path}" --install`)} -Verb RunAs`;
  let started: WslProcess;
  try {
    started = await ports.spawner({
      program: systemProgramPath(
        'WindowsPowerShell\\v1.0\\powershell.exe',
        environment,
      ),
      programArguments: ['-NoProfile', '-NonInteractive', '-Command', command],
      environment,
    });
  } catch (caught) {
    return {
      kind: 'failed',
      detail: caught instanceof Error ? caught.message : String(caught),
    };
  }
  return new Promise(resolve => {
    function stop(): void {
      started.kill();
    }
    cancellation.addEventListener('abort', stop, {once: true});
    started.onExit(status => {
      cancellation.removeEventListener('abort', stop);
      resolve({kind: 'exited', status});
    });
    if (cancellation.aborted) {
      stop();
    }
  });
}
