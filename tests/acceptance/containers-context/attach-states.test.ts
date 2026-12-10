import {deepStrictEqual} from 'node:assert';
import {
  attachedWindow,
  docker,
  openedPickerListing,
  removeGroup,
  started,
  transportConnected,
} from '../windows/attach-support.ts';
import {
  closeWindow,
  isOpen,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {DEAD, engineSettingsAre} from '../windows/engine-fixture.ts';
import {coreButtons, engineSuffix} from '../windows/platform-forms.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  closePageAt,
  dialogOf,
  pageAddresses,
  pressEscape,
  rememberPage,
  answerDialogAt,
  waitForDialog,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';

/** Picks the row `label` after `change` has altered the container behind it. */
async function pickedAfter(
  label: string,
  change: () => Promise<unknown>,
): Promise<void> {
  await openedPickerListing(label);
  await change();
  await chooseQuickPickRow('local', label);
}

/**
 * Closes the windows that opened since `before` and are open, as far as their agents name them. A window whose
 * agent has already reported its one deactivation — the product's attach-failure cleanup stops the extension host
 * of F-0601 AC-13's window while its page stays (card #4442's measurement) — is left alone: `closeWindow` on it
 * waits its full minute for a second deactivation that never comes.
 */
async function closedSince(before: readonly string[]): Promise<void> {
  for (const name of windowNames().filter(
    each => !before.includes(each) && isOpen(each),
  )) {
    await closeWindow(name).catch(() => undefined);
  }
}

describe('Attached containers that changed after the pick (card containers-163, #2030)', function () {
  this.timeout(600_000);

  /** An attached window whose container is gone, so that the editor's own reconnect dialog is open while the rows run. */
  let stale = '';

  before(async () => {
    await rememberPage('local');
    await started('c163-stale', 'stale');
    stale = await attachedWindow('c163-stale', windowNames());
    // The removal must not land before the window's transport is connected: a container that dies during the first
    // connect leaves the editor no reconnect dialog to open (card #4999).
    await transportConnected(stale);
    // With no engine to ask, the window cannot tell that the container is gone, so the editor's reconnect dialog opens.
    const saved = readUserSettings();
    try {
      await engineSettingsAre(saved, {'docker.host': DEAD});
      await docker('rm', '-f', 'c163-stale');
      await waitForDialog(stale, 240_000);
    } finally {
      restoreUserSettings(saved);
      await userSettings({});
    }
  });

  after(async () => {
    if ((await dialogOf(stale).catch(() => undefined)) !== undefined) {
      await answerDialog(stale, 'Cancel').catch(() => undefined);
    }
    await closeWindow(stale).catch(() => undefined);
    await removeGroup('stale');
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
  });

  it('F-0601 AC-11, AC-12 (c163-stopped): a container stopped after the pick gives the not-running dialog in the new window, and Start Container starts it and attaches in that window', async () => {
    await started('c163-stopped', 'stopped');
    const before = windowNames();
    const earlierPages = await pageAddresses();
    try {
      await pickedAfter('/c163-stopped', () =>
        docker('stop', '-t', '0', 'c163-stopped'),
      );
      const image = await docker(
        'inspect',
        '--format',
        '{{.Config.Image}}',
        'c163-stopped',
      );
      const {dialog, address} = await waitForDialogElsewhere(
        'local',
        120_000,
        earlierPages,
      );
      await answerDialogAt(address, 'Start Container');
      await waitFor(
        'the window to attach after Start Container',
        () =>
          Promise.resolve(
            windowNames().some(
              name => !before.includes(name) && name !== 'local',
            ),
          ),
        240_000,
      );
      const opened = windowNames().filter(name => !before.includes(name));
      await waitFor(
        'the new window to show the attached remote',
        async () =>
          (await windowState(opened[0] ?? '')).remoteName ===
          'attached-container',
        240_000,
      );
      deepStrictEqual(
        [
          dialog.details,
          dialog.buttons,
          opened.length,
          await docker(
            'inspect',
            '--format',
            '{{.State.Running}}',
            'c163-stopped',
          ),
        ],
        [
          `Cannot attach to the container ${image} (c163-stopped)${engineSuffix()}, it is not running.`,
          coreButtons(['Close Remote', 'More Actions...', 'Start Container']),
          1,
          'true',
        ],
      );
    } finally {
      await closedSince(before);
      await removeGroup('stopped');
    }
  });

  it('F-0601 AC-13 (c163-removed): a container removed after the pick gives the no-longer-exists dialog in the new window, with its name', async () => {
    await started('c163-removed', 'removed');
    const before = windowNames();
    const earlierPages = await pageAddresses();
    let address: string | undefined;
    try {
      await pickedAfter('/c163-removed', () =>
        docker('rm', '-f', 'c163-removed'),
      );
      const {dialog, address: shownAt} = await waitForDialogElsewhere(
        'local',
        120_000,
        earlierPages,
      );
      address = shownAt;
      await answerDialogAt(shownAt, 'Close Remote');
      deepStrictEqual(
        [dialog.details, dialog.buttons],
        [
          'Cannot attach to the container with name/id /c163-removed, it no longer exists.',
          coreButtons(['Close Remote', 'More Actions...', 'Choose Container']),
        ],
      );
    } finally {
      if (address !== undefined) {
        await closePageAt(address);
      }
      await closedSince(before);
      await removeGroup('removed');
    }
  });

  it('F-0601 AC-63 (c4396-read-only): a container with a read-only root file system and no writable mount gives the attach error dialog in the new window, not the set-up error', async () => {
    await started(
      'c4396-read-only',
      'read-only',
      undefined,
      [],
      [],
      ['--read-only'],
    );
    const before = windowNames();
    const earlierPages = await pageAddresses();
    try {
      await pickedAfter('/c4396-read-only', () => Promise.resolve());
      const {dialog, address} = await waitForDialogElsewhere(
        'local',
        240_000,
        earlierPages,
      );
      await answerDialogAt(address, 'Close Remote');
      deepStrictEqual(
        [dialog.details, dialog.buttons],
        [
          'An error occurred attaching to the container.',
          coreButtons(['Close Remote', 'More Actions...', 'Retry']),
        ],
      );
    } finally {
      await closedSince(before);
      await removeGroup('read-only');
    }
  });
});
