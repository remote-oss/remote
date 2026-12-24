/**
 * @fileoverview The rows of F-2301 that need a new window (audit #3861): "Connect to Host..." from a local window and
 * from an SSH window, with the host picked, typed, or refused, each read in the window it opens and in the window that
 * ran the command. The host pick is answered from the script, so what the extension shows of its own rows is read
 * from the record; the rows that need the editor's own pick are in the connect-pickers suite.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  appendScript,
  connectedEmpty,
  connectionLog,
  connectedWithin,
  hexOf,
  hostAliases,
  hostAnswer,
  hostPort,
  inWindow,
  listedPagesNow,
  nextEmptyName,
  nextEmptyWindow,
  openWindow,
  recordLines,
  rememberNewPage,
  userSettings,
  waitFor,
  windowEvents,
  windowState,
  withoutActivity,
} from '../windows/harness.ts';
import {activeWindowName} from '../windows/display.ts';
import {
  closeAllButLocal,
  dismissals,
  FIXED_ROWS,
} from '../windows/maintenance.ts';
import {
  connectedIndicator,
  detailedQuickPickRows,
  dialogOf,
  groupedQuickPickRows,
  pageHasFocus,
  pageText,
  pressEnter,
  pressEscape,
  quickPickOf,
  statusBarText,
} from '../windows/renderer.ts';
import {keepingSettings, PLATFORMS} from '../windows/tunnel-support.ts';

const execFileAsync = promisify(execFile);

/**
 * What the dialog says of a connection that the local ssh client fails for the text it prints, first match first: F-2105
 * BR-10 and 7.E1 (S137) and F-2603 BR-3 (S140, S097 and S014). A text that none matches gives no reason.
 */
const FAILURE_REASONS = [
  {
    source: 'S137, F-2105 BR-10, 7.E1',
    text: 'Connection timed out',
    reason: 'The connection timed out.',
  },
  {
    source: 'S140, F-2603 BR-3',
    text: 'Operation timed out',
    reason: 'The operation timed out.',
  },
  {
    source: 'S097, F-2603 BR-3',
    text: 'No route to host',
    reason: 'No route to host.',
  },
  {
    source: 'S014, F-2603 BR-3',
    text: "Can't assign requested address",
    reason: "Can't assign requested address.",
  },
] as const;

/** The dialog's question for host `host` when the local ssh client's own failure prints `stderr`, with the table's source of it. */
function expectedFailureOf(host: string, stderr: string) {
  const matched = FAILURE_REASONS.find(each => stderr.includes(each.text));
  return {
    question:
      matched === undefined
        ? `Could not establish connection to "${host}".`
        : `Could not establish connection to "${host}": ${matched.reason}`,
    source: matched?.source ?? 'no reason',
  };
}

/** What the local ssh client, the program the connection log says the extension used, prints on failing to reach `address`. */
async function sshFailureOf(
  address: string,
  logged: readonly string[],
): Promise<string> {
  const program = logged
    .map(line => /Using ssh client: (.+)$/u.exec(line)?.[1])
    .findLast(found => found !== undefined);
  if (program === undefined) {
    throw new Error(
      `the connection log names no ssh client; its first lines: ${JSON.stringify(logged.slice(0, 10))}`,
    );
  }
  try {
    await execFileAsync(
      program,
      [
        '-F',
        'none',
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=15',
        '-p',
        '22',
        `harness@${address}`,
        'exit',
      ],
      {timeout: 30_000},
    );
  } catch (caught) {
    return String((caught as {stderr?: unknown}).stderr ?? caught).trim();
  }
  throw new Error(`ssh reached ${address}, which the row expects to fail`);
}

/** The command of "Connect to Host...". */
const CONNECT = 'opensshremotes.openEmptyWindow';

/** The question of the host pick and the two fixed rows that end it. */
const HOST_QUESTION = 'Select configured SSH host or enter user@host';

/** The placeholder of the remote indicator's menu. */
const MENU_PLACEHOLDER = 'Select an option to open a Remote Window';

/** How long a new window may take to appear after the pick, in milliseconds: the criterion says about 2 s. */
const APPEARS_MILLISECONDS = 5000;

/** What a window shows of itself, with how many times its agent activated and deactivated. */
async function snapshot(name: string) {
  const state = withoutActivity(await windowState(name));
  const events = windowEvents(name).map(each => each.event);
  return {
    state,
    activated: events.filter(event => event === 'activated').length,
    deactivated: events.filter(event => event === 'deactivated').length,
  };
}

