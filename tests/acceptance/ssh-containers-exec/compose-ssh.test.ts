/**
 * @fileoverview VS-1's Compose fixture reopened from a window on an SSH host (card #6023, F-0413 AC-49): the window's
 * title and indicator carry the host, the project, its two services and its labels are those of a local run, and the
 * generated override file the CLI hands the engine lies under the SSH user's temporary folder on the host.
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
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  statusItem,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {hostLines} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

/** The host folder of the fixture, which also names its Compose project. */
const FOLDER = 'c6023-ssh-compose';

/** The SSH login user of the engine host, whose temporary folder holds the generated file. */
const LOGIN_USER = 'engine';

/** The label the engine puts on a container with the Compose project it belongs to. */
const PROJECT_LABEL = 'com.docker.compose.project';

/** VS-1: a service with a bind mount and a keep-alive command, and one with a named volume. */
function composeFileOf(image: string): string {
  return [
    'services:',
    '  app:',
    `    image: ${image}`,
    '    command: sleep infinity',
    '    volumes:',
    `      - .:/workspaces/${FOLDER}:cached`,
    '  db:',
    `    image: ${image}`,
    '    command: sleep infinity',
    '    volumes:',
    '      - data:/data',
    'volumes:',
    '  data: {}',
    '',
  ].join('\n');
}

describe('VS-1’s Compose configuration reopened from a window on an SSH host (card #6023)', function () {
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

  /** Writes `content` to `file` on the host. */
  function writeOnHost(file: string, content: string): Promise<string> {
    return engineHost().inHost(
      'sh',
      '-c',
      `printf '%s' '${content}' > ${file}`,
    );
  }

  /**
   * What the window's remote indicator says once it names the host, or what it says after a minute: its label, its
   * accessible label and its hover, since core cuts a long label short with an ellipsis.
   */
  async function indicatorReading(suffix: string): Promise<string> {
    const deadline = Date.now() + 60_000;
    let reading: string;
    do {
      const item = await statusItem(FOLDER, 'status.host').catch(
        () => undefined,
      );
      reading =
        item === undefined
          ? ''
          : `${item.text} ${item.ariaLabel} ${item.hover}`;
      if (reading.includes(suffix)) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    } while (Date.now() < deadline);
    return reading;
  }

  /** The labels of one container of the project's service `service`, as the engine prints them. */
  async function labelOf(service: string, label: string): Promise<string> {
    const [container = ''] = await hostLines(
      engineHost(),
      'ps',
      '-q',
      '--filter',
      `label=${PROJECT_LABEL}=${FOLDER}`,
      '--filter',
      `label=com.docker.compose.service=${service}`,
    );
    return container === ''
      ? ''
      : engineHost().inHost(
          'docker',
          'inspect',
          '-f',
          `{{index .Config.Labels "${label}"}}`,
          container,
        );
  }

  it('F-0413 AC-49 (c6023-ssh-compose): VS-1 opened over SSH and reopened in the container shows the host in its title and indicator, runs its two services under the folder’s project with the local labels, and keeps its generated file under the SSH user’s /tmp/devcontainercli folder on the host', async () => {
    const folder = `/home/${LOGIN_USER}/${FOLDER}`;
    await engineHost().inHost('rm', '-rf', folder);
    await engineHost().inHost('mkdir', '-p', `${folder}/.devcontainer`);
    await writeOnHost(
      `${folder}/docker-compose.yml`,
      composeFileOf(variable('HARNESS_DEVCONTAINER_IMAGE')),
    );
    await writeOnHost(
      `${folder}/.devcontainer/devcontainer.json`,
      JSON.stringify({
        name: FOLDER,
        dockerComposeFile: '../docker-compose.yml',
        service: 'app',
        workspaceFolder: `/workspaces/${FOLDER}`,
      }),
    );
    await engineHost().open(FOLDER);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(FOLDER, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        240_000,
      );
      await startInWindow(FOLDER, 'remote-containers.reopenInContainer');
      // A value, so that a window that never connects fails the comparison and not a thrown wait.
      const connected = await connectedToContainer(FOLDER, 900_000).then(
        () => true,
        () => false,
      );
      const suffix = `@ ${engineHost().alias}`;
      const indicator = await indicatorReading(suffix);
      const title = withoutAdministratorMark(
        await windowTitle(FOLDER).catch(() => ''),
      );
      const services = await hostLines(
        engineHost(),
        'ps',
        '--filter',
        `label=${PROJECT_LABEL}=${FOLDER}`,
        '--format',
        '{{.Label "com.docker.compose.service"}} {{.State}}',
      );
      const configFiles = (
        await labelOf('app', 'com.docker.compose.project.config_files')
      )
        .trim()
        .split(',');
      deepStrictEqual(
        {
          connected,
          titleHost: title.includes(suffix),
          indicatorHost: indicator.includes(suffix),
          services: services.sort(),
          appFolder: (await labelOf('app', 'devcontainer.local_folder')).trim(),
          dbFolder: (await labelOf('db', 'devcontainer.local_folder')).trim(),
          generated: configFiles
            .at(-1)
            ?.startsWith(`/tmp/devcontainercli-${LOGIN_USER}/docker-compose/`),
        },
        {
          connected: true,
          titleHost: true,
          indicatorHost: true,
          services: ['app running', 'db running'],
          appFolder: folder,
          dbFolder: '',
          generated: true,
        },
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
      await engineHost()
        .inHost('docker', 'compose', '-p', FOLDER, 'down', '-v')
        .catch(() => undefined);
    }
  });
});
