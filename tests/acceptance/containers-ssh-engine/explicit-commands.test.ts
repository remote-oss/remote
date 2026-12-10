/**
 * @fileoverview F-0205's explicit commands on an engine reached over SSH when its question fails (card #3605): Attach to
 * Running Container and Reopen in Container end in the dialog of S056 and S225 where the passive view shows a welcome.
 * Each row of a password account has an engine of its own, since the window remembers an answer per endpoint. The
 * first Attach accepts F-0106's confirmation for good, so this file's name sorts after `connect.test.ts`, whose row reads
 * that confirmation.
 */

import {deepStrictEqual} from 'node:assert';
import {
  dockerWith,
  sshClientEnvironment,
  sshEngine,
  type SshEngine,
} from '../windows/engine-fixture.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  runScopedName,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerInputBox,
  dialogOf,
  inputBoxOf,
  pressEscape,
  toastDetails,
  waitForDialogReading,
} from '../windows/renderer.ts';
import type {DialogReading} from '../windows/dialog-reading.ts';

const PASSWORD = 'engine-password';

/** The dialog of an `ssh://` engine that cannot be reached without a question (S056, S225). */
const REFUSED: DialogReading = {
  message: "Cannot connect to Docker daemon using 'ssh'.",
  details:
    'Make sure public/private keys are set up for connecting without keyboard interaction.',
  buttons: ['Cancel', 'Show Log'],
  primary: 'Show Log',
  kind: 'error',
};

/** What the screen holds once the dialog shows: no box of the SSH client's question, and no notification. */
const SETTLED = {question: false, toasts: []};

/** The notice a window opened on a folder with a configuration shows by itself, which the failure leaves as it was. */
const FOLDER_NOTICE =
  'Folder contains a Dev Container configuration file. Reopen folder to develop in a container (learn more).';

const ATTACH = 'remote-containers.attachToRunningContainer';
const REOPEN = 'remote-containers.reopenInContainer';

/** Whether window `name` has the box of the SSH client's question open. */
async function questionOpen(name: string): Promise<boolean> {
  const shown = await inputBoxOf(name);
  return shown?.message.includes("(Press 'Enter' to confirm") === true;
}

/** Waits for the box of the SSH client's question in window `name`. */
async function questionAsked(name: string): Promise<void> {
  await waitFor('the SSH question’s box', () => questionOpen(name), 120_000);
}

/** What of the screen is left besides the dialog: whether the question's box is open, and the toasts. */
async function leftOver(
  name: string,
): Promise<{question: boolean; toasts: string[]}> {
  return {
    question: await questionOpen(name),
    toasts: (await toastDetails(name)).map(each => each.message),
  };
}

/** The first dialog of window `name` that is not F-0106's confirmation, which Attach to Running Container shows first. */
async function dialogAfterWarning(name: string): Promise<DialogReading> {
  for (;;) {
    const reading = await waitForDialogReading(name, 120_000);
    if (!reading.buttons.includes('Got It')) {
      return reading;
    }
    await answerDialog(name, 'Got It');
  }
}

