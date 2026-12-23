/**
 * @fileoverview F-0413 AC-65 and AC-66: an empty `runServices` and an empty `dockerComposeFile` (card #5866).
 */

import {deepStrictEqual} from 'node:assert';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainersOf,
  reopenStarted,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  answerDialog,
  connectedIndicator,
  dialogOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  composeContainersOfRun,
  composeFolder,
  dockerRun,
  newestOverridePath,
  openedCompose,
  removeComposeContainers,
  runningServicesOf,
  serviceLines,
} from '../windows/compose-support.ts';
import {coreButtons} from '../windows/platform-forms.ts';

/** How long the containers of a closed window may take to show their exit, in milliseconds. */
const EXIT_MILLISECONDS = 30_000;

/** The generic dialog of a setup that fails (F-0410's). */
const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** Each service of Compose project `project` with the exit status its container shows, as `<service> <status>`, sorted. */
async function exitsOf(project: string): Promise<string[]> {
  return (
    await dockerRun(
      'ps',
      '--all',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--format',
      '{{.Label "com.docker.compose.service"}} {{.Status}}',
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.replace(/\).*/, ')'))
    .sort();
}

describe('an empty runServices and an empty dockerComposeFile (card #5866, F-0413)', function () {
  this.timeout(600_000);

  afterEach(removeComposeContainers);

  it('F-0413 AC-65 (c5866-run-services-empty): an empty runServices starts both services with no dialog, and both show Exited (137) within 30 seconds of the window closing', async () => {
    const window = await openedCompose(
      composeFolder({
        name: 'c5866-run-services-empty',
        place: 'devcontainer',
        configuration: {runServices: []},
      }),
    );
    const running = await runningServicesOf(window.project);
    const dialog = await dialogOf(window.name);
    await closeWindow(window.name);
    await waitFor(
      'both services to show their exit',
      async () =>
        (await exitsOf(window.project)).every(each => each.endsWith('(137)')),
      EXIT_MILLISECONDS,
    ).catch(() => undefined);
    deepStrictEqual(
      [running, dialog, await exitsOf(window.project)],
      [['app', 'db'], undefined, ['app Exited (137)', 'db Exited (137)']],
    );
  });

  it('F-0413 AC-66 (c5866-compose-files-empty): an empty dockerComposeFile with the compose file only in .devcontainer gives the generic dialog and no container, and after a docker-compose.yml is added Retry connects with it first in the project’s config files', async () => {
    const name = 'c5866-compose-files-empty';
    const folder = composeFolder({
      name,
      place: 'devcontainer',
      configuration: {dockerComposeFile: []},
    });
    const window = await openFolderWindow(folder);
    try {
      await reopenStarted(window);
      const dialog = await waitForDialog(window, 90_000);
      const containers = [
        ...(await devContainersOf(folder)),
        ...(await composeContainersOfRun()),
      ];
      const rootFile = path.join(folder, 'docker-compose.yml');
      writeFileSync(
        rootFile,
        [
          'services:',
          ...serviceLines('app', [
            '    volumes:',
            `      - ".:/workspaces/${name}"`,
          ]),
          ...serviceLines('db'),
          '',
        ].join('\n'),
      );
      await answerDialog(window, 'Retry');
      const created = await waitFor(
        'the container of the folder',
        async () => (await devContainersOf(folder)).length > 0,
        300_000,
      ).then(
        () => true,
        () => false,
      );
      const connected =
        created &&
        (await connectedIndicator(window).then(
          () => true,
          () => false,
        ));
      const [containerId] = await devContainersOf(folder);
      deepStrictEqual(
        [
          [dialog.details, dialog.buttons],
          containers,
          connected,
          containerId === undefined
            ? []
            : (
                await dockerRun(
                  'inspect',
                  '--format',
                  '{{index .Config.Labels "com.docker.compose.project.config_files"}}',
                  containerId,
                )
              ).split(','),
        ],
        [
          [
            GENERIC_DIALOG,
            coreButtons([
              'Edit devcontainer.json Locally',
              'More Actions...',
              'Retry',
            ]),
          ],
          [],
          true,
          [rootFile, newestOverridePath()],
        ],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
