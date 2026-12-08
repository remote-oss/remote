import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  inWindow,
  startInWindow,
  variable,
} from '../windows/harness.ts';
import {
  chooseQuickPickRow,
  dialogText,
  pressEscape,
  quickPickOf,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {ADD_ITEM, runFromPalette} from '../windows/authoring-support.ts';

const COMMAND = 'remote-containers.createDevContainerFile';

/** Which way the launch's catalogue fails: `broken` is an index that does not parse, `down` a dropped connection. */
const CASE = variable('HARNESS_INDEX_CASE');

/** Runs the add command by the agent. */
function startByAgent(window: string): Promise<void> {
  inWindow(window, COMMAND).catch(() => undefined);
  return Promise.resolve();
}

/** Runs the add command from the remote indicator's menu, as a user does. */
async function startFromIndicator(window: string): Promise<void> {
  await startInWindow(window, 'workbench.action.remote.showMenu');
  await waitForQuickPick(window, 30_000);
  await chooseQuickPickRow(window, ADD_ITEM);
}

/** The modal the wizard shows when the catalogue cannot be had, and what the window shows besides it, for an empty folder, the command started by `start`. */
async function failureOf(
  name: string,
  start: (window: string) => Promise<void> = startByAgent,
): Promise<{
  said: string | undefined;
  shown: {details: string; buttons: string[]};
  pick: unknown;
  written: boolean;
}> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'authoring', name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  const window = await openFolderWindow(folder);
  try {
    await start(window);
    const shown = await waitForDialog(window, 120_000);
    const said = await dialogText(window);
    const pick = await quickPickOf(window);
    await pressEscape(window);
    return {
      said,
      shown: {details: shown.details, buttons: shown.buttons},
      pick,
      written: existsSync(path.join(folder, '.devcontainer')),
    };
  } finally {
    await closeWindow(window).catch(() => undefined);
  }
}

describe('the wizard when the template catalogue cannot be had (card containers-80)', function () {
  this.timeout(600_000);

  if (CASE === 'down') {
    it('F-0801 AC-35, F-0802 AC-37 (index-down): without network access, an index whose connection is dropped shows the extension’s own error modal with the connection’s cause and a single OK, no screen, and writes nothing, from the palette and from the remote indicator', async () => {
      const readings: unknown[] = [];
      for (const [name, start] of [
        ['index-down-palette', runFromPalette],
        ['index-down-indicator', startFromIndicator],
      ] as const) {
        const failed = await failureOf(name, start);
        readings.push([
          failed.shown.details.includes(
            "The list of dev container templates couldn't be downloaded: fetch failed",
          ),
          failed.shown.buttons,
          failed.pick,
          failed.written,
        ]);
      }
      deepStrictEqual(readings, [
        [true, ['OK'], undefined, false],
        [true, ['OK'], undefined, false],
      ]);
    });
  }

  if (CASE === 'down') {
    it('F-0807 AC-57 (c150-index-down): Configure Container Features with a catalogue that cannot be had shows the error with the cause, opens no pick and leaves the configuration as it was', async () => {
      const folder = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'authoring',
        'c150-index-down',
      );
      rmSync(folder, {recursive: true, force: true});
      mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
      const file = path.join(folder, '.devcontainer', 'devcontainer.json');
      writeFileSync(file, '{\n    "image": "x"\n}\n');
      const window = await openFolderWindow(folder);
      try {
        inWindow(window, 'remote-containers.configureContainerFeatures').catch(
          () => undefined,
        );
        const dialog = await waitForDialog(window, 120_000);
        const pick = await quickPickOf(window);
        await pressEscape(window);
        deepStrictEqual(
          [
            dialog.message,
            dialog.details.includes('fetch failed'),
            pick,
            readFileSync(file, 'utf8'),
          ],
          [
            "Command 'Dev Containers: Configure Container Features...' resulted in an error",
            true,
            undefined,
            '{\n    "image": "x"\n}\n',
          ],
        );
      } finally {
        await closeWindow(window).catch(() => undefined);
      }
    });
  }

  if (CASE === 'broken') {
    it('containers-80: an index that does not parse shows the modal with the parser’s cause, no screen, and writes nothing', async () => {
      const failed = await failureOf('index-broken');
      deepStrictEqual(
        [
          failed.said?.includes(
            "couldn't be downloaded: Unexpected end of JSON input",
          ),
          failed.pick,
          failed.written,
        ],
        [true, undefined, false],
      );
    });
  }
});
