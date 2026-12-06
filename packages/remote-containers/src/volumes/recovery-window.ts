/**
 * @fileoverview What a Recovery Container window does once it is connected: it opens the repository's dev container
 * configuration as a preview, and shows the recovery notice.
 */

import {
  type RecoveryNoticePorts,
  showRecoveryNotice,
} from './recovery-notice.ts';
import type {DevContainerVolume} from './volume-payload.ts';

/** Where a repository keeps its configuration, in the order they are looked for. */
const CONFIGURATION_FILES = [
  '.devcontainer/devcontainer.json',
  '.devcontainer.json',
] as const;

/** What the window needs besides the notice. */
export interface RecoveryWindowPorts extends RecoveryNoticePorts {
  /** Whether the file at `address` exists in the window's remote. */
  exists(address: string): Promise<boolean>;
  /** Opens the file at `address` in a preview tab. */
  openPreview(address: string): PromiseLike<unknown>;
}

/** The address of the repository's file `name` in the window of `authority`. */
function addressOf(
  authority: string,
  target: DevContainerVolume,
  name: string,
): string {
  return `vscode-remote://${authority}/workspaces/${encodeURIComponent(target.folder)}/${name}`;
}

/** Opens the configuration the repository has, the first of the two places; a repository with none is logged. */
async function openConfiguration(
  ports: RecoveryWindowPorts,
  authority: string,
  target: DevContainerVolume,
): Promise<void> {
  for (const name of CONFIGURATION_FILES) {
    const address = addressOf(authority, target, name);
    if (await ports.exists(address)) {
      await ports.openPreview(address);
      return;
    }
  }
  ports.logger.info('the repository has no configuration file to open');
}

/** Called once the recovery window of `target` is connected, and again after each reload. */
export async function recoveryWindowConnected(
  ports: RecoveryWindowPorts,
  authority: string,
  target: DevContainerVolume,
): Promise<void> {
  await openConfiguration(ports, authority, target).catch((caught: unknown) => {
    ports.logger.warn(
      `the configuration could not be opened: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  });
  await showRecoveryNotice(ports, target.volumeName);
}
