import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  inWindow,
  reopenInContainer,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  type RowDetails,
  titleActions,
  welcomeLink,
  welcomeLinks,
  welcomeLinkTargets,
  welcomeText,
  rowTooltipAfterRebuild,
  cancelFolderDialog,
  folderDialogOpen,
  pressEscape,
  quickPickOf,
  rowInlineActions,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  clearEarlierRows,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  dockerWrapper,
  menuOf,
  rowOf,
  rowsOfOpenedView,
  rowsWhen,
  underDevContainers,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';

const execFileAsync = promisify(execFile);

/** The words of the welcome text when the window has a folder and no container exists (F-0901 3.3 #2, whose Dev Containers link is plain words until card #1979 registers its command). */
const WELCOME_WITH_FOLDER =
  "Get started with containers by running one of the Dev Containers commands. You can reopen the current folder in a container, or open another folder in a container. Open Folder in Container If you're new to containers and want to try a sample, there are several to choose from.";

/** The words of the links of the welcome text when the window has a folder and no container exists: the three whose commands the release registers, the Dev Containers one being plain words until card #1979 registers it. */
const WELCOME_WITH_FOLDER_LINKS = [
  'reopen the current folder in a container',
  'Open Folder in Container',
  'try a sample',
];

/** The command the "try a sample" link of both welcome texts runs. */
const SAMPLE_TARGET = 'command:remote-containers.trySample';

/** The placeholder of the pick that command opens. */
const SAMPLE_PLACEHOLDER =
  'Select a sample repository to clone in a container volume';

/** The words of the welcome text when the window has no folder and no container exists (F-0901 3.3 #3: without the reopen clause; its Dev Containers link is plain words until card #1979 registers its command). */
const WELCOME_WITHOUT_FOLDER =
  "Get started with containers by running one of the Dev Containers commands. You can open an existing folder in a container. Open Folder in Container If you're new to containers and want to try a sample, there are several to choose from.";

/** The words of the links of the welcome text when the window has no folder and no container exists. */
const WELCOME_WITHOUT_FOLDER_LINKS = [
  'Open Folder in Container',
  'try a sample',
];

/** A program for `dev.containers.dockerPath` that lists no container and passes every other call on to docker. */
function noContainersDocker(): string {
  return dockerWrapper(
    'no-containers',
    'if [ "$#" = 4 ] && [ "$1" = ps ] && [ "$2" = -a ]; then exit 0; fi',
  );
}

/** The welcome text of the view in window `name`, once it shows, with its blocks on one line. */
async function welcomeWords(name: string): Promise<string | undefined> {
  let shown: string | undefined;
  await waitFor(
    `the welcome text in window ${name}`,
    async () => {
      try {
        shown = await welcomeText(name, VIEW);
      } catch {
        return false;
      }
      return shown !== undefined;
    },
    60_000,
  );
  return shown?.replace(/\s+/g, ' ').trim();
}

/** The labels of rows, in order. */
function labelsOf(rows: readonly RowDetails[]): string[] {
  return rows.map(each => each.label);
}

/** The local tags of the run's image that give the plain rows of the groups row their own labels. */
const PLAIN_TAG = 'c3660-plain-b:latest';
const VOLUME_TAG = 'c3660-volume-a:latest';
const STOPPED_TAG = 'c3660-stopped-c:latest';
const LOCAL_VOLUME_TAG = 'c3660-volume-d:latest';

/** The identifier of the container that `image` starts with `labels`, kept running for ten minutes, and stopped at once when `stopped`. */
async function plainContainer(
  image: string,
  labels: readonly string[],
  stopped: boolean,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'run',
    '-d',
    ...runLabelArguments(),
    ...labels.flatMap(label => ['--label', label]),
    image,
    'sleep',
    '600',
  ]);
  const container = stdout.trim();
  if (stopped) {
    await execFileAsync('docker', ['stop', container]);
  }
  return container;
}

/** The image reference the container `container` shows as its row label. */
async function imageLabelOf(container: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '-f',
    '{{.Config.Image}}',
    container,
  ]);
  return stdout.trim();
}

/** Where a row sits and what it offers: whether it is outside the dev container group, its icon, inline actions and menu. */
async function rowFactsOf(
  rows: readonly RowDetails[],
  label: string,
): Promise<{
  under: boolean;
  icon: string | undefined;
  inline: string[];
  menu: string[];
}> {
  return {
    under: !underDevContainers(rows, label),
    icon: rowOf(rows, label).icon,
    inline: await rowInlineActions('local', VIEW, label),
    menu: await menuOf(label),
  };
}

/** Reopens the folder `name` in a container and closes its window, so that only its container is left. */
async function devContainerMade(name: string): Promise<string> {
  const folder = devContainerFolder(name, {name});
  const window = await openFolderWindow(folder);
  await reopenInContainer(window);
  await closeWindow(window);
  return folder;
}

