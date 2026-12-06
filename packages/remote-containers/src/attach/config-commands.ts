/**
 * @fileoverview The commands of the attach configuration files of an attached container: "Open Named Container Configuration File",
 * "Open Attached Container Configuration File..." and the attached half of "Open Container Configuration File".
 * Each opens a file as a preview tab; none attaches or touches Docker. A file is made only by the two
 * commands that open the file of the window's own container, and then as `{` newline `}`.
 */

import path from 'node:path';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {Logger} from 'lib-log';
import type {OpenFileOutcome} from '../config/open-configuration-file.ts';
import {
  recoveryCloneConfigOf,
  recoveryConfigFileHeld,
} from '../volumes/recovery-container.ts';
import {
  attachConfigFilesOf,
  applicableConfigOf,
  attachFileOf,
  attachFolderOf,
} from './config-files.ts';

/** The English templates of the commands' texts, by their string ids. */
const COMMAND_TEMPLATES = {
  S230: 'Named configurations are only available for Docker containers.',
  S065: 'Choose a configuration file',
  S235: 'No configuration found.',
  confirm: 'OK',
} as const;

/** The remote kind of a window attached to a Docker container. */
const ATTACHED = 'attached-container';

/** The remote kind of a window connected to a dev container. */
const DEV_CONTAINER = 'dev-container';

/** The container a window is attached to. */
interface AttachedContainer {
  image: string;
  name: string;
}

/** The configuration the window's dev container was made from, as its connection holds it. */
export interface HeldConfig {
  /** The local path of the configuration file the connection was made for. */
  configFile: string;
  /** The folder the container shows the workspace at. */
  workspaceFolder: string;
}

/** One entry of the picker. */
export interface ConfigPickItem {
  label: string;
  /** The file the entry opens; none for the entry that says there is none. */
  file?: string;
}

/** A picker that is open: filled once, then the entry chosen (none for Escape). */
interface ConfigPicker {
  fill(items: readonly ConfigPickItem[]): void;
  chosen: Promise<ConfigPickItem | undefined>;
  close(): void;
}

/** What the commands need of the window and the profile. */
export interface AttachConfigCommandPorts {
  /** The remote kind of the window, none for a local one. */
  remoteName(): string | undefined;
  /** The container this window is attached to, none while it is not or in any other window. */
  attached(): AttachedContainer | undefined;
  /** The extension's global storage. */
  storage: string;
  /** The client's platform: a file made on `win32` has CRLF line ends (BR-3). */
  platform: NodeJS.Platform;
  exists(file: string): Promise<boolean>;
  /** The names of the plain files directly in `folder`; none when the folder is not there. */
  filesIn(folder: string): Promise<string[]>;
  /** Makes `file` with `text`, and its folder, unless the file is already there. */
  createUnlessThere(file: string, text: string): Promise<void>;
  /** Shows `file` as a preview tab. */
  reveal(file: string): PromiseLike<unknown>;
  /** The configuration the dev container of this window was made from, none while the window holds no connection. */
  held(): HeldConfig | undefined;
  /** Shows `file`, a path inside the window's container, as a preview tab. */
  revealInContainer(file: string): PromiseLike<unknown>;
  /** Opens the picker, with `placeholder`. */
  openPicker(placeholder: string): ConfigPicker;
  /** Shows a modal information with one button. */
  showModal(detail: string, button: string): PromiseLike<unknown>;
  /**
   * Opens the configuration file of the window's own folder (the list of the user's data, the mirrored folders and the
   * folder's own); none when the window has no folder of its own that a file can be read in.
   */
  openFolderFile(): Promise<OpenFileOutcome | undefined>;
  /** The order of the entries' labels. */
  compare(first: string, second: string): number;
  translate: Translate;
  logger: Logger;
}

/** How a command ended. */
export type AttachConfigOutcome =
  | {kind: 'opened'; file: string; created: boolean}
  /** The window is not the attached window of a Docker container: nothing changed. */
  | {kind: 'outOfContext'}
  /** The picker was left, or its one entry said there is no file. */
  | {kind: 'nothing'}
  /** A window with a folder of its own: how opening that folder's configuration ended. */
  | {kind: 'folder'; result: OpenFileOutcome};

/** The content of a file that has none yet: `{`, a line end, `}`. */
export function newFileText(platform: NodeJS.Platform): string {
  return `{${platform === 'win32' ? '\r\n' : '\n'}}`;
}

