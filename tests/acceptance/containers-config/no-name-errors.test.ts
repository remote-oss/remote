/**
 * @fileoverview F-0304 §7.E1 (card #5645): a `${localEnv}` or `${env}` with no name, met while the configuration is
 * read, stops the open with the read-failure dialog, and the dev container CLI says why in the log.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainersOf,
  inWindow,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  editorTabs,
  panelTerminalsOf,
  pressEscape,
  primaryButtonOf,
  type ShownDialog,
  waitForDialog,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';

describe('F-0304 no-name references met while the configuration is read (card #5645)', function () {
  this.timeout(900_000);
  const opened: string[] = [];
  const folders: string[] = [];

  function configFolder(
    name: string,
    files: Readonly<Record<string, Record<string, unknown> | string>>,
  ): string {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
    for (const [relative, content] of Object.entries(files)) {
      const file = path.join(folder, relative);
      mkdirSync(path.dirname(file), {recursive: true});
      writeFileSync(
        file,
        typeof content === 'string'
          ? content
          : JSON.stringify({
              image: variable('HARNESS_DEVCONTAINER_IMAGE'),
              runArgs: runLabelArguments(),
              ...content,
            }),
      );
    }
    folders.push(folder);
    return folder;
  }

  afterEach(async () => {
    for (const window of opened.splice(0)) {
      await closeWindow(window);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });

  /** Opens `folder`'s window and runs Reopen in Container, which waits on its dialog; returns the dialog with the command. */
  async function reopenToDialog(folder: string): Promise<{
    window: string;
    running: Promise<unknown>;
    dialog: ShownDialog;
  }> {
    const window = await openFolderWindow(folder);
    opened.push(window);
    const running = inWindow(window, 'remote-containers.reopenInContainer');
    return {window, running, dialog: await waitForDialog(window, 120_000)};
  }

  /** The dialog's detail and buttons. */
  function sayingOf(dialog: ShownDialog): {details: string; buttons: string[]} {
    return {details: dialog.details, buttons: [...dialog.buttons]};
  }

  /** What the dev container CLI says when `expression` has no name (STR:S014), whether the log holds it since `mark`. */
  function saidNoName(expression: string, mark: number): boolean {
    return containersLogSince(mark).some(line =>
      line.includes(
        `'${expression}' in devcontainer.json can not be resolved because no environment variable name is given.`,
      ),
    );
  }

  const READ_FAILURE = {
    details:
      "Failed to read Dev Container configuration '.devcontainer/devcontainer.json' file.",
    buttons: coreButtons(['Cancel', 'Show Log']),
  };

  /** The configuration file open as a preview, which is all the window shows. */
  const FILE_AS_PREVIEW = [['devcontainer', true]];

  /** What the window holds once the dialog is closed without a log: no dialog, the file still open, local, no container, no log terminal. */
  async function leftAfterClosing(
    window: string,
    folder: string,
  ): Promise<unknown[]> {
    return [
      await dialogOf(window),
      (await editorTabs(window)).map(entry => [entry.label, entry.preview]),
      (await windowState(window)).remoteName,
      await devContainersOf(folder),
      (await panelTerminalsOf(window)).includes('Dev Containers'),
    ];
  }

  it('F-0304 AC-16, AC-35 (c5645-localenv-cancel): a bare ${localEnv} shows the read-failure dialog with the file open as a preview behind it, Show Log primary, and Cancel leaves it open with no container', async () => {
    const folder = configFolder('c5645-localenv', {
      '.devcontainer/devcontainer.json': {
        containerEnv: {C5645_BARE: '${localEnv}'},
      },
    });
    const mark = containersLog().length;
    const shown = await reopenToDialog(folder);
    await waitFor(
      'the configuration file open behind the dialog',
      async () => (await editorTabs(shown.window)).length > 0,
      30_000,
    ).catch(() => undefined);
    const behind = (await editorTabs(shown.window)).map(entry => [
      entry.label,
      entry.preview,
    ]);
    const primary = await primaryButtonOf(shown.window);
    await answerDialog(shown.window, 'Cancel');
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(shown.dialog),
        primary,
        behind,
        after: await leftAfterClosing(shown.window, folder),
        s014: saidNoName('${localEnv}', mark),
      },
      {
        dialog: READ_FAILURE,
        primary: 'Show Log',
        behind: FILE_AS_PREVIEW,
        after: [undefined, FILE_AS_PREVIEW, null, [], false],
        s014: true,
      },
    );
  });

  it('F-0304 AC-22, AC-44 (c5645-env-escape): a bare ${env} shows the same dialog, and Escape closes it as Cancel does', async () => {
    const folder = configFolder('c5645-env', {
      '.devcontainer/devcontainer.json': {
        containerEnv: {C5645_BARE: '${env}'},
      },
    });
    const mark = containersLog().length;
    const shown = await reopenToDialog(folder);
    await waitFor(
      'the configuration file open behind the dialog',
      async () => (await editorTabs(shown.window)).length > 0,
      30_000,
    ).catch(() => undefined);
    const primary = await primaryButtonOf(shown.window);
    await pressEscape(shown.window);
    await shown.running.catch(() => undefined);
    deepStrictEqual(
      {
        dialog: sayingOf(shown.dialog),
        primary,
        after: await leftAfterClosing(shown.window, folder),
        s014: saidNoName('${env}', mark),
      },
      {
        dialog: READ_FAILURE,
        primary: 'Show Log',
        after: [undefined, FILE_AS_PREVIEW, null, [], false],
        s014: true,
      },
    );
  });

  it('F-0304 AC-34 (c5645-show-log): Show Log on the read-failure dialog of a bare ${localEnv} shows the Dev Containers terminal in the panel, and the window stays local', async () => {
    const folder = configFolder('c5645-show-log', {
      '.devcontainer/devcontainer.json': {
        containerEnv: {C5645_BARE: '${localEnv}'},
      },
    });
    const shown = await reopenToDialog(folder);
    await answerDialog(shown.window, 'Show Log');
    await shown.running.catch(() => undefined);
    await waitFor(
      'the Dev Containers terminal in the panel',
      async () =>
        (await panelTerminalsOf(shown.window)).includes('Dev Containers'),
      30_000,
    );
    deepStrictEqual(
      [
        await dialogOf(shown.window),
        (await windowState(shown.window)).remoteName,
        await devContainersOf(folder),
        (await panelTerminalsOf(shown.window)).filter(
          each => each === 'Dev Containers',
        ),
      ],
      [undefined, null, [], ['Dev Containers']],
    );
  });
});
