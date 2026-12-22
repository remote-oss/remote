/**
 * @fileoverview The warning about the Windows-bundled ssh client (card #4300, F-2101 7.E5): the launch gives the editor a
 * `PATH` without Git for Windows and a Program Files folder that is empty, so the only client the lookup finds is the
 * one under `SystemRoot`; its windows open the run's Windows SSH host. Each row first reads, in the log of the lookup,
 * that the client found is the bundled one, so that an image without it fails here and does not pass without a warning
 * to see.
 */

import {deepStrictEqual, ok} from 'node:assert';
import {
  appendScript,
  connectionLog,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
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
    lines.some(line =>
      /^Using ssh client: .*System32\\OpenSSH\\ssh\.exe$/i.test(line),
    ),
    `the lookup did not accept the bundled ssh.exe by its absolute path: ${lines.join(' | ')}`,
  );
}

/** The start of S074, which a scripted answer to the notice matches. */
const WARNING_START = 'Failed to find a non-Windows SSH installed.';

/**
 * The warnings window `name` showed that carry the text of S074, each as its buttons. The extension's notices are shown
 * by the scripted adapters of the launch, which record each one with the labels it was shown with: no notification
 * is drawn in the window for a row to read.
 */
function warningsOf(name: string): string[] {
  return recordLines('notice', name)
    .filter(line => line.question === WARNING)
    .map(line => (line.buttons ?? []).join('|'));
}

/** Waits for the warning in window `name`. */
async function waitForWarning(name: string): Promise<void> {
  await waitFor(
    `the warning in window ${name}`,
    () => warningsOf(name).length > 0,
    60_000,
  );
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
    appendScript([
      {
        surface: 'notice',
        match: WARNING_START,
        answer: {button: BUTTON},
        window: 'c4300-press',
      },
    ]);
    await whileConnectedOnWinhost('winhost', 'c4300-press', async name => {
      await waitForWarning(name);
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
