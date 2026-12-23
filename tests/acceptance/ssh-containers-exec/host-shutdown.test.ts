/**
 * @fileoverview The shutdown helper on the SSH host (card #5665, F-0417 AC-29, AC-31, AC-32): a window whose container
 * runs on the engine of an SSH host stops that container, on that host, once the window closes, and leaves it running
 * when the configuration says shutdownAction none. F-0417 AC-29, an SSH host that is the runner itself, has no row:
 * its row is card #5736, which needs an sshd on the runner; AC-31's row is the nearest proof.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  inWindow,
  runLabelArguments,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {hostLines} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';
const STOPPED_MILLISECONDS = 30_000;
const STILL_UP_MILLISECONDS = 40_000;

describe('The shutdown helper on the SSH host stops the host’s container when the window closes (card #5665)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    await host.holdsDevContainerImage();
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  /** The host folder of window `name`. */
  function folderOf(name: string): string {
    return `/home/engine/${name}`;
  }

  /** Opens window `name` on a folder of the host whose configuration has `extra`, reopens it in the container and waits for it. */
  async function containerWindow(
    name: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const folder = folderOf(name);
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    const text = JSON.stringify({
      name,
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      ...extra,
    });
    await engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '${text}' > ${folder}/.devcontainer/devcontainer.json`,
    );
    await engineHost().open(name);
    await waitFor(
      'the window to read its folder',
      () =>
        inWindow(name, 'acceptance.agent.statFolder').then(
          () => true,
          () => false,
        ),
      240_000,
    );
    await startInWindow(name, 'remote-containers.reopenInContainer');
    await connectedToContainer(name, 900_000);
  }

  /** The states the host's engine gives the containers of window `name`'s folder. */
  function statesOf(name: string): Promise<string[]> {
    return hostLines(
      engineHost(),
      'ps',
      '-a',
      '--filter',
      `label=devcontainer.local_folder=${folderOf(name)}`,
      '--format',
      '{{.State}}',
    );
  }

  it('F-0417 AC-31 (c5665-host-stop): closing the window stops the container on the SSH host within thirty seconds', async () => {
    const name = 'c5665-host-stop';
    await containerWindow(name, {});
    const before = await statesOf(name);
    await closeWindow(name);
    await waitFor(
      'the host’s container to be Exited',
      async () => (await statesOf(name)).every(state => state === 'exited'),
      STOPPED_MILLISECONDS,
    );
    deepStrictEqual([before, await statesOf(name)], [['running'], ['exited']]);
  });

  it('F-0417 AC-32 (c5665-host-none): with shutdownAction none the container is still Up forty seconds after the window closed', async () => {
    const name = 'c5665-host-none';
    await containerWindow(name, {shutdownAction: 'none'});
    await closeWindow(name);
    await new Promise(resolve => setTimeout(resolve, STILL_UP_MILLISECONDS));
    deepStrictEqual(await statesOf(name), ['running']);
  });
});