/**
 * Opens the window that `typed` in the host pick of the local window makes, scripts it to dismiss its failure dialog,
 * and gives its name, the authority it shows and the question of its dialog once the dialog has been shown.
 */
async function failingWindowOf(typed: string) {
  const next = nextEmptyName();
  appendScript([hostAnswer('local', {typed}), ...dismissals(next)]);
  const name = await nextEmptyWindow(() => inWindow('local', CONNECT));
  if (name !== next) {
    throw new Error(
      `the window opened as ${name}, not as ${next}, the name its dismissals were written for`,
    );
  }
  try {
    await waitFor(
      `the failure dialog of ${name}`,
      () => recordLines('failureDialog', name).length > 0,
      60_000,
    );
  } catch (caught) {
    throw new Error(
      `${String(caught)}; the window recorded ${JSON.stringify(recordLines(undefined, name))} and shows ${JSON.stringify(await windowState(name))}, the indicator ${JSON.stringify(await statusBarText(name, 'status.host').catch(() => '?'))}, the dialog ${JSON.stringify(await dialogOf(name).catch(() => '?'))} and the page ${JSON.stringify((await pageText(name).catch(() => '?')).slice(0, 600))}`,
      {cause: caught},
    );
  }
  return {
    name,
    scripted: next,
    authority: (await windowState(name)).remoteAuthority,
    question: recordLines('failureDialog', name)[0]?.question,
  };
}

