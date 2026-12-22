/**
 * @fileoverview The Remote Explorer of a pod window (#3773), read next to the local window's, which holds no
 * connection: the pod window's views list the local engine as an unconnected window's do.
 */

import {deepStrictEqual} from 'node:assert';
import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {clusterNameOf} from '../../../tools/acceptance-run.ts';
import {rowsWhen, VIEW} from '../windows/dev-containers-view.ts';
import {inWindow, variable} from '../windows/harness.ts';
import {
  remoteExplorerSections,
  rowDetails,
  titleAction,
} from '../windows/renderer.ts';
import {attachPod, closePodWindows} from './pod-window.ts';

/** How long a read lets the Remote Explorer settle first, in milliseconds: a section that is to appear has by then. */
const SETTLE_MILLISECONDS = 5_000;

/** The icons of a Dev Containers row that the window is connected to: a container's, and its folder's. */
const CONNECTED_ICONS = ['vm-active.svg', 'folder-active.svg'];

/** What the Remote Explorer of a window shows: its sections, and each Dev Containers row as its label, description and icon. */
interface ShownExplorer {
  sections: string[];
  rows: string[];
}

/** Waits `SETTLE_MILLISECONDS`. */
function settle(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
}

/** The Remote Explorer of window `name` as it shows now. */
async function explorerOf(name: string): Promise<ShownExplorer> {
  return {
    sections: await remoteExplorerSections(name),
    rows: ((await rowDetails(name, VIEW)) ?? []).map(
      entry => `${entry.label} | ${entry.description} | ${entry.icon}`,
    ),
  };
}

/**
 * Shows the Remote Explorer in window `name`, waits for its Dev Containers rows and lets it settle, and reads it. The
 * panel is closed first, since the sections read are every view pane on screen, and a pod window opens with its
 * Terminal panel shown.
 */
async function shownExplorerOf(name: string): Promise<ShownExplorer> {
  await inWindow(name, 'workbench.action.closePanel');
  await inWindow(name, 'workbench.view.remote');
  await rowsWhen(name, rows => rows.length > 0);
  await settle();
  return explorerOf(name);
}

describe('the Remote Explorer of a pod window (#3773)', function () {
  this.timeout(600_000);

  it("F-0903 AC-37 (c903-pod-part): a pod window's Remote Explorer has no Details section, also after Refresh, and lists the local engine's containers as the unconnected local window does, with no row for the pod and none connected", async () => {
    const opened: string[] = [];
    try {
      const [window = ''] = (await attachPod(opened)).windows;
      const shown = await shownExplorerOf(window);
      await titleAction(window, VIEW, 'Refresh');
      await settle();
      const refreshed = await explorerOf(window);
      const unconnected = await shownExplorerOf('local');
      const node = `${clusterNameOf(variable('HARNESS_RUN_ID'))}-control-plane`;
      deepStrictEqual(
        {
          shown,
          refreshed,
          nodeRows: shown.rows.filter(entry => entry.includes(` | ${node} | `))
            .length,
          podRows: shown.rows.filter(entry => entry.includes(K8S_POD.name)),
          connected: shown.rows.filter(entry =>
            CONNECTED_ICONS.some(icon => entry.endsWith(` | ${icon}`)),
          ),
        },
        {
          shown: unconnected,
          refreshed: unconnected,
          nodeRows: 1,
          podRows: [],
          connected: [],
        },
      );
    } finally {
      await closePodWindows(opened);
    }
  });
});
