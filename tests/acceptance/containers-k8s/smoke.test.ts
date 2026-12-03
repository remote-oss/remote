/**
 * @fileoverview The pod window of the containers-k8s launch (#3773): it connects, with the title and the indicator of
 * a pod's container.
 */

import {deepStrictEqual} from 'node:assert';
import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {variable} from '../windows/harness.ts';
import {
  connectedIndicator,
  dialogOf,
  statusItem,
  windowTitle,
} from '../windows/renderer.ts';
import {attachPod, closePodWindows} from './pod-window.ts';

describe('the pod window (#3773)', function () {
  this.timeout(600_000);

  it('containers-k8s smoke: a pod window connects, with its title and indicator', async () => {
    const opened: string[] = [];
    try {
      const {placeholder, rows, windows} = await attachPod(opened);
      const [window = ''] = windows;
      const indicator = await connectedIndicator(window);
      const hover = (await statusItem(window, 'status.host')).hover;
      const label = `${K8S_POD.container} in ${K8S_POD.name} (${variable('HARNESS_DEVCONTAINER_IMAGE')})`;
      deepStrictEqual(
        {
          placeholder,
          rows,
          windows: windows.length,
          dialog: await dialogOf(window),
          title: await windowTitle(window),
          indicatorIsTheLabel:
            indicator === label ||
            (indicator.endsWith('…') &&
              label.startsWith(indicator.slice(0, -1))),
          hover,
        },
        {
          placeholder: 'Select pod',
          rows: [[K8S_POD.name, K8S_POD.namespace]],
          windows: 1,
          dialog: undefined,
          title: '[]',
          indicatorIsTheLabel: true,
          hover: `Editing on ${label}`,
        },
      );
    } finally {
      await closePodWindows(opened);
    }
  });
});
