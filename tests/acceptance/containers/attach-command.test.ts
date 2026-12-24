import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  readUserSettings,
  startInWindow,
  variable,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {
  attachedWindow,
  docker,
  listingOnly,
  pickedContainerAmong,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogHasMessageLine,
  dialogOf,
  panelTerminalsOf,
  pressEscape,
  quickPickOf,
  quickPickRows,
  rememberPage,
  typeInQuickPick,
  waitForDialog,
  waitForOpenQuickPick,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {coreButtons, skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {DEAD, engineSettingsAre} from '../windows/engine-fixture.ts';
import {standInDocker} from '../windows/docker-stand-in.ts';

/** The command, and the setting that names the Docker program. */
const COMMAND = 'remote-containers.attachToRunningContainer';
const DOCKER_PATH = 'dev.containers.dockerPath';
/** Core's setting that closes a quick pick when a dialog takes the focus. */
const FOCUS_LOSS = 'workbench.quickOpen.closeOnFocusLost';

/** The placeholder of the picker. */
const PLACEHOLDER = 'Select the container to attach VS Code';

/** How long the slow Docker program's attach flow may take until its items or dialog: about ten serial calls of 12 s, since each query repeats its endpoint lookup (card #5392). */
const SLOW_CHAIN_MILLISECONDS = 360_000;

/** The mounts of the container named `name` as `Destination=Name` texts, sorted; a failed inspect, as when the container is gone, is one text. */
async function mountsOf(name: string): Promise<string[]> {
  return docker('inspect', '-f', '{{json .Mounts}}', name).then(
    json =>
      (JSON.parse(json) as Array<{Destination: string; Name?: string}>)
        .map(mount => `${mount.Destination}=${mount.Name ?? ''}`)
        .sort(),
    () => ['inspect failed'],
  );
}

/** Whether any of `mounts` is the `vscode` volume, by its destination or its name. */
function withVscode(mounts: string[] | undefined): boolean {
  return (mounts ?? []).some(
    mount => mount.startsWith('/vscode=') || mount.endsWith('=vscode'),
  );
}

describe('Attach to Running Container (card containers-162)', function () {
  this.timeout(600_000);

  let saved: string | undefined;

  before(async () => {
    saved = readUserSettings();
    await rememberPage('local');
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(DOCKER_PATH, undefined);
    await engineSettingsAre(saved, {});
  });

  it('F-0601 AC-2, AC-3, AC-16, AC-39, F-0106 AC-9, AC-10, AC-13, AC-17, F-0906 AC-7 (c162-warning): the warning comes first with its three buttons; Cancel and Learn More end the command and keep nothing; Got It opens the picker, and later runs open it directly; Escape closes it with no window', async () => {
    await started('c162-warning', 'warning');
    try {
      await startInWindow('local', COMMAND);
      const first = await waitForDialog('local', 60_000);
      const messageLine = await dialogHasMessageLine('local');
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const afterCancel = [await dialogOf('local'), await quickPickOf('local')];
      await startInWindow('local', COMMAND);
      const second = await waitForDialog('local', 60_000);
      await answerDialog('local', 'Learn More');
      const protection = await waitForDialog('local', 60_000);
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 2000));
      const afterLearn = [await dialogOf('local'), await quickPickOf('local')];
      const windowsBefore = windowNames().length;
      await startInWindow('local', COMMAND);
      await waitForDialog('local', 60_000);
      await answerDialog('local', 'Got It');
      await waitForQuickPick('local', 60_000);
      const opened = await quickPickOf('local');
      await pressEscape('local');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const afterEscape = [await quickPickOf('local'), await dialogOf('local')];
      await startInWindow('local', COMMAND);
      await waitForQuickPick('local', 60_000);
      const direct = [
        await dialogOf('local'),
        (await quickPickOf('local'))?.placeholder,
      ];
      await pressEscape('local');
      deepStrictEqual(
        {
          first: [first.message, first.details],
          messageLine,
          buttons: first.buttons,
          second: second.message,
          afterCancel,
          protection: protection.message,
          afterLearn,
          opened: opened?.placeholder,
          afterEscape,
          direct,
          windows: windowNames().length === windowsBefore,
        },
        {
          first: [
            'Attaching to a container may execute arbitrary code.',
            'Only attach to a container if you trust its origin.',
          ],
          messageLine: true,
          buttons: ['Learn More', 'Cancel', 'Got It'],
          second: 'Attaching to a container may execute arbitrary code.',
          afterCancel: [undefined, undefined],
          protection:
            'Do you want VSCodium - Insiders to open the external website?',
          afterLearn: [undefined, undefined],
          opened: PLACEHOLDER,
          afterEscape: [undefined, undefined],
          direct: [undefined, PLACEHOLDER],
          windows: true,
        },
      );
    } finally {
      await removeGroup('warning');
    }
  });

  it('F-0601 AC-1 (c162-empty): with no running container a modal says so with a single OK, and no picker was shown', async function () {
    skipUntilEngineFakes(this);
    await setUserSetting(DOCKER_PATH, listingOnly('c162-none', 'nothing'));
    await startInWindow('local', COMMAND);
    const shown = await waitForDialog('local', 60_000);
    await new Promise(resolve => setTimeout(resolve, 1500));
    const picker = await quickPickOf('local');
    await answerDialog('local', 'OK');
    deepStrictEqual(
      [shown.message, shown.details, shown.buttons, picker],
      ['', 'There are no running containers to attach to.', ['OK'], undefined],
    );
  });

  it('F-0601 AC-4, AC-5, AC-23, AC-26, AC-49 (c162-picker): the picker lists the running containers by name in the collator’s order with image and id beside the name, leaves a paused one out, and filters on the name alone', async function () {
    skipUntilEngineFakes(this);
    await setUserSetting(DOCKER_PATH, listingOnly('c162-picker', 'picker'));
    const names = ['B1', 'a2', 'a10', 'a9', 'a_x', 'a-x', 'A3'];
    const fullIds = new Map<string, string>();
    for (const name of names) {
      fullIds.set(name, await started(name, 'picker'));
    }
    await started('c162-paused', 'picker');
    await docker('pause', 'c162-paused');
    try {
      await startInWindow('local', COMMAND);
      await waitForQuickPick('local', 60_000);
      await waitFor(
        'the picker to fill',
        async () => (await quickPickRows('local')).length === names.length,
        30_000,
      );
      const rows = await quickPickRows('local');
      const image = variable('HARNESS_DEVCONTAINER_IMAGE');
      await typeInQuickPick('local', image);
      await new Promise(resolve => setTimeout(resolve, 1500));
      const byImage = await quickPickRows('local');
      await typeInQuickPick('local', (fullIds.get('a9') ?? '').slice(0, 12));
      await new Promise(resolve => setTimeout(resolve, 1500));
      const byId = await quickPickRows('local');
      await typeInQuickPick('local', 'a10');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const byName = await quickPickRows('local');
      deepStrictEqual(
        {
          labels: rows.map(entry => entry.label),
          descriptions: rows.map(entry => entry.description),
          focused: rows.map(entry => entry.focused),
          byImage: byImage.length,
          byId: byId.length,
          byName: byName.map(entry => entry.label),
        },
        {
          labels: ['/a_x', '/a-x', '/a10', '/a2', '/A3', '/a9', '/B1'],
          descriptions: ['a_x', 'a-x', 'a10', 'a2', 'A3', 'a9', 'B1'].map(
            name => `${image} ${fullIds.get(name) ?? ''}`,
          ),
          focused: [true, false, false, false, false, false, false],
          byImage: 0,
          byId: 0,
          byName: ['/a10'],
        },
      );
    } finally {
      await pressEscape('local').catch(() => undefined);
      await removeGroup('picker');
    }
  });

  it('F-0106 AC-25 (c162-pick): a pick opens another window with no further question, and the window that ran the command stays as it is', async () => {
    await started('c162-pick', 'pick');
    const before = windowNames();
    try {
      await pickedContainerAmong('/c162-pick');
      await waitFor(
        'a new window',
        () => Promise.resolve(windowNames().length > before.length),
        120_000,
      );
      const added = windowNames().filter(name => !before.includes(name));
      deepStrictEqual(
        [
          windowNames().includes('local'),
          added.length,
          await dialogOf('local'),
        ],
        [true, 1, undefined],
      );
      for (const name of added) {
        await closeWindow(name).catch(() => undefined);
      }
    } finally {
      await removeGroup('pick');
    }
  });

  it('F-0419 AC-11 (c6088-attach-mounts): an attach to a container the extension did not create leaves its mounts as they were, with no vscode volume, at the default of the setting and with it off', async () => {
    await started('c6088-mounts', 'mounts');
    const before = await mountsOf('c6088-mounts');
    const after: string[][] = [];
    const windows: string[] = [];
    try {
      for (const value of [undefined, false]) {
        await setUserSetting('dev.containers.cacheVolume', value);
        const attached = await attachedWindow('c6088-mounts');
        windows.push(attached);
        after.push(await mountsOf('c6088-mounts'));
        await closeWindow(attached);
      }
    } finally {
      await setUserSetting('dev.containers.cacheVolume', undefined);
      for (const window of windows) {
        await closeWindow(window).catch(() => undefined);
      }
      await removeGroup('mounts');
    }
    deepStrictEqual(
      {
        withDefault: after[0],
        settingOff: after[1],
        vscode: after.map(withVscode),
      },
      {withDefault: before, settingOff: before, vscode: [false, false]},
    );
  });

  it('F-0601 AC-42 (c162-missing): a Docker program that does not exist gives the version dialog with the program in its detail, and no picker', async () => {
    const missing = missingDockerReading('/nonexistent/docker');
    await setUserSetting(DOCKER_PATH, '/nonexistent/docker');
    await startInWindow('local', COMMAND);
    const first = await waitForDialog('local', 60_000);
    if (
      first.message === 'Attaching to a container may execute arbitrary code.'
    ) {
      await answerDialog('local', 'Got It');
    }
    const shown =
      first.message === missing.message
        ? first
        : await waitForDialog('local', 60_000);
    const picker = await quickPickOf('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual(
      [shown.message, shown.details, picker],
      [missing.message, missing.details, undefined],
    );
  });

  it('F-0101 AC-20 (c4756-slow-picker-part): with a Docker program that answers after 12 s, the picker opens empty within 5 s of Got It, as F-0601 PRE-1 orders it, and the running container fills it once the checks and the listing end', async () => {
    await started('c4756-slow', 'slow');
    await setUserSetting(DOCKER_PATH, listingOnly('c4756-slow', 'slow', 12));
    try {
      await startInWindow('local', COMMAND);
      await waitFor(
        'the warning or the picker',
        async () =>
          (await dialogOf('local')) !== undefined ||
          (await quickPickOf('local')) !== undefined,
        60_000,
      );
      if ((await dialogOf('local')) !== undefined) {
        await answerDialog('local', 'Got It');
      }
      const began = Date.now();
      const empty = await waitForOpenQuickPick('local', 60_000);
      const opening = Date.now() - began;
      await waitFor(
        'the picker filled',
        async () => (await quickPickRows('local')).length > 0,
        SLOW_CHAIN_MILLISECONDS,
      );
      const filled = await quickPickOf('local');
      deepStrictEqual(
        [opening < 5000, empty.placeholder, empty.items, filled?.items],
        [true, PLACEHOLDER, [], ['/c4756-slow']],
      );
    } finally {
      await removeGroup('slow');
    }
  });

  it('F-0601 AC-1 (c4756-slow-empty): with the picker kept on focus loss, a Docker program that answers after 12 s and no running container, the empty picker shows while the check runs, none shows with the S365 dialog, and none is open after OK', async () => {
    await setUserSetting(FOCUS_LOSS, false);
    await setUserSetting(
      DOCKER_PATH,
      listingOnly('c4756-empty', 'nothing', 12),
    );
    try {
      await startInWindow('local', COMMAND);
      await waitFor(
        'the warning or the picker',
        async () =>
          (await dialogOf('local')) !== undefined ||
          (await quickPickOf('local')) !== undefined,
        60_000,
      );
      if ((await dialogOf('local')) !== undefined) {
        await answerDialog('local', 'Got It');
      }
      const during = await waitForOpenQuickPick('local', 60_000);
      const shown = await waitForDialog('local', SLOW_CHAIN_MILLISECONDS);
      await new Promise(resolve => setTimeout(resolve, 1500));
      const atDialog = await quickPickOf('local');
      await answerDialog('local', 'OK');
      await new Promise(resolve => setTimeout(resolve, 1500));
      const afterOk = await quickPickOf('local');
      deepStrictEqual(
        [during.placeholder, during.items, shown.details, atDialog, afterOk],
        [
          PLACEHOLDER,
          [],
          'There are no running containers to attach to.',
          undefined,
          undefined,
        ],
      );
    } finally {
      await setUserSetting(FOCUS_LOSS, undefined);
    }
  });

  /** The text of the warning that comes before the picker of the first attach of a profile. */
  const WARNING = 'Attaching to a container may execute arbitrary code.';

  /** Runs the command and gives the Docker error dialog it shows, with the warning answered when it comes first. */
  async function engineErrorOf(): Promise<{
    message: string;
    details: string;
    buttons: string[];
  }> {
    await startInWindow('local', COMMAND);
    let shown = await waitForDialog('local', 60_000);
    if (shown.message === WARNING) {
      await answerDialog('local', 'Got It');
      shown = await waitForDialog('local', 60_000);
    }
    return {
      message: shown.message,
      details: shown.details,
      buttons: [...shown.buttons],
    };
  }

  /** What the dialog of a Docker daemon that does not answer reads. */
  const ENGINE_ERROR_DIALOG = {
    message: 'Docker returned an error.',
    details: 'Make sure the Docker daemon is running.',
    buttons: coreButtons(['Cancel', 'Show Log']),
  };

  /** Whether the picker `picker` is none, or the empty one of this command that the reference leaves open beneath the dialog. */
  function noneOrEmpty(
    picker: Awaited<ReturnType<typeof quickPickOf>>,
  ): boolean {
    return (
      picker === undefined ||
      (picker.placeholder === PLACEHOLDER &&
        picker.items.every(item => item === ''))
    );
  }

  it('F-0601 AC-41 (c5717-env-dead): a dead DOCKER_HOST in containers.environment, and as well in docker.environment, gives the Docker error dialog and no picker, and Cancel, or Escape, leaves no dialog, no picker and the same windows', async () => {
    const found: unknown[] = [];
    try {
      for (const [key, dismiss] of [
        ['containers.environment', 'Cancel'],
        ['containers.environment', 'Escape'],
        ['docker.environment', 'Cancel'],
        ['docker.environment', 'Escape'],
      ] as const) {
        await engineSettingsAre(saved, {[key]: {DOCKER_HOST: DEAD}});
        const before = windowNames();
        const dialog = await engineErrorOf();
        const pickerOk = noneOrEmpty(await quickPickOf('local'));
        if (dismiss === 'Cancel') {
          await answerDialog('local', 'Cancel');
        } else {
          await pressEscape('local');
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
        found.push({
          dialog,
          pickerOk,
          afterCancel: [
            await dialogOf('local'),
            await quickPickOf('local'),
            windowNames().length === before.length,
          ],
        });
      }
    } finally {
      await engineSettingsAre(saved, {});
    }
    const expected = {
      dialog: ENGINE_ERROR_DIALOG,
      pickerOk: true,
      afterCancel: [undefined, undefined, true],
    };
    deepStrictEqual(found, [expected, expected, expected, expected]);
  });

  it('F-0601 AC-54 (c5717-daemon-down): a default Docker endpoint that refuses connections gives the Docker error dialog, not the no-containers one, and Cancel leaves no picker', async function () {
    skipUntilEngineFakes(this);
    const standIn = standInDocker('c5717-daemon-down');
    standIn.steer({down: ''});
    await setUserSetting(DOCKER_PATH, standIn.program);
    try {
      const before = windowNames();
      const dialog = await engineErrorOf();
      await answerDialog('local', 'Cancel');
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        [
          dialog,
          await dialogOf('local'),
          await quickPickOf('local'),
          windowNames().length === before.length,
        ],
        [ENGINE_ERROR_DIALOG, undefined, undefined, true],
      );
    } finally {
      await setUserSetting(DOCKER_PATH, undefined);
      standIn.remove();
    }
  });

  it('F-0601 AC-65 (c5717-show-log): Show Log on the Docker error dialog of a dead endpoint, in a trusted folder, closes it with no picker and no new window, and the panel shows the Dev Containers terminal', async () => {
    try {
      await engineSettingsAre(saved, {
        'containers.environment': {DOCKER_HOST: DEAD},
      });
      const before = windowNames();
      await engineErrorOf();
      await answerDialog('local', 'Show Log');
      await waitFor(
        'the Dev Containers terminal in the panel',
        async () =>
          (await panelTerminalsOf('local')).includes('Dev Containers'),
        30_000,
      );
      deepStrictEqual(
        [
          await dialogOf('local'),
          await quickPickOf('local'),
          windowNames().length === before.length,
          await panelTerminalsOf('local'),
        ],
        [undefined, undefined, true, ['Dev Containers']],
      );
    } finally {
      await engineSettingsAre(saved, {});
    }
  });
});
