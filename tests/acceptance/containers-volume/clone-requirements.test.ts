/**
 * @fileoverview Clone Repository in Container Volume for a repository whose configuration asks for more than the
 * daemon has, and the rebuild of its container (card #5548, F-0206 AC-24): neither asks, and the label records the
 * requirements.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  inWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  pressEscape,
} from '../windows/renderer.ts';
import {startServedRepository} from '../windows/broken-repository.ts';
import {
  containersWith,
  dockerLines,
  removeClone,
  startClone,
  volumeOf,
} from './volume-clones.ts';

/** The repository's name, which is the clone's folder and its window's. */
const NAME = 'c-requirements';

/** The requirements the repository's configuration records, as the container's label must. */
const REQUIREMENTS = {cpus: 4096, memory: '512gb'};

/** What a connected window of the clone shows and records about requirements. */
interface Observed {
  dialogs: string[];
  notices: string[];
  lines: string[];
  label: boolean;
}

/** The container of the volume `volume`, by the label the clone gives it. */
function containerOf(volume: string): Promise<string[]> {
  return containersWith(`vsch.local.repository.volume=${volume}`);
}

/** Whether the label of `container` records the repository's requirements. */
async function recordsRequirements(container: string): Promise<boolean> {
  const [text = '[]'] = await dockerLines(
    'inspect',
    '--format',
    '{{index .Config.Labels "devcontainer.metadata"}}',
    container,
  );
  return (JSON.parse(text) as Array<{hostRequirements?: unknown}>).some(
    entry =>
      JSON.stringify(entry.hostRequirements) === JSON.stringify(REQUIREMENTS),
  );
}

/** The message of the first dialog one of the windows `names` shows before `done` settles, answered with Escape; none when `done` settles first. */
async function dialogsUntil(
  names: readonly string[],
  done: Promise<unknown>,
): Promise<string[]> {
  const progress = {settled: false};
  done.then(
    () => {
      progress.settled = true;
    },
    () => {
      progress.settled = true;
    },
  );
  while (!progress.settled) {
    for (const name of names) {
      const shown = await dialogOf(name).catch(() => undefined);
      if (shown !== undefined) {
        await pressEscape(name);
        return [shown.message];
      }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await done;
  return [];
}

/** What the window `name` of the volume `volume` shows and records, once `done` has settled and the log has passed `mark`. */
async function observed(
  names: readonly string[],
  volume: () => Promise<string>,
  done: Promise<unknown>,
  mark: number,
): Promise<Observed> {
  const dialogs = await dialogsUntil(names, done);
  const [container = ''] = await containerOf(await volume());
  return {
    dialogs,
    notices: (await notificationCentre(NAME)).filter(text =>
      text.includes('host requirements'),
    ),
    lines: containersLog()
      .slice(mark)
      .filter(line => /host ?requirement/i.test(line)),
    label: await recordsRequirements(container),
  };
}

describe('Clone Repository in Container Volume with unmet requirements (card #5548, F-0206)', function () {
  this.timeout(1_800_000);

  it('F-0206 AC-24 (c5548-volume-clone): a clone of a repository whose requirements the daemon cannot meet, and its rebuild, show no dialog, notice or log line, and the label records the requirements', async () => {
    const repository = await startServedRepository(NAME, NAME, {
      '.devcontainer/devcontainer.json': JSON.stringify({
        name: 'C Requirements',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        hostRequirements: REQUIREMENTS,
      }),
    });
    try {
      await removeClone(repository.url);
      const mark = containersLog().length;
      const started = await startClone(repository.url);
      function volume(): Promise<string> {
        return volumeOf(repository.url);
      }
      const first = await observed(
        [started.window, NAME],
        volume,
        connectedToContainer(NAME, 600_000),
        mark,
      );
      const [before = ''] = await containerOf(await volume());
      const rebuilding = inWindow(NAME, 'remote-containers.rebuildContainer');
      rebuilding.catch(() => undefined);
      const reconnected = waitFor(
        'a new container of the clone',
        async () => {
          const [current = before] = await containerOf(await volume());
          return current !== before;
        },
        600_000,
      ).then(() => connectedToContainer(NAME, 600_000));
      const second = await observed([NAME], volume, reconnected, mark);
      await closeWindow(NAME);
      deepStrictEqual(
        [first, second],
        [
          {dialogs: [], notices: [], lines: [], label: true},
          {dialogs: [], notices: [], lines: [], label: true},
        ],
      );
    } finally {
      await removeClone(repository.url);
      await repository.stop();
    }
  });
});
