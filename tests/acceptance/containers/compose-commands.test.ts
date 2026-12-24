/**
 * @fileoverview What a Compose service keeps of its own: a postgres image's command, user and image, and a compose
 * command's lifetime (F-0413 AC-43 and AC-60).
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, variable, waitFor} from '../windows/harness.ts';
import {
  composeFolder,
  derivedImagesOf,
  dockerRun,
  openedCompose,
  printedIn,
  removeComposeContainers,
  runLabels,
  serviceLines,
} from '../windows/compose-support.ts';

const POSTGRES = 'postgres:16-alpine';

/** A compose file whose `app` is `appLines` below its name, with the workspace volume and the run's labels, and a `db`. */
function composeTextOf(name: string, appLines: readonly string[]): string {
  return [
    'services:',
    '  app:',
    ...appLines,
    '    volumes:',
    `      - "..:/workspaces/${name}"`,
    '    labels:',
    runLabels(),
    ...serviceLines('db'),
    '',
  ].join('\n');
}

/** The state `docker inspect` gives container `containerId`. */
function statusOf(containerId: string): Promise<string> {
  return dockerRun('inspect', '-f', '{{.State.Status}}', containerId);
}

describe('what a Compose service keeps of its own (card #5869)', function () {
  this.timeout(300_000);

  before(async function () {
    this.timeout(300_000);
    await dockerRun('pull', POSTGRES);
  });

  afterEach(async () => {
    await removeComposeContainers();
  });

  it('F-0413 AC-43, AC-60 (c5869-postgres): a postgres service with no overrideCommand keeps its server running and accepting connections, and runs from its own image with no derived one built', async () => {
    const folderName = 'c5869-postgres';
    const folder = composeFolder({
      name: folderName,
      place: 'devcontainer',
      composeText: composeTextOf(folderName, [
        `    image: ${POSTGRES}`,
        '    environment:',
        '      - POSTGRES_PASSWORD=c5869',
      ]),
    });
    const {name, containerId} = await openedCompose(folder);
    try {
      let ready = '';
      await waitFor(
        'the database to accept connections',
        async () => {
          ready = await printedIn(
            containerId,
            'pg_isready 2>&1; echo "exit=$?"',
          );
          return ready.includes('exit=0');
        },
        60_000,
      ).catch(() => undefined);
      const processes = await dockerRun('top', containerId);
      deepStrictEqual(
        {
          accepting: ready.includes('accepting connections'),
          exitZero: ready.includes('exit=0'),
          postgresProcess: processes.includes('postgres'),
          image: await dockerRun(
            'inspect',
            '-f',
            '{{.Config.Image}}',
            containerId,
          ),
          imageUser: await dockerRun(
            'image',
            'inspect',
            '-f',
            '{{.Config.User}}',
            POSTGRES,
          ),
          derivedImages: await derivedImagesOf(folderName),
        },
        {
          accepting: true,
          exitZero: true,
          postgresProcess: true,
          image: POSTGRES,
          imageUser: '',
          derivedImages: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0413 AC-43 (c5869-own-command): a service with its own command and no overrideCommand runs it, and the container lives as long as it does', async () => {
    const folderName = 'c5869-own-command';
    const folder = composeFolder({
      name: folderName,
      place: 'devcontainer',
      composeText: composeTextOf(folderName, [
        `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
        '    command: ["sh", "-c", "sleep 25"]',
      ]),
    });
    const {name, containerId} = await openedCompose(folder);
    try {
      const processes = await dockerRun('top', containerId);
      await waitFor(
        'the container to exit with its command',
        async () => (await statusOf(containerId)) === 'exited',
        60_000,
      ).catch(() => undefined);
      deepStrictEqual(
        {
          runsItsCommand: processes.includes('sleep 25'),
          status: await statusOf(containerId),
        },
        {runsItsCommand: true, status: 'exited'},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });
});
