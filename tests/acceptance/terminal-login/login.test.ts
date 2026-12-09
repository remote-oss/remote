import {deepStrictEqual} from 'node:assert';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  connectionLog,
  closeContained,
  closeWindow,
  isOpen,
  hostPassword,
  inWindow,
  onHostAs,
  reloadWindow,
  terminalFacts,
  terminalNames,
  windowEvents,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  activeTerminalTab,
  clickTerminalTab,
  answerDialog,
  answerToast,
  answerInputBox,
  chooseQuickPickItem,
  pressControlC,
  pressEscape,
  clickToastLink,
  connectSurface,
  indicatorDisconnects,
  dialogOf,
  notifications,
  panelShown,
  quickPickOf,
  statusBarText,
  terminalFocused,
  toastLinkTitles,
  terminalSpans,
  terminalTabsOf,
  typeInTerminal,
  waitForDialog,
} from '../windows/renderer.ts';

/** The setting that shows the login terminal. */
const SHOW_TERMINAL = 'remote.SSH.showLoginTerminal';

/** The setting that turns dynamic forwarding on; off makes the connect set up an SSH tunnel of its own. */
const DYNAMIC_FORWARDING = 'remote.SSH.enableDynamicForwarding';

/** The setting of the seconds a connect may take. */
const CONNECT_TIMEOUT = 'remote.SSH.connectTimeout';

/** The setting that chooses the local server mode. */
const LOCAL_SERVER = 'remote.SSH.useLocalServer';

/** The folder of the password account that a window opens, one per row, so that each window has a name of its own. */
async function passwordFolder(account: string, label: string): Promise<string> {
  await onHostAs(account, 'mkdir', '-p', `/home/${account}/${label}`);
  return label;
}

/** Opens a window on folder `label` of the home of `account`, the user behind the alias `host`, from the local window; the window is named `label`. */
async function openAccountWindow(
  host: string,
  label: string,
  account = 'harness-pw',
): Promise<string> {
  await passwordFolder(account, label);
  void inWindow(
    'local',
    'acceptance.agent.openWindow',
    `vscode-remote://ssh-remote+${host}/home/${account}/${label}`,
  );
  return label;
}

/** Types the wrong password at each of the three prompts of the shown install terminal, as often as ssh allows. */
async function typeWrongPasswords(name: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await untilPrompt(
      name,
      attempt === 0
        ? PASSWORD_ONLY_PROMPT
        : 'Permission denied, please try again.',
    );
    await typeInTerminal(name, `wrong-${String(attempt)}\n`);
    await new Promise(resolve => setTimeout(resolve, 1500));
  }
}

/** Opens a window on the password host's folder `label`. */
function openPasswordWindow(label: string): Promise<string> {
  return openAccountWindow('password', label);
}

/** The password prompt of the install terminal of the password account. */
/** The host indicator of a window connected to the password host. */
const CONNECTED_INDICATOR = 'SSH: password';

const PASSWORD_PROMPT = "harness-pw@127.0.0.1's password:";

/** The password prompt of the install terminal of the password-only account. */
const PASSWORD_ONLY_PROMPT = "harness-pwonly@127.0.0.1's password:";

/** A tab label as the panel lists it: core adds the terminal's description after the name. */
function tabName(label: string): string {
  return label.startsWith('install') ? 'install' : label;
}

/** Whether window `name`'s Terminal panel lists the install tab; false while its page is being replaced. */
async function installTabListed(name: string): Promise<boolean> {
  try {
    return (await terminalTabsOf(name)).some(label =>
      label.startsWith('install'),
    );
  } catch (error) {
    // Retry at the connection dialog reloads the window (its agent activates once more: run 43156874344), so a read
    // that the reload meets ends with the protocol's "Inspected target navigated or closed": the page the read asked
    // is gone, and the next read asks its successor.
    if ((error as Error).message.includes('Inspected target navigated')) {
      return false;
    }
    throw error;
  }
}

/** Waits until window `name`'s Terminal panel lists the install tab, then 2 s more, reading no terminal facts, which would focus it. */
async function untilInstallTab(name: string): Promise<void> {
  await waitFor('the install tab', () => installTabListed(name), 90_000);
  await new Promise(resolve => setTimeout(resolve, 2000));
}

/** The labels of window `name`'s terminal tabs, as {@link tabName} names them; the uninstall terminal keeps its name. */
async function tabNames(name: string): Promise<string[]> {
  return (await terminalTabsOf(name)).map(label =>
    label.startsWith('Uninstall VS Code Server')
      ? 'Uninstall VS Code Server'
      : tabName(label),
  );
}

/** Waits until the login terminal of window `name` shows `prompt`; gives the terminal's facts. */
async function untilPrompt(name: string, prompt: string) {
  let facts = await terminalFacts(name).catch(() => undefined);
  try {
    await waitFor(
      `the login terminal of ${name} to show ${prompt}`,
      async () => {
        facts = await terminalFacts(name).catch(() => undefined);
        return facts?.text?.includes(prompt) === true;
      },
      90_000,
    );
  } catch (error) {
    throw new Error(
      `${(error as Error).message}; it held ${JSON.stringify({terminals: facts?.terminals, active: facts?.active, end: facts?.text?.slice(-200)})}`,
      {cause: error},
    );
  }
  return facts;
}

