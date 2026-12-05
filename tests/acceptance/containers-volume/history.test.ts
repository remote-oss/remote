import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  type BrokenRepository,
  startBrokenRepository,
} from '../windows/broken-repository.ts';
import {
  closeWindow,
  connectedToContainer,
  readUserSettings,
  restoreUserSettings,
  waitFor,
} from '../windows/harness.ts';
import {
  answerNotification,
  dialogOf,
  notificationCentre,
  outputChannelOf,
  pressEscape,
} from '../windows/renderer.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {
  bootstrapContainers,
  clonedVolumes,
  removeClone,
  startClone,
} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The image the fixture serves from, which ships `git`: a container of it reads the volume's working copy. */
const GIT_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** The notification that the history could not be fetched, and its button. */
const NOT_FETCHED =
  'Could not fetch the full history of the repository; the working copy is shallow.';

/** What a clone's working copy holds of its history, as one line per fact. */
interface History {
  shallow: string;
  commits: string;
  headCommit: string;
  tags: string;
}

/** The working copy in the volume `volume`, read by a container of the git image that mounts it. */
async function historyOf(volume: string): Promise<History> {
  const {stdout} = await execFileAsync('docker', [
    'run',
    '--rm',
    '--volume',
    `${volume}:/volume`,
    '--entrypoint',
    'sh',
    GIT_IMAGE,
    '-c',
    [
      'folder=$(dirname "$(find /volume -maxdepth 3 -name .git | head -n 1)")',
      'git -c safe.directory="*" -C "$folder" rev-parse --is-shallow-repository',
      'git -c safe.directory="*" -C "$folder" rev-list --count HEAD',
      'git -c safe.directory="*" -C "$folder" rev-parse HEAD',
      'git -c safe.directory="*" -C "$folder" tag --list | sort | tr "\\n" " "',
    ].join('; '),
  ]);
  const [shallow = '', commits = '', headCommit = '', tags = ''] =
    stdout.split('\n');
  return {shallow, commits, headCommit, tags: tags.trim()};
}

/** What the clone's working copy holds of the history of its HEAD: a shallow clone takes the tags' commits too, so the tags are not read. */
async function headOf(
  volume: string,
): Promise<Pick<History, 'shallow' | 'commits'>> {
  const {shallow, commits} = await historyOf(volume);
  return {shallow, commits};
}

/** The one volume the clone of `source` made. */
async function volumeOf(source: string): Promise<string> {
  return String((await clonedVolumes(source))[0]?.split(' ')[0]);
}

describe('The history of a clone (card 4184)', function () {
  this.timeout(1_800_000);
  let repository: BrokenRepository;
  let settingsBefore: string | undefined;

  before(async () => {
    repository = await startBrokenRepository();
    settingsBefore = readUserSettings();
    await removeClone(repository.historyUrl);
    await removeClone(repository.refusedUrl);
  });

  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
  });

  after(async () => {
    restoreUserSettings(settingsBefore);
    await removeClone(repository.historyUrl);
    await removeClone(repository.refusedUrl);
    await repository.stop();
  });

  it('F-0704 AC-34: a clone is deepened to the whole history, with its tags, before the dev container is built', async () => {
    await startClone(repository.historyUrl);
    await connectedToContainer('history', 900_000);
    await waitFor(
      'the bootstrap container to be removed',
      async () => (await bootstrapContainers()).length === 0,
      30_000,
    );
    deepStrictEqual(
      [
        await historyOf(await volumeOf(repository.historyUrl)),
        await dialogOf('history'),
        (await bootstrapContainers()).length,
      ],
      [
        {
          shallow: 'false',
          commits: '5',
          headCommit: await repository.tipOf('history.git'),
          tags: 'annotated light',
        },
        undefined,
        0,
      ],
    );
    await closeWindow('history');
  });

  it('F-0704 AC-34: when the whole history can not be fetched the clone stays shallow, the window opens, and a warning offers the log', async () => {
    await startClone(repository.refusedUrl);
    await connectedToContainer('history-refused', 900_000);
    await waitFor(
      'the warning that the history was not fetched',
      async () =>
        (await notificationCentre('history-refused')).includes(NOT_FETCHED),
      60_000,
    );
    await answerNotification('history-refused', NOT_FETCHED, 'Show Log');
    deepStrictEqual(
      [
        await headOf(await volumeOf(repository.refusedUrl)),
        await outputChannelOf('history-refused'),
      ],
      [{shallow: 'true', commits: '1'}, 'Dev Containers'],
    );
    await closeWindow('history-refused');
  });

  it('F-0704 AC-35: the same URL opened again deepens the shallow working copy it reuses, with no new clone', async () => {
    const volumesBefore = await clonedVolumes(repository.refusedUrl);
    const volume = String(volumesBefore[0]?.split(' ')[0]);
    await repository.allowAgain();
    await startClone(repository.refusedUrl);
    await connectedToContainer('history-refused', 900_000);
    deepStrictEqual(
      [await clonedVolumes(repository.refusedUrl), await historyOf(volume)],
      [
        volumesBefore,
        {
          shallow: 'false',
          commits: '5',
          headCommit: await repository.tipOf('history-refused.git'),
          tags: 'annotated light',
        },
      ],
    );
    await closeWindow('history-refused');
  });
});
