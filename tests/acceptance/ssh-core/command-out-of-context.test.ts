/**
 * @fileoverview F-2006's commands of Remote - SSH run by a user keybinding where they don't apply (card #2817): in an
 * empty local window, a connected one, a disconnected one, one that is still connecting and one whose extension is not
 * active, a press does no more than R-46's information notice: no window, no connection, no write, no error, and the
 * window stays what it was. No command has a default keybinding, so each row binds Ctrl+Alt and a letter to the
 * commands it presses, and proves first that the binding is live in its window.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  appendScript,
  connected,
  connectedWithin,
  connectionHelpers,
  connectionLog,
  extensionActive,
  inWindow,
  isOpen,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  signal,
  userSettings,
  variable,
  waitFor,
  windowEvents,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  SSH_EXTENSION,
  remoteSshEntries,
  sshActivations,
  windowWithLog,
} from '../windows/activation-support.ts';
import {bindKeys, userFilesText} from '../windows/key-bindings.ts';
import {
  closeAllButLocal,
  dismissals,
  openConnected,
  platformAnswer,
  serverMainProcesses,
} from '../windows/maintenance.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {runFromPalette} from '../windows/palette.ts';
import {
  resetTrustedDomains,
  trustedThrough,
} from '../windows/trusted-domains.ts';
import {
  connectedIndicator,
  dialogOf,
  notifications,
  pressControlAlt,
  pressEscape,
  quickPickOf,
  statusBarText,
} from '../windows/renderer.ts';
import {
  emptyLocalWindow,
  failedWindow,
  indicatorReads,
} from '../windows/window-states.ts';

/** A command of Remote - SSH that a row presses: its id, its title without the category, and the letter it is bound to. */
interface PressedCommand {
  id: string;
  title: string;
  letter: string;
}

const NEW_WINDOW: PressedCommand = {
  id: 'opensshremotes.openEmptyWindowOnCurrentHost',
  title: 'New Window on Active Host',
  letter: 'j',
};
const FEEDBACK: PressedCommand = {
  id: 'opensshremotes.provideFeedback',
  title: 'Provide Feedback',
  letter: 'k',
};
const KILL_CURRENT: PressedCommand = {
  id: 'opensshremotes.cleanCurrentRemoteServer',
  title: 'Kill Current VS Code Server',
  letter: 'l',
};
const WEB_UI: PressedCommand = {
  id: 'opensshremotes.openWebUI',
  title: 'Open Web UI',
  letter: 'm',
};
const GET_STARTED: PressedCommand = {
  id: 'opensshremotes.getStarted',
  title: 'Get Started with SSH',
  letter: 'n',
};
const KILL_LOCAL: PressedCommand = {
  id: 'opensshremotes.cleanLocalServer',
  title: 'Kill Local Connection Server For Host...',
  letter: 'o',
};
const CLEAR_HINTS: PressedCommand = {
  id: 'opensshremotes.clearAllSessionHints',
  title: 'Clear previous session metadata (used for enhanced error reporting)',
  letter: 'p',
};

/** Every command a row presses. */
const COMMANDS: readonly PressedCommand[] = [
  NEW_WINDOW,
  FEEDBACK,
  KILL_CURRENT,
  WEB_UI,
  GET_STARTED,
  KILL_LOCAL,
  CLEAR_HINTS,
];

/** The key that opens the Command Palette, to prove that the bindings are live in a window. */
const PROBE_LETTER = 'y';

/** The placeholder of the host pick of the Kill Local Connection Server command (STR:S127). */
const HOST_PICK_PLACEHOLDER = 'Select configured SSH host or enter user@host';

/** R-46's notification for `command`: an information line naming the command by its title, with no category. */
function outOfContext(command: PressedCommand): string {
  return `'${command.title}' is not possible in the current context.`;
}

/**
 * The lines of the log that a connect writes and a window's activation does not: the resolver, the search for ssh, the
 * start of ssh and the progress phases. The activation writes its own four (level, editor version, extension, client).
 */
