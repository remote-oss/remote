/**
 * @fileoverview Clone Repository in Container Volume on a repository whose configuration is an external one that names
 * no Compose file (card #6013, F-0413 6.4a step 5): the files are looked for in the clone's own folder in the volume,
 * never in the folder of the external configuration, and a clone that holds none is the failure of any clone with a
 * missing Compose file, with no bootstrap container left.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  type ServedRepositories,
  startServedRepositories,
} from '../windows/broken-repository.ts';
import {
  removeComposeContainers,
  serviceContainerOf,
  serviceLines,
  variableAndFilesOf,
  variableOverride,
} from '../windows/compose-support.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {variable, waitFor} from '../windows/harness.ts';
import {
  dialogOf,
  pressEscape,
  waitForDialogReading,
} from '../windows/renderer.ts';
import {mirroredPathsOf} from '../../../packages/remote-containers/src/config/mirrored-paths.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {bootstrapContainers, removeClone, startClone} from './volume-clones.ts';

/** The setting that names the roots of the external configurations. */
const ROOTS = 'dev.containers.repositoryConfigurationPaths';

/** The repository whose own folder holds the Compose file, and the one that holds none: the folder under `/workspaces`, the window and the project. */
const WITH_FILE = 'c6013-external-file';
const WITHOUT_FILE = 'c6013-external-none';

/** The owner part of each repository's path, which the external configuration's folder is found by. */
const OWNER = 'c6013-owner';

/** The external configuration: no Compose file named, one service. */
function configurationOf(name: string): string {
  return JSON.stringify({
    name,
    dockerComposeFile: [],
    service: 'app',
    workspaceFolder: `/workspaces/${name}`,
  });
}

/** The Compose file of the clone: the service sets `C5897_VAR` to `repository`. */
function repositoryCompose(): string {
  return `services:\n${serviceLines('app', ['    environment:', '      - C5897_VAR=repository']).join('\n')}\n`;
}

describe('Clone Repository in Container Volume with an external configuration that names no Compose file (card #6013, F-0413)', function () {
  this.timeout(2_400_000);
  let served: ServedRepositories;
  let root = '';

  before(async () => {
    served = await startServedRepositories('compose-external', [
      {
        name: `${OWNER}/${WITH_FILE}`,
        files: {'docker-compose.yml': repositoryCompose()},
      },
      {
        name: `${OWNER}/${WITHOUT_FILE}`,
        files: {'README.md': 'no compose file here\n'},
      },
    ]);
    root = path.join(variable('HARNESS_RUN_FOLDER'), 'c6013-external-root');
    rmSync(root, {recursive: true, force: true});
    for (const name of [WITH_FILE, WITHOUT_FILE]) {
      const [relative = ''] = mirroredPathsOf(served.urlOf(`${OWNER}/${name}`));
      const folder = path.join(root, relative, '.devcontainer');
      mkdirSync(folder, {recursive: true});
      writeFileSync(
        path.join(folder, 'devcontainer.json'),
        configurationOf(name),
      );
      // The external folder's own Compose file, which the clone must never be started from.
      writeFileSync(
        path.join(folder, 'docker-compose.yml'),
        `services:\n${serviceLines('app', ['    environment:', '      - C5897_VAR=external']).join('\n')}\n`,
      );
      writeFileSync(
        path.join(folder, 'alt-override.yml'),
        variableOverride('external'),
      );
    }
    await setUserSetting(ROOTS, [root]);
  });

  // A row closes its windows at its end; one that fails before then would leave them for the rows after it.
  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
    await removeComposeContainers();
    for (const name of [WITH_FILE, WITHOUT_FILE]) {
      await removeClone(served.urlOf(`${OWNER}/${name}`));
    }
  });

  after(async () => {
    await setUserSetting(ROOTS, undefined);
    await served.stop();
    rmSync(root, {recursive: true, force: true});
  });

  it('F-0413 AC-67 (c6013-external-file): a clone with an external configuration that names no Compose file is started from the docker-compose.yml of the clone’s own folder, and not from the external configuration’s folder', async () => {
    await startClone(served.urlOf(`${OWNER}/${WITH_FILE}`));
    await waitFor(
      'the container of the clone or a dialog',
      async () =>
        (await serviceContainerOf(WITH_FILE, 'app')) !== '' ||
        (await dialogOf(WITH_FILE).catch(() => undefined)) !== undefined,
      900_000,
    ).catch(() => undefined);
    deepStrictEqual(
      await variableAndFilesOf(await serviceContainerOf(WITH_FILE, 'app')),
      {
        variable: 'repository',
        files: ['docker-compose.yml', '(generated)'],
      },
    );
  });

  it('F-0413 AC-67 (c6013-external-none): a clone with such a configuration and no Compose file of its own shows the clone flow’s failure dialog and leaves no bootstrap container', async () => {
    await startClone(served.urlOf(`${OWNER}/${WITHOUT_FILE}`));
    const dialog = await waitForDialogReading(WITHOUT_FILE, 900_000).catch(
      () => undefined,
    );
    deepStrictEqual(
      {
        buttons: dialog?.buttons,
        bootstrap: await bootstrapContainers(),
      },
      {buttons: cloneFailureButtons(), bootstrap: []},
    );
  });
});