/** The target of the "try a sample" link in the welcome text of the view in window `name`; none when the text has no such link. */
async function sampleTarget(name: string): Promise<string | undefined> {
  return (await welcomeLinkTargets(name, VIEW)).find(
    ([words]) => words === 'try a sample',
  )?.[1];
}

/**
 * Clicks the "try a sample" link of the welcome text in window `name`, reads the pick it opens (its placeholder and
 * the labels of its rows), closes the pick with Escape, and says whether it closed.
 */
async function pickOfSampleLink(name: string): Promise<{
  placeholder: string;
  samples: string[];
  closed: boolean;
}> {
  await welcomeLink(name, VIEW, 'try a sample');
  const shown = await waitForQuickPick(name, 60_000);
  await pressEscape(name);
  await waitFor(
    'the sample pick to close',
    async () => (await quickPickOf(name)) === undefined,
    30_000,
  );
  return {
    placeholder: shown.placeholder,
    samples: shown.items.map(each => each.trim()),
    closed: true,
  };
}

/** The labels of the sample pick, in order. */
const SAMPLE_LABELS = [
  'C++',
  'Go',
  'Java',
  '.NET',
  'Node',
  'PHP',
  'Python',
  'Rust',
];

describe('the Dev Containers view of the Remote Explorer (card containers-30)', function () {
  this.timeout(600_000);

  beforeEach(clearEarlierRows);

  it('F-0901 AC-7 (gate-row-13-part): the view lists the dev container of a reopened folder under Dev Containers by the folder name, and a plain container under Other Containers by its image; the dev container window shows its own row with vm-active and Connected (gate-row-16, F-0901 AC-4)', async () => {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    const folder = devContainerFolder('view-one', {name: 'View One'});
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    await execFileAsync('docker', [
      'run',
      '-d',
      ...runLabelArguments(),
      image,
      'sleep',
      '600',
    ]);
    await inWindow('local', 'workbench.view.remote');
    const fromLocal = labelsOf(
      await rowsWhen(
        'local',
        rows =>
          rows.some(each => each.label === image) &&
          rows.some(each => each.label === 'view-one'),
      ),
    );
    await inWindow(name, 'workbench.view.remote');
    const own = (
      await rowsWhen(name, rows => rows.some(each => each.label === 'view-one'))
    ).find(each => each.label === 'view-one');
    deepStrictEqual(
      {
        order: [
          fromLocal.indexOf(VIEW),
          fromLocal.indexOf('view-one'),
          fromLocal.indexOf('Other Containers'),
          fromLocal.lastIndexOf(image),
        ].every(
          (position, index, positions) =>
            position >= 0 &&
            (index === 0 || position > (positions[index - 1] ?? -1)),
        ),
        icon: own?.icon,
        connected: (
          await rowTooltipAfterRebuild(name, VIEW, 'view-one')
        ).endsWith(' Connected'),
      },
      {order: true, icon: 'vm-active.svg', connected: true},
    );
    await closeWindow(name);
  });

  it('F-0901 AC-7, AC-32 (c3660-groups): two dev containers list under Dev Containers in label order, then Other Containers in label order; the plain running row is labelled by its image with the Attach actions and the exact running menu; a stopped volume-labelled container lists there like a plain stopped one', async () => {
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    const tags = [PLAIN_TAG, VOLUME_TAG, STOPPED_TAG, LOCAL_VOLUME_TAG];
    const folders: string[] = [];
    const containers: string[] = [];
    try {
      for (const reference of tags) {
        await execFileAsync('docker', ['tag', image, reference]);
      }
      folders.push(await devContainerMade('c3660-beta'));
      folders.push(await devContainerMade('c3660-alpha'));
      const plain = await plainContainer(PLAIN_TAG, [], false);
      const volume = await plainContainer(
        VOLUME_TAG,
        ['vsc.devcontainer.volume.name=c3660-volume'],
        true,
      );
      const stopped = await plainContainer(STOPPED_TAG, [], true);
      const localVolume = await plainContainer(
        LOCAL_VOLUME_TAG,
        ['vsch.local.volume=c3660-volume-d'],
        true,
      );
      containers.push(plain, volume, stopped, localVolume);
      const plainLabel = await imageLabelOf(plain);
      const volumeLabel = await imageLabelOf(volume);
      const stoppedLabel = await imageLabelOf(stopped);
      const localVolumeLabel = await imageLabelOf(localVolume);
      const imageLabels = [
        plainLabel,
        stoppedLabel,
        volumeLabel,
        localVolumeLabel,
      ];
      const rows = await rowsOfOpenedView(
        'local',
        shown =>
          [...imageLabels, 'c3660-alpha', 'c3660-beta'].every(label =>
            shown.some(each => each.label === label),
          ),
        120_000,
        true,
      );
      const known = [
        VIEW,
        'Other Containers',
        'c3660-alpha',
        'c3660-beta',
        ...imageLabels,
      ];
      const stoppedFacts = await rowFactsOf(rows, stoppedLabel);
      const volumeFacts = await rowFactsOf(rows, volumeLabel);
      const localVolumeFacts = await rowFactsOf(rows, localVolumeLabel);
      deepStrictEqual(
        {
          labelsInOrder: labelsOf(rows).filter(label => known.includes(label)),
          plainInline: await rowInlineActions('local', VIEW, plainLabel),
          plainMenu: await menuOf(plainLabel),
          volume: volumeFacts,
          localVolume: localVolumeFacts,
          volumeUnder: volumeFacts.under && localVolumeFacts.under,
          volumeInline: volumeFacts.inline,
        },
        {
          labelsInOrder: [
            VIEW,
            'c3660-alpha',
            'c3660-beta',
            'Other Containers',
            ...imageLabels,
          ],
          plainInline: [
            'Attach in Current Window',
            'Attach in New Window',
            'Remove Container',
          ],
          plainMenu: [
            'Attach in Current Window',
            'Attach in New Window',
            'Show Details',
            'Inspect',
            'Show Container Log',
            'Stop Container',
            'Remove Container',
          ],
          volume: stoppedFacts,
          localVolume: stoppedFacts,
          volumeUnder: true,
          volumeInline: [
            'Attach in Current Window',
            'Attach in New Window',
            'Remove Container',
          ],
        },
      );
    } finally {
      for (const folder of folders) {
        await removeContainers(folder);
      }
      for (const container of containers) {
        await execFileAsync('docker', ['rm', '-f', container]).catch(
          () => undefined,
        );
      }
      for (const reference of tags) {
        await execFileAsync('docker', ['rmi', reference]).catch(
          () => undefined,
        );
      }
    }
  });

  it('F-0901 AC-1 (gate-row-15-part): with no container and a folder open, the view shows the welcome text, and its reopen link starts Reopen in Container', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('view-empty', {name: 'View Empty'});
    await setUserSetting('dev.containers.dockerPath', noContainersDocker());
    try {
      const name = await openFolderWindow(folder);
      await inWindow(name, 'workbench.view.remote');
      const words = await welcomeWords(name);
      await waitFor(
        'the title actions of the view to go',
        async () => (await titleActions(name, VIEW)).length === 0,
        10_000,
      );
      deepStrictEqual(
        [
          words,
          await welcomeLinks(name, VIEW),
          await sampleTarget(name),
          await titleActions(name, VIEW),
        ],
        [WELCOME_WITH_FOLDER, WELCOME_WITH_FOLDER_LINKS, SAMPLE_TARGET, []],
      );
      await welcomeLink(name, VIEW, 'Open Folder in Container');
      await waitFor(
        'the folder dialog of the Open Folder in Container link',
        () => folderDialogOpen(name),
        30_000,
      );
      await cancelFolderDialog(name);
      await waitFor(
        `the reopen link in window ${name}`,
        async () => {
          try {
            await welcomeLink(
              name,
              VIEW,
              'reopen the current folder in a container',
            );
            return true;
          } catch {
            return false;
          }
        },
        30_000,
      );
      await connectedToContainer(name);
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0901 AC-2 (gate-row-15b): with no container and no folder open, the view shows the welcome text without the reopen clause, and no title action', async function () {
    skipUntilEngineFakes(this);
    await setUserSetting('dev.containers.dockerPath', noContainersDocker());
    try {
      await inWindow('local', 'workbench.view.remote');
      const words = await welcomeWords('local');
      await waitFor(
        'the title actions of the view to go',
        async () => (await titleActions('local', VIEW)).length === 0,
        10_000,
      );
      deepStrictEqual(
        [
          words,
          await welcomeLinks('local', VIEW),
          await sampleTarget('local'),
          await titleActions('local', VIEW),
        ],
        [
          WELCOME_WITHOUT_FOLDER,
          WELCOME_WITHOUT_FOLDER_LINKS,
          SAMPLE_TARGET,
          [],
        ],
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0901 AC-1 (gate-row-15-sample-part): with no container and a folder open, a click on the "try a sample" link of the welcome text opens the pick of the eight samples, and Escape closes it', async function () {
    skipUntilEngineFakes(this);
    const folder = devContainerFolder('view-sample', {name: 'View Sample'});
    await setUserSetting('dev.containers.dockerPath', noContainersDocker());
    try {
      const name = await openFolderWindow(folder);
      await inWindow(name, 'workbench.view.remote');
      await welcomeWords(name);
      deepStrictEqual(await pickOfSampleLink(name), {
        placeholder: SAMPLE_PLACEHOLDER,
        samples: SAMPLE_LABELS,
        closed: true,
      });
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0901 AC-2 (gate-row-15b-sample): with no container and no folder open, a click on the "try a sample" link of the welcome text opens the pick of the eight samples, and Escape closes it', async function () {
    skipUntilEngineFakes(this);
    await setUserSetting('dev.containers.dockerPath', noContainersDocker());
    try {
      await inWindow('local', 'workbench.view.remote');
      await welcomeWords('local');
      deepStrictEqual(await pickOfSampleLink('local'), {
        placeholder: SAMPLE_PLACEHOLDER,
        samples: SAMPLE_LABELS,
        closed: true,
      });
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });
});