/** The label of an image file: its name without `.json`, decoded when the escapes are valid, else as written. */
export function imageLabelOf(fileName: string): string {
  const stem = fileName.slice(0, -'.json'.length);
  try {
    return decodeURIComponent(stem);
  } catch {
    return stem;
  }
}

/** The commands over `ports`. */
export function attachConfigCommandsOf(ports: AttachConfigCommandPorts): {
  /** "Open Named Container Configuration File". */
  openNamed(): Promise<AttachConfigOutcome>;
  /** "Open Container Configuration File": the folder's file in a local, WSL, SSH or tunnel window, the configuration the connection holds in a dev-container window (the clone's own in a recovery window), the attach file in an attached one, and nothing, silently, in any other. */
  openApplicable(): Promise<AttachConfigOutcome>;
  /** "Open Attached Container Configuration File...". */
  openPicked(): Promise<AttachConfigOutcome>;
} {
  const {translate, logger} = ports;

  /** Opens `file`, making it first when it is not there. */
  async function openMaking(file: string): Promise<AttachConfigOutcome> {
    const created = !(await ports.exists(file));
    if (created) {
      await ports.createUnlessThere(file, newFileText(ports.platform));
    }
    await ports.reveal(file);
    return {kind: 'opened', file, created};
  }

  /** The container of an attached window, none for any other window (and a line in the log). */
  function containerOf(command: string): AttachedContainer | undefined {
    if (ports.remoteName() !== ATTACHED) {
      return undefined;
    }
    const container = ports.attached();
    if (container === undefined) {
      logger.warn(`${command}: the window has no attached container yet`);
    }
    return container;
  }

  /** The `.json` files of `folder` as picker entries labelled by `labelOf`, in the order of the labels. */
  async function entriesOf(
    folder: string,
    labelOf: (fileName: string) => string,
  ): Promise<ConfigPickItem[]> {
    const names = (await ports.filesIn(folder)).filter(name =>
      name.endsWith('.json'),
    );
    return names
      .map(name => ({label: labelOf(name), file: path.join(folder, name)}))
      .sort((first, second) => ports.compare(first.label, second.label));
  }

  return {
    async openNamed() {
      const container = containerOf('Open Named Container Configuration File');
      if (container === undefined) {
        if (ports.remoteName() !== ATTACHED) {
          await ports.showModal(
            translate(COMMAND_TEMPLATES.S230),
            translate(COMMAND_TEMPLATES.confirm),
          );
        }
        return {kind: 'outOfContext'};
      }
      return openMaking(attachFileOf(ports.storage, {name: container.name}));
    },

    async openApplicable() {
      const remote = ports.remoteName();
      if (
        remote === undefined ||
        remote === 'wsl' ||
        remote === 'ssh-remote' ||
        remote === 'tunnel'
      ) {
        const result = await ports.openFolderFile();
        return result === undefined
          ? {kind: 'outOfContext'}
          : {kind: 'folder', result};
      }
      if (remote === DEV_CONTAINER) {
        const held = ports.held();
        if (held === undefined) {
          logger.warn(
            'Open Container Configuration File: the window holds no connection yet',
          );
          return {kind: 'outOfContext'};
        }
        if (recoveryConfigFileHeld(ports.storage, held.configFile)) {
          const file = recoveryCloneConfigOf(held.workspaceFolder);
          await ports.revealInContainer(file);
          return {kind: 'opened', file, created: false};
        }
        await ports.reveal(held.configFile);
        return {kind: 'opened', file: held.configFile, created: false};
      }
      const container = containerOf('Open Container Configuration File');
      if (container === undefined) {
        return {kind: 'outOfContext'};
      }
      const files = attachConfigFilesOf(
        ports.storage,
        container.image,
        container.name,
      );
      const applicable = await applicableConfigOf(files, file =>
        ports.exists(file),
      );
      return openMaking(applicable ?? files.image);
    },

    async openPicked() {
      const picker = ports.openPicker(translate(COMMAND_TEMPLATES.S065));
      const names = await entriesOf(
        attachFolderOf(ports.storage, 'name'),
        name => name.slice(0, -'.json'.length),
      );
      const images = await entriesOf(
        attachFolderOf(ports.storage, 'image'),
        imageLabelOf,
      );
      const items = [...names, ...images];
      picker.fill(
        items.length === 0
          ? [{label: translate(COMMAND_TEMPLATES.S235)}]
          : items,
      );
      const chosen = await picker.chosen;
      if (chosen?.file === undefined) {
        picker.close();
        return {kind: 'nothing'};
      }
      await ports.reveal(chosen.file);
      return {kind: 'opened', file: chosen.file, created: false};
    },
  };
}
