/**
 * @fileoverview F-0207 AC-5 (card #5317): on a Linux host the WSL settings change nothing about Reopen in Container.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  windowState,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  dialogOf,
  notificationProgress,
  notifications,
  statusItem,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {docker} from './resolve-support.ts';

/** A distribution that does not exist, named by the setting. */
const BOGUS = 'c5317-no-such-distro';

/** What the container's `docker inspect` says of its labels and mounts. */
interface Inspected {
  Config: {Labels: Record<string, string>};
  Mounts: Array<{Type: string; Source: string; Destination: string}>;
}

/**
 * Opens a folder of its own named `label`, reopens it in a container, and reads what the connect showed: the progress
 * notification and each notification that names WSL or a distro, sampled in the window before the reload and after it,
 * then the title, the indicator, the remote name, any dialog, and the labels and mounts of the container, with the
 * folder and the label left out of the values.
 */
async function reopened(label: string) {
  const folder = devContainerFolder(label, {name: 'WSL settings'});
  const name = await openFolderWindow(folder);
  const mark = containersLog().length;
  const connecting = new Set<string>();
  const distroNotes = new Set<string>();
  const watch = {done: false};
  const sampling = (async () => {
    while (!watch.done) {
      const toast = await notificationProgress(
        name,
        'Connecting to Dev Container',
      ).catch(() => undefined);
      for (const text of await notifications(name).catch(() => [])) {
        if (/wsl|distro/i.test(text)) {
          distroNotes.add(text);
        }
      }
      if (toast !== undefined) {
        // The notification's title gains the stage the connect has reached, which varies with timing.
        connecting.add(toast.message.split(': ')[0] ?? '');
      }
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  await reopenInContainer(name);
  watch.done = true;
  await sampling;
  const [containerId = ''] = await devContainersOf(folder);
  const [inspected] = JSON.parse(await docker('inspect', containerId)) as [
    Inspected,
  ];
  function withoutNames(text: string): string {
    return text.split(folder).join('<folder>').split(label).join('<label>');
  }
  return {
    name,
    folder,
    seen: {
      connecting: [...connecting],
      title: withoutAdministratorMark(await windowTitle(name))
        .split(label)
        .join('<folder>'),
      indicator: (await statusItem(name, 'status.host')).text,
      remoteName: (await windowState(name)).remoteName,
      dialog: await dialogOf(name),
      distroNotes: [
        ...distroNotes,
        ...(await notifications(name)).filter(text => /wsl|distro/i.test(text)),
      ],
      bogusLogged: containersLogSince(mark).some(line => line.includes(BOGUS)),
      labels: Object.entries(inspected.Config.Labels)
        .map(([key, value]) => [key, withoutNames(value)])
        .sort(([left = ''], [right = '']) => left.localeCompare(right)),
      mounts: inspected.Mounts.map(mount => [
        mount.Type,
        mount.Destination.split(label).join('<label>'),
        mount.Source.split(folder).join('<folder>'),
      ]).sort(([, left = ''], [, right = '']) => left.localeCompare(right)),
    },
  };
}

describe('F-0207 the WSL settings on a Linux host (card #5317)', function () {
  this.timeout(900_000);

  it('F-0207 AC-5 (c5317-bogus-distro): on Linux, executeInWSL true with a distro that does not exist reopens the folder exactly as the defaults do, with nothing about the distro', async function () {
    if (process.platform !== 'linux') {
      this.skip();
    }
    const opened: Array<{name: string; folder: string}> = [];
    try {
      const defaults = await reopened('c5317-defaults');
      opened.push(defaults);
      await setUserSetting('dev.containers.executeInWSL', true);
      await setUserSetting('dev.containers.executeInWSLDistro', BOGUS);
      const bogus = await reopened('c5317-bogus');
      opened.push(bogus);
      deepStrictEqual(
        {
          reopened: bogus.seen,
          defaults: [
            defaults.seen.connecting,
            defaults.seen.remoteName,
            defaults.seen.dialog,
            defaults.seen.distroNotes,
            defaults.seen.bogusLogged,
          ],
        },
        {
          reopened: defaults.seen,
          defaults: [
            ['Connecting to Dev Container (show log)'],
            'dev-container',
            undefined,
            [],
            false,
          ],
        },
      );
    } finally {
      await setUserSetting('dev.containers.executeInWSL', undefined);
      await setUserSetting('dev.containers.executeInWSLDistro', undefined);
      for (const each of opened) {
        await closeWindow(each.name).catch(() => undefined);
        await removeContainers(each.folder).catch(() => undefined);
      }
    }
  });
});
