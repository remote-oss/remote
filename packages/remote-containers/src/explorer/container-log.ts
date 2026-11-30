/**
 * @fileoverview Show Container Log, for a container row of the Dev Containers view: a new terminal, titled with the
 * container's image reference, that follows the container's log. The terminal stays open when the log ends. A call
 * without a container row does nothing at all.
 */

import type {EngineHost} from '../engine/engine-host.ts';
import {containerRowOf} from './row-actions.ts';

/**
 * What the terminal's shell runs on a POSIX host: the engine program and the container's id are the script's
 * positional words, so nothing of either is ever read as part of the script. `tail` keeps the tab open, with no exit
 * message, once the log has ended.
 */
const LOG_SCRIPT = '"$0" logs --follow "$1"; exec tail -f /dev/null';

/** `value` as a PowerShell string that expands nothing: in single quotes, each of its own doubled. */
function powershellLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/**
 * What the terminal runs on a Windows host, which has no `sh`: Windows PowerShell with the script as its encoded
 * command, so no word of it passes through the command line's quoting, and the engine program and the container's id as strings
 * that expand nothing. The sleep keeps the tab open, with no exit message, once the log has ended.
 */
function windowsLogTerminal(
  engineFile: string,
  containerId: string,
): Pick<LogTerminalOptions, 'shellPath' | 'shellArgs'> {
  const script = `& ${powershellLiteral(engineFile)} logs --follow ${powershellLiteral(containerId)}; while ($true) { Start-Sleep -Seconds 3600 }`;
  return {
    shellPath: 'powershell.exe',
    shellArgs: [
      '-NoLogo',
      '-NoProfile',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
  };
}

/** What the editor's terminal is asked for. */
export interface LogTerminalOptions {
  name: string;
  shellPath: string;
  shellArgs: string[];
}

/** What Show Container Log needs of its surroundings. */
export interface ContainerLogPorts {
  /** The engine the view lists with now; none when no Docker program is named. */
  engine(): EngineHost | undefined;
  /** The engine program as it is spawned. */
  engineFile(): string;
  /** Makes a terminal; it is not shown until asked. */
  createTerminal(options: LogTerminalOptions): {show(): void};
  /** The platform the terminal's process runs on, as `process.platform` names it. */
  platform: string;
  cancellation: AbortSignal;
}

/** The command: follows the log of the container it is given. */
export function containerLogOf(
  ports: ContainerLogPorts,
): (argument: unknown) => Promise<void> {
  return async argument => {
    const target = containerRowOf(argument);
    if (target === undefined) {
      return;
    }
    const outcome = await ports
      .engine()
      ?.run(
        ['inspect', '--format', '{{.Config.Image}}', target.id],
        {kind: 'none'},
        {cancellation: ports.cancellation},
      );
    const image =
      outcome?.kind === 'ran' && outcome.status === 0
        ? outcome.stdout.trim()
        : '';
    ports
      .createTerminal({
        name: image === '' ? target.label : image,
        ...(ports.platform === 'win32'
          ? windowsLogTerminal(ports.engineFile(), target.id)
          : {
              shellPath: '/bin/sh',
              shellArgs: ['-c', LOG_SCRIPT, ports.engineFile(), target.id],
            }),
      })
      .show();
  };
}
