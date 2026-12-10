import {deepStrictEqual} from 'node:assert';
import {closeWindow, devContainerFolder, waitFor} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  inputBoxOf,
  paletteRun,
  pressEnter,
  typeInQuickPick,
  waitForDialog,
} from '../windows/renderer.ts';
import {coreButtons} from '../windows/platform-forms.ts';

/** The clone warning, which a fresh profile asks first. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

describe('the GitHub sign-in of Clone GitHub Pull Request in Container Volume, in a genuine client (card containers-153, F-0703 7.E3)', function () {
  this.timeout(600_000);

  it('F-0703 AC-6 (c153-sign-in): a segment the anonymous lookup does not resolve asks the editor’s GitHub sign-in naming Dev Containers, with Cancel and Allow, and Cancel ends in the editor’s own error dialog for the command, "User did not consent to login."', async () => {
    const name = await openFolderWindow(
      devContainerFolder('c153-sign-in', {name: 'Sign In'}),
    );
    try {
      await paletteRun(name, 'Clone GitHub Pull Request in Container Volume');
      const warning = await waitForDialog(name, 60_000);
      await answerDialog(name, 'Got It');
      await waitFor(
        'the input box',
        async () => (await inputBoxOf(name)) !== undefined,
        60_000,
      );
      await typeInQuickPick(
        name,
        'https://github.com/octocat/Hello-World/pull/abc',
      );
      await pressEnter(name);
      const signIn = await waitForDialog(name, 120_000);
      await answerDialog(name, 'Cancel');
      const failure = await waitForDialog(name, 60_000);
      await answerDialog(name, 'OK');
      deepStrictEqual(
        {
          warning: warning.message,
          signIn: [signIn.message, signIn.details, signIn.buttons],
          failure: [failure.message, failure.details, failure.buttons],
          left: await dialogOf(name),
        },
        {
          warning: CLONE_WARNING,
          signIn: [
            '',
            "The extension 'Dev Containers' wants to sign in using GitHub.",
            coreButtons(['Cancel', 'Allow']),
          ],
          failure: [
            "Command 'Dev Containers: Clone GitHub Pull Request in Container Volume...' resulted in an error",
            'User did not consent to login.',
            ['OK'],
          ],
          left: undefined,
        },
      );
    } finally {
      await closeWindow(name);
    }
  });
});