describe('F-0205, the explicit commands when an engine’s question fails (card #3605)', function () {
  this.timeout(900_000);
  const created: string[] = [];
  const started: SshEngine[] = [];

  /** An `ssh://` context of `account` on a new engine, made current in the window's Docker configuration. */
  async function useContext(
    account: Parameters<SshEngine['address']>[0],
    label: string,
  ): Promise<void> {
    const target = await sshEngine({password: PASSWORD});
    started.push(target);
    const context = runScopedName(label);
    created.push(context);
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      context,
      '--docker',
      `host=${target.address(account)}`,
    );
    await dockerWith({}, 'context', 'use', context);
  }

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await dockerWith({}, 'context', 'use', 'default').catch(() => undefined);
  });

  after(async () => {
    await dockerWith({}, 'context', 'rm', '--force', ...created).catch(
      () => undefined,
    );
    for (const target of started) {
      await target.stop();
    }
  });

  it('F-0205 AC-7 (c205-refused-attach): with an ssh:// context whose server takes no key of the user, Attach to Running Container ends in the modal dialog "Cannot connect to Docker daemon using \'ssh\'." with its detail, Cancel and Show Log (primary), and no box of the question or notification', async () => {
    await useContext('engine-refused', 'c205-refused');
    await startInWindow('local', ATTACH);
    const shown = await dialogAfterWarning('local');
    const left = await leftOver('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual({shown, left}, {shown: REFUSED, left: SETTLED});
  });

  it('F-0205 AC-7 (c205-refused-reopen): the same server, Reopen in Container in a folder with a configuration ends in the same dialog, beside the notice the folder shows by itself', async () => {
    await useContext('engine-refused', 'c205-refused-reopen');
    const folder = devContainerFolder('c205-refused-reopen', {
      name: 'Refused',
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
    });
    const name = await openFolderWindow(folder);
    try {
      await startInWindow(name, REOPEN);
      const shown = await waitForDialogReading(name, 120_000);
      const left = await leftOver(name);
      await answerDialog(name, 'Cancel');
      deepStrictEqual(
        {shown, left},
        {shown: REFUSED, left: {...SETTLED, toasts: [FOLDER_NOTICE]}},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0205 AC-11 (c205-wrong-explicit): a wrong password answered in the box of an explicit command opens no second box and ends in the dialog of S056 and S225', async () => {
    await useContext('engine-pw', 'c205-wrong-cmd');
    await startInWindow('local', ATTACH);
    await questionAsked('local');
    await answerInputBox('local', 'not-the-password');
    const shown = await dialogAfterWarning('local');
    const left = await leftOver('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual({shown, left}, {shown: REFUSED, left: SETTLED});
  });

  it('F-0205 AC-11 (c205-empty-explicit): an empty password answered in the box of an explicit command opens no second box and ends in the dialog of S056 and S225', async () => {
    await useContext('engine-pw', 'c205-empty-cmd');
    await startInWindow('local', ATTACH);
    await questionAsked('local');
    await answerInputBox('local', '');
    const shown = await dialogAfterWarning('local');
    const left = await leftOver('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual({shown, left}, {shown: REFUSED, left: SETTLED});
  });

  it('F-0205 AC-19, AC-26 (c205-escape-explicit): Escape on the box of an explicit command closes it and ends in the dialog of S056 and S225 with no notification left, and the command run again in the window opens no box and ends in the same dialog, beside the notice the folder shows by itself', async () => {
    await useContext('engine-pw', 'c205-escape-cmd');
    await startInWindow('local', ATTACH);
    await questionAsked('local');
    await pressEscape('local');
    const first = await dialogAfterWarning('local');
    const afterFirst = await leftOver('local');
    await answerDialog('local', 'Cancel');
    await startInWindow('local', ATTACH);
    const second = await dialogAfterWarning('local');
    const afterSecond = await leftOver('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual(
      {first, afterFirst, second, afterSecond},
      {
        first: REFUSED,
        afterFirst: SETTLED,
        second: REFUSED,
        afterSecond: SETTLED,
      },
    );
  });

  it('F-0205 AC-43 (c205-focus-explicit): the box of an explicit command closes when focus moves to the Notification Center, with the outcome of Escape: the dialog of S056 and S225', async () => {
    await useContext('engine-pw', 'c205-focus-cmd');
    await startInWindow('local', ATTACH);
    await questionAsked('local');
    await inWindow('local', 'notifications.showList');
    const shown = await dialogAfterWarning('local');
    const left = await leftOver('local');
    await answerDialog('local', 'Cancel');
    deepStrictEqual(
      {shown, left, dialogGone: (await dialogOf('local')) === undefined},
      {shown: REFUSED, left: SETTLED, dialogGone: true},
    );
  });
});
