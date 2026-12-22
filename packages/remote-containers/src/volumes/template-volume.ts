/**
 * @fileoverview The creation half of New Dev Container, before the window is repurposed: the named volume, made when
 * none of that name exists and marked as this flow's, and the applied template's scratch folder copied into
 * `/workspaces/<name>` of it through a short-lived container that is removed in every outcome.
 */

import {bootstrapRemoveArguments, type BootstrapSettings} from './bootstrap.ts';
import {type BootstrapStartPorts, startBootstrap} from './bootstrap-start.ts';
import {type EngineStepPorts, stepOf} from './engine-step.ts';
import {VOLUME_ROOT} from './clone-steps.ts';

/** The label of a volume that New Dev Container made. */
export const TEMPLATE_VOLUME_LABEL = 'dev.container.volume=true';

/** What the copy needs of the engine and the settings. */
export interface TemplateVolumePorts extends BootstrapStartPorts {
  /** The bootstrap settings, read for this start. */
  settings(): BootstrapSettings;
}

/** How the creation ended. */
export type TemplateVolumeOutcome =
  {kind: 'filled'} | {kind: 'failed'; detail: string};

/** The engine's arguments that list the names of every volume of the daemon. */
export function volumeNamesArguments(): string[] {
  return ['volume', 'ls', '--quiet'];
}

/** The names of the volumes the daemon holds; none when the list can't be read. */
export async function existingVolumes(
  ports: EngineStepPorts,
): Promise<ReadonlySet<string>> {
  const listed = await stepOf(ports, volumeNamesArguments());
  return new Set(
    listed.succeeded
      ? listed.stdout.split('\n').filter(name => name !== '')
      : [],
  );
}

/** The engine's arguments that copy what the folder `source` holds into `destination` of the container. */
export function templateCopyArguments(
  container: string,
  source: string,
  destination: string,
): string[] {
  return ['cp', '--', `${source}/.`, `${container}:${destination}`];
}

/**
 * Makes the volume `name` unless it exists and copies `scratchFolder` into its folder `name`. A failure says why; a
 * volume made here stays.
 */
export async function fillTemplateVolume(
  ports: TemplateVolumePorts,
  name: string,
  scratchFolder: string,
): Promise<TemplateVolumeOutcome> {
  const started = await startBootstrap(
    ports,
    {name, labels: [TEMPLATE_VOLUME_LABEL]},
    ports.settings(),
  );
  if (started.kind === 'missingTool') {
    return {
      kind: 'failed',
      detail: `the bootstrap container lacks a tool (${started.reason})`,
    };
  }
  if (started.kind === 'engineFailed') {
    return {kind: 'failed', detail: started.detail};
  }
  try {
    const copied = await stepOf(
      ports,
      templateCopyArguments(
        started.container,
        scratchFolder,
        `${VOLUME_ROOT}/${name}`,
      ),
    );
    return copied.succeeded
      ? {kind: 'filled'}
      : {kind: 'failed', detail: copied.detail};
  } finally {
    const removed = await stepOf(
      ports,
      bootstrapRemoveArguments(started.container),
    );
    if (!removed.succeeded) {
      ports.logger.info(
        `the bootstrap container could not be removed: ${removed.detail}`,
      );
    }
  }
}
