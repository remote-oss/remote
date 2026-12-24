/**
 * @fileoverview F-0806, New Dev Container (card #1979, part 1), from an empty local window on a Linux engine: the
 * template pick and the name step, the volume made and filled before the window is repurposed, and the container
 * the same window connects to. The catalogue is the online one, as the clone rows' template screen uses.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedToContainer,
  hexOf,
  reloadWindow,
  inWindow,
  startInWindow,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {closeStrayWindows} from '../windows/folder-windows.ts';
import {
  backLabel,
  containerLabel,
  engineSuffix,
} from '../windows/platform-forms.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';
import {
  ALPINE_OPTION,
  FEATURES_PLACEHOLDER,
  OPTIONAL_PLACEHOLDER,
  takeFeatureScreen,
  takeOptionScreen,
} from '../windows/authoring-support.ts';
import {
  chooseQuickPickRow,
  detailedQuickPickRows,
  answerDialog,
  dialogOf,
  waitForDialog,
  pageCount,
  pressQuickPickBackKey,
  pressQuickPickOk,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  quickPickValue,
  statusBarText,
  toggleQuickPickRow,
  typeInQuickPick,
  waitForQuickPick,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {
  containerLabels,
  containersWith,
  createVolume,
  docker,
  reloadedName,
  removeContainers,
  removeVolume,
  volumeLabels,
} from './volume-docker.ts';
import {CLONE_WARNING, cloneWarningGiven} from './volume-clones.ts';

/** What the clone warning says under its message. */
const CLONE_WARNING_DETAIL =
  'Only clone a repository in a Dev Container if you trust its authors.';

/** The command, the title of both screens, and the placeholders of the template pick and of the name step. */
const COMMAND = 'remote-containers.createDevContainer';
const TITLE = 'Select Dev Container Configuration';
const TEMPLATE_PLACEHOLDER =
  'Select a container configuration template or enter a custom template id';
const NAME_PLACEHOLDER = 'Dev container name';

/** A custom template id of three path segments, whose last is the name step's default. */
const CUSTOM_ID = 'ghcr.io/devcontainers/templates/alpine';

/** The names of the two rows of the name step. */
const CREATE = 'Create Dev Container';
const ADDITIONAL = 'Additional Options...';

/** The lines of the name step that stand for a name that can't be used. */
const TAKEN = 'A Docker volume with this name already exists.';
const FIRST_CHARACTER =
  'Only alphanumeric characters are allowed as the first character.';
const LATER_CHARACTER =
  'Only alphanumeric characters, periods, underscores and hyphens are allowed.';
const EMPTY = 'The name cannot be empty.';

/** The volumes the rows make or read, which each row removes before it starts and after it ends. */
const VOLUMES = [
  'alpine',
  'alpine-2',
  'c157-mine',
  'c157-extra',
  'c157-crafted',
  'c157-reload',
  'c6041-create',
  'c6042-checked',
];

/** Removes `volume` and the containers that mount it. */
async function removeAll(volume: string): Promise<void> {
  await removeContainers(volume);
  await removeVolume(volume);
}

/** Runs the command in a new empty local window and waits for the template pick; the window's name. */
async function templatePick(): Promise<string> {
  const window = await emptyLocalWindow();
  await startInWindow(window, COMMAND);
  await waitForQuickPick(window, 180_000);
  return window;
}

/** Picks the Alpine template and waits for the name step. */
async function pickAlpine(window: string): Promise<void> {
  await chooseQuickPickRow(window, 'Alpine');
  await waitFor(
    'the name step',
    async () => (await quickPickOf(window))?.placeholder === NAME_PLACEHOLDER,
    60_000,
  );
}

/** The rows of the name step as their label, description and icons, and the value of its box. */
async function nameStepOf(window: string): Promise<{
  value: string;
  rows: Array<[string, string, string[]]>;
}> {
  return {
    value: await quickPickValue(window),
    rows: (await detailedQuickPickRows(window)).map(entry => [
      entry.label,
      entry.description,
      entry.icons,
    ]),
  };
}

