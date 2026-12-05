import {deepStrictEqual} from 'node:assert';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  containersLog,
  containersLogSince,
  startInWindow,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  pressEscape,
  quickPickOf,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';

/** The command, and the setting that shows it. */
const COMMAND = 'remote-containers.attachToAppleContainer';
const SETTING = 'dev.containers.experimentalAppleContainerSupport';

/**
 * The rows of Attach to Running Apple Container that press Got It on the attach warning, which the profile keeps for
 * every later run of an attach command. This file runs after attach-command.test.ts, whose first row needs the warning
 * not yet given; the rows of apple-command.test.ts that read the warning run before it and leave it as it was.
 */
describe('Attach to Running Apple Container on a client that is not macOS, after the attach warning is given (card #3033)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting(SETTING, undefined);
  });

  it('F-0605 AC-7 (c3033-not-macos): after Got It on the attach warning, a client that is not macOS gets the one OK dialog, no picker and nothing written to the log', async function () {
    // A macOS client has no such dialog: it looks for the container program and shows S037 when it finds none.
    if (process.platform === 'darwin') {
      this.skip();
    }
    await setUserSetting(SETTING, true);
    const logged = containersLog().length;
    await startInWindow('local', COMMAND);
    let shown = await waitForDialog('local', 60_000);
    const warned = shown.message.startsWith('Attaching to a container');
    if (warned) {
      await answerDialog('local', 'Got It');
      shown = await waitForDialog('local', 60_000);
    }
    const picker = await quickPickOf('local');
    const outcome = [shown.message, shown.details, shown.buttons, picker];
    await answerDialog('local', 'OK');
    deepStrictEqual(
      [outcome, await dialogOf('local'), containersLogSince(logged)],
      [
        [
          '',
          'Apple Containerization is only available on macOS.',
          ['OK'],
          undefined,
        ],
        undefined,
        [],
      ],
    );
  });
});
