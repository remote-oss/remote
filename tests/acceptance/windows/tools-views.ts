/**
 * @fileoverview What the rows of F-0603 (#3826, #5469) share about Container Tools' own views: their ids and titles, the
 * items this feature adds to their rows, and the labels of the rows of a container and of a volume.
 */

import {docker} from './attach-support.ts';
import {inWindow, waitFor} from './harness.ts';
import {viewRows} from './renderer.ts';

/** Container Tools' Containers view, by the id remote-oss/remote-containers#F-0603 names (AC-7) and the title its pane shows. */
export const CONTAINERS_VIEW = {
  id: 'vscode-containers.views.containers',
  title: 'Containers',
};

/** Container Tools' Volumes view, by its id and the title its pane shows. */
export const VOLUMES_VIEW = {
  id: 'vscode-containers.views.volumes',
  title: 'Volumes',
};

/** The item this feature adds to a running container's row. */
export const ATTACH = 'Attach Visual Studio Code';

/** The item this feature adds to a volume's row. */
export const EXPLORE = 'Explore in a Dev Container';

/** The group the containers of these rows are started in. */
export const GROUP = 'c3826';

/** The label of the row of `container` in Container Tools' Containers view of window `window`, once the view lists it. */
export async function containerRowLabel(
  container: string,
  window = 'local',
): Promise<string> {
  let label = '';
  await waitFor(
    `the Containers view to list ${container}`,
    async () => {
      await inWindow(window, `${CONTAINERS_VIEW.id}.focus`);
      const rows = (await viewRows(window, CONTAINERS_VIEW.title)) ?? [];
      label =
        rows.find(shown =>
          `${shown.label} ${shown.description}`.includes(container),
        )?.label ?? '';
      return label !== '';
    },
    120_000,
  );
  return label;
}

/** The label of the row of the volume `volume` in the Volumes view, once the view lists it. */
export async function volumeRowLabel(
  volume: string,
  window = 'local',
): Promise<string> {
  await waitFor(
    `the Volumes view to list ${volume}`,
    async () => {
      await inWindow(window, `${VOLUMES_VIEW.id}.focus`);
      const rows = (await viewRows(window, VOLUMES_VIEW.title)) ?? [];
      return rows.some(shown => shown.label.includes(volume));
    },
    120_000,
  );
  return volume;
}

/** The items of `menu` that are Container Tools' neighbours of ours or ours, in the order the menu shows them. */
export function around(
  menu: readonly string[],
  items: readonly string[],
): string[] {
  return menu.filter(item => items.includes(item));
}

/** The ids of the containers, images and volumes the engine holds, each sorted: what a row that must create nothing compares before and after. */
export async function dockerObjects(): Promise<string[][]> {
  const listed = await Promise.all(
    [
      ['ps', '-aq'],
      ['images', '-q'],
      ['volume', 'ls', '-q'],
    ].map(async command =>
      (await docker(...command))
        .split('\n')
        .filter(line => line !== '')
        .sort(),
    ),
  );
  return listed;
}
