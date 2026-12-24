/**
 * @fileoverview A Kubernetes pod window's remote indicator menu, label and hover, and its absence from Open Recent
 * (F-0504 AC-23).
 */

import {deepStrictEqual} from 'node:assert';
import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {indicatorMenu} from '../windows/authoring-support.ts';
import {recentlyOpenedIn, variable} from '../windows/harness.ts';
import {connectedIndicator, statusItem} from '../windows/renderer.ts';
import {attachPod, closePodWindows} from './pod-window.ts';

describe('the pod window identity (card #5825)', function () {
  this.timeout(600_000);

  // The Install section and the total are core's ([oss] src/vs/workbench/contrib/remote/browser/remoteIndicator.ts:745-763, Editor limitation #5811); the row reads our part.
  it('F-0504 AC-23 (c5825-pod-identity): a pod window’s menu has our three opening items and Close Remote Connection last, its indicator reads <container> in <pod> (<image>) with no Dev Container wording, its hover is Editing on that label, and Open Recent has no entry for it', async () => {
    const opened: string[] = [];
    try {
      const {windows} = await attachPod(opened);
      const [window = ''] = windows;
      const indicator = await connectedIndicator(window);
      const hover = (await statusItem(window, 'status.host')).hover;
      const label = `${K8S_POD.container} in ${K8S_POD.name} (${variable('HARNESS_DEVCONTAINER_IMAGE')})`;
      const menu = await indicatorMenu(window);
      const first = menu.indexOf('Open Container Configuration File');
      const recents = (await recentlyOpenedIn(window)).filter(entry =>
        (entry.remoteAuthority ?? '').startsWith('k8s-container+'),
      );
      deepStrictEqual(
        {
          opening: menu.slice(first, first + 3),
          closing: menu.at(-1),
          // Core cuts the label at 40 characters ([oss] remoteIndicator.ts:84), which is F-0504 AC-17 (core).
          indicatorIsTheLabel:
            indicator === label ||
            (indicator.endsWith('…') &&
              label.startsWith(indicator.slice(0, -1))),
          devContainerWording: indicator.includes('Dev Container'),
          hover,
          recents,
        },
        {
          opening: [
            'Open Container Configuration File',
            'New Dev Container...',
            'Attach to Running Container...',
          ],
          closing: 'Close Remote Connection',
          indicatorIsTheLabel: true,
          devContainerWording: false,
          hover: `Editing on ${label}`,
          recents: [],
        },
      );
    } finally {
      await closePodWindows(opened);
    }
  });
});
