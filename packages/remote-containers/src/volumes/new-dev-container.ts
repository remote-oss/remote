/**
 * @fileoverview New Dev Container, up to the reload: the engine check, the wizard over an empty scratch folder of this
 * machine, the volume made and filled with what the wizard wrote, and the reload of the same window onto it. Nothing is
 * cloned and nothing is written to the host but the scratch folder, which goes in every outcome.
 */

import type {PinnedEngine} from '../engine/effective-engine.ts';
import type {Logger} from 'lib-log';
import type {WizardOutcome} from '../authoring/wizard-stages.ts';
import {volumeWindowUriOf} from './clone-command.ts';
import {volumePayloadOf} from './volume-payload.ts';
import type {TemplateVolumeOutcome} from './template-volume.ts';

/** What the command needs of the editor, the engine and this machine. */
export interface NewDevContainerPorts {
  /** Whether the engine is ready, the user told when it is not. */
  engineReady(): Promise<boolean>;
  /** Makes an empty folder on this machine for the wizard to write into. */
  makeScratch(): Promise<string>;
  /** Removes the scratch folder and what it holds. */
  removeScratch(folder: string): Promise<void>;
  /** Runs the wizard, which writes into `folder`. */
  wizard(folder: string): Promise<WizardOutcome>;
  /** Makes the volume `name`, if there is none, and copies `folder` into its folder `name`. */
  fill(name: string, folder: string): Promise<TemplateVolumeOutcome>;
  /** Records that the volume of `payload` was made by this command, for the connect and the resolve after the reload. */
  record(payload: string): Promise<void>;
  /** The engine this window is pinned to, which the reloaded window uses. */
  engine(): PinnedEngine;
  /** Reloads this window onto `uri`. */
  reload(uri: string): Promise<void>;
  logger: Logger;
}

/** The name of the volume the wizard's template was copied into, or none when the wizard ended without writing it. */
async function madeVolume(
  ports: NewDevContainerPorts,
): Promise<string | undefined> {
  const scratch = await ports.makeScratch();
  try {
    const outcome = await ports.wizard(scratch);
    if (outcome.kind !== 'written' || outcome.name === undefined) {
      ports.logger.info(`New Dev Container ended: ${outcome.kind}`);
      return undefined;
    }
    const filled = await ports.fill(outcome.name, scratch);
    if (filled.kind === 'failed') {
      ports.logger.info(`the volume ${outcome.name} could not be filled`);
      throw new Error(filled.detail);
    }
    return outcome.name;
  } finally {
    await ports.removeScratch(scratch);
  }
}

/**
 * Runs the command once, up to the reload. Every way it ends before the volume is made leaves the window as it was; a
 * volume that could not be filled rejects with why.
 */
export async function newDevContainer(
  ports: NewDevContainerPorts,
): Promise<void> {
  if (!(await ports.engineReady())) {
    return;
  }
  const name = await madeVolume(ports);
  if (name === undefined) {
    return;
  }
  const target = {
    kind: 'volume' as const,
    repositoryPath: '',
    volumeName: name,
    folder: name,
    inspectVolume: false,
    ...ports.engine(),
  };
  await ports.record(volumePayloadOf(target));
  await ports.reload(volumeWindowUriOf(target));
}
