/**
 * @fileoverview The fingerprint pick of a window in the classic wording (F-2305): what it names, what Continue, Cancel and a
 * close with no choice leave in the known-hosts file, and the keywords that change its title.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  ASK_WITHOUT,
  askLines,
  freshKnown,
  harnessHostFingerprint,
  hostBlock,
  reasonless,
  writeConfig,
} from '../windows/config-keywords-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  appendScript,
  closeWindow,
  connected,
  connectedWithin,
  heldLines,
  hostAnswer,
  inWindow,
  nextEmptyName,
  nextEmptyWindow,
  onHostAs,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  signal,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {INSTALL_MILLISECONDS, setting} from '../windows/maintenance.ts';
import {
  skipWhereNoLocalServer,
  usesLocalServer,
} from '../windows/client-skips.ts';

const HOST_KEY_FILE = '/etc/ssh/ssh_host_ed25519_key.pub';

/** The config file and the empty known-hosts file of a host `alias` that asks about its key, with the lines `extra` in its block. */
function askingHost(
  alias: string,
  extra: readonly string[] = [],
): {file: string; known: string} {
  const known = freshKnown(alias);
  const file = writeConfig(alias, [
    hostBlock(alias, [...askLines(known), ...extra], ASK_WITHOUT),
  ]);
  return {file, known};
}

/** Points the editor at a config file of a host `alias` that asks about its key, and gives its known-hosts file. */
async function asking(
  alias: string,
  extra?: readonly string[],
): Promise<string> {
  const {file, known} = askingHost(alias, extra);
  await userSettings({
    'remote.SSH.configFile': file,
    'remote.SSH.remotePlatform': {[alias]: 'linux'},
  });
  return known;
}

/** The lines of the file `file` that are not empty; ssh ends a line with CR LF on Windows. */
function knownLines(file: string): string[] {
  return readFileSync(file, 'utf8')
    .split(/\r?\n/u)
    .filter(line => line.trim() !== '');
}

/** The questions of the picks window `window` was asked, not the held ones. */
function picksOf(window: string): string[] {
  return recordLines('pick', window)
    .filter(line => line.answer !== 'held')
    .map(line => line.question);
}

/** The scripted dismissals of the failure dialog and the action pick that follow a refused connection of `window`. */
function refusals(window: string) {
  return [
    {
      surface: 'failureDialog',
      match: 'Could not establish connection',
      answer: 'dismiss',
      window,
    },
    {
      surface: 'mitigationPick',
      match: 'Pick an action',
      answer: 'dismiss',
      window,
    },
  ] as const;
}

