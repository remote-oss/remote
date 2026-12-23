/**
 * @fileoverview The label a dev container window stores with its Open Recent entry when the entry is created: the host
 * folder's path with the home folder as `~`, then ` @ <context>` when the connection was made under a Docker context,
 * then the static suffix (STR:S428). An entry that has a label already is left alone, so a label never changes after it
 * is stored. The entries of one folder under two contexts differ in their authority, so each is labelled on its own.
 */

import type {Logger} from 'lib-log';
import type {DevContainerFolder} from '../authority/payload.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';
import {
  type DevContainerVolume,
  UNIQUE_VOLUME,
} from '../volumes/volume-payload.ts';
import {workspaceSuffixOf} from './window-identity.ts';

/** STR:S432: a clone's label that names the volume it created. */
const CREATED_VOLUME_TEMPLATE = '{0} in {1} [Dev Container]';

/** STR:S398: an explored volume's label that names the volume. */
const EXPLORED_VOLUME_TEMPLATE = 'Volume {0} [Dev Container]';

/** What a unique volume is called in STR:S432, which it has no name for. */
const UNIQUE_VOLUME_WORDS = 'a unique volume';

/** The folder an explored volume is always opened at, `/volume`, which names an empty one's label. */
const EXPLORED_FOLDER = 'volume';

/** What the connect found of the volume that its Open Recent label names. */
export type VolumeFacts =
  | {
      kind: 'clone';
      /** Whether this connect created the volume. */
      created: boolean;
    }
  | {
      kind: 'explore';
      /** Whether the volume holds nothing; none when its content could not be read. */
      empty: boolean | undefined;
    };

/** What the window's Open Recent entry is about. */
export interface WindowEntry {
  type: 'folder' | 'workspace';
  uri: string;
  remoteAuthority: string;
}

/** What the editor keeps of an Open Recent entry. */
export interface StoredEntry {
  uri: string;
  label: string | undefined;
}

/** What storing the label needs of the editor. */
export interface RecentLabelPorts {
  homeFolder(): string;
  /** The window's own folder or workspace file, or undefined while it has none. */
  windowEntry(): WindowEntry | undefined;
  recentEntries(): Promise<StoredEntry[]>;
  addEntry(entry: WindowEntry & {label: string}): Promise<void>;
}

/** `hostPath` with `homeFolder` as `~` when it is the path or a folder above it; a longer name sharing the prefix is not. */
export function tildedPathOf(hostPath: string, homeFolder: string): string {
  const home = homeFolder.replace(/\/+$/, '');
  if (home === '') {
    return hostPath;
  }
  if (hostPath === home) {
    return '~';
  }
  return hostPath.startsWith(`${home}/`)
    ? `~${hostPath.slice(home.length)}`
    : hostPath;
}

/** The label of a folder window: its tilded path, ` @ <context>` under a context, and the static suffix (STR:S428). */
function folderLabelOf(
  ports: RecentLabelPorts,
  translate: Translate,
  target: DevContainerFolder,
  context: string | undefined,
): string {
  const suffix = workspaceSuffixOf(undefined, translate);
  return `${tildedPathOf(target.hostPath, ports.homeFolder())}${context === undefined ? '' : ` @ ${context}`} [${suffix}]`;
}

/**
 * The label of a volume window: a clone that created its volume names it (STR:S432, a unique volume as `a unique
 * volume`), one into a volume that was there is plain (STR:S428); an explored volume that holds nothing is plain at
 * `volume`, and any other, or one that could not be read, names the volume (STR:S398).
 */
export function volumeRecentLabel(
  target: DevContainerVolume,
  facts: VolumeFacts,
  translate: Translate,
): string {
  const suffix = workspaceSuffixOf(undefined, translate);
  if (facts.kind === 'explore') {
    return facts.empty === true
      ? `${EXPLORED_FOLDER} [${suffix}]`
      : filled(translate, EXPLORED_VOLUME_TEMPLATE, [target.volumeName]);
  }
  if (target.volumeName === UNIQUE_VOLUME) {
    return filled(translate, CREATED_VOLUME_TEMPLATE, [
      target.folder,
      translate(UNIQUE_VOLUME_WORDS),
    ]);
  }
  return facts.created
    ? filled(translate, CREATED_VOLUME_TEMPLATE, [
        target.folder,
        target.volumeName,
      ])
    : `${target.folder} [${suffix}]`;
}

/**
 * Adds the window's Open Recent entry with the label `labelOf` gives unless the editor holds an entry for it that has
 * one; a failure writes one line.
 */
async function storeLabel(
  ports: RecentLabelPorts,
  logger: Logger,
  labelOf: () => string,
): Promise<void> {
  try {
    const entry = ports.windowEntry();
    if (entry === undefined) {
      return;
    }
    const stored = (await ports.recentEntries()).find(
      each => each.uri === entry.uri,
    );
    if (stored?.label !== undefined) {
      return;
    }
    await ports.addEntry({...entry, label: labelOf()});
  } catch (caught: unknown) {
    logger.warn(
      `the Open Recent entry was not stored: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  }
}

/**
 * Stores the folder window's Open Recent entry with its label unless the editor holds an entry for it that has one;
 * `context` is the Docker context the connection was made under, or undefined for the default one.
 */
export function storeRecentLabel(
  ports: RecentLabelPorts,
  translate: Translate,
  logger: Logger,
  target: DevContainerFolder,
  context: string | undefined,
): Promise<void> {
  return storeLabel(ports, logger, () =>
    folderLabelOf(ports, translate, target, context),
  );
}

/** {@link storeRecentLabel} for the window of a volume, with the label {@link volumeRecentLabel} gives. */
export function storeVolumeRecentLabel(
  ports: RecentLabelPorts,
  translate: Translate,
  logger: Logger,
  target: DevContainerVolume,
  facts: VolumeFacts,
): Promise<void> {
  return storeLabel(ports, logger, () =>
    volumeRecentLabel(target, facts, translate),
  );
}