describe('Connect to Host... opens a new window (audit #3861, F-2301)', function () {
  this.timeout(900_000);
  beforeEach(async () => {
    await closeAllButLocal();
    await userSettings({...PLATFORMS});
  });

  it('F-2301 AC-2, AC-3 (c3861-menu): the remote indicator menu starts with the Remote-SSH section, whose first row is Connect to Host... focused and then Connect Current Window to Host..., and picking the first row opens the host pick of the command', async () => {
    const mark = recordLines('hostPick', 'local').length;
    appendScript([
      hostAnswer('local', 'dismiss'),
      hostAnswer('local', 'dismiss'),
    ]);
    void inWindow('local', 'workbench.action.remote.showMenu').catch(
      () => undefined,
    );
    await waitFor(
      'the indicator menu',
      async () =>
        (await quickPickOf('local'))?.placeholder === MENU_PLACEHOLDER,
      30_000,
    );
    const groups = await groupedQuickPickRows('local');
    const rows = await detailedQuickPickRows('local');
    await pressEnter('local');
    await waitFor(
      'the host pick of the menu row',
      () => recordLines('hostPick', 'local').length > mark,
      30_000,
    );
    await inWindow('local', CONNECT);
    const [fromMenu, fromCommand] = recordLines('hostPick', 'local').slice(
      mark,
    );
    deepStrictEqual(
      [
        groups[0],
        groups[1],
        rows[0]?.focused,
        fromMenu?.question,
        fromMenu?.items,
      ],
      [
        {label: 'Connect to Host...', separator: 'Remote-SSH'},
        {label: 'Connect Current Window to Host...', separator: ''},
        true,
        HOST_QUESTION,
        fromCommand?.items,
      ],
    );
    await pressEscape('local').catch(() => undefined);
  });

  it('F-2301 AC-6, AC-7, AC-33 (c3861-alias): a configured host picked opens a new window with no folder on ssh-remote+<alias> within seconds, whose indicator reads SSH: <alias> without the alias port and whose explorer says No Folder Opened, Connected to remote. and Open Folder, while the picking window stays as it was', async () => {
    const before = await snapshot('local');
    appendScript([hostAnswer('local', {label: 'harness'})]);
    const began = Date.now();
    const next = await nextEmptyWindow(() => inWindow('local', CONNECT));
    const appeared = Date.now() - began;
    await connectedEmpty(next, 'harness', 90_000);
    const indicator = await connectedIndicator(next);
    await waitFor(
      'the empty explorer',
      async () => (await pageText(next)).includes('Connected to remote.'),
      60_000,
    );
    const text = await pageText(next);
    const state = await windowState(next);
    process.stdout.write(
      `the new window appeared ${String(appeared)} ms after the pick\n`,
    );
    deepStrictEqual(
      [
        state.remoteAuthority,
        state.folders,
        indicator,
        ['No Folder Opened', 'Connected to remote.', 'Open Folder'].map(each =>
          text.includes(each),
        ),
        appeared <= APPEARS_MILLISECONDS,
        await snapshot('local'),
      ],
      [
        'ssh-remote+harness',
        [],
        'SSH: harness',
        [true, true, true],
        true,
        before,
      ],
    );
  });

  it('F-2301 AC-9 (c3861-user-host): user@host typed opens a new window whose authority is the hex of {hostName, user} and whose indicator reads SSH: <host> and never the user', async () => {
    appendScript([hostAnswer('local', {typed: 'harness@127.0.0.1'})]);
    const next = await nextEmptyWindow(() => inWindow('local', CONNECT));
    const payload = hexOf({hostName: '127.0.0.1', user: 'harness'});
    await connectedEmpty(next, payload, 90_000);
    deepStrictEqual(
      [
        (await windowState(next)).remoteAuthority,
        await connectedIndicator(next),
      ],
      [`ssh-remote+${payload}`, 'SSH: 127.0.0.1'],
    );
  });

  it('F-2301 AC-10 (c3861-user-host-port): user@host:port typed opens a new window whose authority encodes the port as a number and whose indicator reads SSH: <host>:<port>', async () => {
    const port = hostPort();
    appendScript([
      hostAnswer('local', {typed: `harness@127.0.0.1:${String(port)}`}),
    ]);
    const next = await nextEmptyWindow(() => inWindow('local', CONNECT));
    const payload = hexOf({hostName: '127.0.0.1', user: 'harness', port});
    await connectedEmpty(next, payload, 90_000);
    deepStrictEqual(
      [
        (await windowState(next)).remoteAuthority,
        await connectedIndicator(next),
      ],
      [`ssh-remote+${payload}`, `SSH: 127.0.0.1:${String(port)}`],
    );
  });

  // AC-23's fourth host, one with a space, reaches no failure dialog yet (#2328), so its row waits for that card.
  it('F-2301 AC-13 (c3861-refused): typed hosts that start with a dash or hold a percent sign or a backslash show no error in the pick and each open a new window, whose dialog says why', async () => {
    const before = await snapshot('local');
    const seen: Array<[string, string | undefined]> = [];
    for (const typed of ['-oProxyCommand=x', 'a%b.invalid', 'a\\b.invalid']) {
      const failed = await failingWindowOf(typed);
      seen.push([typed, failed.question]);
    }
    deepStrictEqual(
      [
        seen,
        recordLines('failureDialog', 'local'),
        recordLines('notice', 'local'),
        await snapshot('local'),
      ],
      [
        [
          [
            '-oProxyCommand=x',
            'Could not establish connection to "-oProxyCommand=x": SSH host name cannot begin with -.',
          ],
          [
            'a%b.invalid',
            'Could not establish connection to "a%b.invalid": SSH host name cannot include the character %.',
          ],
          [
            'a\\b.invalid',
            'Could not establish connection to "a\\b.invalid": SSH host name cannot include the character \\.',
          ],
        ],
        [],
        [],
        before,
      ],
    );
  });

  it('F-2301 AC-21 (c3861-unresolved): a typed host that cannot be resolved opens a new window whose dialog names the host with Could not resolve hostname and whose More Actions... pick lists Open Recent... second', async () => {
    const next = nextEmptyName();
    appendScript([
      hostAnswer('local', {typed: 'nohost.invalid'}),
      {
        surface: 'failureDialog',
        match: 'Could not establish connection',
        answer: {button: 'More Actions...'},
        window: next,
      },
      {
        surface: 'mitigationPick',
        match: 'Pick an action',
        answer: 'dismiss',
        window: next,
      },
    ]);
    const name = await nextEmptyWindow(() => inWindow('local', CONNECT));
    await waitFor(
      'the pick of actions',
      () => recordLines('mitigationPick', name).length > 0,
      120_000,
    );
    deepStrictEqual(
      [
        name,
        recordLines('failureDialog', name)[0]?.question,
        recordLines('mitigationPick', name)[0]?.items?.[1],
      ],
      [
        next,
        'Could not establish connection to "nohost.invalid": Could not resolve hostname.',
        'Open Recent...',
      ],
    );
  });

  // AC-31's other host, a port over 65535, reaches no failure dialog yet (#3949), so only this half has a row.
  // A timeout of 5 s keeps the wait of a client whose connect to fe80::1 times out, as a Windows client's does, within
  // the dialog's.
  it('F-2301 AC-31 (c3861-bracket-part): a typed bracketed address with a user and a port opens a new window whose dialog names the address and gives the reason of the local ssh client’s own failure, none where that failure has no reason', async () => {
    await keepingSettings(async () => {
      await userSettings({...PLATFORMS, 'remote.SSH.connectTimeout': 5});
      const mark = connectionLog().length;
      const failed = await failingWindowOf('harness@[fe80::1]:22');
      const stderr = await sshFailureOf('fe80::1', connectionLog().slice(mark));
      const expected = expectedFailureOf('fe80::1', stderr);
      process.stdout.write(
        `the local ssh's failure for fe80::1: ${JSON.stringify(stderr)}, so the dialog says ${JSON.stringify(expected.question)} (${expected.source})\n`,
      );
      deepStrictEqual(
        [failed.question, expected.source, stderr],
        [expected.question, expected.source, stderr],
      );
    });
  });

  it('F-2301 AC-32 (c3861-several): hosts picked one after another from the same window each open a window of their own, which connects or fails on its own, and the picking window stays as it was', async () => {
    const before = await snapshot('local');
    appendScript([hostAnswer('local', {label: 'harness'})]);
    const first = await nextEmptyWindow(() => inWindow('local', CONNECT));
    const failing = nextEmptyName();
    appendScript([
      hostAnswer('local', {label: 'nowhere'}),
      ...dismissals(failing),
    ]);
    const second = await nextEmptyWindow(() => inWindow('local', CONNECT));
    appendScript([hostAnswer('local', {label: 'harness'})]);
    const third = await nextEmptyWindow(() => inWindow('local', CONNECT));
    await connectedEmpty(first, 'harness', 90_000);
    await connectedEmpty(third, 'harness', 90_000);
    await waitFor(
      'the failure dialog of the second window',
      () => recordLines('failureDialog', second).length > 0,
      120_000,
    );
    deepStrictEqual(
      [
        new Set([first, second, third]).size,
        second,
        (await windowState(first)).remoteAuthority,
        (await windowState(second)).remoteAuthority,
        (await windowState(third)).remoteAuthority,
        recordLines('failureDialog', second)[0]?.question,
        await snapshot('local'),
      ],
      [
        3,
        failing,
        'ssh-remote+harness',
        'ssh-remote+nowhere',
        'ssh-remote+harness',
        'Could not establish connection to "nowhere": Could not resolve hostname.',
        before,
      ],
    );
  });

  it('F-2301 AC-14, AC-15 (c3861-from-ssh): the pick of a window on a host lists the local client’s hosts, a host picked opens another new window while that window stays connected, and the same host picked again opens a further window and leaves the existing one unfocused', async () => {
    await openWindow('harness', 'c3861-ssh');
    await connectedWithin('c3861-ssh', 120_000);
    const before = await snapshot('c3861-ssh');
    appendScript([hostAnswer('c3861-ssh', {label: 'noforward'})]);
    const pagesBeforeOther = await listedPagesNow();
    const other = await nextEmptyWindow(() => inWindow('c3861-ssh', CONNECT));
    await rememberNewPage(other, pagesBeforeOther);
    const listed = recordLines('hostPick', 'c3861-ssh')[0]?.items;
    appendScript([hostAnswer('c3861-ssh', {label: 'harness'})]);
    const pagesBeforeAgain = await listedPagesNow();
    const again = await nextEmptyWindow(() => inWindow('c3861-ssh', CONNECT));
    await rememberNewPage(again, pagesBeforeAgain);
    await connectedEmpty(again, 'harness', 90_000);
    await waitFor(
      'the page of the new window to hold the focus',
      () => pageHasFocus(again),
      30_000,
    );
    // The display's active window is read with the X11 tools, which only Linux has; every client reads the pages' own focus.
    const displayUnfocused: boolean[] = [];
    if (process.platform === 'linux') {
      const active = await activeWindowName();
      process.stdout.write(
        `the active window after the second pick: ${active}\n`,
      );
      displayUnfocused.push(active !== '[c3861-ssh]');
    }
    deepStrictEqual(
      [
        listed,
        (await windowState(other)).remoteAuthority,
        (await windowState(again)).remoteAuthority,
        new Set([other, again]).size,
        await snapshot('c3861-ssh'),
        await connectedWithin('c3861-ssh', 30_000).then(() => true),
        await pageHasFocus('c3861-ssh'),
        await pageHasFocus(again),
        ...displayUnfocused,
      ],
      [
        [...hostAliases(), ...FIXED_ROWS],
        'ssh-remote+noforward',
        'ssh-remote+harness',
        2,
        before,
        true,
        false,
        true,
        ...(process.platform === 'linux' ? [true] : []),
      ],
    );
  });
});