/** The line `known` holds for `alias` with a key that is not the host's: the type and key of a fresh ed25519 key. */
function changedKnown(alias: string): string {
  const folder = variable('HARNESS_RUN_FOLDER');
  const other = path.join(folder, `${alias}.other`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', other]);
  const [type, key] = readFileSync(`${other}.pub`, 'utf8').split(/\s+/);
  const known = path.join(folder, `${alias}.known`);
  writeFileSync(known, `${alias} ${type ?? ''} ${key ?? ''}\n`);
  return known;
}

/** Points the editor at a config file of a host `alias` whose known-hosts file is `known`, with `checking` as its StrictHostKeyChecking. */
async function checking(
  alias: string,
  known: string,
  mode: string,
  settings: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  const file = writeConfig(alias, [
    hostBlock(
      alias,
      [
        `UserKnownHostsFile ${known}`,
        `StrictHostKeyChecking ${mode}`,
        `HostKeyAlias ${alias}`,
        'HashKnownHosts no',
      ],
      ASK_WITHOUT,
    ),
  ]);
  await userSettings({
    'remote.SSH.configFile': file,
    'remote.SSH.remotePlatform': {[alias]: 'linux'},
    ...settings,
  });
}

/**
 * The dialog the refusal of a connection shows when the key of the host changed: with that reason where the local
 * connection server is used, with none in the terminal mode (F-2305 BR-6), which a Windows client always uses (#3943).
 */
function changedDialog(alias: string): string {
  return usesLocalServer()
    ? `Could not establish connection to "${alias}": Remote host key has changed, port forwarding is disabled.`
    : reasonless(alias);
}

/** The questions of the failure dialogs window `window` showed. */
function failuresOf(window: string): string[] {
  return recordLines('failureDialog', window).map(line => line.question);
}

/** Waits for window `window` to show `count` failure dialogs. */
function failuresShown(
  window: string,
  count: number,
  milliseconds: number,
): Promise<void> {
  return waitFor(
    `${window} to show ${String(count)} failure dialogs`,
    () => recordLines('failureDialog', window).length >= count,
    milliseconds,
  );
}

/** The script entry that answers the failure dialog of window `window` with Retry. */
function retryEntry(window: string) {
  return {
    surface: 'failureDialog',
    match: 'Could not establish connection',
    answer: {button: 'Retry'},
    window,
  } as const;
}

/** Answers the fingerprint pick of the window `alias` with `answer` and checks the failure dialog, the known-hosts file and that the window is unconnected. */
async function cancelledPick(
  alias: string,
  answer: 'no' | 'dismiss',
): Promise<void> {
  const known = await asking(alias);
  const settings = readUserSettings();
  appendScript([
    {surface: 'pick', match: 'fingerprint', answer, window: alias},
    ...refusals(alias),
  ]);
  try {
    await openWindow(alias, alias);
    await waitFor(
      `${alias} to show the failure dialog`,
      () => recordLines('failureDialog', alias).length > 0,
      90_000,
    );
    await new Promise(resolve => setTimeout(resolve, 5000));
    deepStrictEqual(
      [
        recordLines('failureDialog', alias).map(line => line.question),
        knownLines(known),
        await connected(alias),
        readUserSettings() === settings,
      ],
      [[reasonless(alias)], [], false, true],
    );
  } finally {
    await closeWindow(alias).catch(() => undefined);
  }
}

/** Connects window `alias` to a host whose known key changed, with StrictHostKeyChecking `mode`, and checks the refusal, that nothing was asked, and that no file and no setting changed. */
async function changedKeyRefused(alias: string, mode: string): Promise<void> {
  const known = changedKnown(alias);
  await checking(alias, known, mode);
  const settings = readUserSettings();
  appendScript(refusals(alias));
  try {
    const before = readFileSync(known, 'utf8');
    await openWindow(alias, alias);
    await failuresShown(alias, 1, 60_000);
    deepStrictEqual(
      {
        failures: failuresOf(alias),
        asked: [
          ...recordLines('pick', alias),
          ...recordLines('maskedInput', alias),
        ].length,
        known: readFileSync(known, 'utf8') === before,
        settingsKept: readUserSettings() === settings,
      },
      {
        failures: [changedDialog(alias)],
        asked: 0,
        known: true,
        settingsKept: true,
      },
    );
  } finally {
    await closeWindow(alias).catch(() => undefined);
  }
}

/** Waits for window `window` to be asked its fingerprint pick. */
function pickAsked(window: string): Promise<void> {
  return waitFor(
    `${window} to ask the fingerprint pick`,
    () => picksOf(window).length > 0,
    90_000,
  );
}

/** Connects window `alias` through a scripted Continue in its fingerprint pick, and gives the pick's question, the known-hosts lines the connect wrote and whether the connect left the user settings as they were. */
async function throughPick(
  alias: string,
): Promise<{question: string; written: number; settingsKept: boolean}> {
  const known = await asking(alias);
  const settings = readUserSettings();
  const linesBefore = knownLines(known).length;
  appendScript([
    {surface: 'pick', match: 'fingerprint', answer: 'yes', window: alias},
  ]);
  await openWindow(alias, alias);
  await connectedWithin(alias, INSTALL_MILLISECONDS);
  return {
    question: picksOf(alias)[0] ?? '',
    written: knownLines(known).length - linesBefore,
    settingsKept: readUserSettings() === settings,
  };
}

describe('host-key questions in a window (card #3019, F-2305)', function () {
  this.timeout(600_000);

  let saved: string | undefined;
  let fingerprint = '';

  before(async () => {
    saved = readUserSettings();
    fingerprint = (await harnessHostFingerprint()) ?? '';
  });

  after(() => {
    restoreUserSettings(saved);
  });

  it('F-2305 AC-11 (c3019-continue): Continue in the fingerprint pick connects the window, and ssh has written the host’s key', async () => {
    const alias = 'c3019-continue';
    const known = await asking(alias);
    const settings = readUserSettings();
    const linesBefore = knownLines(known).length;
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'yes', window: alias},
    ]);
    try {
      await openWindow(alias, alias);
      await connectedWithin(alias, INSTALL_MILLISECONDS);
      const key = (await onHostAs('harness', 'cat', HOST_KEY_FILE))
        .trim()
        .split(/\s+/)
        .slice(0, 2);
      deepStrictEqual(
        [
          picksOf(alias),
          knownLines(known).length - linesBefore,
          knownLines(known)[0]?.split(/\s+/).slice(-2),
          readUserSettings() === settings,
        ],
        [[`"${alias}" has fingerprint "${fingerprint}".`], 1, key, true],
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });

  it('F-2305 AC-12, AC-13 (c3019-cancel-no): Cancel ends in the failure dialog with no reason, leaves the known-hosts file empty, and leaves the window unconnected', async () => {
    await cancelledPick('c3019-cancel-no', 'no');
  });

  it('F-2305 AC-12, AC-13 (c3019-cancel-closed): the pick closed with no choice, which is how Escape and a loss of focus reach the extension, ends in the failure dialog with no reason, leaves the known-hosts file empty, and leaves the window unconnected', async () => {
    await cancelledPick('c3019-cancel-closed', 'dismiss');
  });

  it('F-2305 AC-9 (c3019-typed): a typed user@host gets the pick with the host part only', async () => {
    const alias = 'c3019-typed';
    const known = freshKnown(alias);
    const file = writeConfig(alias, [
      hostBlock(
        'localhost',
        [...askLines(known), 'HashKnownHosts no'],
        ASK_WITHOUT,
      ),
    ]);
    await userSettings({
      'remote.SSH.configFile': file,
      'remote.SSH.remotePlatform': {localhost: 'linux'},
    });
    const settings = readUserSettings();
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), alias);
    mkdirSync(folder, {recursive: true});
    const first = await openFolderWindow(folder);
    let next: string | undefined;
    try {
      // The local folder window reloads as an empty remote window, whose name the next empty window has.
      const opened = nextEmptyName();
      appendScript([
        hostAnswer(first, {typed: 'harness@localhost'}),
        {surface: 'pick', match: 'fingerprint', answer: 'no', window: opened},
        ...refusals(opened),
      ]);
      next = await nextEmptyWindow(() =>
        inWindow(first, 'opensshremotes.openEmptyWindowInCurrentWindow'),
      );
      await pickAsked(next);
      await failuresShown(next, 1, 90_000);
      deepStrictEqual(
        [picksOf(next), readUserSettings() === settings],
        [[`"localhost" has fingerprint "${fingerprint}".`], true],
      );
    } finally {
      await closeWindow(next ?? first).catch(() => undefined);
    }
  });

  it('F-2305 AC-10 (c3019-md5): with FingerprintHash md5 the pick’s fingerprint is the MD5: one', async () => {
    const alias = 'c3019-md5';
    await asking(alias, ['FingerprintHash md5']);
    const settings = readUserSettings();
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'no', window: alias},
      ...refusals(alias),
    ]);
    try {
      const hashed =
        (
          await onHostAs(
            'harness',
            'ssh-keygen',
            '-l',
            '-E',
            'md5',
            '-f',
            HOST_KEY_FILE,
          )
        )
          .trim()
          .split(' ')[1] ?? '';
      await openWindow(alias, alias);
      await pickAsked(alias);
      await failuresShown(alias, 1, 90_000);
      deepStrictEqual(
        [picksOf(alias), readUserSettings() === settings],
        [[`"${alias}" has fingerprint "${hashed}".`], true],
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });

  it('F-2305 AC-24 (c3019-keyalias): with HostKeyAlias the pick names the picked alias and ssh’s line names the key alias', async () => {
    const alias = 'c3019-keyalias';
    const known = await asking(alias, [
      'HostKeyAlias c3019-keyname',
      'HashKnownHosts no',
    ]);
    const settings = readUserSettings();
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'yes', window: alias},
    ]);
    try {
      await openWindow(alias, alias);
      await connectedWithin(alias, INSTALL_MILLISECONDS);
      deepStrictEqual(
        [
          picksOf(alias),
          knownLines(known).map(line => line.split(/\s+/)[0]),
          readUserSettings() === settings,
        ],
        [
          [`"${alias}" has fingerprint "${fingerprint}".`],
          ['c3019-keyname'],
          true,
        ],
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });

  it('F-2305 AC-25 (c3019-visual): with VisualHostKey yes the pick’s title is the fingerprint alone, with no picture', async () => {
    const alias = 'c3019-visual';
    await asking(alias, ['VisualHostKey yes']);
    const settings = readUserSettings();
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'no', window: alias},
      ...refusals(alias),
    ]);
    try {
      await openWindow(alias, alias);
      await pickAsked(alias);
      await failuresShown(alias, 1, 90_000);
      deepStrictEqual(
        [picksOf(alias), readUserSettings() === settings],
        [[`"${alias}" has fingerprint "${fingerprint}".`], true],
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });
  it('F-2305 AC-16, AC-28 (c3021-changed-ask): a changed key with StrictHostKeyChecking ask fails at once with the reason that the key changed, asks nothing, and changes no file and no setting', async function () {
    skipWhereNoLocalServer(this);
    await changedKeyRefused('c3021-changed-ask', 'ask');
  });

  it('F-2305 AC-16, AC-28 (c3021-changed-yes): a changed key with StrictHostKeyChecking yes fails at once with the reason that the key changed, asks nothing, and changes no file and no setting', async function () {
    skipWhereNoLocalServer(this);
    await changedKeyRefused('c3021-changed-yes', 'yes');
  });

  it('F-2305 AC-16, AC-28 (c3021-changed-acceptnew): a changed key with StrictHostKeyChecking accept-new fails at once with the reason that the key changed, asks nothing, and changes no file and no setting', async function () {
    skipWhereNoLocalServer(this);
    await changedKeyRefused('c3021-changed-acceptnew', 'accept-new');
  });

  it('F-2305 AC-17 (c3021-retry-changed): Retry on the changed key’s dialog gives the same dialog again and changes no file', async () => {
    const alias = 'c3021-retry-changed';
    const known = changedKnown(alias);
    await checking(alias, known, 'ask');
    const settings = readUserSettings();
    appendScript([retryEntry(alias), ...refusals(alias)]);
    try {
      const before = readFileSync(known, 'utf8');
      await openWindow(alias, alias);
      await failuresShown(alias, 2, 90_000);
      deepStrictEqual(
        {
          failures: failuresOf(alias),
          known: readFileSync(known, 'utf8') === before,
          settingsKept: readUserSettings() === settings,
        },
        {
          failures: [changedDialog(alias), changedDialog(alias)],
          known: true,
          settingsKept: true,
        },
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });

  it('F-2305 AC-18 (c3021-changed-terminal): in terminal mode the dialog of a changed key has no reason', async () => {
    const alias = 'c3021-changed-terminal';
    const known = changedKnown(alias);
    const saved = readUserSettings();
    await checking(alias, known, 'ask', {'remote.SSH.useLocalServer': false});
    const settings = readUserSettings();
    appendScript(refusals(alias));
    try {
      const before = readFileSync(known, 'utf8');
      await openWindow(alias, alias);
      await failuresShown(alias, 1, 60_000);
      deepStrictEqual(
        {
          failures: failuresOf(alias),
          asked: picksOf(alias).length,
          known: readFileSync(known, 'utf8') === before,
          settingsKept: readUserSettings() === settings,
        },
        {
          failures: [reasonless(alias)],
          asked: 0,
          known: true,
          settingsKept: true,
        },
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
      restoreUserSettings(saved);
    }
  });

  it('F-2305 AC-34 (c3021-retry-pick): after a refused pick, Retry never accepts the key without Continue', async () => {
    const alias = 'c3021-retry-pick';
    const known = await asking(alias);
    const settings = readUserSettings();
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'no', window: alias},
      retryEntry(alias),
      {surface: 'pick', match: 'fingerprint', answer: 'no', window: alias},
      ...refusals(alias),
    ]);
    try {
      await openWindow(alias, alias);
      await failuresShown(alias, 2, 90_000);
      deepStrictEqual(
        {
          known: knownLines(known),
          failures: failuresOf(alias),
          settingsKept: readUserSettings() === settings,
        },
        {
          known: [],
          failures: [reasonless(alias), reasonless(alias)],
          settingsKept: true,
        },
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
    }
  });
});

