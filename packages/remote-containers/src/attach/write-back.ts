/**
 * @fileoverview What an attached window writes back into the attach file of its container: the folder it has open
 * (`workspaceFolder`) and the machine settings the user saved in it (`settings`). The file is the one that applies at
 * the time of the write, the container name's when there is one, else the image's, made when there is none. Only that
 * property changes: the file's comments and other keys stay. A file an editor tab holds is written through the tab and
 * saved, unless the tab holds unsaved changes of the user's: then the write waits in the tab, unsaved, and is logged.
 * Nothing here stops a window; a write that fails is logged.
 */

import type {Logger} from 'lib-log';
import {
  type ConfigurationEditPorts,
  type EditResult,
  type TextChange,
} from '../config/configuration-edit.ts';
import {parseConfiguration} from '../config/configuration-text.ts';
import {setProperty} from '../config/jsonc-edit.ts';
import {
  attachConfigFilesOf,
  applicableConfigOf,
  attachFileOf,
} from './config-files.ts';
import {writeAttachConfiguration} from './config-writer.ts';

/** What the writes need of the profile. */
export interface WriteBackPorts {
  /** The extension's global storage. */
  storage: string;
  exists(file: string): Promise<boolean>;
  edit: ConfigurationEditPorts;
  logger: Logger;
}

/** The container the window is attached to. */
interface Container {
  image: string;
  name: string;
}

/** How a write ended: `pending` is a write left unsaved in a tab that held the user's unsaved changes. */
export type WriteBackOutcome =
  'written' | 'pending' | 'unchanged' | 'refused' | 'failed';

/** The writes of an attached window, in the order they were asked for. */
export function writeBackOf(ports: WriteBackPorts): {
  /** Records `folder`, the folder the window has open, as `workspaceFolder`. */
  folder(container: Container, folder: string): Promise<WriteBackOutcome>;
  /** Copies the machine settings file's `text` into `settings`, with the keys it no longer has removed. */
  settings(container: Container, text: string): Promise<WriteBackOutcome>;
} {
  const {logger} = ports;
  let queue: Promise<unknown> = Promise.resolve();

  /** Changes the file that applies to `container` now by `change`, after the writes asked for before. */
  function written(
    container: Container,
    property: string,
    change: TextChange,
  ): Promise<WriteBackOutcome> {
    async function attempt(): Promise<WriteBackOutcome> {
      try {
        const files = attachConfigFilesOf(
          ports.storage,
          container.image,
          container.name,
        );
        const applicable = await applicableConfigOf(files, file =>
          ports.exists(file),
        );
        const target =
          applicable === files.name
            ? {name: container.name}
            : {image: container.image};
        const result: EditResult | {kind: 'refused'} =
          await writeAttachConfiguration(
            ports.storage,
            target,
            change,
            ports.edit,
            'diskOrSaveUnlessDirty',
          );
        if (result.kind === 'refused') {
          logger.warn(
            `the ${property} of ${attachFileOf(ports.storage, target)} was not written: the file was refused`,
          );
          return 'refused';
        }
        if (result.kind === 'inBuffer') {
          logger.warn(
            `the ${property} of ${attachFileOf(ports.storage, target)} is in its open editor, unsaved`,
          );
          return 'pending';
        }
        return result.kind === 'unchanged' ? 'unchanged' : 'written';
      } catch (caught) {
        logger.warn(
          `the ${property} of the attach file was not written: ${caught instanceof Error ? caught.message : String(caught)}`,
        );
        return 'failed';
      }
    }
    const next = queue.then(attempt);
    queue = next;
    return next;
  }

  return {
    folder: (container, folder) =>
      written(container, 'workspaceFolder', current =>
        parseConfiguration(current)?.workspaceFolder === folder
          ? undefined
          : setProperty(current, ['workspaceFolder'], folder),
      ),
    settings: (container, text) => {
      const parsed = parseConfiguration(text);
      if (parsed === undefined) {
        logger.warn('the machine settings were not copied: no object in them');
        return Promise.resolve('failed');
      }
      return written(container, 'settings', current =>
        JSON.stringify(parseConfiguration(current)?.settings) ===
        JSON.stringify(parsed)
          ? undefined
          : setProperty(current, ['settings'], parsed),
      );
    },
  };
}
