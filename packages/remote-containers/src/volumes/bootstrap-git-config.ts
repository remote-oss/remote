/**
 * @fileoverview The host's Git configuration staged into the bootstrap container before the clone, so that the clone's
 * Git applies the host's rewrites of an address (`url.<base>.insteadOf`) and the rest of the allow-list, as the dev
 * container's Git does later. It is the connection's copy with the bootstrap's `root` as the user: the same allow-list,
 * the same removal of `core.editor`, never over a file, and no credential written (the relay answers those). It follows
 * `dev.containers.copyGitConfig` as the copy does, and nothing here stops a clone: a step that fails is logged.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {
  copyGitConfig,
  type HostGitConfig,
} from '../personalization/git-config-copy.ts';

/** What the staging needs. */
export interface BootstrapGitConfigRequest {
  /** Whether `dev.containers.copyGitConfig` allows the copy. */
  enabled: boolean;
  /** A channel that runs as `root` in the bootstrap container, whose home the copy's probe reads. */
  channel: HostChannel;
  host: HostGitConfig;
  logger: Logger;
  cancellation: AbortSignal;
}

/** Stages the host's Git configuration into the bootstrap container; with the copy off, nothing is done. */
export async function stagedGitConfig(
  request: BootstrapGitConfigRequest,
): Promise<void> {
  if (!request.enabled) {
    return;
  }
  try {
    await copyGitConfig({
      channel: request.channel,
      host: request.host,
      containerXdgHome: undefined,
      logger: request.logger,
      cancellation: request.cancellation,
    });
  } catch (error) {
    request.logger.warn(
      `the Git configuration was not staged into the bootstrap container: ${String(error)}`,
    );
  }
}