describe('host-key questions in the terminal and the login terminal (card #3025, F-2305)', function () {
  this.timeout(600_000);

  let saved: string | undefined;
  let fingerprint = '';

  before(async () => {
    saved = readUserSettings();
    fingerprint = (await harnessHostFingerprint()) ?? '';
  });

  after(() => {
    restoreUserSettings(saved);
  });

  it('F-2305 AC-30 (c3025-terminal-pick): in the terminal mode with remote.SSH.showLoginTerminal off, the window meets the fingerprint pick of the classic wording, and Continue connects it', async () => {
    const alias = 'c3025-terminal-pick';
    const before = readUserSettings();
    await setting('remote.SSH.useLocalServer', false);
    await setting('remote.SSH.showLoginTerminal', false);
    try {
      deepStrictEqual(await throughPick(alias), {
        question: `"${alias}" has fingerprint "${fingerprint}".`,
        written: 1,
        settingsKept: true,
      });
    } finally {
      await closeWindow(alias).catch(() => undefined);
      restoreUserSettings(before);
    }
  });

  it('F-2305 AC-33 (c3025-login-terminal): in local-server mode with remote.SSH.showLoginTerminal true, the unknown key is asked as without the setting, and Continue connects it', async () => {
    const alias = 'c3025-login-terminal';
    const before = readUserSettings();
    const known = await asking(alias);
    await setting('remote.SSH.showLoginTerminal', true);
    const settings = readUserSettings();
    const linesBefore = knownLines(known).length;
    appendScript([
      {
        surface: 'pick',
        match: 'fingerprint',
        answer: 'yes',
        window: alias,
        after: 'c3025-login-go',
      },
    ]);
    try {
      await openWindow(alias, alias);
      const deadline = Date.now() + 90_000;
      while (heldLines(alias).length === 0) {
        if (Date.now() > deadline) {
          throw new Error(`${alias} never showed the fingerprint pick`);
        }
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      signal('c3025-login-go');
      await connectedWithin(alias, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          picks: recordLines('pick', alias)
            .filter(line => line.answer !== 'held')
            .map(line => ({
              question: line.question,
              answer: line.answer,
              matched: line.matched,
            })),
          written: knownLines(known).length - linesBefore,
          settingsKept: readUserSettings() === settings,
        },
        {
          picks: [
            {
              question: `"${alias}" has fingerprint "${fingerprint}".`,
              answer: 'yes',
              matched: true,
            },
          ],
          written: 1,
          settingsKept: true,
        },
      );
    } finally {
      signal('c3025-login-go');
      await closeWindow(alias).catch(() => undefined);
      restoreUserSettings(before);
    }
  });
});

