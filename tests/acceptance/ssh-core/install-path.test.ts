/**
 * @fileoverview The server install location the user setting picks (card #2487, F-2407): the folder it names on the
 * host, the check the client makes of the value before any SSH connection, and what a changed value waits for.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  acceptedKeyLogins,
  appendScript,
  closeWindow,
  connected,
  connectedWithin,
  connectionLog,
  inWindow,
  onHost,
  openWindow,
  recordLines,
  rendererLines,
  readUserSettings,
  reloadWindow,
  restoreUserSettings,
  signal,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {activations} from '../windows/folder-windows.ts';
import {
  DATA_FOLDER,
  INSTALL_MILLISECONDS,
  closeAllButLocal,
  dismissals,
  freshHost,
  openConnected,
  pickHost,
  runWith,
  setting,
} from '../windows/maintenance.ts';
import {
  dialogOf,
  notifications,
  pageText,
  settingRow,
  settingsTab,
  settingsTabs,
} from '../windows/renderer.ts';
import {PLATFORMS, keepingSettings} from '../windows/tunnel-support.ts';
import {
  cellsOf,
  failedOn,
  wholeTableOf,
} from '../windows/troubleshooting-support.ts';
import {hintRecords, waitForRecords} from '../windows/hint-store.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';

/** The setting that names the install folder. */
const SETTING = 'remote.SSH.serverInstallPath';

/** The remote user's home on the host. */
const HOME = '/home/harness';

/** The server data folder the launch's editor writes on the host. */
const SERVER_NAME = path.basename(DATA_FOLDER);

/** The setting's host entry for `folder`. */
function value(folder: string): Record<string, unknown> {
  return {harness: folder};
}

/** The dialog's detail of a connect the client refused with `value` (7.E1). */
function invalidDetail(value: string): string {
  return `Could not establish connection to "harness": Provided: "${value}".`;
}

/** The dialog's detail of a connect whose install folder the host could not create (7.E2). */
const DIR_DETAIL = `Could not establish connection to "harness": Failed to create the remote server's install directory.`;

/** The `ls -a` entries of `folder`, or `undefined` when the host has no such listing. */
async function listed(folder: string): Promise<string[] | undefined> {
  try {
    return (await onHost('ls', '-a', folder)).trim().split(/\s+/u);
  } catch {
    return undefined;
  }
}

/** Whether `folder` holds the launch's server data folder. */
async function serverAt(folder: string): Promise<boolean> {
  return (await listed(folder))?.includes(SERVER_NAME) ?? false;
}

/** The part of the connect's failure text that every failure dialog carries, for a script entry's match. */
const DIALOG_MATCH = 'Could not establish connection';

/**
 * The refusal dialog's buttons in the order the record holds — the extension's own, primary first — not the
 * left-to-right order a user sees (F-2601 56–58). The failure suite compares the record against this order.
 */
const FAILURE_BUTTONS: readonly string[] = [
  'Close Remote',
  'Retry',
  'More Actions...',
];

/** Waits for window `name`'s failure dialog to be recorded and gives the line: its text and the buttons it was shown with. */
async function refusedLine(name: string, milliseconds = 30_000) {
  await waitFor(
    `the failure dialog of ${name}`,
    () => recordLines('failureDialog', name).length > 0,
    milliseconds,
  );
  return recordLines('failureDialog', name)[0];
}

/** `text` without its white space (the table draws a space as a no-break space): the row compares what is written. */
function squeezed(text: string): string {
  return text.replaceAll(/\s/gu, '');
}

/** The cells of column `column` of the data rows of `table`, one per line. */
function columnOf(table: readonly string[], column: number): string[] {
  const end = table.findIndex(
    (line, index) => index > 2 && line.startsWith('╚'),
  );
  return table
    .slice(3, end)
    .map(line => cellsOf(line)[column] ?? '')
    .filter(cell => cell !== '');
}

/** The setting's description as the manifest declares it: the nls text with its format holes filled. */
function settingDescription(): string {
  const folder = path.join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    'packages',
    'remote-ssh',
  );
  const manifest = JSON.parse(
    readFileSync(path.join(folder, 'package.json'), 'utf8'),
  ) as {
    contributes: {
      configuration: {
        properties: Record<
          string,
          {description?: string; markdownDescription?: string}
        >;
      };
    };
  };
  const strings = JSON.parse(
    readFileSync(path.join(folder, 'package.nls.json'), 'utf8'),
  ) as Record<string, string>;
  const declared = manifest.contributes.configuration.properties[SETTING];
  const reference =
    declared?.description ?? declared?.markdownDescription ?? '';
  return strings[reference.replaceAll('%', '')] ?? reference;
}

