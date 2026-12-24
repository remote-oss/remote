/**
 * @fileoverview Clone Repository in Container Volume on a repository whose configuration names no Compose file (card
 * #6013, F-0413 AC-67): the list in the clone's own `.env`, split on its `COMPOSE_PATH_SEPARATOR` or unquoted, gives the
 * files the project is started from, in the bootstrap container that runs `up`.
 */

import {deepStrictEqual} from 'node:assert';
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
import {waitFor} from '../windows/harness.ts';
import {dialogOf, pressEscape} from '../windows/renderer.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {removeClone, startClone} from './volume-clones.ts';

/** The repository of the row with a separator, and the one with a quoted list: the folder under `/workspaces`, the window and the project. */
const SEPARATED = 'c6013-separator';
const QUOTED = 'c6013-quoted-file';

/** The files of a repository whose configuration names no Compose file, and whose `.env` holds `envLines`. */
function filesOf(name: string, envLines: readonly string[]) {
  return {
    '.devcontainer/devcontainer.json': JSON.stringify({
      name,
      dockerComposeFile: [],
      service: 'app',
      workspaceFolder: `/workspaces/${name}`,
    }),
    '.env': `${envLines.join('\n')}\n`,
    'docker-compose.yml': `services:\n${serviceLines('app').join('\n')}\n`,
    'alt-override.yml': variableOverride('alt'),
  };
}

describe('Clone Repository in Container Volume with a Compose list in the clone’s .env (card #6013, F-0413)', function () {
  this.timeout(2_400_000);
  let served: ServedRepositories;

  before(async () => {
    served = await startServedRepositories('compose-env', [
      {
        name: SEPARATED,
        files: filesOf(SEPARATED, [
          'COMPOSE_PATH_SEPARATOR=,',
          'COMPOSE_FILE=docker-compose.yml,alt-override.yml',
        ]),
      },
      {
        name: QUOTED,
        files: filesOf(QUOTED, [
          'COMPOSE_FILE="docker-compose.yml:alt-override.yml"',
        ]),
      },
    ]);
    await removeClone(served.urlOf(SEPARATED));
    await removeClone(served.urlOf(QUOTED));
  });

  // A row closes its windows at its end; one that fails before then would leave them for the rows after it.
  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
    await removeComposeContainers();
    await removeClone(served.urlOf(SEPARATED));
    await removeClone(served.urlOf(QUOTED));
  });

  after(async () => {
    await served.stop();
  });

  /**
   * Clones `name` and gives what its `app` container holds of `C5897_VAR` and the files its project was started from; with
   * no container, nothing, so a failed clone is a value to compare.
   */
  async function projectOfClone(name: string) {
    await startClone(served.urlOf(name));
    await waitFor(
      'the container of the clone or a dialog',
      async () =>
        (await serviceContainerOf(name, 'app')) !== '' ||
        (await dialogOf(name).catch(() => undefined)) !== undefined,
      900_000,
    ).catch(() => undefined);
    return variableAndFilesOf(await serviceContainerOf(name, 'app'));
  }

  it('F-0413 AC-67 (c6013-separator): a clone whose .env sets COMPOSE_PATH_SEPARATOR and a COMPOSE_FILE that uses it, with a configuration that names no compose file, starts the project from docker-compose.yml, alt-override.yml and the generated file in that order', async () => {
    deepStrictEqual(await projectOfClone(SEPARATED), {
      variable: 'alt',
      files: ['docker-compose.yml', 'alt-override.yml', '(generated)'],
    });
  });

  it('F-0413 AC-67 (c6013-quoted-file): a clone whose .env sets a quoted COMPOSE_FILE with no separator starts the project from the same files in the same order', async () => {
    deepStrictEqual(await projectOfClone(QUOTED), {
      variable: 'alt',
      files: ['docker-compose.yml', 'alt-override.yml', '(generated)'],
    });
  });
});