/** The labels of the lines the name step shows once `text` is typed in its box. */
async function linesFor(window: string, text: string): Promise<string[]> {
  await typeInQuickPick(window, text);
  await new Promise(resolve => setTimeout(resolve, 400));
  return (await detailedQuickPickRows(window)).map(entry => entry.label);
}

describe('New Dev Container (card #1979, part 1)', function () {
  this.timeout(1_200_000);
  beforeEach(async () => {
    await closeStrayWindows();
    for (const volume of VOLUMES) {
      await removeAll(volume);
    }
  });
  after(async () => {
    for (const volume of VOLUMES) {
      await removeAll(volume);
    }
  });

  it('F-0806 AC-1, AC-2, AC-4, AC-5, AC-18, AC-19, AC-22 (c157-default): the template pick opens with no step before it, the name step shows the template’s id and two rows with no icon whose first mirrors the text, and Create Dev Container makes the volume and connects the same window', async () => {
    const window = await templatePick();
    const first = {
      facts: await quickPickFacts(window),
      pages: await pageCount(),
    };
    await pickAlpine(window);
    const step = await nameStepOf(window);
    const frame = await quickPickFacts(window);
    await typeInQuickPick(window, 'alpine-x');
    await new Promise(resolve => setTimeout(resolve, 400));
    const typed = await nameStepOf(window);
    await typeInQuickPick(window, 'alpine');
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    await chooseQuickPickRow(window, CREATE);
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const labels = await volumeLabels('alpine');
    const [container = ''] = await containersWith(
      'vsch.local.repository.volume=alpine',
    );
    const mounts = await docker(
      'inspect',
      '--format',
      '{{range .Mounts}}{{.Type}}:{{.Name}}:{{.Destination}} {{end}}',
      container,
    );
    const owner = await containerLabels(container);
    const seen = {
      first,
      frame,
      step,
      typed,
      title: withoutAdministratorMark(await windowTitle(connected)),
      indicator: await statusBarText(connected, 'status.host'),
      volumeLabels: labels,
      mounts: mounts.trim().split(' ').sort(),
      repositoryLabel: owner['vsch.local.repository'],
      folderLabel: owner['vsch.local.repository.folder'],
      pages: await pageCount(),
    };
    await closeWindow(connected);
    deepStrictEqual(seen, {
      first: {
        facts: {
          title: TITLE,
          placeholder: TEMPLATE_PLACEHOLDER,
          titleButtons: [],
          multiSelect: false,
        },
        pages: first.pages,
      },
      frame: {
        title: TITLE,
        placeholder: NAME_PLACEHOLDER,
        titleButtons: [backLabel()],
        multiSelect: false,
      },
      step: {
        value: 'alpine',
        rows: [
          [CREATE, 'alpine', []],
          [ADDITIONAL, '', []],
        ],
      },
      typed: {
        value: 'alpine-x',
        rows: [
          [CREATE, 'alpine-x', []],
          [ADDITIONAL, '', []],
        ],
      },
      title: `[alpine [Dev Container: Alpine${engineSuffix()}]]`,
      indicator: containerLabel('Alpine'),
      volumeLabels: {'dev.container.volume': 'true'},
      mounts: ['volume:alpine:/workspaces', 'volume:vscode:/vscode'],
      repositoryLabel: undefined,
      folderLabel: 'alpine',
      pages: first.pages,
    });
  });

  it('F-0806 AC-3, AC-11, AC-12, AC-16, AC-21 (c157-name-lines): a default that names a volume gets -2, a name that exists, starts badly or holds a bad character is one line that says why, and Create with an empty box says it can’t be empty', async () => {
    await createVolume('alpine');
    const window = await templatePick();
    await pickAlpine(window);
    const seen = {
      default: await quickPickValue(window),
      taken: await linesFor(window, 'alpine'),
      first: await linesFor(window, '_alpine'),
      later: await linesFor(window, 'alp ine'),
      fixed: await linesFor(window, 'alpine-2'),
      emptied: await linesFor(window, ''),
    };
    await chooseQuickPickRow(window, CREATE);
    await new Promise(resolve => setTimeout(resolve, 400));
    const refused = (await detailedQuickPickRows(window)).map(
      entry => entry.label,
    );
    const still = (await quickPickOf(window))?.placeholder;
    await pressEscape(window);
    const volumes = (await docker('volume', 'ls', '-q'))
      .split('\n')
      .filter(name => VOLUMES.includes(name));
    deepStrictEqual(
      {...seen, refused, still, volumes},
      {
        default: 'alpine-2',
        taken: [TAKEN],
        first: [FIRST_CHARACTER],
        later: [LATER_CHARACTER],
        fixed: [CREATE, ADDITIONAL],
        emptied: [CREATE, ADDITIONAL],
        refused: [EMPTY],
        still: NAME_PLACEHOLDER,
        volumes: ['alpine'],
      },
    );
  });

  it('F-0806 AC-6, AC-13, AC-17 (c157-additional): Additional Options goes through the template’s options, Select Features and Optional Files with the name entered; Escape on the template pick, the name step and Select Features ends the wizard with no volume; Back from the name step shows the template pick afresh', async () => {
    const window = await templatePick();
    const fresh = await focusedLabels(window);
    await pressEscape(window);
    const atPick = await closedWithVolumes(window);
    await runAgain(window);
    await pickAlpine(window);
    await pressQuickPickBackKey(window);
    await waitFor(
      'the template pick again',
      async () =>
        (await quickPickOf(window))?.placeholder === TEMPLATE_PLACEHOLDER,
      60_000,
    );
    const afresh = {
      placeholder: (await quickPickOf(window))?.placeholder,
      value: await quickPickValue(window),
      focused: await focusedLabels(window),
      volumes: await volumesOf(),
    };
    await pickAlpine(window);
    await pressEscape(window);
    const atName = await closedWithVolumes(window);
    await runAgain(window);
    await pickAlpine(window);
    await chooseQuickPickRow(window, ADDITIONAL);
    await takeOptionScreen(window, ALPINE_OPTION);
    await waitFor(
      'Select Features',
      async () =>
        (await quickPickOf(window))?.placeholder === FEATURES_PLACEHOLDER,
      60_000,
    );
    await pressEscape(window);
    const atFeatures = await closedWithVolumes(window);
    await runAgain(window);
    await pickAlpine(window);
    await typeInQuickPick(window, 'c157-mine');
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    await chooseQuickPickRow(window, ADDITIONAL);
    await takeOptionScreen(window, ALPINE_OPTION);
    await takeFeatureScreen(window);
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const title = withoutAdministratorMark(await windowTitle(connected));
    await closeWindow(connected);
    deepStrictEqual(
      {
        atPick,
        afresh,
        atName,
        atFeatures,
        title,
        volumes: await volumesOf(),
      },
      {
        atPick: [true, []],
        afresh: {
          placeholder: TEMPLATE_PLACEHOLDER,
          value: '',
          focused: fresh,
          volumes: [],
        },
        atName: [true, []],
        atFeatures: [true, []],
        title: `[c157-mine [Dev Container: Alpine${engineSuffix()}]]`,
        volumes: ['c157-mine'],
      },
    );
  });

  it('F-0806 AC-14 (c157-optional-escape): Escape on Optional Files/Directories goes on as OK with nothing checked, and the window connects', async () => {
    const window = await templatePick();
    await pickAlpine(window);
    await typeInQuickPick(window, 'c157-extra');
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    await chooseQuickPickRow(window, ADDITIONAL);
    await takeOptionScreen(window, ALPINE_OPTION);
    await takeOptionScreen(window, FEATURES_PLACEHOLDER);
    await waitFor(
      'Optional Files/Directories',
      async () =>
        (await quickPickOf(window))?.placeholder === OPTIONAL_PLACEHOLDER,
      60_000,
    );
    await pressEscape(window);
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const title = withoutAdministratorMark(await windowTitle(connected));
    await closeWindow(connected);
    deepStrictEqual(
      [title, await volumesOf()],
      [`[c157-extra [Dev Container: Alpine${engineSuffix()}]]`, ['c157-extra']],
    );
  });

  it('F-0805 AC-14 (c6041-create-optional): the name step’s Create Dev Container shows no options, Select Features or Optional Files/Directories stage, adds no Features to devcontainer.json, and leaves the template’s optional file in the created volume', async () => {
    const window = await templatePick();
    await pickAlpine(window);
    await typeInQuickPick(window, 'c6041-create');
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    await chooseQuickPickRow(window, CREATE);
    const stages = await stagesShownAfter(window, before);
    let reading = {optional: false, features: false};
    if (stages.length === 0) {
      const connected = await reloadedName(window, before);
      await connectedToContainer(connected, 900_000);
      reading = await volumeReading('c6041-create');
      await closeWindow(connected);
    }
    deepStrictEqual(
      {stages, ...reading},
      {stages: [], optional: true, features: false},
    );
  });

  it('F-0805 AC-8 (c6042-optional-checked): the Optional Files/Directories stage as the last stage, with its entry checked and OK, leaves that entry in the labelled volume and no container but the dev container, and the window connects', async () => {
    const window = await templatePick();
    await pickAlpine(window);
    await typeInQuickPick(window, 'c6042-checked');
    await new Promise(resolve => setTimeout(resolve, 400));
    await chooseQuickPickRow(window, ADDITIONAL);
    await takeOptionScreen(window, ALPINE_OPTION);
    await takeOptionScreen(window, FEATURES_PLACEHOLDER);
    await waitFor(
      'Optional Files/Directories',
      async () =>
        (await quickPickOf(window))?.placeholder === OPTIONAL_PLACEHOLDER,
      60_000,
    );
    await toggleQuickPickRow(window, '.github/dependabot.yml');
    const before = windowNames();
    await pressQuickPickOk(window);
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const {optional} = await volumeReading('c6042-checked');
    const volumeLabel = (
      await docker(
        'volume',
        'inspect',
        '--format',
        '{{index .Labels "dev.container.volume"}}',
        'c6042-checked',
      )
    ).trim();
    const containers = (
      await docker('ps', '-a', '-q', '--filter', 'volume=c6042-checked')
    )
      .split('\n')
      .filter(line => line.trim() !== '').length;
    await closeWindow(connected);
    deepStrictEqual(
      {optional, volumeLabel, containers},
      {optional: true, volumeLabel: 'true', containers: 1},
    );
  });

  it('F-0806 AC-7 (c157-custom): a typed template id of three path segments is used as the template, and the name step’s default is its last segment', async () => {
    const window = await templatePick();
    await typeInQuickPick(window, CUSTOM_ID);
    await new Promise(resolve => setTimeout(resolve, 600));
    await chooseQuickPickRow(window, `Use '${CUSTOM_ID}' as template...`);
    await waitFor(
      'the name step',
      async () => (await quickPickOf(window))?.placeholder === NAME_PLACEHOLDER,
      120_000,
    );
    const value = await quickPickValue(window);
    await pressEscape(window);
    deepStrictEqual([value, await volumesOf()], ['alpine', []]);
  });

  it('F-0106 AC-17, BR-13 (c157-crafted): a window URI of the template’s shape that the command did not make, naming a volume that holds a configuration, is asked like any clone or refused, and starts no container', async () => {
    await docker(
      'run',
      '--rm',
      '--volume',
      'c157-crafted:/workspaces',
      'alpine',
      'sh',
      '-c',
      `mkdir -p /workspaces/c157-crafted/.devcontainer && echo '{"image": "alpine"}' > /workspaces/c157-crafted/.devcontainer/devcontainer.json`,
    );
    const warned = !(await cloneWarningGiven());
    await inWindow(
      'local',
      'acceptance.agent.openWindow',
      `vscode-remote://dev-container+${hexOf({
        repositoryPath: '',
        volumeName: 'c157-crafted',
        folder: 'c157-crafted',
        inspectVolume: false,
      })}/workspaces/c157-crafted`,
    );
    const dialog = await waitForDialog('c157-crafted', 120_000);
    await answerDialog(
      'c157-crafted',
      dialog.buttons.includes('Cancel') ? 'Cancel' : (dialog.buttons[0] ?? ''),
    );
    await new Promise(resolve => setTimeout(resolve, 3000));
    const seen = {
      said: [dialog.message, dialog.details],
      containers: await containersWith(
        'vsch.local.repository.volume=c157-crafted',
      ),
      mounting: (
        await docker('ps', '-aq', '--filter', 'volume=c157-crafted')
      ).trim(),
    };
    await closeWindow('c157-crafted').catch(() => undefined);
    await closeStrayWindows();
    deepStrictEqual(seen, {
      said: warned
        ? [CLONE_WARNING, CLONE_WARNING_DETAIL]
        : ['', 'An error occurred setting up the container.'],
      containers: [],
      mounting: '',
    });
  });

  it('F-0806 AC-5, BR-10 (c157-reload): Reload Window on the window the command connected reconnects it to the same container, with no question, no clone and no other volume', async () => {
    const window = await templatePick();
    await pickAlpine(window);
    await typeInQuickPick(window, 'c157-reload');
    await new Promise(resolve => setTimeout(resolve, 400));
    const before = windowNames();
    await chooseQuickPickRow(window, CREATE);
    const connected = await reloadedName(window, before);
    await connectedToContainer(connected, 900_000);
    const first = await containersWith(
      'vsch.local.repository.volume=c157-reload',
    );
    await reloadWindow(connected);
    await connectedToContainer(connected, 900_000);
    const seen = {
      dialog: await dialogOf(connected),
      title: withoutAdministratorMark(await windowTitle(connected)),
      same:
        (
          await containersWith('vsch.local.repository.volume=c157-reload')
        ).join() === first.join(),
      containers: first.length,
      volumes: await volumesOf(),
    };
    await closeWindow(connected);
    deepStrictEqual(seen, {
      dialog: undefined,
      title: `[c157-reload [Dev Container: Alpine${engineSuffix()}]]`,
      same: true,
      containers: 1,
      volumes: ['c157-reload'],
    });
  });
});