describe('host-key questions across two windows (card #3023, F-2305)', function () {
  this.timeout(600_000);

  let saved: string | undefined;

  before(() => {
    saved = readUserSettings();
  });

  after(() => {
    restoreUserSettings(saved);
  });

  it('F-2305 AC-44 (c3023-shared-known): with the first window connected through the shared local server and the key removed from the known-hosts file, the second connects to the same host without any host-key question', async function () {
    skipWhereNoLocalServer(this);
    const alias = 'c3023-shared-known';
    const before = readUserSettings();
    const known = await asking(alias, [
      `HostKeyAlias ${alias}`,
      'HashKnownHosts no',
    ]);
    const settings = readUserSettings();
    const first = `${alias}-a`;
    const next = `${alias}-b`;
    appendScript([
      {surface: 'pick', match: 'fingerprint', answer: 'yes', window: first},
    ]);
    try {
      await openWindow(alias, first);
      await connectedWithin(first, INSTALL_MILLISECONDS);
      const firstWritten = knownLines(known).length;
      writeFileSync(known, '');
      await openWindow(alias, next);
      await connectedWithin(next, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          firstWritten,
          picks: picksOf(next),
          masked: recordLines('maskedInput', next),
          known: knownLines(known),
          settingsKept: readUserSettings() === settings,
        },
        {firstWritten: 1, picks: [], masked: [], known: [], settingsKept: true},
      );
    } finally {
      await closeWindow(first).catch(() => undefined);
      await closeWindow(next).catch(() => undefined);
      restoreUserSettings(before);
    }
  });
});
