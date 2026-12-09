/**
 * @fileoverview Install Docker in WSL: the command, from the checks of what this Windows has to the install that the
 * checks call for. A step that stops the command says why in an error notification; a cancelled command ends without
 * a word.
 */

import type {Logger} from 'lib-log';
import {checkWsl, type WslChecksPorts} from './after-install.ts';

/** What the command reads, runs and shows. */
export interface InstallDockerInWslPorts extends WslChecksPorts {
  logger: Logger;
  /** Shows `message` as an error notification. */
  showError(message: string): void;
}

/** Runs the command: reads what WSL has now, and shows what stops it. */
export async function installDockerInWSL(
  ports: InstallDockerInWslPorts,
  cancellation: AbortSignal,
): Promise<void> {
  const checked = await checkWsl(ports, cancellation);
  ports.logger.info(`install Docker in WSL: the checks found ${checked.kind}`);
  if (checked.kind === 'stopped') {
    ports.showError(checked.message);
  }
}