/**
 * Closes window `name` when it is still open, so that one that will not close cannot fail the rows after it: a close that
 * times out is tried again after Escape, and a second timeout ends the window's extension host. It says nothing of a
 * close that fails: a row's own close has usually done it.
 */
async function closeIfOpen(name: string): Promise<void> {
  if (isOpen(name)) {
    await closeContained(name, pressEscape).catch(() => undefined);
  }
}

/** How many lines of the connection log a failed uninstall row prints. */
const LOG_LINES_AFTER_FAILURE = 40;

/** Runs `work`, and when it fails says what the connection log held since `mark`, its last lines, which no agent call has to answer. */
async function withConnectionLog<Result>(
  mark: number,
  work: () => Promise<Result>,
): Promise<Result> {
  try {
    return await work();
  } catch (caught) {
    throw new Error(
      `${String(caught)}\nthe connection log since the row began, its last ${String(LOG_LINES_AFTER_FAILURE)} lines:\n${connectionLog().slice(mark).slice(-LOG_LINES_AFTER_FAILURE).join('\n')}`,
      {cause: caught},
    );
  }
}

/** The name of the terminal that a failed attempt with an error hint leaves (F-2605). */
const TROUBLESHOOTING = 'Session Troubleshooting';

/**
 * Skips the row on a Windows client, which never uses the shared local connection server: the extension reads
 * `remote.SSH.useLocalServer` as false there, so a row about that mode would meet the terminal mode instead (its
 * questions are asked in the editor through each window's own ssh). That is Windows limitation #3943: the skip goes
 * when it lifts.
 */
function skipWhereNoLocalServer(context: Mocha.Context): void {
  if (process.platform === 'win32') {
    context.skip();
  }
}