/** Presses Escape's aftermath: whether the screen closed, and the volumes of the rows then. */
/** The stages of the wizard that show their own screen within ten seconds after the choice, each once, ending at once when a new window appears. */
async function stagesShownAfter(
  window: string,
  before: readonly string[],
): Promise<string[]> {
  const stages: string[] = [];
  const stagePlaceholders = [
    ALPINE_OPTION,
    FEATURES_PLACEHOLDER,
    OPTIONAL_PLACEHOLDER,
  ];
  const deadline = Date.now() + 10_000;
  while (
    Date.now() < deadline &&
    windowNames().every(name => before.includes(name))
  ) {
    const placeholder =
      (await quickPickOf(window).catch(() => undefined))?.placeholder ?? '';
    if (
      stagePlaceholders.includes(placeholder) &&
      !stages.includes(placeholder)
    ) {
      stages.push(placeholder);
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return stages;
}

/** What the volume `volume` holds of the Alpine template's declared optional file and of a Features key in its configuration, which the template's own comments do not make. */
async function volumeReading(
  volume: string,
): Promise<{optional: boolean; features: boolean}> {
  function read(...command: string[]): Promise<string> {
    return docker(
      'run',
      '--rm',
      '--volume',
      `${volume}:/v`,
      'alpine:3.20',
      ...command,
    );
  }
  return {
    optional:
      (await read('find', '/v', '-path', '*/.github/dependabot.yml')).trim() !==
      '',
    features: (
      await read(
        'sh',
        '-c',
        'grep -v "^[[:space:]]*//" $(find /v -name devcontainer.json -path "*/.devcontainer*" | head -1)',
      )
    ).includes('"features"'),
  };
}

async function closedWithVolumes(window: string): Promise<[boolean, string[]]> {
  await waitFor(
    'the screen to close',
    async () => (await quickPickOf(window)) === undefined,
    10_000,
  );
  return [true, await volumesOf()];
}

/** The labels of the rows of the pick open in `window` that hold the focus. */
async function focusedLabels(window: string): Promise<string[]> {
  return (await detailedQuickPickRows(window))
    .filter(entry => entry.focused)
    .map(entry => entry.label);
}

/** Runs the command again in `window` and waits for the template pick. */
async function runAgain(window: string): Promise<void> {
  await startInWindow(window, COMMAND);
  await waitForQuickPick(window, 180_000);
}

/** The names of the volumes of the rows that exist. */
async function volumesOf(): Promise<string[]> {
  return (await docker('volume', 'ls', '-q'))
    .split('\n')
    .filter(name => VOLUMES.includes(name))
    .sort();
}
