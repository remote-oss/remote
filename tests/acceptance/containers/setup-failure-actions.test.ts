import {deepStrictEqual} from 'node:assert';
import {existsSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  activeEditorOf,
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reloadWindow,
  reopenInContainer,
  reopenStarted,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  notificationCentre,
  pageText,
  chooseQuickPickRow,
  editorGroupLabels,
  editorTabs,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  quickPickRows,
  waitForDialog,
  waitForQuickPick,
  type ShownQuickPick,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  activations,
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {recentPlaceholder} from '../windows/platform-forms.ts';
import {makeUnreadable} from '../windows/unreadable.ts';
import {noDaemonDocker} from './resolve-support.ts';

/** The dialog of a setup that fails, as F-0410 words it. */
const FAILED_SETUP = 'An error occurred setting up the container.';

/** The title of the quick pick that More Actions... opens. */
const PICK_PLACEHOLDER = 'Pick an action to help resolve the problem.';

/** A folder whose image build fails, so that no container is created. */
function failingBuildFolder(label: string): string {
  const folder = devContainerFolder(label, {
    name: label,
    image: undefined,
    build: {dockerfile: 'Dockerfile'},
  });
  writeFileSync(
    path.join(folder, '.devcontainer', 'Dockerfile'),
    `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nRUN false\n`,
  );
  return folder;
}

/** Opens a window on `folder`, reopens it in a container and gives the window once the setup-failure dialog shows. */
async function failedSetup(folder: string): Promise<string> {
  const name = await openFolderWindow(folder);
  await reopenStarted(name);
  const dialog = await waitForDialog(name, 180_000);
  deepStrictEqual(dialog.details, FAILED_SETUP);
  return name;
}

describe('F-0502 the failures of the resolution (card containers-43)', function () {
  this.timeout(900_000);

  it('F-0410 AC-21 (c149-read-config): a configuration the CLI cannot read, though it exists, fails the connect with S420 and the CLI’s description, in F-0410’s dialog', async () => {
    const folder = devContainerFolder('c149-read-config', {name: 'Unreadable'});
    const configuration = path.join(
      folder,
      '.devcontainer',
      'devcontainer.json',
    );
    const name = await openFolderWindow(folder);
    let restoreUnreadable: (() => void) | undefined;
    try {
      await reopenInContainer(name);
      // The connected window reloads; its connect's read of the configuration now fails while the file is there.
      restoreUnreadable = makeUnreadable(configuration);
      await reloadWindow(name);
      const dialog = await waitForDialog(name, 180_000);
      deepStrictEqual(
        [
          dialog.details.startsWith('devcontainer command failed: '),
          dialog.details.includes('devcontainer.json'),
          dialog.buttons,
        ],
        [
          true,
          true,
          // On Windows the primary is first (hestia's Windows proof on PR #3523): the platform form, not the
          // Linux order.
          coreButtons([
            'Edit devcontainer.json Locally',
            'More Actions...',
            'Retry',
          ]),
        ],
      );
    } finally {
      restoreUnreadable?.();
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-18 (c43-no-daemon): Reopen in Container with a Docker endpoint that does not answer shows the engine error with Cancel and Show Log, and either leaves the local folder window and creates no container', async () => {
    await setUserSetting('dev.containers.dockerPath', noDaemonDocker());
    try {
      const results: unknown[] = [];
      for (const button of ['Cancel', 'Show Log']) {
        const folder = devContainerFolder(
          `c43-no-daemon-${button.replace(' ', '-').toLowerCase()}`,
        );
        const name = await openFolderWindow(folder);
        try {
          const running = inWindow(name, 'remote-containers.reopenInContainer');
          const dialog = await waitForDialog(name);
          await answerDialog(name, button);
          await running;
          results.push({
            message: dialog.message,
            details: dialog.details,
            buttons: [...dialog.buttons],
            remoteName: (await windowState(name)).remoteName,
            containers: await devContainersOf(folder),
          });
        } finally {
          await closeWindow(name);
          await removeContainers(folder);
        }
      }
      const expected = {
        message: 'Docker returned an error.',
        details: 'Make sure the Docker daemon is running.',
        buttons: ['Cancel', 'Show Log'],
        remoteName: null,
        containers: [],
      };
      deepStrictEqual(results, [expected, expected]);
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0401 AC-17, F-0502 AC-28, F-0105 AC-8, AC-9 (c43-more-actions): R-31, More Actions... after a failed image build lists its four actions with Reload Window focused and Open Documentation last, and Open Documentation opens our troubleshooting page, not the reference’s aka.ms one, leaving the pick open with the same rows', async () => {
    installBrowser();
    const folder = failingBuildFolder('c43-build-fails');
    const name = await failedSetup(folder);
    try {
      await answerDialog(name, 'More Actions...');
      const pick = await waitForQuickPick(name, 30_000);
      const rows = (await quickPickRows(name)).map(entry => [
        entry.label,
        entry.focused,
      ]);
      await chooseQuickPickRow(name, 'Open Documentation');
      const confirmation = await waitForDialog(name, 30_000);
      await answerDialog(name, 'Open');
      await waitFor(
        'the page to be opened',
        () => openedUrls().length > 0,
        30_000,
      );
      // The pick reappears instead of closing, with the same rows: Open Documentation last of them.
      let again: ShownQuickPick | undefined;
      await waitFor(
        'the pick to reappear',
        async () => {
          const shown = await quickPickOf(name);
          if (shown?.items.length === rows.length) {
            again = shown;
          }
          return again !== undefined;
        },
        30_000,
      );
      if (again === undefined) {
        throw new Error('the pick did not reappear with its four rows');
      }
      const rowsAgain = (await quickPickRows(name)).map(entry => [
        entry.label,
        entry.focused,
      ]);
      await pressEscape(name);
      await waitFor(
        'the pick to close',
        async () => (await quickPickOf(name)) === undefined,
        15_000,
      );
      deepStrictEqual(
        {
          placeholder: pick.placeholder,
          rows,
          asked: confirmation.message.endsWith('to open the external website?'),
          opened: openedUrls(),
          reappeared: [again.placeholder, rowsAgain],
          containers: await devContainersOf(folder),
        },
        {
          placeholder: PICK_PLACEHOLDER,
          rows: [
            ['Reload Window', true],
            ['Edit devcontainer.json Locally', false],
            ['Open Recent...', false],
            ['Open Documentation', false],
          ],
          asked: true,
          opened: [
            'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#when-the-dev-container-cant-be-set-up',
          ],
          reappeared: [
            PICK_PLACEHOLDER,
            [
              ['Reload Window', true],
              ['Edit devcontainer.json Locally', false],
              ['Open Recent...', false],
              ['Open Documentation', false],
            ],
          ],
          containers: [],
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0401 AC-17, F-0410 AC-7 (c74-reload-window): More Actions... Reload Window reloads the window and tries the connection again, and a further failure shows the same dialog again', async () => {
    const folder = failingBuildFolder('c74-reload-window');
    const name = await failedSetup(folder);
    try {
      const before = activations(name);
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Reload Window');
      await waitFor(
        `window ${name} to activate again`,
        () => activations(name) > before,
        60_000,
      );
      const again = await waitForDialog(name, 180_000);
      deepStrictEqual(
        {
          message: again.message,
          details: again.details,
          buttons: again.buttons,
          containers: await devContainersOf(folder),
        },
        {
          message: '',
          details: FAILED_SETUP,
          buttons: [
            'Edit devcontainer.json Locally',
            'More Actions...',
            'Retry',
          ],
          containers: [],
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0401 AC-17, F-0502 AC-30 (c43-rebuild-item): after a setup that fails with a container, More Actions... Rebuild Container removes the old container and makes a new one before the resolution runs again, and Open Recent... opens the Open Recent picker', async () => {
    const folder = devContainerFolder('c43-has-container', {
      name: 'Has Container',
      containerUser: 'doesnotexist123',
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenStarted(name);
      await waitForDialog(name, 180_000);
      const [oldId = ''] = await devContainersOf(folder);
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Rebuild Container');
      await waitFor(
        'a new container to replace the old one',
        async () => {
          const containerIds = await devContainersOf(folder);
          return containerIds.length === 1 && containerIds[0] !== oldId;
        },
        180_000,
      );
      await waitForDialog(name, 180_000);
      const oldGone = !(await devContainersOf(folder)).includes(oldId);
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Open Recent...');
      await waitFor(
        'the Open Recent picker',
        async () =>
          ((await quickPickFacts(name))?.placeholder ?? PICK_PLACEHOLDER) !==
          PICK_PLACEHOLDER,
        30_000,
      );
      const recent = await quickPickFacts(name);
      deepStrictEqual(
        {oldGone, recent: recent?.placeholder},
        {oldGone: true, recent: recentPlaceholder()},
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-12 (c43-slow-create): an onCreateCommand of 600 s is waited for in full: no timeout dialog, no S375, and the window connects only after it', async () => {
    const folder = devContainerFolder('c43-slow-create', {
      name: 'Slow Create',
      onCreateCommand: 'sleep 600',
    });
    const name = await openFolderWindow(folder);
    try {
      const began = Date.now();
      await reopenStarted(name);
      await new Promise(resolve => setTimeout(resolve, 560_000));
      const during = {
        dialog: await dialogOf(name),
        remoteName: (await windowState(name)).remoteName,
      };
      await connectedToContainer(name, 300_000);
      const seconds = (Date.now() - began) / 1000;
      const texts = await notificationCentre(name);
      deepStrictEqual(
        {
          during,
          afterTheCommand: seconds >= 600,
          timeout: texts.some(text => text.includes('Timeout after')),
          dialog: await dialogOf(name),
        },
        {
          during: {dialog: undefined, remoteName: 'dev-container'},
          afterTheCommand: true,
          timeout: false,
          dialog: undefined,
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0401 AC-17, F-0502 AC-29 (c43-edit-locally): Edit devcontainer.json Locally after a failed setup reloads the same window as the local folder with devcontainer.json open and focused, and the failed attempt’s log in a second editor group as a preview tab', async () => {
    const folder = failingBuildFolder('c43-edit-locally');
    const name = await failedSetup(folder);
    try {
      await answerDialog(name, 'Edit devcontainer.json Locally');
      const configuration = path.join(
        folder,
        '.devcontainer',
        'devcontainer.json',
      );
      await waitFor(
        'the configuration to be the active editor',
        async () =>
          (await activeEditorOf(name).catch(() => null)) === configuration,
        30_000,
      );
      // The log opens after the configuration, so the row waits for it before reading the groups.
      await waitFor(
        'the attempt’s log to open in a second editor group',
        async () =>
          (await editorGroupLabels(name).catch(() => []))[1]?.some(label =>
            label.startsWith('dev-containers-attempt-'),
          ) === true,
        30_000,
      );
      const groups = await editorGroupLabels(name);
      const logTab = (await editorTabs(name)).find(entry =>
        entry.label.startsWith('dev-containers-attempt-'),
      );
      deepStrictEqual(
        {
          remoteName: (await windowState(name)).remoteName,
          groups: groups.length,
          logInSecond: groups[1]?.[0]?.startsWith('dev-containers-attempt-'),
          logPreview: logTab?.preview,
          focused: await activeEditorOf(name),
        },
        {
          remoteName: null,
          groups: 2,
          logInSecond: true,
          logPreview: true,
          focused: configuration,
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  /** A connected window whose devcontainer.json is deleted on the host and which is reloaded, up to the failure dialog. */
  async function deletedConfiguration(label: string) {
    const folder = devContainerFolder(label, {name: label});
    const name = await openFolderWindow(folder);
    await reopenInContainer(name);
    rmSync(path.join(folder, '.devcontainer', 'devcontainer.json'));
    await reloadWindow(name);
    const dialog = await waitForDialog(name, 180_000);
    return {folder, name, dialog};
  }

  it('F-0410 AC-27 (c77-deleted-edit): after the configuration is deleted and the window reloads, the dialog has the three buttons with S034, and Edit devcontainer.json Locally makes a local window on core’s missing-file placeholder, the log in a second group, no file on disk and nothing else started', async () => {
    const {folder, name, dialog} =
      await deletedConfiguration('c77-deleted-edit');
    const configuration = path.join(
      folder,
      '.devcontainer',
      'devcontainer.json',
    );
    try {
      await answerDialog(name, 'Edit devcontainer.json Locally');
      await waitFor(
        'the local window',
        async () => (await windowState(name)).remoteName === null,
        60_000,
      );
      await waitFor(
        'the missing-file placeholder',
        async () =>
          (await pageText(name)).includes(
            'The editor could not be opened because the file was not found.',
          ),
        60_000,
      );
      // The log opens after the configuration, so the row waits for it before reading the groups.
      await waitFor(
        'the attempt’s log to open in a second editor group',
        async () =>
          (await editorGroupLabels(name).catch(() => []))[1]?.some(label =>
            label.startsWith('dev-containers-attempt-'),
          ) === true,
        30_000,
      );
      const groups = await editorGroupLabels(name);
      const text = await pageText(name);
      deepStrictEqual(
        {
          dialog: [dialog.details, [...dialog.buttons].sort()],
          remoteName: (await windowState(name)).remoteName,
          activeTab: (await editorTabs(name)).find(entry => entry.active)
            ?.label,
          placeholder: text.includes('Create File'),
          logInSecond: groups[1]?.[0]?.startsWith('dev-containers-attempt-'),
          onDisk: existsSync(configuration),
          pick: await quickPickRows(name),
          notifications: await notificationCentre(name),
          dialogAfter: await dialogOf(name),
        },
        {
          dialog: [
            FAILED_SETUP,
            ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
          ],
          remoteName: null,
          activeTab: 'devcontainer',
          placeholder: true,
          logInSecond: true,
          onDisk: false,
          pick: [],
          notifications: [],
          dialogAfter: undefined,
        },
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });

  it('F-0410 AC-27 (c77-deleted-more): after the configuration is deleted and the window reloads, More Actions... lists no Rebuild Container although the container exists', async () => {
    const {folder, name} = await deletedConfiguration('c77-deleted-more');
    try {
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      deepStrictEqual(
        {
          rebuildListed: (await quickPickRows(name)).some(
            entry => entry.label === 'Rebuild Container',
          ),
          containers: (await devContainersOf(folder)).length,
        },
        {rebuildListed: false, containers: 1},
      );
    } finally {
      await closeWindow(name);
      await removeContainers(folder);
    }
  });
});