const CONNECTION_LINE =
  /^(Resolving ssh-remote|Searched for ssh|Using ssh client|Started ssh|Progress: )/u;

/** The hosts the rows need no platform pick for. */
const PLATFORMS = {harness: 'linux', refused: 'linux', nowhere: 'linux'};

/** What a window shows and what the run holds, before and after a press. */
interface Effects {
  windows: string;
  files: [string, string | undefined];
  sshConfig: string;
  picker: boolean;
  dialog: boolean;
  toasts: string[];
  indicator: string;
  activations: number;
  editor: string;
  helpers: number[];
  servers: number[];
}

/** The effects of the press in window `name`, read once. */
async function effectsOf(name: string): Promise<Effects> {
  return {
    windows: windowNames().join(','),
    files: userFilesText(),
    sshConfig: readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8'),
    picker: (await quickPickOf(name)) !== undefined,
    dialog: (await dialogOf(name)) !== undefined,
    toasts: await notifications(name),
    indicator: await statusBarText(name, 'status.host').catch(() => ''),
    activations: windowEvents(name).filter(each => each.event === 'activated')
      .length,
    editor: JSON.stringify((await windowState(name)).activeTab),
    helpers: await connectionHelpers(),
    servers: await serverMainProcesses(),
  };
}

/** Waits the settle time a press has to take effect. */
function settle(milliseconds = 3000): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** The effects around one press of `command`'s key in window `name`. */
async function pressed(
  name: string,
  command: PressedCommand,
): Promise<{before: Effects; after: Effects}> {
  const before = await effectsOf(name);
  await pressControlAlt(name, command.letter);
  await settle();
  return {before, after: await effectsOf(name)};
}

/**
 * Proves that the bindings of the row are live in window `name`: the key bound to the Command Palette opens it. A press
 * of another key that did nothing at all could be a binding that never took effect; this tells the two apart.
 */
async function bindingsAreLive(name: string): Promise<void> {
  await pressControlAlt(name, PROBE_LETTER);
  await waitFor(
    `the Command Palette to open on Ctrl+Alt+${PROBE_LETTER.toUpperCase()} in ${name}`,
    async () => (await quickPickOf(name)) !== undefined,
    15_000,
  );
  await pressEscape(name);
  await waitFor(
    `the Command Palette to close in ${name}`,
    async () => (await quickPickOf(name)) === undefined,
    15_000,
  );
}

/**
 * What a press may leave of its own, given `allowed` notifications: the toasts that were not there before and are not one
 * of `allowed`, so that a press that showed R-46's line and nothing else leaves none.
 */
function unexpectedToasts(
  before: Effects,
  after: Effects,
  allowed: readonly string[],
): string[] {
  return after.toasts.filter(
    toast => !before.toasts.includes(toast) && !allowed.includes(toast),
  );
}

