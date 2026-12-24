/**
 * @fileoverview Clone Repository in Volume on the row of a devVolume of the Dev Volumes view (card #6097, F-0904): the
 * row's menu, the clone into the row's volume, the folder box's Escape and emptied Enter, and a nested folder name.
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {runScopedName, variable, waitFor} from '../windows/harness.ts';
import {sourceTypedIn} from '../windows/clone-start.ts';
import {
  acceptQuickPick,
  answerInputBox,
  dialogOf,
  notificationCentre,
  pressEscape,
  rowContextMenu,
  rowDetails,
  rowMenuAction,
  windowTitle,
} from '../windows/renderer.ts';
import {
  FOLDER_NAME_PROMPT,
  boxOf,
  liveMessageOf,
  typeInBox,
} from './clone-named-support.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {removeClone} from './volume-clones.ts';

/** The view, and the item of its devVolume rows. */
const VOLUMES = 'Dev Volumes';
const CLONE_ITEM = 'Clone Repository in Volume';

/** The labels the extension reads of a volume and of a clone's container. */
const UNIQUE = 'vsch.local.repository.unique';
const REPOSITORY = 'vsch.local.repository';
const FOLDER_LABEL = 'vsch.local.repository.folder';
const VOLUME_LABEL = 'vsch.local.volume';

/** The served repository: its folder under `/workspaces` is its name. */
const SOURCE = 'c6097-source';

/** The four items a devVolume row's menu has, in order. */
const ROW_ITEMS = [CLONE_ITEM, 'Explore in Dev Container', 'Inspect', 'Remove'];

/** The ids of the volumes the engine lists, and of its containers in any state, one line each. */
async function engineCounts(): Promise<{volumes: number; containers: number}> {
  async function lines(...argv: string[]): Promise<number> {
    return (await docker(...argv)).split('\n').filter(line => line !== '')
      .length;
  }
  return {
    volumes: await lines('volume', 'ls', '-q'),
    containers: await lines('ps', '-a', '-q'),
  };
}

