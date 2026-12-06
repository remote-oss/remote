/**
 * @fileoverview The Kubernetes attach command in a namespace that holds no pod (F-0604 7.E2): "No pods found." with
 * Cancel and Show Log, and no second Cancel of the editor's own.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {
  KUBERNETES_FOLDER,
  K8S_POD,
} from '../../../tools/acceptance-launches.ts';
import {startInWindow, variable} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  quickPickOf,
  rememberPage,
} from '../windows/renderer.ts';

/** The namespace the row makes and the command that attaches to a pod. */
const EMPTY_NAMESPACE = 'no-pods';
const COMMAND = 'remote-containers.attachToK8sContainer';

/** The run's own `kubectl` called with `parameters` against the run's cluster. */
function kubectl(...parameters: string[]): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), KUBERNETES_FOLDER);
  return execFileSync(path.join(folder, 'bin', 'kubectl'), parameters, {
    env: {...process.env, KUBECONFIG: path.join(folder, 'kubeconfig')},
  }).toString();
}

describe('the Kubernetes attach command in a namespace with no pods (card #4235)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    kubectl(
      'config',
      'set-context',
      '--current',
      `--namespace=${K8S_POD.namespace}`,
    );
    kubectl('delete', 'namespace', EMPTY_NAMESPACE, '--ignore-not-found');
  });

  it('F-0604 AC-5 (c4235-no-pods): an empty namespace shows "No pods found." with exactly Cancel and Show Log, and no pod picker is shown at any time', async () => {
    kubectl('create', 'namespace', EMPTY_NAMESPACE);
    kubectl(
      'config',
      'set-context',
      '--current',
      `--namespace=${EMPTY_NAMESPACE}`,
    );
    await startInWindow('local', COMMAND);
    const pickers: unknown[] = [];
    const deadline = Date.now() + 120_000;
    let shown = await dialogOf('local');
    while (shown?.details !== 'No pods found.' && Date.now() < deadline) {
      pickers.push(await quickPickOf('local'));
      if (shown?.message.startsWith('Attaching to a container') === true) {
        await answerDialog('local', 'Got It');
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      shown = await dialogOf('local');
    }
    pickers.push(await quickPickOf('local'));
    await answerDialog('local', 'Cancel');
    deepStrictEqual(
      [
        shown?.message,
        shown?.details,
        shown?.buttons,
        pickers.every(picker => picker === undefined),
        await dialogOf('local'),
      ],
      ['', 'No pods found.', ['Cancel', 'Show Log'], true, undefined],
    );
  });
});
