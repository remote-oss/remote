/**
 * @fileoverview F-0413 AC-67's process-environment half (card #5897): the launch's editor starts with `COMPOSE_FILE` in
 * its own environment, and that list decides the files of a configuration with an empty `dockerComposeFile`, over the
 * workspace's `.env`.
 */

import {deepStrictEqual} from 'node:assert';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {closeWindow} from '../windows/harness.ts';
import {
  composeFolder,
  openedCompose,
  removeComposeContainers,
  variableAndFilesOf,
  variableOverride,
} from '../windows/compose-support.ts';

describe('what decides the files of a Compose project when the editor’s environment sets COMPOSE_FILE (card #5897)', function () {
  this.timeout(900_000);

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-67 (c5897-compose-file-process): a COMPOSE_FILE of the editor’s own environment wins over the workspace’s .env and its docker-compose.override.yml', async () => {
    const folder = composeFolder({
      name: 'c5897-compose-file-process',
      place: 'workspace',
      configuration: {dockerComposeFile: []},
    });
    writeFileSync(
      path.join(folder, 'docker-compose.override.yml'),
      variableOverride('override'),
    );
    writeFileSync(
      path.join(folder, 'alt-override.yml'),
      variableOverride('alt'),
    );
    writeFileSync(
      path.join(folder, 'proc-override.yml'),
      variableOverride('proc'),
    );
    writeFileSync(
      path.join(folder, '.env'),
      `COMPOSE_FILE=${['docker-compose.yml', 'alt-override.yml'].join(path.delimiter)}\n`,
    );
    const {name, containerId} = await openedCompose(folder);
    try {
      deepStrictEqual(await variableAndFilesOf(containerId), {
        variable: 'proc',
        files: ['docker-compose.yml', 'proc-override.yml', '(generated)'],
      });
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
