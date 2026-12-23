/**
 * @fileoverview The Kubernetes attach command with the Docker daemon unreachable (F-0202 AC-38): the pod picker opens
 * and no dialog of the daemon-down feature shows, because the command runs no Docker check.
 */

import {deepStrictEqual} from 'node:assert';
import {K8S_POD} from '../../../tools/acceptance-launches.ts';
import {startInWindow} from '../windows/harness.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {standInDocker, type DockerStandIn} from '../windows/docker-stand-in.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  quickPickOf,
  rememberPage,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.attachToK8sContainer';

describe('the Kubernetes attach command with the Docker daemon down (card #5610)', function () {
  this.timeout(600_000);

  let docker: DockerStandIn;

  before(() => rememberPage('local'));

  beforeEach(async () => {
    docker = standInDocker('k8s-down');
    docker.steer({down: ''});
    await setUserSetting('dev.containers.dockerPath', docker.program);
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    docker.remove();
  });

  it('F-0202 AC-38 (c5610-k8s-down): with the daemon down, accepting the attach confirmation opens the pod picker and no dialog of this feature shows', async () => {
    await startInWindow('local', COMMAND);
    const dialogs: string[] = [];
    const deadline = Date.now() + 120_000;
    let picker = await quickPickOf('local');
    while (
      !(picker?.items.includes(K8S_POD.name) ?? false) &&
      Date.now() < deadline
    ) {
      const shown = await dialogOf('local');
      if (shown?.message.startsWith('Attaching to a container') === true) {
        await answerDialog('local', 'Got It');
      } else if (shown !== undefined) {
        dialogs.push(`${shown.message}: ${shown.details}`);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 50));
      picker = await quickPickOf('local');
    }
    const later = await dialogOf('local');
    if (later !== undefined) {
      dialogs.push(`${later.message}: ${later.details}`);
    }
    deepStrictEqual(
      {picker: picker?.items.includes(K8S_POD.name) ?? false, dialogs},
      {picker: true, dialogs: []},
    );
  });
});
