/**
 * @fileoverview The hash part of the `vsc-` tag of an image built for a folder of an SSH host (F-0412 AC-35, the
 * Remote-SSH half): it is the SHA-256 of the folder's path on the host, which is the engine's own file system.
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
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
  variable,
  waitFor,
} from '../windows/harness.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The window, and the folder of the host it opens. */
const NAME = 'c35-ssh-tag';
const FOLDER = `/home/engine/${NAME}`;

describe('The vsc- tag of an image built for a folder of an SSH host (F-0412 AC-35, Remote-SSH half)', function () {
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

  it('F-0412 AC-35 (c35-ssh-tag): for a Remote-SSH window on folder Q of the host, a Dockerfile configuration is built under a vsc- tag whose hash part is the SHA-256 of Q (the clause for a local folder is i35)', async () => {
    const run = variable('HARNESS_RUN_ID');
    await engineHost().inHost('rm', '-rf', FOLDER);
    await engineHost().inHost('mkdir', '-p', `${FOLDER}/.devcontainer`);
    const files: Array<[string, string]> = [
      [
        'devcontainer.json',
        JSON.stringify({
          name: 'Ssh Tag',
          build: {dockerfile: 'Dockerfile'},
          runArgs: runLabelArguments(),
        }),
      ],
      ['Dockerfile', `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n`],
    ];
    for (const [file, text] of files) {
      await engineHost().inHost(
        'sh',
        '-c',
        `printf '%s' '${text.replaceAll("'", "'\\''")}' > ${FOLDER}/.devcontainer/${file}`,
      );
    }
    await engineHost().open(NAME);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(NAME, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      await inWindow(NAME, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
      await connectedToContainer(NAME, 900_000);
      const [containerId = ''] = (
        await engineHost().inHost(
          'docker',
          'ps',
          '-q',
          '--filter',
          `label=remote-oss.acceptance.run=${run}`,
        )
      )
        .split('\n')
        .filter(line => line !== '');
      const imageTag = (
        await engineHost().inHost(
          'docker',
          'inspect',
          '-f',
          '{{.Config.Image}}',
          containerId,
        )
      ).trim();
      deepStrictEqual(
        imageTag.replace(/-uid$/, ''),
        `vsc-${NAME}-${createHash('sha256').update(`${FOLDER}x`).digest('hex')}`,
      );
    } finally {
      await closeWindow(NAME).catch(() => undefined);
      await engineHost()
        .inHost(
          'sh',
          '-c',
          `docker rm -f $(docker ps -aq --filter label=remote-oss.acceptance.run=${run}); rm -rf ${FOLDER}`,
        )
        .catch(() => undefined);
    }
  });
});