describe('the login terminal of the terminal mode (card coverage-82)', function () {
  this.timeout(300_000);

  after(async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    await setUserSetting(LOCAL_SERVER, false);
    await setUserSetting(CONNECT_TIMEOUT, undefined);
    await setUserSetting(DYNAMIC_FORWARDING, undefined);
  });

  it('F-2308 AC-2 (c82-reveal): with the setting on the install terminal is revealed and focused with ssh’s password prompt, and no quick input appears', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openPasswordWindow('c82-reveal');
    await untilInstallTab(name);
    const shown = {
      panel: await panelShown(name),
      focused: await terminalFocused(name),
    };
    const facts = await untilPrompt(name, PASSWORD_PROMPT);
    // The extension asks its questions a moment after the prompt is printed.
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      {
        ...shown,
        quick: await quickPickOf(name),
        terminals: facts?.terminals,
        active: facts?.active,
      },
      {
        panel: true,
        focused: true,
        quick: undefined,
        terminals: ['install'],
        active: 'install',
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-3 (c82-password): the correct password typed in the terminal connects the window, and the terminal stays open and focused', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openPasswordWindow('c82-password');
    await untilPrompt(name, PASSWORD_PROMPT);
    await typeInTerminal(name, `${hostPassword()}\n`);
    await waitFor(
      'the window to connect',
      async () => (await windowState(name)).remoteName === 'ssh-remote',
      120_000,
    );
    const shown = {
      panel: await panelShown(name),
      focused: await terminalFocused(name),
      quick: await quickPickOf(name),
    };
    const facts = await terminalFacts(name);
    deepStrictEqual(
      {...shown, terminals: facts.terminals, active: facts.active},
      {
        panel: true,
        focused: true,
        quick: undefined,
        terminals: ['install'],
        active: 'install',
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-6, AC-27 (c82-details): details in the progress notification reveals and focuses the install terminal, which is then listed, while the quick input stays open', async () => {
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openPasswordWindow('c82-details');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    const before = {
      panel: await panelShown(name),
      tabs: await terminalTabsOf(name),
    };
    await clickToastLink(name, 'Setting up SSH Host', 'details');
    await waitFor('the panel', () => panelShown(name), 30_000);
    await new Promise(resolve => setTimeout(resolve, 1500));
    deepStrictEqual(
      {
        before,
        panel: await panelShown(name),
        tabs: (await terminalTabsOf(name)).map(tabName),
        focused: await terminalFocused(name),
        quick: (await quickPickOf(name))?.placeholder,
      },
      {
        before: {panel: false, tabs: []},
        panel: true,
        tabs: ['install'],
        focused: true,
        quick: 'Enter password for harness-pw@127.0.0.1',
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-16 (c82-wrong): a wrong password typed in the terminal brings ssh’s Permission denied line and the prompt again, and no editor UI', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openAccountWindow(
      'password-retry',
      'c82-wrong',
      'harness-pwonly',
    );
    await untilPrompt(name, PASSWORD_ONLY_PROMPT);
    await typeInTerminal(name, 'not-the-password\n');
    const facts = await untilPrompt(
      name,
      'Permission denied, please try again.',
    );
    deepStrictEqual(
      {
        prompts: (
          facts?.text?.match(/harness-pwonly@127\.0\.0\.1's password:/g) ?? []
        ).length,
        quick: await quickPickOf(name),
        dialog: await dialogOf(name),
        toasts: (await notifications(name)).filter(
          text => !text.startsWith('Setting up SSH Host'),
        ),
      },
      {prompts: 2, quick: undefined, dialog: undefined, toasts: []},
    );
    await closeWindow(name);
  });

  it('F-2308 AC-25 (c82-denied): wrong passwords as often as ssh allows end in the Permission denied dialog, the indicator is disconnected, the install terminal is gone, and Retry makes a new revealed one with the prompt', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openAccountWindow(
      'password-retry',
      'c82-denied',
      'harness-pwonly',
    );
    await typeWrongPasswords(name);
    const dialog = await waitForDialog(name, 120_000);
    await indicatorDisconnects(name);
    const failed = {
      dialog: [dialog.details, [...dialog.buttons].sort()],
      indicator: (await connectSurface(name)).indicator.startsWith(
        'Disconnected from SSH',
      ),
      // The failed attempt recorded the PermissionDenied hint, so its troubleshooting terminal is up (F-2605 AC-6): the row reads the install terminal only.
      terminals: (await terminalNames(name)).filter(
        each => !each.includes(TROUBLESHOOTING),
      ),
      tabs: (await terminalTabsOf(name)).filter(
        each => !each.includes(TROUBLESHOOTING),
      ),
    };
    await answerDialog(name, 'Retry');
    await untilInstallTab(name);
    const again = {
      panel: await panelShown(name),
      focused: await terminalFocused(name),
      tabs: (await terminalTabsOf(name)).map(tabName),
    };
    const facts = await untilPrompt(name, PASSWORD_ONLY_PROMPT);
    deepStrictEqual(
      {failed, again, retried: facts?.terminals},
      {
        failed: {
          dialog: [
            'Could not establish connection to "password-retry": Permission denied (password).',
            ['Close Remote', 'More Actions...', 'Retry'].toSorted(),
          ],
          indicator: true,
          terminals: [],
          tabs: [],
        },
        again: {panel: true, focused: true, tabs: ['install']},
        retried: ['install'],
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-20 (c82-reload): reloading a connected window with the setting on reveals exactly one new install terminal, focused', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openPasswordWindow('c82-reload');
    await untilPrompt(name, PASSWORD_PROMPT);
    await typeInTerminal(name, `${hostPassword()}\n`);
    await waitFor(
      'the window to connect',
      async () => (await windowState(name)).remoteName === 'ssh-remote',
      120_000,
    );
    await reloadWindow(name);
    await untilInstallTab(name);
    const shown = {
      panel: await panelShown(name),
      tabs: (await terminalTabsOf(name)).map(tabName),
      focused: await terminalFocused(name),
    };
    await untilPrompt(name, PASSWORD_PROMPT);
    deepStrictEqual(
      {...shown, active: (await terminalFacts(name)).active},
      {panel: true, tabs: ['install'], focused: true, active: 'install'},
    );
    await closeWindow(name);
  });

  it('F-2308 AC-10 (c82-reveal-answer): revealing the terminal with details and answering the unrecognized question there continues the connect, and the next recognized prompt is a quick input', async () => {
    const name = await proxyAskTerminalOpened('c82-reveal-answer');
    await clickToastLink(name, 'Setting up SSH Host', 'details');
    await untilPrompt(name, 'Proceed?');
    await typeInTerminal(name, 'y\n');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    const asked = (await quickPickOf(name))?.placeholder;
    await answerInputBox(name, hostPassword());
    await waitFor(
      'the window to connect',
      async () => (await windowState(name)).remoteName === 'ssh-remote',
      120_000,
    );
    deepStrictEqual(asked, 'Enter password for harness-pw@127.0.0.1');
    await closeWindow(name);
  });

  it('F-2308 AC-23 (c82-answer-there): answering the open password question in the revealed terminal instead ends the window connected, with no input left open', async () => {
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openPasswordWindow('c82-answer-there');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    await clickToastLink(name, 'Setting up SSH Host', 'details');
    // The hidden terminal was laid out narrow, so its buffer holds the prompt wrapped; ssh's own line before it is whole.
    await untilPrompt(name, 'Next authentication method: password');
    await typeInTerminal(name, `${hostPassword()}\n`);
    await waitFor(
      'the window to connect',
      async () => (await windowState(name)).remoteName === 'ssh-remote',
      120_000,
    );
    await new Promise(resolve => setTimeout(resolve, 2000));
    deepStrictEqual(
      {quick: await quickPickOf(name), dialog: await dialogOf(name)},
      {quick: undefined, dialog: undefined},
    );
    await closeWindow(name);
  });

  it('F-2308 AC-15 (c82-kill-part): killing the install terminal of a connected window drops the connection at once and ends that terminal', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = 'c82-kill-part';
    try {
      await openPasswordWindow(name);
      await untilPrompt(name, PASSWORD_PROMPT);
      await typeInTerminal(name, `${hostPassword()}\n`);
      // The resolver's authority file exists before the connection does, so the wait is for the connected indicator.
      await waitFor(
        'the indicator to read that the window is connected',
        async () =>
          (await windowState(name)).remoteName === 'ssh-remote' &&
          (await statusBarText(name, 'status.host')) === CONNECTED_INDICATOR,
        120_000,
      );
      const before = await terminalNames(name);
      const killedAt = Date.now();
      // The kill goes through the window's own command: the palette's Enter ran the command that kills the terminal of
      // the editor area, which killed nothing, and the prompt the old terminal's text still held let the row pass.
      await inWindow(name, 'workbench.action.terminal.kill');
      await waitFor(
        'the indicator to leave its connected form',
        async () =>
          (await statusBarText(name, 'status.host')) !== CONNECTED_INDICATOR,
        30_000,
      );
      // Names cannot tell a new install terminal from the old one: a terminal listed after the kill that was not opened
      // after it is the old one, which the editor takes out of the list a moment after the indicator changes.
      async function survivors(): Promise<number> {
        const openedAfter = windowEvents(name).filter(
          event => event.event === 'terminalOpened' && event.time > killedAt,
        ).length;
        return Math.max(0, (await terminalNames(name)).length - openedAfter);
      }
      await waitFor(
        'the install terminal from before the kill to end',
        async () => (await survivors()) === 0,
        30_000,
      );
      deepStrictEqual(before, ['install']);
    } finally {
      await closeIfOpen(name);
    }
  });

  it('F-2308 AC-25 (c82-no-alert): when ssh ends the attempt itself with exit status 255, the editor shows no exit alert for the terminal process, only the failure dialog (#3820)', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openAccountWindow(
      'password-retry',
      'c82-no-alert',
      'harness-pwonly',
    );
    await typeWrongPasswords(name);
    await waitForDialog(name, 120_000);
    await indicatorDisconnects(name);
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      (await notifications(name)).filter(text =>
        text.includes('terminated with exit code'),
      ),
      [],
    );
    await closeWindow(name);
  });

  it('F-2308 AC-12 (c82-no-alert-interrupt): Ctrl+C at the password prompt of the shown install terminal ends ssh with the failure dialog and without the editor\u2019s exit alert for the terminal process (#3820)', async () => {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openPasswordWindow('c82-interrupt');
    await untilPrompt(name, PASSWORD_PROMPT);
    await pressControlC(name);
    await waitForDialog(name, 60_000);
    await new Promise(resolve => setTimeout(resolve, 3000));
    deepStrictEqual(
      (await notifications(name)).filter(text =>
        text.includes('terminated with exit code'),
      ),
      [],
    );
    await closeWindow(name);
  });

  it('F-2308 AC-18 (c82-switch): switching the setting on during a hidden attempt changes nothing, and the next attempt reveals its terminal', async () => {
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openPasswordWindow('c82-switch');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    await setUserSetting(SHOW_TERMINAL, true);
    await new Promise(resolve => setTimeout(resolve, 3000));
    const pending = {
      panel: await panelShown(name),
      tabs: await terminalTabsOf(name),
      quick: (await quickPickOf(name))?.placeholder,
    };
    await pressEscape(name);
    const dialog = await waitForDialog(name, 60_000);
    await answerDialog(name, 'Retry');
    await untilInstallTab(name);
    deepStrictEqual(
      {
        pending,
        dialog: dialog.details.startsWith(
          'Could not establish connection to "password"',
        ),
        panel: await panelShown(name),
        tabs: (await terminalTabsOf(name)).map(tabName),
      },
      {
        pending: {
          panel: false,
          tabs: [],
          quick: 'Enter password for harness-pw@127.0.0.1',
        },
        dialog: true,
        panel: true,
        tabs: ['install'],
      },
    );
    await closeWindow(name);
  });

  /** A window on the password host, connected by the password typed in its terminal; the setting is on. */
  async function connectedByTerminal(label: string): Promise<string> {
    await setUserSetting(SHOW_TERMINAL, true);
    const name = label;
    try {
      await openPasswordWindow(label);
      await untilPrompt(name, PASSWORD_PROMPT);
      const resolvedBefore = resolvedConnects();
      await typeInTerminal(name, `${hostPassword()}\n`);
      // The window carries the remote's name from the start, so the connect is over once the log says it resolved.
      await waitFor(
        'the connect to resolve',
        () => resolvedConnects() > resolvedBefore,
        120_000,
      );
      await waitFor(
        'the window to connect',
        async () => (await windowState(name)).remoteName === 'ssh-remote',
        120_000,
      );
      return name;
    } catch (caught) {
      await closeIfOpen(name);
      throw caught;
    }
  }

  /** How many connects the extension's log says resolved. */
  function resolvedConnects(): number {
    return connectionLog().filter(line =>
      line.startsWith('Resolved ssh-remote+'),
    ).length;
  }

  /** Closes window `name` after answering the Killed notice, which the kill waits on and a window cannot close behind. */
  async function closeAfterKill(name: string): Promise<void> {
    await waitFor(
      'the Killed notice',
      async () =>
        (await notifications(name)).some(text =>
          text.startsWith('Killed VS Code Server on'),
        ),
      120_000,
    );
    await answerToast(name, 'Killed VS Code Server on', 'Open Logs');
    await new Promise(resolve => setTimeout(resolve, 3000));
    await closeWindow(name);
  }

  /** Runs Kill VS Code Server on Host... in window `name` and picks the host `alias` once the pick is open. */
  async function killHost(name: string, alias: string): Promise<void> {
    void inWindow(name, 'opensshremotes.cleanRemoteServer');
    await waitFor(
      'the host pick',
      async () => (await quickPickOf(name)) !== undefined,
      60_000,
    );
    await chooseQuickPickItem(name, alias);
  }

  /** Waits until the uninstall terminal is listed in the panel of window `name`, or no longer. */
  function untilKillTab(name: string, listed: boolean): Promise<void> {
    return waitFor(
      `the Uninstall VS Code Server tab to be ${listed ? 'listed' : 'gone'}`,
      async () =>
        (await tabNames(name)).includes('Uninstall VS Code Server') === listed,
      120_000,
    );
  }

  /** The text on the screen of the terminal window `name` shows, once it holds `text`. */
  async function screenWith(name: string, text: string): Promise<string> {
    await waitFor(
      `the terminal of ${name} to show ${text}`,
      async () => (await screenOf(name)).includes(text),
      90_000,
    );
    return screenOf(name);
  }

  /**
   * Makes the Uninstall VS Code Server terminal of window `name` the active one and waits until it shows `text`, for the
   * row to type into it, after it has read what the product revealed (the panel and the focus) without a click of its own: the kill
   * on the host the window is connected to ends the window's own connection, so its reconnection opens an `install`
   * terminal a moment after the uninstall one, takes the focus and asks for a password as well, and typing into the active
   * terminal could answer the wrong one.
   */
  async function uninstallTerminalShowing(
    name: string,
    text: string,
  ): Promise<string[]> {
    const began = Date.now();
    const steps: string[] = [];
    function note(entry: string): void {
      steps.push(`${String(Date.now() - began)} ms ${entry}`);
    }
    await waitFor(
      `the Uninstall VS Code Server terminal of ${name} to be active and show ${text}`,
      async () => {
        const active = await activeTerminalTab(name);
        if (active?.startsWith('Uninstall VS Code Server') !== true) {
          const clicked = await clickTerminalTab(
            name,
            'Uninstall VS Code Server',
          ).then(
            () => 'clicked',
            (caught: unknown) => `click failed: ${String(caught)}`,
          );
          note(`active ${JSON.stringify(active)}: ${clicked}`);
          return false;
        }
        const screen = await screenOf(name);
        note(
          `active ${JSON.stringify(active)}, screen ends ${JSON.stringify(screen.slice(-80))}`,
        );
        return screen.includes(text);
      },
      90_000,
    ).catch((caught: unknown) => {
      throw new Error(
        `${String(caught)}; its reads: ${JSON.stringify(steps.slice(-12))}`,
        {cause: caught},
      );
    });
    return steps;
  }

  /**
   * The tab names of window `name` once they read `wanted`, or as they were after 20 s, with what the panel listed (listed
   * labels) at each change: the reconnection that the kill makes opens its own login terminal while the uninstall ends,
   * so the tabs the row reads right after the uninstall tab is gone may still be changing.
   */
  async function tabsSettled(
    name: string,
    wanted: readonly string[],
  ): Promise<{left: string[]; timeline: string[]}> {
    const began = Date.now();
    const timeline: string[] = [];
    let left = await tabNames(name);
    let shown = '';
    while (JSON.stringify(left) !== JSON.stringify(wanted)) {
      const listed = JSON.stringify(await terminalTabsOf(name));
      if (listed !== shown) {
        shown = listed;
        timeline.push(`${String(Date.now() - began)} ms ${listed}`);
      }
      if (Date.now() - began > 20_000) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
      left = await tabNames(name);
    }
    return {left, timeline};
  }

  it('F-2308 AC-19 (c82-uninstall-shown): with the setting on the Uninstall VS Code Server terminal is revealed with ssh’s prompt and closes by itself when done', async () => {
    const name = await connectedByTerminal('c82-uninstall-shown');
    const mark = connectionLog().length;
    try {
      await withConnectionLog(mark, async () => {
        await killHost(name, 'password');
        await untilKillTab(name, true);
        await screenWith(name, PASSWORD_PROMPT);
        const shown = {
          panel: await panelShown(name),
          focused: await terminalFocused(name),
        };
        const selected = await uninstallTerminalShowing(name, PASSWORD_PROMPT);
        await typeInTerminal(name, `${hostPassword()}\n`);
        await untilKillTab(name, false);
        const settled = await tabsSettled(name, ['install']);
        const found = {shown, left: settled.left};
        try {
          deepStrictEqual(found, {
            shown: {panel: true, focused: true},
            left: ['install'],
          });
        } catch (caught) {
          const terminals = await Promise.race([
            terminalNames(name),
            new Promise<string>(resolve => {
              setTimeout(() => {
                resolve('unread: the window is still in its command');
              }, 5000);
            }),
          ]);
          throw new Error(
            `${String(caught)}; the terminals of ${name}: ${JSON.stringify(terminals)}; the reads before typing: ${JSON.stringify(selected.slice(-6))}; the tabs after it, as read for up to 20 s: ${JSON.stringify(settled.timeline.slice(-10))}`,
            {cause: caught},
          );
        }
        await closeAfterKill(name);
      });
    } finally {
      await closeIfOpen(name);
    }
  });

  it('F-2308 AC-28 (c82-uninstall-other): in a connected window the kill on another password host reveals an Uninstall VS Code Server terminal beside install, takes the password there, closes itself, and install and the panel stay', async () => {
    const name = await connectedByTerminal('c82-uninstall-other');
    const mark = connectionLog().length;
    try {
      await withConnectionLog(mark, async () => {
        await killHost(name, 'password-retry');
        await untilKillTab(name, true);
        const beside = await tabNames(name);
        await screenWith(name, PASSWORD_ONLY_PROMPT);
        await typeInTerminal(name, `${hostPassword()}\n`);
        await untilKillTab(name, false);
        deepStrictEqual(
          {beside, left: await tabNames(name), panel: await panelShown(name)},
          {
            beside: ['install', 'Uninstall VS Code Server'],
            left: ['install'],
            panel: true,
          },
        );
        await closeAfterKill(name);
      });
    } finally {
      await closeIfOpen(name);
    }
  });

  it('F-2308 AC-19 (c82-uninstall-hidden): with the setting off the Uninstall VS Code Server terminal stays hidden and the password comes as a quick input', async () => {
    const name = await connectedByTerminal('c82-uninstall-hidden');
    const mark = connectionLog().length;
    try {
      await withConnectionLog(mark, async () => {
        await setUserSetting(SHOW_TERMINAL, false);
        await killHost(name, 'password');
        try {
          await waitFor(
            'the password quick input',
            async () =>
              (await quickPickOf(name))?.placeholder.startsWith(
                'Enter password',
              ) === true,
            60_000,
          );
        } catch (caught) {
          throw new Error(
            `${String(caught)}; the quick input: ${JSON.stringify((await quickPickOf(name))?.placeholder)}, the terminals: ${JSON.stringify(await terminalNames(name))}, the indicator: ${JSON.stringify(await statusBarText(name, 'status.host'))}`,
            {cause: caught},
          );
        }
        const hidden = {
          tabs: await tabNames(name),
          quick: (await quickPickOf(name))?.placeholder,
        };
        await answerInputBox(name, hostPassword());
        deepStrictEqual(hidden, {
          tabs: ['install'],
          quick: 'Enter password for harness-pw@127.0.0.1',
        });
        await closeAfterKill(name);
      });
    } finally {
      await closeIfOpen(name);
    }
  });

  /** The text on the screen of the terminal window `name` shows, read in the page. */
  async function screenOf(name: string): Promise<string> {
    return (await terminalSpans(name))
      .map(span => span.text)
      .join('')
      .replaceAll('\u00a0', ' ');
  }

  it('F-2308 AC-7, AC-8 (c82-tunnel-hidden): with dynamic forwarding off and the setting off the tunnel phase reads Setting up SSH tunnel with a details link titled Show details in terminal, the SSH Tunnel terminal stays hidden, its password comes as a second quick input, and details reveals it', async () => {
    await setUserSetting(DYNAMIC_FORWARDING, false);
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openPasswordWindow('c82-tunnel-hidden');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    await answerInputBox(name, hostPassword());
    await waitFor(
      'the tunnel phase',
      async () =>
        (await notifications(name)).some(text =>
          text.includes('Setting up SSH tunnel'),
        ),
      90_000,
    );
    const phase = {
      text: (await notifications(name)).find(text =>
        text.includes('Setting up SSH tunnel'),
      ),
      titles: await toastLinkTitles(name, 'Setting up SSH Host'),
    };
    await waitFor(
      'the second password quick input',
      async () =>
        (await quickPickOf(name))?.placeholder.startsWith('Enter password') ===
        true,
      90_000,
    );
    const hidden = {
      panel: await panelShown(name),
      tabs: (await terminalTabsOf(name)).map(tabName),
    };
    await clickToastLink(name, 'Setting up SSH Host', 'details');
    await waitFor('the panel', () => panelShown(name), 30_000);
    await new Promise(resolve => setTimeout(resolve, 1500));
    deepStrictEqual(
      {
        phase,
        hidden,
        revealed: (await terminalTabsOf(name)).map(label =>
          label.replace(/Local(?: - .*)?$/, ''),
        ),
        quick: (await quickPickOf(name))?.placeholder,
      },
      {
        phase: {
          text: 'Setting up SSH Host password: (details) Setting up SSH tunnel',
          titles: ['Show details in terminal'],
        },
        hidden: {panel: false, tabs: []},
        revealed: ['SSH Tunnel'],
        quick: 'Enter password for harness-pw@127.0.0.1',
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-8, AC-21 (c82-tunnel-shown): with the setting on the SSH Tunnel terminal is revealed and focused with its own prompt, and once the tunnel is up it reads Connected to SSH Host - Please do not close this terminal', async () => {
    await setUserSetting(DYNAMIC_FORWARDING, false);
    await setUserSetting(SHOW_TERMINAL, true);
    const name = await openPasswordWindow('c82-tunnel-shown');
    await untilPrompt(name, PASSWORD_PROMPT);
    await typeInTerminal(name, `${hostPassword()}\n`);
    await waitFor(
      'the SSH Tunnel tab',
      async () =>
        (await terminalTabsOf(name)).some(label =>
          label.startsWith('SSH Tunnel'),
        ),
      90_000,
    );
    await new Promise(resolve => setTimeout(resolve, 2000));
    const shown = {
      panel: await panelShown(name),
      focused: await terminalFocused(name),
      quick: await quickPickOf(name),
      prompt: (await screenOf(name)).includes(PASSWORD_PROMPT),
    };
    await typeInTerminal(name, `${hostPassword()}\n`);
    await waitFor(
      'the window to connect',
      async () => (await windowState(name)).remoteName === 'ssh-remote',
      120_000,
    );
    deepStrictEqual(
      {
        shown,
        connected: (await screenOf(name)).includes(
          'Connected to SSH Host - Please do not close this terminal',
        ),
      },
      {
        shown: {panel: true, focused: true, quick: undefined, prompt: true},
        connected: true,
      },
    );
    await closeWindow(name);
  });

  it('F-2308 AC-5, F-2304 AC-4 (c82-hidden): with the setting off the panel stays hidden, the install terminal has no tab in it, the progress still reads Initializing VS Code Server, and the password comes as the quick input', async () => {
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openPasswordWindow('c82-hidden');
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    deepStrictEqual(
      {
        panel: await panelShown(name),
        tabs: await terminalTabsOf(name),
        quick: (await quickPickOf(name))?.placeholder,
        initializing: (await notifications(name)).some(text =>
          text.includes('Initializing VS Code Server'),
        ),
      },
      {
        panel: false,
        tabs: [],
        quick: 'Enter password for harness-pw@127.0.0.1',
        initializing: true,
      },
    );
    await closeWindow(name);
  });

  /** The local server mode's connect with the setting `shown`: nothing of the login terminal shows, and the password is a quick input. */
  async function localConnectShows(
    shown: boolean,
    host: string,
    account: string,
  ): Promise<void> {
    const label = `c82-local-${String(shown)}`;
    await setUserSetting(LOCAL_SERVER, true);
    await setUserSetting(SHOW_TERMINAL, shown);
    const name = await openAccountWindow(host, label, account);
    await waitFor(
      'the password quick input',
      async () => (await quickPickOf(name)) !== undefined,
      90_000,
    );
    deepStrictEqual(
      {
        panel: await panelShown(name),
        tabs: await terminalTabsOf(name),
        terminals: await terminalNames(name),
        quick: (await quickPickOf(name))?.placeholder,
      },
      {
        panel: false,
        tabs: [],
        terminals: [],
        quick: `Enter password for ${account}@127.0.0.1`,
      },
    );
    await closeWindow(name);
    await setUserSetting(LOCAL_SERVER, false);
  }

  it('F-2308 AC-13 (c82-local-true): in the local server mode with the setting true no login terminal is revealed or listed, the panel stays hidden, and the password comes as a quick input', function () {
    skipWhereNoLocalServer(this);
    // Each row has a host of its own, so that the second connect does not join the local server the first left waiting.
    return localConnectShows(true, 'password', 'harness-pw');
  });

  it('F-2308 AC-13 (c82-local-false): in the local server mode with the setting false no login terminal is revealed or listed, the panel stays hidden, and the password comes as a quick input', function () {
    skipWhereNoLocalServer(this);
    return localConnectShows(false, 'password-retry', 'harness-pwonly');
  });

  /** A local-server window on the ProxyCommand that asks on the terminal, with the setting `shown`: the failure dialog and how long it took. */
  async function proxyAskFails(shown: boolean, label: string) {
    await setUserSetting(LOCAL_SERVER, true);
    await setUserSetting(SHOW_TERMINAL, shown);
    const name = await openAccountWindow('proxy-ask', label);
    await waitFor(
      'the window',
      async () =>
        (await windowState(name).catch(() => undefined)) !== undefined,
      60_000,
    );
    const opened = Date.now();
    const dialog = await waitForDialog(name, 30_000);
    const seen = Date.now();
    await closeWindow(name);
    await setUserSetting(LOCAL_SERVER, false);
    return {
      shown: {details: dialog.details, buttons: [...dialog.buttons].sort()},
      seconds: (seen - opened) / 1000,
      opened,
      seen,
    };
  }

  /**
   * The AC-14 row's assertion for the setting `shown`. A late dialog fails with every line the connection log holds since
   * the row began, with the log's own times, and the times the row took the window's state and the dialog at.
   */
  async function proxyAskAsserted(shown: boolean, label: string) {
    const mark = connectionLog({withTimes: true}).length;
    const times = {opened: 0, seen: 0};
    try {
      const {
        shown: dialog,
        seconds,
        opened,
        seen,
      } = await proxyAskFails(shown, label);
      times.opened = opened;
      times.seen = seen;
      deepStrictEqual(
        {...dialog, withinTwoSeconds: seconds <= 2, seconds},
        {
          details: 'Could not establish connection to "proxy-ask".',
          buttons: ['Close Remote', 'More Actions...', 'Retry'].toSorted(),
          withinTwoSeconds: true,
          seconds,
        },
      );
    } catch (caught) {
      throw new Error(
        `${String(caught)}\nthe row took the window's state at ${new Date(times.opened).toISOString()} and the dialog at ${new Date(times.seen).toISOString()}; the connection log since the row began, with its times:\n${connectionLog({withTimes: true}).slice(mark).join('\n')}`,
        {cause: caught},
      );
    }
  }

  it('F-2308 AC-14 (c82-proxy-true): in the local server mode a ProxyCommand that asks on the terminal fails the connect at once with the dialog, with the setting true', function () {
    skipWhereNoLocalServer(this);
    return proxyAskAsserted(true, 'c82-proxy-true');
  });

  it('F-2308 AC-14 (c82-proxy-false): in the local server mode a ProxyCommand that asks on the terminal fails the connect at once with the dialog, with the setting false', function () {
    skipWhereNoLocalServer(this);
    return proxyAskAsserted(false, 'c82-proxy-false');
  });

  /** A terminal-mode window on the ProxyCommand that asks before the handshake, with the setting off, once its progress shows. */
  async function proxyAskTerminalOpened(label: string): Promise<string> {
    await setUserSetting(LOCAL_SERVER, false);
    await setUserSetting(SHOW_TERMINAL, false);
    const name = await openAccountWindow('proxy-ask-terminal', label);
    await waitFor(
      'the progress notification',
      async () =>
        (await notifications(name).catch(() => [])).some(text =>
          text.startsWith('Setting up SSH Host'),
        ),
      60_000,
    );
    return name;
  }

  it('F-2308 AC-9 (c82-unknown): with the setting off a question the extension does not recognize shows no quick input, notification or hint, and the progress stays', async () => {
    const name = await proxyAskTerminalOpened('c82-unknown');
    await new Promise(resolve => setTimeout(resolve, 6000));
    deepStrictEqual(
      {
        quick: await quickPickOf(name),
        dialog: await dialogOf(name),
        toasts: (await notifications(name)).map(text =>
          text.slice(0, 'Setting up SSH Host'.length),
        ),
        panel: await panelShown(name),
      },
      {
        quick: undefined,
        dialog: undefined,
        toasts: ['Setting up SSH Host'],
        panel: false,
      },
    );
    await closeWindow(name);
  });

  /** The seconds from the progress to the failure dialog of the unanswered question with `connectTimeout` N, and the dialog's text. */
  async function unansweredAfter(timeout: number, label: string) {
    await setUserSetting(CONNECT_TIMEOUT, timeout);
    const name = await proxyAskTerminalOpened(label);
    const asked = Date.now();
    const dialog = await waitForDialog(name, (timeout + 30) * 1000);
    const seconds = (Date.now() - asked) / 1000;
    await closeWindow(name);
    await setUserSetting(CONNECT_TIMEOUT, undefined);
    return {details: dialog.details, seconds};
  }

  it('F-2308 AC-11 (c82-wait-5): with connectTimeout 5 an unanswered question before the handshake ends in the failure dialog about 5 seconds after', async () => {
    const {details, seconds} = await unansweredAfter(5, 'c82-wait-5');
    deepStrictEqual(
      {details, about: seconds >= 4 && seconds <= 9, seconds},
      {
        details: 'Could not establish connection to "proxy-ask-terminal".',
        about: true,
        seconds,
      },
    );
  });

  it('F-2308 AC-11 (c82-wait-30): with connectTimeout 30 an unanswered question before the handshake ends in the failure dialog about 30 seconds after', async () => {
    const {details, seconds} = await unansweredAfter(30, 'c82-wait-30');
    deepStrictEqual(
      {details, about: seconds >= 29 && seconds <= 34, seconds},
      {
        details: 'Could not establish connection to "proxy-ask-terminal".',
        about: true,
        seconds,
      },
    );
  });

  it('F-2308 AC-22 (c82-tunnel-unknown): an unrecognized question in the hidden tunnel terminal, left unanswered, ends in the failure dialog once the connect wait has passed', async () => {
    await setUserSetting(DYNAMIC_FORWARDING, false);
    await setUserSetting(CONNECT_TIMEOUT, 5);
    const name = await proxyAskTerminalOpened('c82-tunnel-unknown');
    try {
      await clickToastLink(name, 'Setting up SSH Host', 'details');
      await untilPrompt(name, 'Proceed?');
      await typeInTerminal(name, 'y\n');
      await waitFor(
        'the password quick input',
        async () =>
          (await quickPickOf(name))?.placeholder.startsWith(
            'Enter password',
          ) === true,
        90_000,
      );
      await answerInputBox(name, hostPassword());
      await waitFor(
        'the tunnel phase',
        async () =>
          (await notifications(name)).some(text =>
            text.includes('Setting up SSH tunnel'),
          ),
        90_000,
      );
      const asked = Date.now();
      const dialog = await waitForDialog(name, 120_000);
      const seconds = (Date.now() - asked) / 1000;
      deepStrictEqual(
        {
          details: dialog.details,
          buttons: [...dialog.buttons].sort(),
          about: seconds >= 4 && seconds <= 12,
          seconds,
        },
        {
          details: 'Could not establish connection to "proxy-ask-terminal".',
          buttons: ['Close Remote', 'More Actions...', 'Retry'],
          about: true,
          seconds,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setUserSetting(CONNECT_TIMEOUT, undefined);
      await setUserSetting(DYNAMIC_FORWARDING, undefined);
    }
  });
});
