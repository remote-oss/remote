import path from 'node:path';
import {openFolderWindow, removeContainers} from './folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  reloadWindow,
  reopenStarted,
  variable,
} from './harness.ts';

/** The folder of the window `name` opened by `connectedWith`. */
export function folderOf(name: string): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), name);
}

/** Reloads window `window` and waits until it is connected to its container again. */
export async function reloaded(window: string): Promise<void> {
  await reloadWindow(window);
  await connectedToContainer(window);
}

/**
 * Called inside a `describe`: closes the windows and removes the containers its `connectedWith` made after each row,
 * and gives that function, which opens a folder with `configuration` in a window and connects it to its container.
 */
export function portsWindows(): {
  connectedWith: (
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    /** Runs once the window has reloaded into its container's authority and before it is connected, to watch what the connect does. */
    whileConnecting?: (window: string) => Promise<void>,
  ) => Promise<string>;
  /** Closes `window` now, so that the clean-up after the row does not. */
  closeNow: (window: string) => Promise<void>;
} {
  const opened: string[] = [];
  const folders: string[] = [];
  afterEach(async () => {
    for (const window of opened.splice(0)) {
      await closeWindow(window);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });
  return {
    connectedWith: async (name, configuration, whileConnecting) => {
      const folder = devContainerFolder(name, {
        name: 'Forwards',
        ...configuration,
      });
      folders.push(folder);
      const window = await openFolderWindow(folder);
      opened.push(window);
      await reopenStarted(window);
      await whileConnecting?.(window);
      await connectedToContainer(window);
      return window;
    },
    closeNow: async window => {
      opened.splice(opened.indexOf(window), 1);
      await closeWindow(window);
    },
  };
}
