/**
 * @fileoverview The pod window of the containers-k8s launch (#3773): the run's Kubernetes cluster holds the one pod of
 * `K8S_POD`, whose one container runs the run's dev container image, and the editor finds the cluster and its `kubectl`
 * through the launch's environment.
 */

import {deepStrictEqual} from 'node:assert';
import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {
  closeWindow,
  startInWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  connectedIndicator,
  dialogOf,
  pressEscape,
  quickPickOf,
  quickPickRows,
  rememberPage,
  statusItem,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';

/** The command that attaches a window to a pod's container. */
const COMMAND = 'remote-containers.attachToK8sContainer';

describe('the pod window (#3773)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  it('containers-k8s smoke: a pod window connects, with its title and indicator', async () => {
    const before = windowNames();
    let added: string[] = [];
    try {
      await startInWindow('local', COMMAND);
      await waitForDialog('local', 60_000).then(
        () => answerDialog('local', 'Got It'),
        () => undefined,
      );
      await waitForQuickPick('local', 60_000);
      await waitFor(
        'the pod picker to fill',
        async () => (await quickPickRows('local')).length > 0,
        200_000,
      );
      const picker = await quickPickOf('local');
      const rows = await quickPickRows('local');
      await chooseQuickPickRow('local', K8S_POD.name);
      await waitFor(
        'the pod window',
        () => Promise.resolve(windowNames().length > before.length),
        120_000,
      );
      added = windowNames().filter(name => !before.includes(name));
      const [window = ''] = added;
      await waitFor(
        'the pod window to connect',
        async () => (await windowState(window)).remoteName === 'k8s-container',
        300_000,
      );
      const indicator = await connectedIndicator(window);
      const hover = (await statusItem(window, 'status.host')).hover;
      const label = `${K8S_POD.container} in ${K8S_POD.name} (${variable('HARNESS_DEVCONTAINER_IMAGE')})`;
      deepStrictEqual(
        {
          placeholder: picker?.placeholder,
          rows: rows.map(entry => [entry.label, entry.description]),
          windows: added.length,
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
      await pressEscape('local').catch(() => undefined);
      for (const name of added) {
        await closeWindow(name).catch(() => undefined);
      }
    }
  });
});
