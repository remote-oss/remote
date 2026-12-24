import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {CONTEXT, contextDocker} from '../windows/context-docker.ts';
import {engineSettingsAre, socketProxy} from '../windows/engine-fixture.ts';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  recentlyOpenedIn,
  reloadWindow,
  readUserSettings,
  reopenInContainer,
  restoreUserSettings,
  startInWindow,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  detailedQuickPickRows,
  pressEscape,
  statusItemText,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';

/** The dev container entries of the Open Recent list for `folder`, with the payload of each authority decoded. */
async function entriesOf(window: string, folder: string) {
  return (await recentlyOpenedIn(window))
    .filter(
      entry =>
        entry.remoteAuthority?.startsWith('dev-container+') === true &&
        entry.uri.endsWith(`/workspaces/${path.basename(folder)}`),
    )
    .map(entry => ({
      label: entry.label,
      payload: JSON.parse(
        Buffer.from(
          (entry.remoteAuthority ?? '').slice('dev-container+'.length),
          'hex',
        ).toString('utf8'),
      ) as Record<string, unknown>,
    }));
}

describe('The Docker context in a dev container window (card coverage-74)', function () {
  this.timeout(900_000);

  it('F-0501 AC-26, F-0504 AC-32 (c74-context): a connect under a Docker context names it in the payload, the title, the indicator and the Open Recent label, reconnects through it when default is current, and a connect under default makes a second entry without it', async () => {
    const folder = devContainerFolder('c74-context', {name: 'Context Name'});
    const docker = contextDocker();
    try {
      await setUserSetting('dev.containers.dockerPath', docker.program);
      docker.makeCurrent(CONTEXT);
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      const connected = {
        indicator: await statusItemText(
          first,
          'status.host',
          `Dev Container: Context Name @ ${CONTEXT}`,
          60_000,
        ),
        title: await windowTitle(first),
        entries: await entriesOf(first, folder),
      };
      docker.makeCurrent(undefined);
      docker.breakDefault(true);
      await reloadWindow(first);
      const reloaded = {
        indicator: await statusItemText(
          first,
          'status.host',
          `Dev Container: Context Name @ ${CONTEXT}`,
          60_000,
        ),
        title: await windowTitle(first),
        containers: (await devContainersOf(folder)).length,
      };
      await closeWindow(first);
      docker.breakDefault(false);
      const second = await openFolderWindow(folder);
      await reopenInContainer(second);
      await startInWindow(second, 'workbench.action.openRecent');
      await waitForQuickPick(second, 30_000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      const picker = (await detailedQuickPickRows(second))
        .map(entry => entry.label)
        .filter(label => label.startsWith('c74-context'))
        .sort();
      await pressEscape(second);
      const afterDefault = await entriesOf(second, folder);
      await closeWindow(second);
      deepStrictEqual(
        {
          connected: {
            ...connected,
            entries: connected.entries.map(entry => entry.payload.settings),
          },
          labels: connected.entries.map(entry =>
            (entry.label ?? '').endsWith(` @ ${CONTEXT} [Dev Container]`),
          ),
          reloaded,
          picker,
          payloads: afterDefault
            .map(entry =>
              entry.payload.settings === undefined
                ? 'no settings'
                : JSON.stringify(entry.payload.settings),
            )
            .sort(),
        },
        {
          connected: {
            indicator: `Dev Container: Context Name @ ${CONTEXT}`,
            title: `[c74-context [Dev Container: Context Name @ ${CONTEXT}]]`,
            entries: [{context: CONTEXT}],
          },
          labels: [true],
          reloaded: {
            indicator: `Dev Container: Context Name @ ${CONTEXT}`,
            title: `[c74-context [Dev Container: Context Name @ ${CONTEXT}]]`,
            containers: 1,
          },
          picker: [
            'c74-context',
            `c74-context @ ${CONTEXT} [Dev Container]`,
            'c74-context [Dev Container]',
          ],
          payloads: ['no settings', JSON.stringify({context: CONTEXT})],
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      docker.remove();
      await removeContainers(folder);
    }
  });

  it('F-0504 AC-33 (c-5769-host-route-recent): a folder connected while the engine comes from docker.host, with no Docker context, leaves a File > Open Recent entry that ends [Dev Container] without the configuration’s name, and that holds the folder to reopen in its container', async () => {
    const folder = devContainerFolder('c-5769-host-route', {
      name: 'Name Not In The Label',
    });
    const saved = readUserSettings();
    const proxy = await socketProxy();
    try {
      await engineSettingsAre(saved, {'docker.host': proxy.address});
      const first = await openFolderWindow(folder);
      await reopenInContainer(first);
      await closeWindow(first);
      const second = await openFolderWindow(folder);
      const entries = await entriesOf(second, folder);
      await closeWindow(second);
      deepStrictEqual(
        {
          labels: entries.map(entry =>
            entry.label?.endsWith(' [Dev Container]'),
          ),
          named: entries.some(entry =>
            entry.label?.includes('Name Not In The Label'),
          ),
          folders: entries.map(entry => entry.payload.hostPath),
        },
        {labels: [true], named: false, folders: [editorFolderOf(folder)]},
      );
    } finally {
      restoreUserSettings(saved);
      await proxy.close();
      await removeContainers(folder);
    }
  });
});
