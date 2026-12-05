/**
 * @fileoverview The warning about the Windows-bundled ssh client (card #4300, F-2101 7.E5): the launch gives the editor a
 * `PATH` without Git for Windows and a Program Files folder that is empty, so the only client the lookup finds is the
 * one under `SystemRoot`; its windows open the run's Windows SSH host. Each row first reads, in the log of the lookup,
 * that the client found is the bundled one, so that an image without it fails here and does not pass without a warning
 * to see.
 */

import {deepStrictEqual, ok} from 'node:assert';
import {
  connectionLog,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {
  answerNotification,
  centreNotifications,
  toastDetails,
} from '../windows/renderer.ts';
import {whileConnectedOnWinhost} from '../windows-host/winhost-support.ts';

/** The warning's text (STR:S074) and its one button (STR:S039). */
const WARNING =
  'Failed to find a non-Windows SSH installed. Password prompts may not be displayed properly! Disable `remote.SSH.useLocalServer` if needed.';
const BUTTON = "Don't Show Again";

const SETTING = 'remote.SSH.suppressWindowsSshWarning';

/** How long a warning that does not come is waited for, in milliseconds. */
const ABSENT_MILLISECONDS = 15_000;

/** The log lines of the lookup since `mark`, which say the client found is the bundled one. */
function assertBundledFound(mark: number): void {
  const lines = connectionLog().slice(mark);
  ok(
    lines.some(line =>
      /^Searched for ssh in: .*System32\\OpenSSH\\?$/i.test(line),
    ),
    `the lookup did not search the system's OpenSSH folder: ${lines.join(' | ')}`,
  );
  ok(
    lines.some(line => line.startsWith('ssh client: OpenSSH_for_Windows')),
    `the client found is not the bundled one: ${lines.join(' | ')}`,
  );
  ok(
    lines.some(line => line === 'Using ssh client: ssh.exe'),
    `the lookup did not accept ssh.exe: ${lines.join(' | ')}`,
  );
}

/** The text of S074 without its backticks, whether or not the editor prints the code span's. */
/** The start of S074, which no backtick is in. */
const WARNING_START = 'Failed to find a non-Windows SSH installed.';
const WARNING_ON_SCREEN = WARNING.replaceAll('`', '');

/**
 * The warnings among the notifications of window `name` that carry the text of S074, each as its buttons. They are read
 * in the notification centre, which holds a notification whether it showed as a toast, showed and went, or never showed.
 */
async function warningsOf(name: string): Promise<string[]> {
  return (await centreNotifications(name))
    .filter(entry => entry.message.replaceAll('`', '') === WARNING_ON_SCREEN)
    .map(entry => entry.buttons.join('|'));
}

/** Waits for the warning in window `name`; a timeout names the toasts and the notifications that were there. */
async function waitForWarning(name: string): Promise<void> {
  try {
    await waitFor(
      `the warning in window ${name}`,
      async () => (await warningsOf(name)).length > 0,
      60_000,
    );
  } catch (caught) {
    const toasts = (await toastDetails(name).catch(() => [])).map(
      toast => toast.message,
    );
    const centre = (await centreNotifications(name).catch(() => [])).map(
      entry => entry.message,
    );
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the toasts were ${JSON.stringify(toasts)} and the notification centre held ${JSON.stringify(centre)}`,
      {cause: caught},
    );
  }
}

describe('the warning about the Windows-bundled ssh client (card #4300)', function () {
  this.timeout(900_000);
  let saved: string | undefined;

  beforeEach(async () => {
    saved = readUserSettings();
    await userSettings({[SETTING]: false});
  });

  afterEach(() => {
    restoreUserSettings(saved);
  });

  it('F-2101 AC-22 (bundled-warns): with the setting false and the bundled client the only one found, the window shows the warning with the one button Don’t Show Again, and connects', async () => {
    const mark = connectionLog().length;
    const shown = await whileConnectedOnWinhost(
      'winhost',
      'c4300-warns',
      async name => {
        await waitForWarning(name);
        return warningsOf(name);
      },
    );
    assertBundledFound(mark);
    deepStrictEqual(shown, [BUTTON]);
  });

  it('F-2101 AC-23 (setting-true): with the setting true and the same client, a window connects and shows no warning', async () => {
    await userSettings({[SETTING]: true});
    const mark = connectionLog().length;
    const shown = await whileConnectedOnWinhost(
      'winhost',
      'c4300-silent',
      async name => {
        await new Promise(resolve => setTimeout(resolve, ABSENT_MILLISECONDS));
        return warningsOf(name);
      },
    );
    assertBundledFound(mark);
    deepStrictEqual(shown, []);
  });

  it('F-2101 AC-24 (button-stores): pressing Don’t Show Again stores true in the user settings, and a later window, which looks the client up again, shows no warning', async () => {
    const first = connectionLog().length;
    await whileConnectedOnWinhost('winhost', 'c4300-press', async name => {
      await waitForWarning(name);
      await answerNotification(name, WARNING_START, BUTTON);
      await waitFor(
        'the user settings to hold the setting true',
        () =>
          Promise.resolve(
            (JSON.parse(readUserSettings() ?? '{}') as Record<string, unknown>)[
              SETTING
            ] === true,
          ),
        30_000,
      );
    });
    assertBundledFound(first);
    const second = connectionLog().length;
    const shown = await whileConnectedOnWinhost(
      'winhost',
      'c4300-later',
      async name => {
        await new Promise(resolve => setTimeout(resolve, ABSENT_MILLISECONDS));
        return warningsOf(name);
      },
    );
    assertBundledFound(second);
    deepStrictEqual(shown, []);
  });
});
