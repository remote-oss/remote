import {deepStrictEqual} from 'node:assert';
import {
  acceptedKeyLogins,
  appendScript,
  closeWindow,
  connectionLog,
  openEmptyWindows,
  inWindow,
  onHost,
  onHostAs,
  openWindow,
  recordLines,
  signal,
  userSettings,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {
  closeAllButLocal,
  dismissals,
  freshHost,
} from '../windows/maintenance.ts';
import {portsRows, statusItem} from '../windows/renderer.ts';
import {unbindablePort} from '../windows/unbindable-port.ts';
import {
  addedSince,
  connectedWith,
  holdPorts,
  keepingSettings,
  listeners,
  PLATFORMS,
  type Listener,
} from '../windows/tunnel-support.ts';

const FAILURE = 'Could not establish connection';
const BUTTONS = ['Close Remote', 'Retry', 'More Actions...'];
const SECOND_SSH = {
  'remote.SSH.useLocalServer': false,
  'remote.SSH.enableDynamicForwarding': false,
};
const TERMINAL_SOCKS = {
  'remote.SSH.useLocalServer': false,
  'remote.SSH.enableDynamicForwarding': true,
};

/** A line of a window's record, as the rows read it. */
interface Seen {
  surface: string;
  question: string;
  details: boolean | undefined;
  buttons: string[] | undefined;
  /** Milliseconds after the window was opened. */
  elapsed: number;
}

/** What a window that was left to fail showed and cost. */
interface Failed {
  lines: Seen[];
  indicator: string;
  added: Listener[];
  logins: number;
}

/** The dialog lines of `failed`. */
function dialogsOf(failed: Failed): Seen[] {
  return failed.lines.filter(line => line.surface === 'failureDialog');
}

/** The first progress line of `failed` that says `question`. */
function phaseOf(failed: Failed, question: string): Seen | undefined {
  return failed.lines.find(
    line => line.surface === 'progress' && line.question === question,
  );
}

/**
 * Holds `port` on both loopbacks of the runner for the length of `body`, so that nothing can bind it and a connect to
 * it is accepted.
 */
async function withPortHeld<Result>(
  ports: readonly number[],
  addresses: readonly string[],
  body: () => Promise<Result>,
): Promise<Result> {
  const held = [];
  for (const address of addresses) {
    held.push(await holdPorts(ports, address));
  }
  try {
    return await body();
  } finally {
    for (const each of held) {
      await each.release();
    }
  }
}

/** How long a window's failure dialog is waited for, beyond the time a row asks for. */
const DIALOG_MILLISECONDS = 120_000;

/** How long the window gets, once its failure dialog is recorded, to show it in the indicator. */
const DIALOG_SETTLE_MILLISECONDS = 2000;

/**
 * Opens window `name` on `alias` under `settings` and leaves it to fail: its dialog is held, so that the indicator is
 * read while it is open, until `milliseconds` have passed and the dialog has come; then the dialog is dismissed and the
 * window closed. The first connect of a launch installs the server, which a loaded runner lengthens, so the wait does not
 * end before the dialog is there. The lines are those of this window's life: a row that opens a window of one name
 * again, as one that loops over settings does, would otherwise read the lines of the first.
 */
async function failing(
  name: string,
  alias: string,
  settings: Readonly<Record<string, unknown>>,
  milliseconds: number,
): Promise<Failed> {
  await userSettings({...PLATFORMS, ...settings});
  const since = new Date().toISOString();
  const before = listeners();
  const start = Date.now();
  appendScript([
    {
      surface: 'failureDialog',
      match: FAILURE,
      answer: 'dismiss',
      window: name,
      after: `c79-${name}`,
    },
  ]);
  await openWindow(alias, name);
  await waitFor(
    `a failure dialog of window ${name}`,
    () => recordLines('failureDialog', name).some(line => line.time >= start),
    DIALOG_MILLISECONDS,
  ).catch(() => undefined);
  // The indicator follows the dialog by a moment.
  await new Promise(resolve => setTimeout(resolve, DIALOG_SETTLE_MILLISECONDS));
  await new Promise(resolve =>
    setTimeout(resolve, Math.max(start + milliseconds - Date.now(), 0)),
  );
  const failed: Failed = {
    lines: recordLines(undefined, name)
      .filter(line => line.time >= start)
      .map(line => ({
        surface: line.surface,
        question: line.question,
        details: line.details,
        buttons: line.buttons,
        elapsed: line.time - start,
      })),
    indicator: (await statusItem(name, 'status.host')).text,
    added: addedSince(before, listeners()),
    logins: await acceptedKeyLogins(since),
  };
  signal(`c79-${name}`);
  await closeWindow(name).catch(() => undefined);
  return failed;
}

/** Waits until window `name` has a failure dialog in its record. */
function waitForDialogRecord(name: string): Promise<void> {
  return waitFor(
    `a failure dialog of window ${name}`,
    () => recordLines('failureDialog', name).length > 0,
    120_000,
  );
}

describe('the tunnel of a window that its host or its configuration refuses (card coverage-79)', function () {
  this.timeout(900_000);

  beforeEach(closeAllButLocal);

  it('F-2104 AC-23, AC-36 (c79-max-wait): with the second ssh and every forward cleared, the progress waits for port forwarding and 10 s later the dialog says the wait is exhausted, also with a connect timeout of 30 s', async () => {
    const seen: Array<
      [boolean, number, string | undefined, string[] | undefined, string]
    > = [];
    for (const settings of [
      SECOND_SSH,
      {...SECOND_SSH, 'remote.SSH.connectTimeout': 30},
    ]) {
      await closeAllButLocal();
      await keepingSettings(async () => {
        const failed = await failing(
          'c79-clear',
          'fwd-clearall',
          settings,
          25_000,
        );
        const waiting = phaseOf(
          failed,
          'Waiting for port forwarding to be ready',
        );
        const dialog = dialogsOf(failed)[0];
        seen.push([
          waiting !== undefined,
          Math.round(
            ((dialog?.elapsed ?? 0) - (waiting?.elapsed ?? Number.NaN)) / 1000,
          ),
          dialog?.question,
          dialog?.buttons,
          failed.indicator,
        ]);
      });
    }
    const exhausted =
      'Could not establish connection to "fwd-clearall": Error establishing tunnel (Max wait time exhausted).';
    deepStrictEqual(seen, [
      [true, 10, exhausted, BUTTONS, 'Disconnected from SSH'],
      [true, 10, exhausted, BUTTONS, 'Disconnected from SSH'],
    ]);
  });

  it('F-2104 AC-35, AC-36 (c79-max-wait-bind): with the second ssh and a range whose only port nobody listens on but the user cannot bind, the progress waits for port forwarding and 10 s later the dialog says the wait is exhausted, also with a connect timeout of 30 s', async () => {
    const seen: Array<
      [boolean, number, string | undefined, string[] | undefined, string]
    > = [];
    const {port, release} = await unbindablePort();
    const range = {
      'remote.SSH.preferredLocalPortRange': `${String(port)}-${String(port)}`,
    };
    try {
      for (const settings of [
        {...SECOND_SSH, ...range},
        {...SECOND_SSH, ...range, 'remote.SSH.connectTimeout': 30},
      ]) {
        await closeAllButLocal();
        await keepingSettings(async () => {
          const failed = await failing(
            'c79-bind-wait',
            'fwd-bind-wait',
            settings,
            25_000,
          );
          const waiting = phaseOf(
            failed,
            'Waiting for port forwarding to be ready',
          );
          const dialog = dialogsOf(failed)[0];
          seen.push([
            waiting !== undefined,
            Math.round(
              ((dialog?.elapsed ?? 0) - (waiting?.elapsed ?? Number.NaN)) /
                1000,
            ),
            dialog?.question,
            dialog?.buttons,
            failed.indicator,
          ]);
        });
      }
    } finally {
      await release();
    }
    const exhausted =
      'Could not establish connection to "fwd-bind-wait": Error establishing tunnel (Max wait time exhausted).';
    deepStrictEqual(seen, [
      [true, 10, exhausted, BUTTONS, 'Disconnected from SSH'],
      [true, 10, exhausted, BUTTONS, 'Disconnected from SSH'],
    ]);
  });

  it('F-2104 AC-22, AC-47, F-2604 AC-24 (ruling-1985-forwarding-fails): the refusal recognised during the resolve, F-2604 AC-24’s case: when the host refuses forwarding on the SOCKS path, whether by sshd or by ClearAllForwardings, the window shows no notification (reading-2713-forwarding-notice, #2749): the connect fails with F-2601’s dialog that names the refused forward, its one surface, and Show Log opens the Remote - SSH channel holding the refusal', async () => {
    const seen: Array<{
      notices: Array<[string, string[] | undefined]>;
      dialogs: Array<string | undefined>;
      channel: string | null | undefined;
      refusal: boolean;
    }> = [];
    for (const alias of ['noforward', 'fwd-clearall']) {
      await closeAllButLocal();
      await keepingSettings(async () => {
        await userSettings({...PLATFORMS});
        const name = `c79-socks-${alias}`;
        appendScript([...dismissals(name)]);
        await openWindow(alias, name);
        await waitFor(
          'the failure dialog',
          () => recordLines('failureDialog', name).length > 0,
          120_000,
        );
        await inWindow(name, 'opensshremotes.showLog');
        // The channel is shown a moment after the command ran: the state is read again until it names one.
        let channel: string | null | undefined;
        await waitFor(
          'the window to show an output channel',
          async () => {
            await windowState(name);
            channel = windowEvents(name)
              .filter(entry => entry.event === 'state')
              .at(-1)?.visibleOutputChannel;
            return channel !== null && channel !== undefined;
          },
          30_000,
        );
        seen.push({
          notices: recordLines('notice', name).map(line => [
            line.question,
            line.buttons,
          ]),
          dialogs: recordLines('failureDialog', name).map(
            line => line.question,
          ),
          channel,
          refusal: connectionLog().some(line =>
            line.includes('administratively prohibited'),
          ),
        });
        await closeWindow(name);
      });
    }
    const expected = {
      notices: [],
      channel: 'Remote - SSH',
      refusal: true,
    };
    const reason =
      'TCP port forwarding appears to be disabled on the remote host. Ensure that the sshd_config has `AllowTcpForwarding yes`. Contact your system administrator if needed.';
    // ClearAllForwardings makes ssh open no channel at all, so no line names an administratively prohibited forward: the connection closed.
    deepStrictEqual(seen, [
      {
        ...expected,
        dialogs: [`Could not establish connection to "noforward": ${reason}`],
      },
      {
        ...expected,
        dialogs: [
          'Could not establish connection to "fwd-clearall": Connection closed.',
        ],
      },
    ]);
  });

  it('connect-106 (c79-socks-dead-server): F-2104 7.E4, a host that refuses forwarding whose server is gone while the tunnel waits ends with the failure dialog at the bound and shows no notice', async () => {
    await keepingSettings(async () => {
      await userSettings({...PLATFORMS});
      const name = 'c79-socks-dead';
      appendScript([
        {
          surface: 'notice',
          match: 'Failed to set up',
          answer: 'dismiss',
          window: name,
        },
        {
          surface: 'failureDialog',
          match: FAILURE,
          answer: 'dismiss',
          window: name,
          after: 'c79-socks-dead-end',
        },
      ]);
      await openWindow('noforward', name);
      await waitFor(
        'the tunnel to wait for port forwarding',
        () =>
          recordLines('progress', name).some(
            line => line.question === 'Waiting for port forwarding to be ready',
          ),
        120_000,
      );
      // The server of the account ends while the relay's probes are still closed, which the host's check then sees.
      await onHostAs(
        'harness-nofwd',
        'sh',
        '-c',
        "pkill -f '[.]vscodium-server-insiders/bin/' || true",
      );
      await waitForDialogRecord(name);
      // The indicator follows the dialog by a moment, later on a slower machine.
      await waitFor(
        'the host indicator to settle',
        async () =>
          !(await statusItem(name, 'status.host')).text.startsWith(
            'Opening Remote',
          ),
        30_000,
      );
      const lines = recordLines(undefined, name);
      const result = {
        dialogs: lines
          .filter(line => line.surface === 'failureDialog')
          .map(line => line.question),
        notices: lines.filter(line => line.surface === 'notice').length,
        indicator: (await statusItem(name, 'status.host')).text,
        // The probing went on to the bound of ten seconds after the wait began, not to the end of the run of closed ones.
        atTheBound: Math.round(
          ((lines.find(line => line.surface === 'failureDialog')?.time ?? 0) -
            (lines.find(
              line =>
                line.question === 'Waiting for port forwarding to be ready',
            )?.time ?? 0)) /
            1000,
        ),
      };
      signal('c79-socks-dead-end');
      await closeWindow(name).catch(() => undefined);
      deepStrictEqual(result, {
        dialogs: ['Could not establish connection to "noforward".'],
        notices: 0,
        indicator: 'Disconnected from SSH',
        atTheBound: 10,
      });
    });
  });

  it('F-2104 AC-24 (c79-max-wait-close): Close Remote on the dialog of the exhausted wait makes the window an empty local window', async () => {
    await keepingSettings(async () => {
      await userSettings({...PLATFORMS, ...SECOND_SSH});
      const name = 'c79-clear-close';
      const before = openEmptyWindows();
      appendScript([
        {
          surface: 'failureDialog',
          match: FAILURE,
          answer: {button: 'Close Remote'},
          window: name,
        },
      ]);
      await openWindow('fwd-clearall', name);
      // The new empty window may take a name an earlier one gave back: look for an open one that was not.
      function arrived(): string | undefined {
        return openEmptyWindows().find(each => !before.includes(each));
      }
      await waitFor(
        'the window to become an empty window',
        () => arrived() !== undefined,
        120_000,
      );
      const empty = arrived() ?? '';
      deepStrictEqual((await windowState(empty)).remoteName, null);
      await closeWindow(empty);
    });
  });

  it('F-2104 AC-25, F-2507 AC-26 (c79-exit-busy): with ExitOnForwardFailure and a LocalForward busy on both loopbacks the dialog comes within a second of the start, with no reason', async () => {
    await keepingSettings(async () => {
      await withPortHeld([13020], ['127.0.0.1', '::1'], async () => {
        const failed = await failing(
          'c79-exit-busy',
          'fwd-busy-exit',
          {},
          8000,
        );
        const dialog = dialogsOf(failed)[0];
        deepStrictEqual(
          [
            dialog?.question,
            dialog?.buttons,
            (dialog?.elapsed ?? 99_999) - (failed.lines[0]?.elapsed ?? 0) <
              1000,
            failed.indicator,
          ],
          [
            'Could not establish connection to "fwd-busy-exit".',
            BUTTONS,
            true,
            // fwd-busy-exit has not connected in this profile yet, so core shows no host.
            'Disconnected from SSH',
          ],
        );
      });
    });
  });

  it('F-2104 AC-26, AC-44 (c79-exit-busy-second): with the second ssh and ExitOnForwardFailure, a LocalForward or a DynamicForward busy on both loopbacks lets the install finish, shows Setting up SSH tunnel with its details link, and the window does not connect', async () => {
    const seen: Array<[string, boolean | undefined, string]> = [];
    for (const [alias, port] of [
      ['fwd-busy-exit', 13020],
      ['fwd-dynamic-exit', 13030],
    ] as const) {
      await closeAllButLocal();
      await keepingSettings(async () => {
        await withPortHeld([port], ['127.0.0.1', '::1'], async () => {
          const failed = await failing(
            'c79-exit-second',
            alias,
            SECOND_SSH,
            8000,
          );
          seen.push([
            alias,
            phaseOf(failed, 'Setting up SSH tunnel')?.details,
            failed.indicator,
          ]);
        });
      });
    }
    deepStrictEqual(seen, [
      ['fwd-busy-exit', true, 'Disconnected from SSH'],
      ['fwd-dynamic-exit', true, 'Disconnected from SSH'],
    ]);
  });

  it('F-2104 AC-27 (c79-exit-clean): ExitOnForwardFailure with no failing forward connects on the SOCKS path and on the second ssh', async () => {
    const seen: string[] = [];
    for (const settings of [{}, SECOND_SSH]) {
      await closeAllButLocal();
      await keepingSettings(async () => {
        await connectedWith('c79-exit-clean', 'fwd-exit', settings);
        seen.push((await statusItem('c79-exit-clean', 'status.host')).text);
        await closeWindow('c79-exit-clean');
      });
    }
    deepStrictEqual(seen, ['SSH: fwd-exit', 'SSH: fwd-exit']);
  });

  it('F-2104 AC-28 (ruling-1985-forwarding-fails): with the second ssh and a host that refuses TCP forwarding the dialog names the refused forward, a few seconds after the tunnel began', async () => {
    await keepingSettings(async () => {
      const failed = await failing(
        'c79-second-refused',
        'noforward',
        SECOND_SSH,
        20_000,
      );
      const dialog = dialogsOf(failed)[0];
      deepStrictEqual(
        [
          dialog?.question,
          dialog?.buttons,
          (dialog?.elapsed ?? 99_999) -
            (phaseOf(failed, 'Setting up SSH tunnel')?.elapsed ?? 0) <
            5000,
        ],
        [
          'Could not establish connection to "noforward": TCP port forwarding appears to be disabled on the remote host. Ensure that the sshd_config has `AllowTcpForwarding yes`. Contact your system administrator if needed.',
          BUTTONS,
          true,
        ],
      );
    });
  });

  it('F-2104 AC-29 (c79-tcp-no-socket): in TCP mode a host that refuses only stream-local forwarding connects with the defaults', async () => {
    await keepingSettings(async () => {
      await connectedWith('c79-tcp-nosocket', 'nosocket', {
        'remote.SSH.remoteServerListenOnSocket': false,
      });
      deepStrictEqual(
        (await statusItem('c79-tcp-nosocket', 'status.host')).text,
        'SSH: nosocket',
      );
      await closeWindow('c79-tcp-nosocket');
    });
  });

  it('F-2104 AC-38 (c79-socket-refused): in socket mode a host that refuses stream-local forwarding gives the dialog that the connection closed', async () => {
    await keepingSettings(async () => {
      const failed = await failing(
        'c79-socket-refused',
        'nosocket',
        {'remote.SSH.remoteServerListenOnSocket': true},
        15_000,
      );
      const dialog = dialogsOf(failed)[0];
      deepStrictEqual(
        [dialog?.question, dialog?.buttons],
        [
          'Could not establish connection to "nosocket": Connection closed.',
          BUTTONS,
        ],
      );
    });
  });

  it('F-2104 AC-40 (c79-exit-busy-one): with ExitOnForwardFailure and a LocalForward busy on 127.0.0.1 only the window connects and the user’s forward is listed in the Ports view', async () => {
    await keepingSettings(async () => {
      await withPortHeld([13020], ['127.0.0.1'], async () => {
        const name = 'c79-exit-one';
        await connectedWith(name, 'fwd-busy-exit', {});
        await waitFor(
          'core to register the Ports view',
          async () =>
            inWindow(name, '~remote.forwardedPorts.focus').then(
              () => true,
              () => false,
            ),
          30_000,
        );
        await waitFor(
          'the forward in the Ports view',
          async () =>
            (await portsRows(name).catch(() => [])).some(entry =>
              entry.port.includes('8660'),
            ),
          60_000,
        );
        deepStrictEqual(
          [
            (await statusItem(name, 'status.host')).text,
            (await portsRows(name))
              .filter(entry => entry.port.includes('8660'))
              .map(entry => [entry.forwardedAddress, entry.origin]),
          ],
          ['SSH: fwd-busy-exit', [['localhost:13020', 'Statically Forwarded']]],
        );
        await closeWindow(name);
      });
    });
  });

  it('F-2104 AC-43 (c79-exit-busy-terminal): with the local server off, dynamic forwarding on and a LocalForward busy on both loopbacks under ExitOnForwardFailure the dialog comes without a reason', async () => {
    await keepingSettings(async () => {
      await withPortHeld([13020], ['127.0.0.1', '::1'], async () => {
        const failed = await failing(
          'c79-exit-terminal',
          'fwd-busy-exit',
          TERMINAL_SOCKS,
          10_000,
        );
        const dialog = dialogsOf(failed)[0];
        deepStrictEqual(
          [dialog?.question, dialog?.buttons, failed.indicator],
          [
            'Could not establish connection to "fwd-busy-exit".',
            BUTTONS,
            // c79-exit-busy-one connected fwd-busy-exit, so core holds its label from then on.
            'Disconnected from SSH: fwd-busy-exit',
          ],
        );
      });
    });
  });

  it('F-2104 AC-48 (ruling-1985-forwarding-fails): a bind host that is not the loopback of the host leaves the window unconnected on the SOCKS path and on the second ssh, with the connection-closed dialog and the server listening on that address', async () => {
    const address = variable('HARNESS_ROUTED_ADDRESS');
    const seen: Array<[string, string | undefined, boolean]> = [];
    for (const settings of [{}, SECOND_SSH]) {
      // A server that runs already keeps the address it was started on, so each connect starts one.
      await freshHost();
      await keepingSettings(async () => {
        const failed = await failing(
          'c79-bind-host',
          'fwd-bind-host',
          {...settings, 'remote.SSH.bindHost': {'fwd-bind-host': address}},
          25_000,
        );
        seen.push([
          failed.indicator,
          dialogsOf(failed)[0]?.question,
          (await onHost('netstat', '-ltn')).includes(`${address}:`),
        ]);
      });
    }
    // Both paths fail the connect at once (ruling-1985-forwarding-fails); nothing at the bind address is a connect failed, not a prohibited forward, so the reason is the connection closed.
    const closed =
      'Could not establish connection to "fwd-bind-host": Connection closed.';
    deepStrictEqual(seen, [
      ['Disconnected from SSH', closed, true],
      ['Disconnected from SSH', closed, true],
    ]);
  });

  it('F-2104 AC-37 (c79-socket-password): in socket mode a password host is asked twice, the second while Setting up SSH tunnel shows, an ssh process holds the window port on 127.0.0.1 only, the host logs two logins and the window connects', async () => {
    await keepingSettings(async () => {
      const connected = await connectedWith('c79-socket-pw', 'password', {
        'remote.SSH.remoteServerListenOnSocket': true,
      });
      const second = connected.sequence.lastIndexOf(
        'maskedInput:Enter password for harness-pw@127.0.0.1',
      );
      const sshListeners = connected.added.filter(
        each => each.program === 'ssh',
      );
      deepStrictEqual(
        [
          connected.prompts,
          connected.logins,
          connected.sequence.indexOf('progress:Setting up SSH tunnel') < second,
          recordLines('progress', 'c79-socket-pw').find(
            line => line.question === 'Setting up SSH tunnel',
          )?.details,
          connected.sequence.indexOf(
            'progress:Waiting for port forwarding to be ready',
          ) > second,
          sshListeners.map(each => each.address),
          (await statusItem('c79-socket-pw', 'status.host')).text,
        ],
        [2, 2, true, true, true, ['127.0.0.1'], 'SSH: password'],
      );
      await closeWindow('c79-socket-pw');
    });
  });

  it('F-2104 AC-39 (c79-no-exec-server): with the local server, dynamic forwarding and the exec server all off a password host is asked twice and the window connects', async () => {
    await keepingSettings(async () => {
      const connected = await connectedWith('c79-no-exec', 'password', {
        ...SECOND_SSH,
        'remote.SSH.useExecServer': false,
      });
      deepStrictEqual(
        [
          connected.prompts,
          (await statusItem('c79-no-exec', 'status.host')).text,
        ],
        [2, 'SSH: password'],
      );
      await closeWindow('c79-no-exec');
    });
  });
});
