/**
 * @fileoverview F-0413 AC-9's process-environment half (card #5850): the launch's editor starts with
 * `COMPOSE_PROJECT_NAME` in its own environment, and that value names the project over a `.env` beside the compose
 * file and over the file's top-level `name:`.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow} from '../windows/harness.ts';
import {
  composeFolder,
  openedCompose,
  removeComposeContainers,
} from '../windows/compose-support.ts';

describe('what names a Compose project when the editor’s environment sets it (card #5850)', function () {
  this.timeout(900_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-9 (c5850-name-sources): a process-level COMPOSE_PROJECT_NAME wins over the .env beside the compose file and over its top-level name', async () => {
    const folder = composeFolder({
      name: 'c5850-name-sources',
      place: 'devcontainer',
      headLines: ['name: fromname'],
      composeEnv: 'COMPOSE_PROJECT_NAME=fromenv\n',
    });
    const {name, project} = await openedCompose(folder);
    await closeWindow(name);
    deepStrictEqual(project, 'c5850-process');
  });
});
