/**
 * @fileoverview The pod window of the containers-k8s launch (#3773): the run's Kubernetes cluster holds the one pod of
 * `K8S_POD`, whose one container runs the run's dev container image, and the editor finds the cluster and its `kubectl`
 * through the launch's environment. A row attaches a new window to the pod from the local window, as a user does.
 */

import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {
  closeWindow,
  startInWindow,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  pressEscape,
  quickPickOf,
  quickPickRows,
  rememberPage,
} from '../windows/renderer.ts';

/** The command that attaches a window to a pod's container. */
const COMMAND = 'remote-containers.attachToK8sContainer';

/** What an attach showed: the pod picker's placeholder and rows, each as its label and description, and the windows it opened. */
export interface PodAttach {
  placeholder: string | undefined;
  rows: string[][];
  windows: string[];
}

/**
 * Attaches a new window to the run's pod from the local window, whose page it remembers first, so that the new
 * window, also one with no folder, is told apart from it. It answers the dialog the first attach of a profile shows, waits for the pod picker to fill, chooses the pod and waits until the new window is connected. Each window
 * the attach opens is added to `opened` as soon as it shows, so that the row closes it whatever fails after.
 */
export async function attachPod(opened: string[]): Promise<PodAttach> {
  await rememberPage('local');
  const before = windowNames();
  await startInWindow('local', COMMAND);
  await waitFor(
    'the pod picker to fill',
    async () => {
      if ((await dialogOf('local')) !== undefined) {
        await answerDialog('local', 'Got It');
      }
      return (
        (await quickPickOf('local')) !== undefined &&
        (await quickPickRows('local')).length > 0
      );
    },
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
  const windows = windowNames().filter(name => !before.includes(name));
  opened.push(...windows);
  const [window = ''] = windows;
  await waitFor(
    'the pod window to connect',
    async () => (await windowState(window)).remoteName === 'k8s-container',
    300_000,
  );
  return {
    placeholder: picker?.placeholder,
    rows: rows.map(entry => [entry.label, entry.description]),
    windows,
  };
}

/** Leaves the local window with no picker open, and closes the windows in `opened`. */
export async function closePodWindows(
  opened: readonly string[],
): Promise<void> {
  await pressEscape('local').catch(() => undefined);
  for (const name of opened) {
    await closeWindow(name).catch(() => undefined);
  }
}
