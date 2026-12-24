/**
 * @fileoverview A Compose start that a foreign container blocks (F-0413 AC-58, AC-64): a container name held by a
 * container of another project, and a fixed host port held by the same compose file running by hand under another
 * project.
 */

import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {closeWindow, containersLog, reopenStarted} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {waitForDialog} from '../windows/renderer.ts';
import {forbiddenShown} from '../windows/compose-forbidden.ts';
import {
  composeFolder,
  containerNamesOf,
  docker,
  removeComposeContainers,
  runningServicesOf,
  serviceContainerOf,
  serviceLines,
} from '../windows/compose-support.ts';

/** The generic dialog of a setup that fails (F-0410's). */
const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** The detail of the dialog of a start that fails because a host port is taken (S019). */
const PORT_IN_USE =
  'A port the container is setup to bind to is already in use. See the Dev Containers terminal for details.';

/** The host port that AC-64 names. */
const FIXED_PORT = 18413;

describe('a Compose start that a foreign container blocks (F-0413 7.E13, 6.6)', function () {
  this.timeout(600_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  /** The compose file of the services `app`, with `extra` lines, and `db`, which mount the workspace as the default folder's do. */
  function composeOf(name: string, extra: readonly string[]): string {
    return [
      'services:',
      ...serviceLines('app', [
        '    volumes:',
        `      - "..:/workspaces/${name}"`,
        ...extra,
      ]),
      ...serviceLines('db'),
      '',
    ].join('\n');
  }

  /**
   * Opens `folder` in its container, reads the text of the dialog the start ends in and whether a forbidden text is
   * shown, and closes the window.
   */
  async function failedStart(
    folder: string,
  ): Promise<{text: string; forbidden: boolean}> {
    const name = await openFolderWindow(folder);
    try {
      const mark = containersLog().length;
      await reopenStarted(name);
      const dialog = await waitForDialog(name, 180_000);
      return {
        text: [dialog.message, dialog.details]
          .filter(line => line !== '')
          .join(' | '),
        forbidden: await forbiddenShown(name, mark, dialog),
      };
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  }

  /** Opens `folder` in its container, reads the text of the dialog the start ends in, and closes the window. */
  async function failedText(folder: string): Promise<string> {
    return (await failedStart(folder)).text;
  }

  it('F-0413 AC-58 (c5867-name-held): a container_name that a container of another Compose project holds ends in the generic dialog, with no container of the project and the holder still running', async () => {
    const name = 'c5867-name-held';
    const project = `${name}_devcontainer`;
    const holder = 'c5867-fixed';
    const other = 'c5867-other';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeOf(name, [`    container_name: ${holder}`]),
    });
    const file = path.join(folder, '.devcontainer', 'docker-compose.yml');
    await docker('compose', '-p', other, '-f', file, 'up', '--detach');
    try {
      const {text, forbidden} = await failedStart(folder);
      deepStrictEqual(
        {
          text,
          forbidden,
          projectContainers: await containerNamesOf(project),
          holder: await docker('inspect', '-f', '{{.State.Status}}', holder),
          holderProject: await docker(
            'inspect',
            '-f',
            '{{index .Config.Labels "com.docker.compose.project"}}',
            holder,
          ),
        },
        {
          text: GENERIC_DIALOG,
          forbidden: false,
          projectContainers: [],
          holder: 'running',
          holderProject: other,
        },
      );
    } finally {
      await docker('compose', '-p', other, '-f', file, 'down');
    }
  });

  it('F-0413 AC-64 (c5867-port-held): a fixed host port that the same compose file holds under another project ends in the dialog whose detail is S019, with the app of the project Created and both foreign containers Up', async () => {
    const name = 'c5867-port-held';
    const project = `${name}_devcontainer`;
    const foreign = 'c5867-foreign';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      composeText: composeOf(name, [
        '    ports:',
        `      - "${String(FIXED_PORT)}:80"`,
      ]),
    });
    const file = path.join(folder, '.devcontainer', 'docker-compose.yml');
    await docker('compose', '-p', foreign, '-f', file, 'up', '--detach');
    try {
      const text = await failedText(folder);
      const appContainer = await serviceContainerOf(project, 'app');
      deepStrictEqual(
        {
          text,
          appStatus: await docker(
            'inspect',
            '-f',
            '{{.State.Status}}',
            appContainer,
          ),
          foreign: await runningServicesOf(foreign),
        },
        {text: PORT_IN_USE, appStatus: 'created', foreign: ['app', 'db']},
      );
    } finally {
      await docker('compose', '-p', foreign, '-f', file, 'down');
    }
  });
});
