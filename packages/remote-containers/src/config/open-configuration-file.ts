/**
 * @fileoverview "Open Container Configuration File" in a window that has a folder: the configurations the folder can
 * use in one list, in the order of the user's data, the mirrored folders and the folder's own, and the file of the one
 * entry or the picked one opened as a preview. It reads files and nothing else: no engine, no container, no setting,
 * and no connection.
 */

import type {Logger} from 'lib-log';
import {filled} from '../surfaces/filled.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {
  CONFIG_TEMPLATES,
  type ConfigSurfaces,
  pickRowsOf,
} from './choose-configuration.ts';
import {
  type Candidate,
  type ConfigFiles,
  discoverConfigurations,
} from './discovery.ts';

/** What opening a file asks of its surroundings. */
export interface OpenFilePorts {
  files: ConfigFiles;
  surfaces: Pick<ConfigSurfaces, 'pick' | 'openPreview'>;
  compare: (left: string, right: string) => number;
  /** The configuration of the folder in the store of user data, when it has one. */
  stored?(folder: string): Promise<Candidate | undefined>;
  /** The configurations the folder's remotes map to under the user's roots, in the order of the setting. */
  mirrored?(folder: string): Promise<Candidate[]>;
  /** Adds a configuration to the folder with the wizard. */
  useTemplate(folder: string): PromiseLike<unknown>;
  translate: Translate;
  logger: Logger;
}

/** How opening ended. */
export type OpenFileOutcome =
  /** A file was opened as a preview. */
  | {kind: 'opened'; file: string}
  /** The picker was closed with nothing chosen. */
  | {kind: 'dismissed'}
  /** The folder holds no configuration and the wizard was started. */
  | {kind: 'wizard'}
  /** A virtual folder of the workspace holds the configuration, which is not ours to open: nothing was done. */
  | {kind: 'silent'}
  /** An unsaved workspace was told to be saved first. */
  | {kind: 'refused'}
  /** The warning about a saved workspace's folders was answered with Cancel. */
  | {kind: 'declined'};

/**
 * Opens the configuration file of `folder`: the user-data candidate first, then the mirrored ones in the order of the
 * setting, then the folder's own by discovery, each file once. One entry opens at once, several show the picker
 * (placeholder S303, one "Open File" button on each row, the first row focused), and none starts the wizard. A row of
 * the user's data or of a mirrored folder is described by its absolute path, the folder's own by its relative one.
 * A workspace of several folders gives `roots`, whose own configurations are all listed, each by its absolute path;
 * `folder` is then the one the user's data and the mirrored folders are read for.
 */
export async function openConfigurationFile(
  ports: OpenFilePorts,
  folder: string,
  roots: readonly string[] = [folder],
): Promise<OpenFileOutcome> {
  const {files, surfaces, translate, logger} = ports;
  const stored = await ports.stored?.(folder);
  const mirrored = (await ports.mirrored?.(folder)) ?? [];
  const own = (
    await Promise.all(
      roots.map(root => discoverConfigurations(root, files, ports.compare)),
    )
  ).flat();
  const once = new Map<string, Candidate>();
  for (const candidate of [
    ...(stored === undefined ? [] : [stored]),
    ...mirrored,
    ...own,
  ]) {
    if (!once.has(candidate.file)) {
      once.set(candidate.file, candidate);
    }
  }
  const candidates = [...once.values()];
  const outside = new Set([
    ...(stored === undefined ? [] : [stored.file]),
    ...mirrored.map(candidate => candidate.file),
  ]);
  const [only] = candidates;
  if (only !== undefined && candidates.length === 1) {
    await surfaces.openPreview(only.file);
    return {kind: 'opened', file: only.file};
  }
  if (only === undefined) {
    logger.info(`no dev container configuration in ${folder}`);
    await ports.useTemplate(folder);
    return {kind: 'wizard'};
  }
  const rows = await pickRowsOf(candidates, files, translate, candidate =>
    outside.has(candidate.file) || roots.length > 1
      ? candidate.file
      : candidate.relative,
  );
  const answer = await surfaces.pick(
    rows,
    filled(translate, CONFIG_TEMPLATES.S303),
    filled(translate, CONFIG_TEMPLATES.S257),
  );
  if (answer.kind === 'dismissed') {
    logger.info(filled(translate, CONFIG_TEMPLATES.S049));
    return {kind: 'dismissed'};
  }
  const chosen = candidates[answer.index];
  if (chosen === undefined) {
    return {kind: 'dismissed'};
  }
  await surfaces.openPreview(chosen.file);
  return {kind: 'opened', file: chosen.file};
}