describe('Clone Repository in Volume on the row of a volume (card #6097, F-0904)', function () {
  this.timeout(2_400_000);
  let served: ServedRepositories;
  let url = '';
  const volumes: string[] = [];
  let kept: string[] = [];

  before(async () => {
    served = await startServedRepositories('clone-into-volume', [
      {
        name: SOURCE,
        files: {
          '.devcontainer/devcontainer.json': JSON.stringify({
            name: SOURCE,
            image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          }),
        },
      },
    ]);
    url = served.urlOf(SOURCE);
    await removeClone(url);
  });

  beforeEach(() => {
    kept = openWindowNames();
  });

  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
    await removeClone(url);
    for (const volume of volumes.splice(0)) {
      await docker('volume', 'rm', '-f', volume).catch(() => undefined);
    }
  });

  after(async () => {
    await served.stop();
  });

  /** Makes the volume `base`, scoped to the run, with the labels; its row is labelled with its raw name. */
  async function volumeMade(
    base: string,
    labels: Readonly<Record<string, string>>,
  ): Promise<string> {
    const volume = runScopedName(base);
    volumes.push(volume);
    await docker(
      'volume',
      'create',
      ...Object.entries(labels).flatMap(([key, value]) => [
        '--label',
        `${key}=${value}`,
      ]),
      volume,
    );
    return volume;
  }

  /** Opens a window and waits until the view lists the row `volume`; gives the window. */
  async function windowListing(volume: string): Promise<string> {
    const window = await openMemoryWindow();
    await waitFor(
      `the row ${volume} of ${VOLUMES} in window ${window}`,
      async () =>
        ((await rowDetails(window, VOLUMES)) ?? []).some(
          each => each.label === volume,
        ),
      60_000,
    );
    return window;
  }

  /** Runs the row's item on `volume` in `window` up to the folder box, which it gives with the value it holds. */
  async function toFolderBox(
    window: string,
    volume: string,
  ): Promise<{value: string; message: string}> {
    await rowMenuAction(window, VOLUMES, volume, CLONE_ITEM);
    await sourceTypedIn(window, url);
    return boxOf(window, FOLDER_NAME_PROMPT);
  }

  /** The labels of the container that mounts `volume`, once there is one; each is a line of the three that matter. */
  async function cloneLabelsOf(volume: string): Promise<string[]> {
    await waitFor(
      `the container of the clone in ${volume}`,
      async () =>
        (await docker(
          'ps',
          '-a',
          '-q',
          '--filter',
          `label=${VOLUME_LABEL}=${volume}`,
        )) !== '',
      900_000,
    );
    return (
      await docker(
        'ps',
        '-a',
        '--filter',
        `label=${VOLUME_LABEL}=${volume}`,
        '--format',
        `{{.Label "${REPOSITORY}"}}|{{.Label "${FOLDER_LABEL}"}}|{{.Label "${VOLUME_LABEL}"}}`,
      )
    ).split('\n');
  }

  it('F-0904 AC-4 (c6097-menu): the row of a volume whose unique label is absent, false, TRUE, 1 or empty has Clone Repository in Volume, Explore in Dev Container, Inspect and Remove in that order, and a unique volume’s row has the last three', async () => {
    const made = [
      await volumeMade('c6097-absent', {[REPOSITORY]: url}),
      await volumeMade('c6097-false', {[REPOSITORY]: url, [UNIQUE]: 'false'}),
      await volumeMade('c6097-upper', {[REPOSITORY]: url, [UNIQUE]: 'TRUE'}),
      await volumeMade('c6097-one', {[REPOSITORY]: url, [UNIQUE]: '1'}),
      await volumeMade('c6097-empty', {[REPOSITORY]: url, [UNIQUE]: ''}),
    ];
    const unique = await volumeMade('c6097-unique', {
      [REPOSITORY]: url,
      [UNIQUE]: 'true',
    });
    const window = await windowListing(unique);
    const menus: string[][] = [];
    for (const volume of [...made, unique]) {
      menus.push(await rowContextMenu(window, VOLUMES, volume));
    }
    deepStrictEqual(menus, [...made.map(() => ROW_ITEMS), ROW_ITEMS.slice(1)]);
  });

  it('F-0904 AC-8 (c6097-clone): the clone goes into a new subfolder of the row’s volume, no volume is made, the volume’s labels stay and the container’s labels record the repository, the folder and the volume', async () => {
    const volume = await volumeMade('c6097-clone', {[REPOSITORY]: url});
    const window = await windowListing(volume);
    const before = await engineCounts();
    const labelsBefore = await docker(
      'volume',
      'inspect',
      '--format',
      '{{json .Labels}}',
      volume,
    );
    const opened = await toFolderBox(window, volume);
    await answerInputBox(window, opened.value);
    const labels = await cloneLabelsOf(volume);
    deepStrictEqual(
      {
        volumes: (await engineCounts()).volumes,
        volumeLabels: await docker(
          'volume',
          'inspect',
          '--format',
          '{{json .Labels}}',
          volume,
        ),
        containerLabels: labels,
        folder: opened.value,
      },
      {
        volumes: before.volumes,
        volumeLabels: labelsBefore,
        containerLabels: [`${url}|${SOURCE}|${volume}`],
        folder: SOURCE,
      },
    );
  });

  /** What the window shows and the engine holds, which a folder box that ends without a clone leaves as it was. */
  async function surroundings(window: string, settle: boolean) {
    if (settle) {
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
    return {
      dialog: await dialogOf(window),
      notifications: await notificationCentre(window),
      counts: await engineCounts(),
      title: await windowTitle(window),
    };
  }

  it('F-0904 AC-20 (c6097-escape): Escape at the folder box ends the action with no dialog, no notification, no new container or volume and the window unchanged', async () => {
    const volume = await volumeMade('c6097-escape', {[REPOSITORY]: url});
    const window = await windowListing(volume);
    const before = await surroundings(window, false);
    await toFolderBox(window, volume);
    await pressEscape(window);
    deepStrictEqual(await surroundings(window, true), before);
  });

  it('F-0904 AC-20 (c6097-empty): an emptied folder box accepted with Enter ends the action with no dialog, no notification, no new container or volume and the window unchanged', async () => {
    const volume = await volumeMade('c6097-empty-box', {[REPOSITORY]: url});
    const window = await windowListing(volume);
    const before = await surroundings(window, false);
    await toFolderBox(window, volume);
    await answerInputBox(window, '');
    deepStrictEqual(await surroundings(window, true), before);
  });

  it('F-0904 AC-34 (c6097-nested): a nested folder name raises no validation message and the clone lands in that nested folder, the container’s folder label being the path', async () => {
    const volume = await volumeMade('c6097-nested', {[REPOSITORY]: url});
    const window = await windowListing(volume);
    await toFolderBox(window, volume);
    await typeInBox(window, 'a/b');
    const message = await liveMessageOf(window);
    await acceptQuickPick(window);
    const labels = await cloneLabelsOf(volume);
    deepStrictEqual(
      {message, labels},
      {message: FOLDER_NAME_PROMPT, labels: [`${url}|a/b|${volume}`]},
    );
  });
});