/** What changed that no press may change: the windows, the user's and the ssh files, the picker, the dialog and the host. */
function changes(before: Effects, after: Effects): string[] {
  const fields: Array<keyof Effects> = [
    'windows',
    'files',
    'sshConfig',
    'picker',
    'dialog',
    'indicator',
    'activations',
    'editor',
    'helpers',
    'servers',
  ];
  return fields.filter(
    field => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}

/** Whether window `name` is open and answers its agent, which is all that "usable" needs of a window that shows nothing. */
async function usable(name: string): Promise<boolean> {
  try {
    await inWindow(name, 'acceptance.agent.state');
    return isOpen(name);
  } catch {
    return false;
  }
}

/** A fresh window, empty, whose extension has not been activated, and the log that would tell it was. */
function freshWindow(): Promise<{name: string; logFile: string}> {
  return windowWithLog(emptyLocalWindow);
}

/** The state a connect that ends connected is in: the remote, the indicator, and whether a failure was shown. */
async function connectedEnd(name: string): Promise<{
  remoteName: string | null;
  connected: boolean;
  indicator: string;
  failures: number;
}> {
  return {
    remoteName: (await windowState(name)).remoteName,
    connected: await connected(name),
    indicator: await connectedIndicator(name),
    failures: recordLines('failureDialog', name).length,
  };
}

/** The signal that releases the held platform pick of a window. */
function releaseOf(name: string): string {
  return `${name}-go`;
}

/** Opens window `name` on `harness` and holds its connect at the platform pick, with its indicator reading "Opening Remote". */
async function connectingWindow(name: string): Promise<void> {
  appendScript([
    {
      ...platformAnswer('linux'),
      match: 'Select the platform',
      window: name,
      after: releaseOf(name),
    },
    ...dismissals(name),
  ]);
  await openWindow('harness', name);
  await indicatorReads(name, 'Opening Remote', 60_000);
}

/** Lets a held connect of window `name` go on and waits until the window is connected. */
async function finishConnecting(name: string): Promise<void> {
  signal(releaseOf(name));
  await connectedWithin(name, 120_000);
}

/** The keys of the user's settings, as the file holds them. */
function settingsKeys(): string[] {
  const text = readUserSettings();
  return text === undefined
    ? []
    : Object.keys(JSON.parse(text) as Record<string, unknown>).sort();
}

describe('Remote-SSH commands run where they do not apply (F-2006, card #2817)', function () {
  this.timeout(600_000);

  let saved: string | undefined;
  let unbind: (() => void) | undefined;

  before(async () => {
    saved = readUserSettings();
    await userSettings({'remote.SSH.remotePlatform': PLATFORMS});
    unbind = bindKeys([
      ...COMMANDS.map(command => ({
        key: `ctrl+alt+${command.letter}`,
        command: command.id,
      })),
      {
        key: `ctrl+alt+${PROBE_LETTER}`,
        command: 'workbench.action.showCommands',
      },
    ]);
    // The help links' domain is trusted, so core's link prompt (Editor limitation #5073) is not a change the rows read.
    await trustedThrough('local', 'Remote-SSH: Help', 'https://github.com');
  });

  afterEach(async () => {
    await closeAllButLocal();
  });

  after(async () => {
    unbind?.();
    restoreUserSettings(saved);
    await resetTrustedDomains('local');
  });

  it('F-2006 AC-14 (c2817-empty-window): in an empty local window, New Window on Active Host, Provide Feedback, Kill Current VS Code Server and Open Web UI run by keybinding open no window, start no connection, change no settings or configuration file, leave the window usable, and show at most R-46’s notice', async () => {
    const {name, logFile} = await freshWindow();
    await bindingsAreLive(name);
    const results: Array<{
      command: string;
      changed: string[];
      unexpected: string[];
    }> = [];
    const logBefore = connectionLog().length;
    for (const command of [NEW_WINDOW, FEEDBACK, KILL_CURRENT, WEB_UI]) {
      const {before, after} = await pressed(name, command);
      results.push({
        command: command.title,
        changed: changes(before, after),
        unexpected: unexpectedToasts(before, after, [outOfContext(command)]),
      });
    }
    deepStrictEqual(
      {
        results,
        connecting: connectionLog()
          .slice(logBefore)
          .filter(line => CONNECTION_LINE.test(line)),
        usable: await usable(name),
        // The presses reached the extension: it was inactive and the first command activated it.
        activations: sshActivations(logFile),
        active: await extensionActive(name, SSH_EXTENSION),
      },
      {
        results: [NEW_WINDOW, FEEDBACK, KILL_CURRENT, WEB_UI].map(command => ({
          command: command.title,
          changed: [],
          unexpected: [],
        })),
        connecting: [],
        usable: true,
        activations: [`onCommand:${NEW_WINDOW.id}`],
        active: true,
      },
    );
  });

  it('F-2001 AC-23 (c3869-command-events): each command the palette hides in a local window, run by keybinding where it is hidden, activates the extension with the event of its own command and leaves the R-46 contract whole: no window, file, picker, dialog or connection changes, no notice but the optional one, and the window stays usable', async () => {
    /** The window and settings in which the palette hides a command: an empty window, or one of its own. */
    const contexts: Array<{
      command: PressedCommand;
      settings?: Record<string, unknown>;
      open?: () => Promise<string>;
    }> = [
      {command: NEW_WINDOW},
      {command: FEEDBACK},
      {command: KILL_CURRENT},
      {command: WEB_UI},
      // Hidden when the extension does not run a local connection server.
      {command: KILL_LOCAL, settings: {'remote.SSH.useLocalServer': false}},
      // Hidden in a virtual workspace.
      {command: GET_STARTED, open: openMemoryWindow},
    ];
    const results: Array<{
      command: string;
      events: string[];
      changed: string[];
      unexpected: string[];
      connecting: string[];
      usable: boolean;
    }> = [];
    for (const {command, settings, open} of contexts) {
      if (settings !== undefined) {
        await userSettings(settings);
      }
      try {
        const {name, logFile} = await windowWithLog(open ?? emptyLocalWindow);
        await bindingsAreLive(name);
        if (command === KILL_LOCAL) {
          appendScript([
            {
              surface: 'hostPick',
              match: 'Select configured SSH host',
              answer: 'dismiss',
              window: name,
            },
          ]);
        }
        const logBefore = connectionLog().length;
        const {before, after} = await pressed(name, command);
        // Only the host pick of Kill Local Connection Server is sanctioned (F-2006 AC-17); a picker of any other is a change.
        let done = after;
        if (command === KILL_LOCAL && after.picker) {
          await pressEscape(name);
          await settle(1000);
          done = await effectsOf(name);
        }
        results.push({
          command: command.title,
          events: sshActivations(logFile),
          changed: changes(before, done),
          unexpected: unexpectedToasts(before, done, [outOfContext(command)]),
          connecting: connectionLog()
            .slice(logBefore)
            .filter(line => CONNECTION_LINE.test(line)),
          usable: await usable(name),
        });
        await closeAllButLocal();
      } finally {
        if (settings !== undefined) {
          await userSettings(
            Object.fromEntries(
              Object.keys(settings).map(key => [key, undefined]),
            ),
          );
        }
      }
    }
    deepStrictEqual(
      results,
      contexts.map(({command}) => ({
        command: command.title,
        events: [`onCommand:${command.id}`],
        changed: [],
        unexpected: [],
        connecting: [],
        usable: true,
      })),
    );
  });

  it('F-2006 AC-15 (c2817-connected): in a connected SSH window, Get Started with SSH and Open Web UI without enableWebAccess run by keybinding leave the connection up, write nothing, and show at most R-46’s notice', async () => {
    await openConnected('c2817-connected');
    await bindingsAreLive('c2817-connected');
    const results: Array<{
      command: string;
      changed: string[];
      unexpected: string[];
      connected: boolean;
    }> = [];
    for (const command of [GET_STARTED, WEB_UI]) {
      const {before, after} = await pressed('c2817-connected', command);
      results.push({
        command: command.title,
        changed: changes(before, after),
        unexpected: unexpectedToasts(before, after, [outOfContext(command)]),
        connected: await connected('c2817-connected'),
      });
    }
    deepStrictEqual(
      results,
      [GET_STARTED, WEB_UI].map(command => ({
        command: command.title,
        changed: [],
        unexpected: [],
        connected: true,
      })),
    );
  });

  /** The AC-16 row of a disconnected window, with the default settings or with `remote.SSH.useLocalServer` false. */
  async function disconnectedWindowRow(useLocalServer: boolean): Promise<void> {
    const name = `c2817-disconnected-${useLocalServer ? 'default' : 'no-local-server'}`;
    if (!useLocalServer) {
      await userSettings({'remote.SSH.useLocalServer': false});
    }
    try {
      // A window that stays connected to `harness` through the presses: a connection server that a press stopped would end
      // its connection, which no read of the helper processes can tell from a helper that left on its own after the
      // refused window's failure.
      await openConnected(`${name}-keeper`);
      await failedWindow('refused', name);
      await bindingsAreLive(name);
      const results: Array<{
        command: string;
        settingsChanged: boolean;
        keeperConnected: boolean;
        serversBefore: boolean;
        servers: boolean;
        stillSsh: boolean;
        usable: boolean;
        reloaded: boolean;
        unexpected: string[];
      }> = [];
      for (const command of [NEW_WINDOW, KILL_CURRENT, WEB_UI]) {
        const {before, after} = await pressed(name, command);
        // A confirmation the command asks for is not answered: Escape leaves the window as it was.
        if (after.dialog) {
          await pressEscape(name);
          await settle(1000);
        }
        const done = await effectsOf(name);
        results.push({
          command: command.title,
          settingsChanged:
            JSON.stringify(before.files) !== JSON.stringify(done.files),
          keeperConnected: await connected(`${name}-keeper`),
          // The keeper's server runs before the press, so "every server still runs" is not true of an empty list.
          serversBefore: before.servers.length > 0,
          servers: before.servers.every(server =>
            done.servers.includes(server),
          ),
          stillSsh: (await windowState(name)).remoteName === 'ssh-remote',
          usable: await usable(name),
          reloaded: before.activations !== done.activations,
          unexpected: unexpectedToasts(before, done, [outOfContext(command)]),
        });
      }
      deepStrictEqual(
        results,
        [NEW_WINDOW, KILL_CURRENT, WEB_UI].map(command => ({
          command: command.title,
          settingsChanged: false,
          keeperConnected: true,
          serversBefore: true,
          servers: true,
          stillSsh: true,
          usable: true,
          reloaded: false,
          unexpected: [],
        })),
      );
    } finally {
      await userSettings({'remote.SSH.useLocalServer': undefined});
    }
  }

  it('F-2006 AC-16 (c2817-disconnected-default): in a disconnected SSH window with the default settings, New Window on Active Host, Kill Current VS Code Server and Open Web UI run by keybinding leave it an SSH window and usable, change no settings file, stop no connection server, kill no server and show at most R-46’s notice', async () => {
    await disconnectedWindowRow(true);
  });

  it('F-2006 AC-16 (c2817-disconnected-no-local-server): in a disconnected SSH window with remote.SSH.useLocalServer false, New Window on Active Host, Kill Current VS Code Server and Open Web UI run by keybinding leave it an SSH window and usable, change no settings file, stop no connection server, kill no server and show at most R-46’s notice', async () => {
    await disconnectedWindowRow(false);
  });

  it('F-2006 AC-17 (c2817-kill-local-escape): with remote.SSH.useLocalServer false, Kill Local Connection Server For Host... run by keybinding in a local and in a connected window changes nothing when Escape is pressed in any picker, and a host pick it shows has the placeholder of STR:S127', async () => {
    await userSettings({'remote.SSH.useLocalServer': false});
    try {
      const local = await emptyLocalWindow();
      await openConnected('c2817-kill-local');
      const picks: string[] = [];
      const results: Array<{
        window: string;
        changed: string[];
        unexpected: string[];
      }> = [];
      for (const name of [local, 'c2817-kill-local']) {
        appendScript([
          {
            surface: 'hostPick',
            match: 'Select configured SSH host',
            answer: 'dismiss',
            window: name,
          },
        ]);
        await bindingsAreLive(name);
        const {before, after} = await pressed(name, KILL_LOCAL);
        if (after.picker) {
          await pressEscape(name);
          await settle(1000);
        }
        const done = await effectsOf(name);
        picks.push(...recordLines('hostPick', name).map(line => line.question));
        results.push({
          window: name === local ? 'local' : 'connected',
          changed: changes(before, done),
          unexpected: unexpectedToasts(before, done, [
            outOfContext(KILL_LOCAL),
          ]),
        });
      }
      deepStrictEqual(
        {
          results,
          // The spec allows no host pick at all ("if a host pick is shown"): an empty list passes, and a pick that is shown must
          // carry STR:S127's placeholder.
          placeholders: picks.filter(
            question => question !== HOST_PICK_PLACEHOLDER,
          ),
          connected: await connected('c2817-kill-local'),
        },
        {
          results: [
            {window: 'local', changed: [], unexpected: []},
            {window: 'connected', changed: [], unexpected: []},
          ],
          placeholders: [],
          connected: true,
        },
      );
    } finally {
      await userSettings({'remote.SSH.useLocalServer': undefined});
    }
  });

  it('F-2006 AC-19 (c2817-clear-hints-connecting): invoking opensshremotes.clearAllSessionHints by keybinding and by executeCommand in a window that is connecting does not break the attempt, which ends connected exactly as a control run without the command does', async () => {
    await userSettings({
      'remote.SSH.useLocalServer': false,
      'remote.SSH.remotePlatform': undefined,
    });
    try {
      await connectingWindow('c2817-control');
      await finishConnecting('c2817-control');
      const control = await connectedEnd('c2817-control');
      await userSettings({'remote.SSH.remotePlatform': undefined});
      await connectingWindow('c2817-clear');
      await bindingsAreLive('c2817-clear');
      await pressControlAlt('c2817-clear', CLEAR_HINTS.letter);
      await inWindow('c2817-clear', CLEAR_HINTS.id);
      await settle();
      const stillConnecting = (
        await statusBarText('c2817-clear', 'status.host')
      ).startsWith('Opening Remote');
      await finishConnecting('c2817-clear');
      deepStrictEqual(
        [stillConnecting, await connectedEnd('c2817-clear'), control.connected],
        [true, control, true],
      );
    } finally {
      await userSettings({
        'remote.SSH.useLocalServer': undefined,
        'remote.SSH.remotePlatform': PLATFORMS,
      });
    }
  });

  it('F-2006 AC-20 (c2817-inactive): in a window in which the extension is not active, the commands the palette hides run by keybinding show no error notification and leave the window usable', async () => {
    const {name, logFile} = await freshWindow();
    const inactiveBefore = !(await extensionActive(name, SSH_EXTENSION));
    await bindingsAreLive(name);
    const errors: string[] = [];
    for (const command of [NEW_WINDOW, KILL_CURRENT, WEB_UI, FEEDBACK]) {
      await pressControlAlt(name, command.letter);
      await settle();
      errors.push(
        ...(await notifications(name)).filter(
          toast =>
            toast !== outOfContext(command) &&
            /error|fail|not found|cannot|unable/i.test(toast),
        ),
      );
    }
    deepStrictEqual(
      {
        inactiveBefore,
        errors,
        usable: await usable(name),
        // The presses reached the extension, which they activated.
        activations: sshActivations(logFile).length > 0,
      },
      {inactiveBefore: true, errors: [], usable: true, activations: true},
    );
  });

  it('F-2006 AC-21 (c2817-no-extra-settings): after the palette listings and the out-of-context runs of this feature in a local and a connected window, settings.json holds no key the user did not write', async () => {
    const local = await emptyLocalWindow();
    await openConnected('c2817-settings');
    await bindingsAreLive(local);
    await bindingsAreLive('c2817-settings');
    const written = settingsKeys();
    const listed = [
      (await remoteSshEntries(local)).length,
      (await remoteSshEntries('c2817-settings')).length,
    ];
    for (const command of [NEW_WINDOW, FEEDBACK, KILL_CURRENT, WEB_UI]) {
      await pressControlAlt(local, command.letter);
      await settle(1500);
    }
    for (const command of [GET_STARTED, WEB_UI]) {
      await pressControlAlt('c2817-settings', command.letter);
      await settle(1500);
    }
    deepStrictEqual(
      [listed.every(count => count > 0), settingsKeys()],
      [true, written],
    );
  });

  it('F-2006 AC-23 (c2817-connecting): in an SSH window that is connecting, New Window on Active Host, Kill Current VS Code Server and Kill Local Connection Server For Host... (Escape in any picker) run by keybinding leave the attempt going, which ends as a control run does, and the window is not closed or reloaded', async () => {
    await userSettings({
      'remote.SSH.useLocalServer': false,
      'remote.SSH.remotePlatform': undefined,
    });
    try {
      await connectingWindow('c2817-control-23');
      await finishConnecting('c2817-control-23');
      const control = await connectedEnd('c2817-control-23');
      await userSettings({'remote.SSH.remotePlatform': undefined});
      await connectingWindow('c2817-pressed');
      appendScript([
        {
          surface: 'hostPick',
          match: 'Select configured SSH host',
          answer: 'dismiss',
          window: 'c2817-pressed',
        },
      ]);
      await bindingsAreLive('c2817-pressed');
      const during: Array<{
        command: string;
        stillConnecting: boolean;
        open: boolean;
        reloaded: boolean;
      }> = [];
      for (const command of [NEW_WINDOW, KILL_CURRENT, KILL_LOCAL]) {
        const {before, after} = await pressed('c2817-pressed', command);
        if (after.picker) {
          await pressEscape('c2817-pressed');
          await settle(1000);
        }
        const done = await effectsOf('c2817-pressed');
        during.push({
          command: command.title,
          stillConnecting: done.indicator.startsWith('Opening Remote'),
          open: isOpen('c2817-pressed'),
          reloaded: before.activations !== done.activations,
        });
      }
      await finishConnecting('c2817-pressed');
      deepStrictEqual(
        [during, await connectedEnd('c2817-pressed')],
        [
          [NEW_WINDOW, KILL_CURRENT, KILL_LOCAL].map(command => ({
            command: command.title,
            stillConnecting: true,
            open: true,
            reloaded: false,
          })),
          control,
        ],
      );
    } finally {
      await userSettings({
        'remote.SSH.useLocalServer': undefined,
        'remote.SSH.remotePlatform': PLATFORMS,
      });
    }
  });

  /** The AC-26 row, with `remote.SSH.experimental.chat` as `chat` (not set when undefined). */
  async function clearHintsRow(chat: boolean | undefined): Promise<void> {
    await userSettings({'remote.SSH.experimental.chat': chat});
    try {
      const local = await emptyLocalWindow();
      await openConnected('c2817-hints');
      const entry = `Remote-SSH: ${CLEAR_HINTS.title}`;
      const results: Array<{window: string; listed: boolean; ui: string[]}> =
        [];
      for (const [name, label] of [
        [local, 'local'],
        ['c2817-hints', 'connected'],
      ] as const) {
        const listed = (await remoteSshEntries(name)).includes(entry);
        await runFromPalette(name, entry);
        await settle();
        results.push({
          window: label,
          listed,
          ui: [
            ...((await quickPickOf(name)) === undefined
              ? []
              : ['a quick pick']),
            ...((await dialogOf(name)) === undefined ? [] : ['a dialog']),
            ...(await notifications(name)),
          ],
        });
      }
      deepStrictEqual(
        [results, await connected('c2817-hints')],
        [
          [
            {window: 'local', listed: true, ui: []},
            {window: 'connected', listed: true, ui: []},
          ],
          true,
        ],
      );
    } finally {
      await userSettings({'remote.SSH.experimental.chat': undefined});
    }
  }

  it('F-2006 AC-26 (c2817-clear-hints-palette-default): with the default settings, "Remote-SSH: Clear previous session metadata (used for enhanced error reporting)" typed into the palette of a local and of a connected window is listed and runs with no UI, and the connected window stays connected', async () => {
    await clearHintsRow(undefined);
  });

  it('F-2006 AC-26 (c2817-clear-hints-palette-true): with remote.SSH.experimental.chat as true, "Remote-SSH: Clear previous session metadata (used for enhanced error reporting)" typed into the palette of a local and of a connected window is listed and runs with no UI, and the connected window stays connected', async () => {
    await clearHintsRow(true);
  });

  it('F-2006 AC-26 (c2817-clear-hints-palette-false): with remote.SSH.experimental.chat as false, "Remote-SSH: Clear previous session metadata (used for enhanced error reporting)" typed into the palette of a local and of a connected window is listed and runs with no UI, and the connected window stays connected', async () => {
    await clearHintsRow(false);
  });
});