describe('the install location the user setting picks (card #2487)', function () {
  this.timeout(600_000);
  let saved: string | undefined;

  before(async () => {
    saved = readUserSettings();
    await userSettings({
      ...PLATFORMS,
      'terminal.integrated.tabs.hideCondition': 'never',
      'terminal.integrated.fontSize': 6,
    });
    await closeAllButLocal();
  });

  after(async () => {
    restoreUserSettings(saved);
    await closeAllButLocal();
  });

  it('F-2407 AC-1 (c2487-install): a writable absolute folder for the host gets the server, and the window connects with no message that names the folder', async () => {
    const folder = `${HOME}/cust1`;
    const other = 'c2487-install-default';
    await keepingSettings(async () => {
      await freshHost();
      await setting(SETTING, value(folder));
      const name = 'c2487-install';
      appendScript(dismissals(name));
      appendScript(dismissals(other));
      try {
        await openConnected(name, INSTALL_MILLISECONDS);
        await waitFor(
          `the server in ${folder}`,
          async () =>
            (await listed(`${folder}/${SERVER_NAME}/bin`)) !== undefined,
          60_000,
        );
        // The texts of this connect, read before the comparison install below touches the host.
        const measured = {
          server: await serverAt(folder),
          binary: (await listed(`${folder}/${SERVER_NAME}/bin`)) !== undefined,
          homeBinary:
            (await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined,
          progress: recordLines('progress', name).map(line => line.question),
          messages: await notifications(name),
        };
        await closeWindow(name).catch(() => undefined);
        // A default install made the same way: its progress texts and notifications are what the row compares
        // against, so "the same progress texts" and "no extra message" both read the product's own default.
        await freshHost();
        await setting(SETTING, undefined);
        await openConnected(other, INSTALL_MILLISECONDS);
        await waitFor(
          'the server in the home folder',
          async () =>
            (await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined,
          60_000,
        );
        deepStrictEqual(measured, {
          server: true,
          binary: true,
          homeBinary: false,
          progress: recordLines('progress', other).map(line => line.question),
          messages: await notifications(other),
        });
      } finally {
        await closeWindow(name).catch(() => undefined);
        await closeWindow(other).catch(() => undefined);
        await setting(SETTING, undefined);
      }
    });
  });

  it('F-2407 AC-2 (c2487-reuse): a connect through the running connection server, and one after the server is killed, reuse the folder and make no new one', async () => {
    const folder = `${HOME}/cust2`;
    await keepingSettings(async () => {
      await freshHost();
      await setting(SETTING, value(folder));
      const names = ['c2487-reuse-a', 'c2487-reuse-b', 'c2487-reuse-c'];
      for (const name of names) {
        appendScript(dismissals(name));
      }
      try {
        await openConnected(names[0] ?? '', INSTALL_MILLISECONDS);
        await openConnected(names[1] ?? '', INSTALL_MILLISECONDS);
        await runWith('local', 'opensshremotes.cleanLocalServer', [
          pickHost('harness'),
        ]);
        await openConnected(names[2] ?? '', INSTALL_MILLISECONDS);
        deepStrictEqual(
          {
            entries: (await listed(folder))?.filter(
              entry => entry !== '.' && entry !== '..',
            ),
            home: (await listed(HOME))?.filter(entry =>
              entry.startsWith('cust2'),
            ),
            downloads: names
              .slice(1)
              .map(name =>
                recordLines('progress', name).some(line =>
                  line.question.includes('Downloading VS Code Server'),
                ),
              ),
          },
          {
            entries: [SERVER_NAME],
            home: ['cust2'],
            downloads: [false, false],
          },
        );
      } finally {
        for (const name of names) {
          await closeWindow(name).catch(() => undefined);
        }
        await setting(SETTING, undefined);
      }
    });
  });

  it('F-2407 AC-3 (c2487-parents): every missing parent level of the folder is created, and the install succeeds', async () => {
    const base = `${HOME}/p3`;
    const folder = `${base}/a/b`;
    await keepingSettings(async () => {
      await freshHost();
      await setting(SETTING, value(folder));
      const name = 'c2487-parents';
      appendScript(dismissals(name));
      try {
        await openConnected(name, INSTALL_MILLISECONDS);
        deepStrictEqual(
          {
            levels: [
              (await listed(base))?.includes('a') ?? false,
              (await listed(`${base}/a`))?.includes('b') ?? false,
              await serverAt(folder),
            ],
          },
          {levels: [true, true, true]},
        );
      } finally {
        await closeWindow(name).catch(() => undefined);
        await setting(SETTING, undefined);
      }
    });
  });

  it('F-2407 AC-4 (c2487-default): no entry, an empty object, an empty string, null and a non-object value all install into the home folder, with no message about the setting', async () => {
    await keepingSettings(async () => {
      const shapes: Array<string | Record<string, unknown> | undefined> = [
        undefined,
        {},
        value(''),
        {harness: null},
        'a plain string',
      ];
      const home = [];
      const dialogs = [];
      const names = shapes.map(
        (each, index) => `c2487-default-${String(index)}`,
      );
      for (const name of names) {
        appendScript(dismissals(name));
      }
      for (const [index, shape] of shapes.entries()) {
        await userSettings({
          ...PLATFORMS,
          ...(shape === undefined ? {} : {[SETTING]: shape}),
        });
        // The home install of one shape would be reused by the next connect, so every shape meets a fresh host.
        await freshHost();
        const name = names[index] ?? '';
        await openConnected(name, INSTALL_MILLISECONDS);
        home.push((await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined);
        dialogs.push(recordLines('failureDialog', name).length);
        await closeWindow(name).catch(() => undefined);
      }
      deepStrictEqual(
        {
          home,
          dialogs,
          mentions: (await notifications('local')).filter(text =>
            text.includes(SETTING),
          ).length,
        },
        {
          home: [true, true, true, true, true],
          dialogs: [0, 0, 0, 0, 0],
          mentions: 0,
        },
      );
    });
  });

  it('F-2407 AC-5 (c2487-keys): a key that is not the alias — the host name, another case, a star, a glob — leaves the home folder', async () => {
    const config = readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8');
    const block = config.slice(config.indexOf('Host harness\n'));
    const hostName =
      block === '' ? '' : (/HostName (\S+)/u.exec(block)?.slice(1)[0] ?? '');
    await keepingSettings(async () => {
      const keys = [hostName, 'Harness', '*', 'harn*'];
      const folder = `${HOME}/k5`;
      const named = [];
      const home = [];
      for (const [index, key] of keys.entries()) {
        await userSettings({
          ...PLATFORMS,
          [SETTING]: {[key]: folder},
        });
        // A leftover home install would be reused by the next connect, so every key meets a fresh host.
        await freshHost();
        const name = `c2487-keys-${String(index)}`;
        appendScript(dismissals(name));
        await openConnected(name, INSTALL_MILLISECONDS);
        named.push(await serverAt(folder));
        home.push((await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined);
        await closeWindow(name).catch(() => undefined);
      }
      deepStrictEqual(
        {host: hostName !== '', named, home},
        {
          host: true,
          named: [false, false, false, false],
          home: [true, true, true, true],
        },
      );
    });
  });

  it('F-2407 AC-6 (c2487-shapes): a trailing slash, a .. segment and a doubled leading slash install into the folder the host resolves the written path to', async () => {
    const shapes: Array<[string, string]> = [
      [`${HOME}/ts6/`, `${HOME}/ts6`],
      [`${HOME}/up6/../up6b`, `${HOME}/up6b`],
      [`//${HOME.slice(1)}/dbl6`, `${HOME}/dbl6`],
    ];
    await keepingSettings(async () => {
      const resolved = [];
      for (const [index, [written, target]] of shapes.entries()) {
        await userSettings({
          ...PLATFORMS,
          [SETTING]: value(written),
        });
        // A connect joining a running connection server installs nothing new, so every shape meets a fresh host.
        await runWith('local', 'opensshremotes.cleanLocalServer', [
          pickHost('harness'),
        ]);
        const name = `c2487-shapes-${String(index)}`;
        appendScript(dismissals(name));
        await openConnected(name, INSTALL_MILLISECONDS);
        resolved.push(await serverAt(target));
        await closeWindow(name).catch(() => undefined);
      }
      deepStrictEqual({resolved}, {resolved: [true, true, true]});
    });
  });

  it('F-2407 AC-7 (c2487-invalid): a value that is not a plain absolute path is checked on the client: no SSH login, and the dialog holds the value as written', async () => {
    await keepingSettings(async () => {
      const values = ['relative/inst', '$HOME/inst'];
      const since = new Date().toISOString();
      const details = [];
      const buttons = [];
      for (const [index, item] of values.entries()) {
        // A connect joining a running connection server reuses it without re-reading the value, so each
        // refused connect meets a fresh host.
        await freshHost();
        await setting(SETTING, value(item));
        const name = `c2487-invalid-${String(index)}`;
        appendScript([
          {
            surface: 'failureDialog',
            match: DIALOG_MATCH,
            answer: 'dismiss',
            window: name,
          },
        ]);
        try {
          await openWindow('harness', name);
          const line = await refusedLine(name);
          details.push(line?.question);
          buttons.push(line?.buttons);
        } finally {
          await closeWindow(name).catch(() => undefined);
        }
      }
      deepStrictEqual(
        {
          details,
          buttons,
          logins: await acceptedKeyLogins(since),
        },
        {
          details: values.map(invalidDetail),
          buttons: [FAILURE_BUTTONS, FAILURE_BUTTONS],
          logins: 0,
        },
      );
    });
  });

  it('F-2407 AC-8 (c2487-charset-a): the dollars, quotes, backtick, semicolon, asterisk, at, comma, equals, percent, tilde, colon and sharp in an absolute value are all refused as in AC-7, with no SSH login', async () => {
    await keepingSettings(async () => {
      const chars = [
        '$',
        '"',
        "'",
        '`',
        ';',
        '*',
        '@',
        ',',
        '=',
        '%',
        '~',
        ':',
        '#',
      ];
      const since = new Date().toISOString();
      const details = [];
      const buttons = [];
      const items = chars.map(each => `/c8${each}`);
      for (const [index, item] of items.entries()) {
        // A connect joining a running connection server reuses it without re-reading the value, so each
        // refused connect meets a fresh host.
        await freshHost();
        await setting(SETTING, value(item));
        const name = `c2487-charset-${String(index)}`;
        appendScript([
          {
            surface: 'failureDialog',
            match: DIALOG_MATCH,
            answer: 'dismiss',
            window: name,
          },
        ]);
        try {
          await openWindow('harness', name);
          const line = await refusedLine(name);
          details.push(line?.question ?? '');
          buttons.push(line?.buttons);
        } finally {
          await closeWindow(name).catch(() => undefined);
        }
      }
      deepStrictEqual(
        {details, buttons, logins: await acceptedKeyLogins(since)},
        {
          details: items.map(invalidDetail),
          buttons: items.map(() => FAILURE_BUTTONS),
          logins: 0,
        },
      );
    });
  });

  it('F-2407 AC-8 (c2487-charset-b): the bang, ampersand, brackets, braces, angle, pipe, question, caret, plus, backslash, tab and non-ASCII letter in an absolute value are all refused as in AC-7, with no SSH login', async () => {
    await keepingSettings(async () => {
      const chars = [
        '!',
        '&',
        '(',
        ')',
        '[',
        ']',
        '{',
        '}',
        '<',
        '>',
        '|',
        '?',
        '^',
        '+',
        '\\',
        '\t',
        'é',
      ];
      const since = new Date().toISOString();
      const details = [];
      const buttons = [];
      const items = chars.map(each => `/c8${each}`);
      for (const [index, item] of items.entries()) {
        // A connect joining a running connection server reuses it without re-reading the value, so each
        // refused connect meets a fresh host.
        await freshHost();
        await setting(SETTING, value(item));
        const name = `c2487-charset2-${String(index)}`;
        appendScript([
          {
            surface: 'failureDialog',
            match: DIALOG_MATCH,
            answer: 'dismiss',
            window: name,
          },
        ]);
        try {
          await openWindow('harness', name);
          const line = await refusedLine(name);
          details.push(line?.question ?? '');
          buttons.push(line?.buttons);
        } finally {
          await closeWindow(name).catch(() => undefined);
        }
      }
      deepStrictEqual(
        {details, buttons, logins: await acceptedKeyLogins(since)},
        {
          details: items.map(invalidDetail),
          buttons: items.map(() => FAILURE_BUTTONS),
          logins: 0,
        },
      );
    });
  });

  it('F-2407 AC-10 (c2487-retry): "Retry" at the refused value\'s dialog, with the value unchanged, brings the same dialog back and still no SSH login', async () => {
    const item = 'relative/inst';
    await keepingSettings(async () => {
      const since = new Date().toISOString();
      // A connect joining a running connection server reuses it without re-reading the value, so the refused
      // connect meets a fresh host.
      await freshHost();
      await setting(SETTING, value(item));
      const name = 'c2487-retry';
      appendScript([
        {
          surface: 'failureDialog',
          match: DIALOG_MATCH,
          answer: {button: 'Retry'},
          window: name,
        },
        {
          surface: 'failureDialog',
          match: DIALOG_MATCH,
          answer: 'dismiss',
          window: name,
        },
      ]);
      try {
        await openWindow('harness', name);
        await waitFor(
          `the dialog again on ${name}`,
          () => recordLines('failureDialog', name).length > 1,
          60_000,
        );
        const lines = recordLines('failureDialog', name);
        deepStrictEqual(
          {
            first: lines[0]?.question,
            again: lines[1]?.question,
            againButtons: lines[1]?.buttons,
            logins: await acceptedKeyLogins(since),
          },
          {
            first: invalidDetail(item),
            again: invalidDetail(item),
            againButtons: FAILURE_BUTTONS,
            logins: 0,
          },
        );
      } finally {
        await closeWindow(name).catch(() => undefined);
        await setting(SETTING, undefined);
      }
    });
  });

  it('F-2407 AC-11 (c2487-dircannot): a parent that cannot be written, a slash, an existing file and an existing non-writable folder all give the install directory dialog', async () => {
    await onHost('mkdir', '-p', `${HOME}/ro11`);
    await onHost('chmod', '0555', `${HOME}/ro11`);
    await onHost('touch', `${HOME}/f11`);
    await onHost('mkdir', `${HOME}/nw11`);
    await onHost('chmod', '0555', `${HOME}/nw11`);
    try {
      const values = [`${HOME}/ro11/inner`, '/', `${HOME}/f11`, `${HOME}/nw11`];
      const details = [];
      const buttons = [];
      for (const [index, item] of values.entries()) {
        // A connect joining a running connection server reuses it without re-reading the value, so each
        // refused connect meets a fresh host.
        await freshHost();
        await setting(SETTING, value(item));
        const name = `c2487-dircannot-${String(index)}`;
        appendScript([
          {
            surface: 'failureDialog',
            match: DIALOG_MATCH,
            answer: 'dismiss',
            window: name,
          },
        ]);
        try {
          await openWindow('harness', name);
          const line = await refusedLine(name, INSTALL_MILLISECONDS);
          details.push(line?.question);
          buttons.push(line?.buttons);
        } finally {
          await closeWindow(name).catch(() => undefined);
        }
      }
      deepStrictEqual(
        {
          details,
          buttons,
        },
        {
          details: [DIR_DETAIL, DIR_DETAIL, DIR_DETAIL, DIR_DETAIL],
          buttons: [
            FAILURE_BUTTONS,
            FAILURE_BUTTONS,
            FAILURE_BUTTONS,
            FAILURE_BUTTONS,
          ],
        },
      );
    } finally {
      await onHost('chmod', '0755', `${HOME}/ro11`).catch(() => undefined);
      await onHost('chmod', '0755', `${HOME}/nw11`).catch(() => undefined);
      await onHost('rm', '-f', `${HOME}/f11`).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-12 (c2487-homedir): without the setting, a home directory the remote user cannot write gives the same dialog', async () => {
    await freshHost();
    const name = 'c2487-homedir';
    // A left-over install in the home would be reused by the connect; the failure must meet an absent one.
    await onHost('rm', '-rf', DATA_FOLDER);
    // openWindow creates the window's folder as the remote user; it must exist before the home is read-only.
    await onHost('mkdir', '-p', `${HOME}/${name}`);
    await onHost('chown', 'harness', `${HOME}/${name}`);
    await onHost('chmod', '0555', HOME);
    try {
      await setting(SETTING, undefined);
      appendScript([
        {
          surface: 'failureDialog',
          match: DIALOG_MATCH,
          answer: 'dismiss',
          window: name,
        },
      ]);
      await openWindow('harness', name);
      const line = await refusedLine(name, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          detail: line?.question,
          buttons: line?.buttons,
        },
        {
          detail: DIR_DETAIL,
          buttons: FAILURE_BUTTONS,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await onHost('chmod', '0755', HOME).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it("F-2407 AC-13 (c2487-failtable): the install directory failure's table lists its status, its message with $HOME and the setting, and the four mitigations in order", async () => {
    await onHost('mkdir', `${HOME}/ro13`);
    await onHost('chmod', '0555', `${HOME}/ro13`);
    const name = 'c2487-failtable';
    const homeName = 'c2487-failtable-home';
    appendScript(dismissals(name));
    appendScript(dismissals(homeName));
    async function readingOf(window: string) {
      const table = await wholeTableOf(window);
      return {
        status: squeezed(columnOf(table, 0).join('')),
        message: squeezed(columnOf(table, 1).join('')),
        mitigations: squeezed(columnOf(table, 2).join('')),
      };
    }
    try {
      await userSettings({
        ...PLATFORMS,
        'terminal.integrated.tabs.hideCondition': 'never',
        'terminal.integrated.fontSize': 6,
        [SETTING]: value(`${HOME}/ro13`),
      });
      await failedOn('harness', name);
      const failed = await readingOf(name);
      // The Given lists AC-11's or AC-12's failure, so the row reads both: AC-12's is a home the remote user
      // cannot write and no setting, and it draws the same table.
      await closeWindow(name).catch(() => undefined);
      await onHost('chmod', '0755', `${HOME}/ro13`).catch(() => undefined);
      await setting(SETTING, undefined);
      await freshHost();
      await onHost('rm', '-rf', DATA_FOLDER);
      await onHost('mkdir', '-p', `${HOME}/${homeName}`);
      await onHost('chown', 'harness', `${HOME}/${homeName}`);
      await onHost('chmod', '0555', HOME);
      await failedOn('harness', homeName);
      const home = await readingOf(homeName);
      const expected = {
        status: 'CreateInstallDirFailed',
        message: squeezed(
          `The install directory on the remote host could not be created. By default this is the '$HOME' directory and can be overridden with the setting ${SETTING} (Failed to create the remote server's install directory)`,
        ),
        mitigations: squeezed(
          `•Remove or edit setting ${SETTING}•Ensure that the parent directory exists•Ensure that the remote user has write permissions to the parent directory•Ensure there is sufficient free disk space on the remote machine`,
        ),
      };
      deepStrictEqual({failed, home}, {failed: expected, home: expected});
    } finally {
      await closeWindow(name).catch(() => undefined);
      await closeWindow(homeName).catch(() => undefined);
      await onHost('chmod', '0755', `${HOME}/ro13`).catch(() => undefined);
      await onHost('chmod', '0755', HOME).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-14 (c2487-retryfix): the folder made writable at the dialog, then "Retry", reloads the window, installs into the folder and connects', async () => {
    await freshHost();
    await onHost('mkdir', '-p', `${HOME}/ro14`);
    await onHost('chmod', '0555', `${HOME}/ro14`);
    const name = 'c2487-retryfix';
    const hold = 'c2487-retryfix-hold';
    appendScript([
      {
        surface: 'failureDialog',
        match: DIALOG_MATCH,
        answer: {button: 'Retry'},
        window: name,
        after: hold,
      },
    ]);
    try {
      await setting(SETTING, value(`${HOME}/ro14/inner`));
      await openWindow('harness', name);
      await waitFor(
        `the held dialog on ${name}`,
        () =>
          recordLines('failureDialog', name).some(
            line => line.answer === 'held',
          ),
        INSTALL_MILLISECONDS,
      );
      const held = recordLines('failureDialog', name).find(
        line => line.answer === 'held',
      );
      const beforeRetry = activations(name);
      await onHost('chmod', '0755', `${HOME}/ro14`);
      signal(hold);
      await connectedWithin(name, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          detail: held?.question,
          server: await serverAt(`${HOME}/ro14/inner`),
          reloads: activations(name) - beforeRetry,
        },
        {detail: DIR_DETAIL, server: true, reloads: 1},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await onHost('chmod', '0755', `${HOME}/ro14`).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-15 (c2487-inertchange-part): a changed value at a connected window shows nothing and creates nothing, and a reload while the connection server runs keeps the old folder', async function () {
    skipWhereNoLocalServer(this);
    await freshHost();
    const prior = `${HOME}/cust15`;
    const now = `${HOME}/cust15b`;
    const name = 'c2487-inertchange-part';
    try {
      await setting(SETTING, value(prior));
      await openConnected(name, INSTALL_MILLISECONDS);
      await setting(SETTING, value(now));
      await new Promise(resolve => setTimeout(resolve, 8_000));
      try {
        // The reload ends the extension host before the command can answer, so the harness's own
        // reloadWindow waits for the window's next activation instead of the command's answer.
        await reloadWindow(name);
      } catch (error) {
        console.log(
          `c2487-inertchange-part the reload failed; the open dialog of ${name}: ${JSON.stringify(await dialogOf(name))}`,
        );
        console.log(
          `c2487-inertchange-part the failureDialog records of ${name}: ${JSON.stringify(recordLines('failureDialog', name))}`,
        );
        console.log(
          `c2487-inertchange-part the recent records of ${name}: ${JSON.stringify(recordLines(undefined, name).slice(-6))}`,
        );
        throw error;
      }
      await connectedWithin(name, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          prior: await serverAt(prior),
          now: await serverAt(now),
          dialogs: recordLines('failureDialog', name).length,
        },
        {prior: true, now: false, dialogs: 0},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-16 (c2487-newvalue): after the connection server for the host is ended, the reconnect checks and uses the new value, and the old folder is still on the host', async function () {
    skipWhereNoLocalServer(this);
    await freshHost();
    const prior = `${HOME}/cust16`;
    const now = `${HOME}/cust16b`;
    const name = 'c2487-newvalue';
    const removed = 'c2487-newvalue-removed';
    appendScript(dismissals(removed));
    try {
      // The changed value: the reconnect checks and uses the new value.
      await setting(SETTING, value(prior));
      await openConnected(name, INSTALL_MILLISECONDS);
      await setting(SETTING, value(now));
      const mark = connectionLog().length;
      await runWith('local', 'opensshremotes.cleanLocalServer', [
        pickHost('harness'),
      ]);
      await waitFor(
        `the new folder's server result of ${name}`,
        () =>
          connectionLog()
            .slice(mark)
            .some(line => line.startsWith('Server result: Ok, port ')),
        120_000,
      );
      const serverOk = connectionLog()
        .slice(mark)
        .some(line => line.startsWith('Server result: Ok, port '));
      const priorKept = await serverAt(prior);
      const nowUsed = await serverAt(now);
      await closeWindow(name).catch(() => undefined);
      // The removed value: AC-15's change is "changes or removes the value", so the row carries the removal
      // too. With no setting, the reconnect installs into the home folder, and the old folder stays.
      await freshHost();
      await setting(SETTING, value(prior));
      await openConnected(removed, INSTALL_MILLISECONDS);
      await setting(SETTING, undefined);
      const mark2 = connectionLog().length;
      await runWith('local', 'opensshremotes.cleanLocalServer', [
        pickHost('harness'),
      ]);
      await waitFor(
        `the home folder's server result of ${removed}`,
        () =>
          connectionLog()
            .slice(mark2)
            .some(line => line.startsWith('Server result: Ok, port ')),
        120_000,
      );
      deepStrictEqual(
        {
          serverOk,
          priorKept,
          nowUsed,
          homeAfterRemoval:
            (await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined,
          priorStill: await serverAt(prior),
        },
        {
          serverOk: true,
          priorKept: true,
          nowUsed: true,
          homeAfterRemoval: true,
          priorStill: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await closeWindow(removed).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-17 (c2487-hints): a refused connect stores the error hint with the section 7 message, its mitigations in order and its details', async () => {
    const item = 'relative/inst';
    await inWindow('local', 'opensshremotes.clearAllSessionHints');
    // A connect joining a running connection server reuses it without re-reading the value, so the refused
    // connect meets a fresh host.
    await freshHost();
    const name = 'c2487-hints';
    const dirName = 'c2487-hints-dir';
    appendScript(dismissals(name));
    appendScript(dismissals(dirName));
    try {
      await setting(SETTING, value(item));
      await openWindow('harness', name);
      await refusedLine(name);
      await waitForRecords(
        'the stored error hint',
        () =>
          hintRecords().some(record =>
            record.hints.some(hint => hint.kind === 'error'),
          ),
        60_000,
      );
      const refused = hintRecords()
        .at(-1)
        ?.hints.find(hint => hint.kind === 'error');
      // The Given lists AC-7's or AC-11's failure, so the row reads both: the install directory failure stores
      // its own hint, with the section 7.2 texts.
      await closeWindow(name).catch(() => undefined);
      await setting(SETTING, undefined);
      await inWindow('local', 'opensshremotes.clearAllSessionHints');
      await onHost('mkdir', '-p', `${HOME}/ro17`);
      await onHost('chmod', '0555', `${HOME}/ro17`);
      await freshHost();
      await setting(SETTING, value(`${HOME}/ro17/inner`));
      await openWindow('harness', dirName);
      await waitForRecords(
        'the install directory hint',
        () =>
          hintRecords().some(record =>
            record.hints.some(hint => hint.status === 'CreateInstallDirFailed'),
          ),
        60_000,
      );
      const dirHint = hintRecords()
        .flatMap(record => record.hints)
        .find(hint => hint.status === 'CreateInstallDirFailed');
      deepStrictEqual(
        {
          status: refused?.status,
          message: refused?.message,
          details: refused?.details,
          mitigations: refused?.mitigations,
          dirStatus: dirHint?.status,
          dirMessage: dirHint?.message,
          dirDetails: dirHint?.details,
          dirMitigations: dirHint?.mitigations,
        },
        {
          status: 'InvalidCustomServerPath',
          message: 'The provided custom server path is invalid',
          details: `Provided: "${item}"`,
          mitigations: [
            'Ensure the provide path is an absolute path',
            `Edit setting ${SETTING} to an absolute path on the remote server`,
            `Do not use variables, double quotes, or other non-path characters when setting ${SETTING}`,
            'Delete the setting for this host to use the default path in the user home directory',
          ],
          dirStatus: 'CreateInstallDirFailed',
          dirMessage:
            "The install directory on the remote host could not be created. By default this is the '$HOME' directory and can be overridden with the setting remote.SSH.serverInstallPath",
          dirDetails: "Failed to create the remote server's install directory",
          dirMitigations: [
            `Remove or edit setting ${SETTING}`,
            'Ensure that the parent directory exists',
            'Ensure that the remote user has write permissions to the parent directory',
            'Ensure there is sufficient free disk space on the remote machine',
          ],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await closeWindow(dirName).catch(() => undefined);
      await onHost('chmod', '0755', `${HOME}/ro17`).catch(() => undefined);
      await onHost('rm', '-rf', `${HOME}/ro17`).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-18 (c2487-nonstring): a number for the host makes no SSH connection with an undefined folder, writes no setting or file, and the window stays usable', async () => {
    await freshHost();
    await userSettings({...PLATFORMS, [SETTING]: {harness: 42}});
    const afterWrite = readUserSettings();
    const name = 'c2487-nonstring';
    appendScript(dismissals(name));
    const since = new Date().toISOString();
    try {
      await openWindow('harness', name);
      // The entry is not text, so it counts as none: the connect installs into the home folder. 7.E4 allows either
      // branch, and the row pins the measured one — a stuck window fails the connection, not a page read.
      const usable = await connectedWithin(name, INSTALL_MILLISECONDS).then(
        () => true,
        () => false,
      );
      const stray =
        (await listed(HOME))?.filter(
          entry => entry.includes('undefined') || entry === '42',
        ) ?? [];
      deepStrictEqual(
        {
          logins: await acceptedKeyLogins(since),
          unchanged: readUserSettings() === afterWrite,
          homeInstall:
            (await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined,
          dialogs: recordLines('failureDialog', name).length,
          stray,
          usable,
        },
        {
          logins: 1,
          unchanged: true,
          homeInstall: true,
          dialogs: 0,
          stray: [],
          usable: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-19 (c2487-settingseditor): the Settings editor shows the entry with its exact description and its Item and Value table in the User tab, and a connected window finds none in its Remote or Workspace tab', async () => {
    await inWindow('local', 'workbench.action.openSettings', SETTING);
    const remote = 'c2487-remote-settings';
    appendScript(dismissals(remote));
    try {
      await waitFor(
        'the setting on the Settings editor list',
        async () => (await settingRow('local')) !== undefined,
        30_000,
      );
      const entry = await settingRow('local');
      await openConnected(remote, INSTALL_MILLISECONDS);
      await inWindow(remote, 'workbench.action.openSettings', SETTING);
      await waitFor(
        'the scope tabs on the remote window',
        async () => (await settingsTabs(remote)).length > 0,
        30_000,
      );
      // The row's first read came too early, before the editor took its query (the card's measurement, comment
      // 7437627294): wait for the query on the page, then give each tab's rows time after the click.
      await waitFor(
        'the Settings editor of the remote window to hold its query',
        async () => (await pageText(remote)).includes(SETTING),
        30_000,
      );
      await settingsTab(remote, 'Remote [SSH: harness]');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const remoteText = await pageText(remote);
      // The clicked tab is the selected one, so the text read is the tab's own and not the one before it.
      const remoteTab = (await settingsTabs(remote)).find(
        each => each.label === 'Remote [SSH: harness]',
      );
      await settingsTab(remote, 'Workspace');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const workspaceText = await pageText(remote);
      const workspaceTab = (await settingsTabs(remote)).find(
        each => each.label === 'Workspace',
      );
      console.log(
        `c2487-settingseditor the entry's lines: ${JSON.stringify(entry?.lines ?? [])}`,
      );
      console.log(
        `c2487-settingseditor the expected description: ${JSON.stringify(settingDescription())}`,
      );
      console.log(
        `c2487-settingseditor the remote window's setting lines: ${JSON.stringify(
          remoteText
            .split('\n')
            .filter(line => /ettings|Found/i.test(line))
            .slice(0, 10),
        )}`,
      );
      console.log(
        `c2487-settingseditor the workspace tab's setting lines: ${JSON.stringify(
          workspaceText
            .split('\n')
            .filter(line => /ettings|Found/i.test(line))
            .slice(0, 10),
        )}`,
      );
      deepStrictEqual(
        {
          title: entry?.lines[0],
          description: entry?.lines[2] === settingDescription(),
          table: entry?.lines.slice(3),
          section: entry?.section,
          count: entry?.count,
          tabs: (await settingsTabs(remote)).map(each => each.label),
          remote: remoteText.includes('No Settings Found'),
          workspace: workspaceText.includes('No Settings Found'),
          remoteTabSelected: remoteTab?.selected === true,
          workspaceTabSelected: workspaceTab?.selected === true,
        },
        {
          title: 'Remote.SSH: Server Install Path',
          description: true,
          table: ['Item', 'Value', 'Add Item'],
          section: 'User',
          count: 1,
          tabs: ['User', 'Remote [SSH: harness]', 'Workspace'],
          remote: true,
          workspace: true,
          remoteTabSelected: true,
          workspaceTabSelected: true,
        },
      );
    } finally {
      await inWindow('local', 'workbench.action.closeActiveEditor').catch(
        () => undefined,
      );
      await closeWindow(remote).catch(() => undefined);
    }
  });

  it('F-2407 AC-20 (c2487-retryfixed): the value changed to a writable folder at the dialog, then "Retry", reloads the window and installs into the new folder', async () => {
    await freshHost();
    const item = 'relative/inst';
    const fixed = `${HOME}/q20`;
    const name = 'c2487-retryfixed';
    const hold = 'c2487-retryfixed-hold';
    appendScript([
      {
        surface: 'failureDialog',
        match: DIALOG_MATCH,
        answer: {button: 'Retry'},
        window: name,
        after: hold,
      },
    ]);
    try {
      await setting(SETTING, value(item));
      await openWindow('harness', name);
      await waitFor(
        `the held dialog on ${name}`,
        () =>
          recordLines('failureDialog', name).some(
            line => line.answer === 'held',
          ),
        30_000,
      );
      const held = recordLines('failureDialog', name).find(
        line => line.answer === 'held',
      );
      const beforeRetry = activations(name);
      await setting(SETTING, value(fixed));
      signal(hold);
      await waitFor(
        `the new folder on the host`,
        () => serverAt(fixed),
        120_000,
      );
      await connectedWithin(name, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          detail: held?.question,
          fixed: await serverAt(fixed),
          reloads: activations(name) - beforeRetry,
        },
        {detail: invalidDetail(item), fixed: true, reloads: 1},
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-21 (c2487-userhost): on a window whose authority names the user, a key with the user prefix alone leaves the home folder, and the host part key is used with or without it', async () => {
    const authority = 'harness@127.0.0.1';
    const folder = `${HOME}/ak21`;
    const entries = [
      {[authority]: folder},
      {'127.0.0.1': folder},
      {[authority]: folder, '127.0.0.1': folder},
    ];
    await keepingSettings(async () => {
      const home = [];
      const named = [];
      for (const [index, entry] of entries.entries()) {
        await freshHost();
        await userSettings({
          ...PLATFORMS,
          [SETTING]: entry,
        });
        if (index > 0) {
          await runWith('local', 'opensshremotes.cleanLocalServer', [
            pickHost('harness'),
          ]);
        }
        const name = `c2487-userhost-${String(index)}`;
        await openWindow(authority, name);
        await connectedWithin(name, INSTALL_MILLISECONDS);
        home.push((await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined);
        named.push(await serverAt(folder));
        await closeWindow(name).catch(() => undefined);
      }
      deepStrictEqual(
        {home, named},
        {
          home: [true, false, false],
          named: [false, true, true],
        },
      );
    });
  });

  it('F-2407 AC-22 (c2487-space): an absolute value holding a space gets the server installed in the folder it names and the window connects, never ending with a partly filled folder and the install failure', async () => {
    // Decision F-2407 Q1 (remote-ssh#52): a value holding a space is accepted and installs correctly; the row
    // pins that branch, as AC-18 pins its measured one.
    const item = `${HOME}/with space`;
    await keepingSettings(async () => {
      const since = new Date().toISOString();
      await setting(SETTING, value(item));
      const name = 'c2487-space';
      appendScript(dismissals(name));
      try {
        await openWindow('harness', name);
        // The outcome is read once it has happened — a connected window or the failure dialog — not the folder
        // while it fills: on the reference's 7.E3 path the folder appears about 5 s before the failure.
        await waitFor(
          `the outcome of ${name}`,
          async () =>
            recordLines('failureDialog', name).length > 0 ||
            (await connected(name)),
          120_000,
        );
        const shown = await dialogOf(name);
        const detail = shown?.details ?? '';
        deepStrictEqual(
          {
            refused: detail === invalidDetail(item),
            connected: await connected(name),
            installed: await serverAt(item),
            partlyFilled:
              (await listed(`${item}/${SERVER_NAME}`))?.some(entry =>
                entry.startsWith('code-'),
              ) ?? false,
            installFailed: detail.includes(
              'Failed to install the VS Code Server',
            ),
            logins: await acceptedKeyLogins(since),
          },
          {
            refused: false,
            connected: true,
            installed: true,
            partlyFilled: false,
            installFailed: false,
            logins: 1,
          },
        );
      } finally {
        await closeWindow(name).catch(() => undefined);
        await setting(SETTING, undefined);
      }
    });
  });

  it('F-2407 AC-23 (c2487-reconnectcheck-part): the reconnect at a value that fails the check makes no SSH connection, opens the troubleshooting terminal, shows no refusal dialog, and gives core NotAvailable, not handled', async function () {
    skipWhereNoLocalServer(this);
    await freshHost();
    const good = `${HOME}/cust23`;
    const refused = 'relative/inst';
    const name = 'c2487-reconnectcheck-part';
    appendScript(dismissals(name));
    try {
      await setting(SETTING, value(good));
      await openConnected(name, INSTALL_MILLISECONDS);
      await setting(SETTING, value(refused));
      const since = new Date().toISOString();
      const mark = connectionLog().length;
      await runWith('local', 'opensshremotes.cleanLocalServer', [
        pickHost('harness'),
      ]);
      await waitFor(
        `the connect failure of ${name}`,
        () =>
          connectionLog()
            .slice(mark)
            .some(line => line === 'connect failed: invalidSetting'),
        90_000,
      );
      await waitFor(
        `the NotAvailable line of ${name}`,
        () =>
          rendererLines(name).some(line =>
            line.includes(
              'returned an error {"code":"NotAvailable","detail":false}',
            ),
          ),
        90_000,
      );
      const lines = connectionLog().slice(mark);
      const resolving = lines.findIndex(
        line =>
          line === 'Resolving ssh-remote+harness, attempt 2, reconnection',
      );
      const failed = lines.findIndex(
        line => line === 'connect failed: invalidSetting',
      );
      deepStrictEqual(
        {
          logins: await acceptedKeyLogins(since),
          terminal: (await pageText(name)).includes('Session Troubleshooting'),
          refusal: recordLines(undefined, name).some(
            line => line.surface === 'failureDialog',
          ),
          resolve: resolving !== -1 && failed > resolving,
          rejected: rendererLines(name).some(line =>
            line.includes(
              'returned an error {"code":"NotAvailable","detail":false}',
            ),
          ),
        },
        {
          logins: 0,
          terminal: true,
          refusal: false,
          resolve: true,
          rejected: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });

  it('F-2407 AC-24 (c2487-tilde): the value `~` or `~/…` connects with the leading `~` replaced by the home folder, the server installed in that folder and no 7.E1 dialog', async () => {
    // The product branches on the two forms — `~` alone, then `~/…` — so the criterion takes one case per form.
    await freshHost();
    await setting(SETTING, value('~'));
    const alone = 'c2487-tilde';
    const named = 'c2487-tilde-folder';
    appendScript(dismissals(alone));
    appendScript(dismissals(named));
    try {
      await openConnected(alone, INSTALL_MILLISECONDS);
      // The expansion shows: the window stands on the home folder — no 7.E1 dialog, the home's bin fresh after
      // freshHost, and no folder literally named `~`.
      const aloneHome =
        (await listed(`${HOME}/${SERVER_NAME}/bin`)) !== undefined;
      const aloneDialogs = recordLines('failureDialog', alone).length;
      const tildeFolder = (await listed(HOME))?.includes('~') ?? false;
      await closeWindow(alone).catch(() => undefined);
      // The second form names a folder of the home; a fresh connection server reads the new value and installs
      // into the folder it names.
      await runWith('local', 'opensshremotes.cleanLocalServer', [
        pickHost('harness'),
      ]);
      await setting(SETTING, value('~/c2487-tilde'));
      await openConnected(named, INSTALL_MILLISECONDS);
      deepStrictEqual(
        {
          aloneHome,
          aloneDialogs,
          tildeFolder,
          installed: await serverAt(`${HOME}/c2487-tilde`),
          dialogs: recordLines('failureDialog', named).length,
        },
        {
          aloneHome: true,
          aloneDialogs: 0,
          tildeFolder: false,
          installed: true,
          dialogs: 0,
        },
      );
    } finally {
      await closeWindow(alone).catch(() => undefined);
      await closeWindow(named).catch(() => undefined);
      await setting(SETTING, undefined);
    }
  });
});
