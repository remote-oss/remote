import {deepStrictEqual} from 'node:assert';
import {createServer} from 'node:net';
import {
  acceptedKeyLogins,
  appendScript,
  closeWindow,
  connectionLog,
  inWindow,
  openWindow,
  recordLines,
  signal,
  userSettings,
  waitFor,
} from '../windows/harness.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {unbindablePort} from '../windows/unbindable-port.ts';
import {runSshArguments} from '../windows/pty-support.ts';
import {notifications, statusBarText, statusItem} from '../windows/renderer.ts';
import {
  addedSince,
  connectedWith,
  forwardedPortOf,
  GREETING,
  greetedAt,
  holdPorts,
  keepingSettings,
  listeners,
  REMOTE_PORT,
  startGreeter,
  stopGreeter,
  type Listener,
} from '../windows/tunnel-support.ts';

const FAILURE = 'Could not establish connection';
const BUTTONS = ['Close Remote', 'Retry', 'More Actions...'];
const SETTING = 'remote.SSH.preferredLocalPortRange';
const PLATFORM = {'remote.SSH.remotePlatform': {harness: 'linux'}};

/** The reason a window with no free port in `range` gives, as the dialog words it. */
function busyDialog(range: string): string {
  return `Could not establish connection to "harness": Error establishing tunnel (Failed to find a free local port: No free ports in specified range '${range}'.  Remove or update the 'Preferred Local Port Range' setting and try again.).`;
}

/** The ports of the editor's listeners among `added` on 127.0.0.1 that lie in `first`-`last`. */
function windowPorts(
  added: readonly Listener[],
  first: number,
  last: number,
): number[] {
  return added
    .filter(
      each =>
        each.program === 'editor' &&
        each.address === '127.0.0.1' &&
        each.port >= first &&
        each.port <= last,
    )
    .map(each => each.port);
}

/** The entries that answer a failing window's dialog with `button` and then its pick of actions with Escape. */
function dismissing(window: string, button: string) {
  return [
    {
      surface: 'failureDialog',
      match: FAILURE,
      answer: {button},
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

/** Waits until window `name` has shown `count` failure dialogs and gives their texts. */
async function dialogsOf(name: string, count: number): Promise<string[]> {
  await waitFor(
    `${String(count)} failure dialogs of window ${name}`,
    () => recordLines('failureDialog', name).length >= count,
    300_000,
  );
  return recordLines('failureDialog', name).map(line => line.question);
}

/** The log lines that say the range was ignored for `reason`. */
function ignored(reason: string): string[] {
  return [`remote.SSH.preferredLocalPortRange is ignored: ${reason}`];
}

/** The values of the setting that AC-18 names, in its order, each with the reason the log gives for ignoring it. */
const IGNORED_RANGES: ReadonlyArray<readonly [string, string]> = [
  ['abc', 'badFormat'],
  ['41080', 'badFormat'],
  [' 41080-41081 ', 'badFormat'],
  ['41080 - 41081', 'badFormat'],
  ['41090-41080', 'reversed'],
  ['70000-70010', 'outOfBounds'],
  ['0-0', 'outOfBounds'],
];

/** The ports the ignored values name, which a window on a random port does not use. */
const NAMED_PORTS = [41080, 41081, 41090];

/** The local port the resolve of a window ended on, from the connection log lines `lines`. */
function localPortOf(lines: readonly string[]): number {
  const found = lines
    .map(line => /to local port (\d+)/.exec(line)?.[1])
    .find(port => port !== undefined);
  return Number(found);
}

describe('the local port range of a window (card coverage-79)', function () {
  this.timeout(900_000);

  beforeEach(closeAllButLocal);

  it('F-2104 AC-10 (c79-range-skip): with the first two ports of the range held and answering, the window port is the third and the SOCKS port lies outside the range', async () => {
    await keepingSettings(async () => {
      const held = await holdPorts([21060, 21061], '127.0.0.1');
      try {
        const connected = await connectedWith('c79-skip', 'harness', {
          [SETTING]: '21060-21063',
        });
        await closeWindow('c79-skip');
        const socks = connected.added
          .filter(each => each.program === 'ssh')
          .map(each => each.port);
        deepStrictEqual(
          [
            windowPorts(connected.added, 21060, 21063),
            socks.length,
            socks.filter(port => port >= 21060 && port <= 21063),
          ],
          [[21062], 1, []],
        );
      } finally {
        await held.release();
      }
    });
  });

  it('F-2104 AC-11 (c79-range-single): the range N-N with N free gives the window port N', async () => {
    await keepingSettings(async () => {
      const connected = await connectedWith('c79-single', 'harness', {
        [SETTING]: '21065-21065',
      });
      await closeWindow('c79-single');
      deepStrictEqual(windowPorts(connected.added, 21065, 21065), [21065]);
    });
  });

  it('F-2104 AC-12 (c79-range-families): a range whose only port is held on ::1 alone connects with the port bound on 127.0.0.1, and held on 0.0.0.0 it gives the dialog of a full range', async () => {
    await keepingSettings(async () => {
      const loopback = await holdPorts([21067], '::1');
      let bound: number[] | undefined;
      try {
        const connected = await connectedWith('c79-six', 'harness', {
          [SETTING]: '21067-21067',
        });
        bound = windowPorts(connected.added, 21067, 21067);
        await closeWindow('c79-six');
      } finally {
        await loopback.release();
      }
      const wildcard = await holdPorts([21068], '0.0.0.0');
      try {
        await userSettings({[SETTING]: '21068-21068', ...PLATFORM});
        // The shared connection of the first window keeps its ssh for a grace after the window closed; this connect is its own.
        await waitFor(
          'the ssh clients of the first connect to end',
          () => Promise.resolve(runSshArguments().length === 0),
          90_000,
        );
        appendScript(dismissing('c79-wild', 'Close Remote'));
        await openWindow('harness', 'c79-wild');
        const dialogs = await dialogsOf('c79-wild', 1);
        await closeWindow('c79-wild');
        deepStrictEqual(
          [bound, dialogs],
          [[21067], [busyDialog('21068-21068')]],
        );
      } finally {
        await wildcard.release();
      }
    });
  });

  it('F-2104 AC-13 (c79-range-forward): a port forwarded in a window with a range keeps its own local number, outside the range', async () => {
    await startGreeter();
    try {
      await keepingSettings(async () => {
        await connectedWith('c79-range-forward', 'harness', {
          [SETTING]: '21040-21043',
        });
        await inWindow(
          'c79-range-forward',
          'acceptance.agent.forwardPort',
          REMOTE_PORT,
        );
        const local = forwardedPortOf('c79-range-forward');
        deepStrictEqual(
          [local, await greetedAt(local)],
          [REMOTE_PORT, GREETING],
        );
        await closeWindow('c79-range-forward');
      });
    } finally {
      await stopGreeter();
    }
  });

  it('F-2104 AC-14, AC-17, AC-41, AC-42 (c79-range-dialog): a range with every port held gives the dialog with its three buttons; Retry with the range still full gives it again, its progress reading the host alone until then; More Actions shows the five actions and Escape leaves the indicator Disconnected from SSH: harness', async () => {
    await keepingSettings(async () => {
      const held = await holdPorts([21070, 21071], '127.0.0.1');
      try {
        await userSettings({[SETTING]: '21070-21071', ...PLATFORM});
        const name = 'c79-full';
        appendScript([
          {
            surface: 'failureDialog',
            match: FAILURE,
            answer: {button: 'Retry'},
            window: name,
          },
          ...dismissing(name, 'More Actions...'),
        ]);
        await openWindow('harness', name);
        await waitFor(
          'the pick of actions',
          () => recordLines('mitigationPick', name).length > 0,
          300_000,
        );
        // Escape answered the pick: the record must not gain a dialog or a pick afterwards, as it would if they reopened.
        await new Promise(resolve => setTimeout(resolve, 5000));
        const lines = recordLines(undefined, name);
        const first = lines.findIndex(line => line.surface === 'failureDialog');
        const second = lines.findIndex(
          (line, index) => index > first && line.surface === 'failureDialog',
        );
        deepStrictEqual(
          {
            retryProgress: lines
              .slice(first + 1, second)
              .filter(line => line.surface === 'progress')
              .map(line => [line.question, line.details]),
            dialogs: lines
              .filter(line => line.surface === 'failureDialog')
              .map(line => [line.question, line.buttons]),
            pick: lines
              .filter(line => line.surface === 'mitigationPick')
              .map(line => [line.question, line.items]),
            indicator: (await statusItem(name, 'status.host')).text,
          },
          {
            retryProgress: [['Setting up SSH Host harness', undefined]],
            dialogs: [
              [busyDialog('21070-21071'), BUTTONS],
              [busyDialog('21070-21071'), BUTTONS],
            ],
            pick: [
              [
                'Pick an action to help resolve the problem.',
                [
                  'Reload Window',
                  'Open Recent...',
                  'Open Documentation',
                  'Open SSH Configuration File',
                  'Open Settings',
                ],
              ],
            ],
            indicator: 'Disconnected from SSH: harness',
          },
        );
        await closeWindow(name);
      } finally {
        await held.release();
      }
    });
  });

  it('F-2104 AC-16 (c79-range-retry): after the ports are freed, Retry connects the same window on the first port of the range', async () => {
    await keepingSettings(async () => {
      const held = await holdPorts([21075, 21076], '127.0.0.1');
      try {
        await userSettings({[SETTING]: '21075-21076', ...PLATFORM});
        const name = 'c79-retry';
        appendScript([
          {
            surface: 'failureDialog',
            match: FAILURE,
            answer: {button: 'Retry'},
            window: name,
            after: 'c79-freed',
          },
        ]);
        const before = listeners();
        await openWindow('harness', name);
        await dialogsOf(name, 1);
        await held.release();
        signal('c79-freed');
        await waitFor(
          'the connection on the first port',
          () =>
            windowPorts(addedSince(before, listeners()), 21075, 21076).length >
            0,
          120_000,
        );
        deepStrictEqual(
          windowPorts(addedSince(before, listeners()), 21075, 21076),
          [21075],
        );
        await closeWindow(name);
      } finally {
        await held.release().catch(() => undefined);
      }
    });
  });

  it('F-2104 AC-30 (c79-range-changed): the range changed in the settings while the dialog is open is the one Retry uses, with no restart', async () => {
    await keepingSettings(async () => {
      const held = await holdPorts([21080, 21081], '127.0.0.1');
      try {
        await userSettings({[SETTING]: '21080-21081', ...PLATFORM});
        const name = 'c79-changed';
        appendScript([
          {
            surface: 'failureDialog',
            match: FAILURE,
            answer: {button: 'Retry'},
            window: name,
            after: 'c79-changed-range',
          },
        ]);
        const before = listeners();
        await openWindow('harness', name);
        await dialogsOf(name, 1);
        await userSettings({[SETTING]: '21082-21083'});
        signal('c79-changed-range');
        await waitFor(
          'the connection on the new range',
          () =>
            windowPorts(addedSince(before, listeners()), 21080, 21083).length >
            0,
          120_000,
        );
        deepStrictEqual(
          windowPorts(addedSince(before, listeners()), 21080, 21083),
          [21082],
        );
        await closeWindow(name);
      } finally {
        await held.release();
      }
    });
  });

  it('F-2104 AC-15 (c79-range-terminal): with the local server off and a full range the install login happens, the dialog appears and no tunnel ssh process is started', async () => {
    await keepingSettings(async () => {
      const held = await holdPorts([21085, 21086], '127.0.0.1');
      try {
        await userSettings({
          [SETTING]: '21085-21086',
          'remote.SSH.useLocalServer': false,
          ...PLATFORM,
        });
        const name = 'c79-range-terminal';
        const since = new Date().toISOString();
        appendScript(dismissing(name, 'More Actions...'));
        await openWindow('harness', name);
        const dialogs = await dialogsOf(name, 1);
        await new Promise(resolve => setTimeout(resolve, 8000));
        const logins = await acceptedKeyLogins(since);
        await closeWindow(name);
        deepStrictEqual([dialogs, logins], [[busyDialog('21085-21086')], 1]);
      } finally {
        await held.release();
      }
    });
  });

  it('F-2104 AC-18 (c79-range-ignored): each of the criterion’s seven values that is not of the form first-last, or reversed, or outside the ports is ignored: no notification or dialog, a random port, and the log says so', async () => {
    const seen: Array<[string, number, string[], string[], string[]]> = [];
    const ports: number[] = [];
    for (const [value] of IGNORED_RANGES) {
      await closeAllButLocal();
      await keepingSettings(async () => {
        const name = 'c79-ignored';
        const mark = connectionLog().length;
        await connectedWith(name, 'harness', {[SETTING]: value});
        const lines = connectionLog().slice(mark);
        seen.push([
          value,
          recordLines('failureDialog', name).length,
          recordLines('notice', name).map(line => line.question),
          await notifications(name),
          lines.filter(line => /range/i.test(line)),
        ]);
        ports.push(localPortOf(lines));
        await closeWindow(name);
      });
    }
    deepStrictEqual(
      [
        seen,
        ports.every(Number.isInteger),
        ports.some(port => NAMED_PORTS.includes(port)),
        new Set(ports).size > 1,
      ],
      [
        IGNORED_RANGES.map(([value, reason]) => [
          value,
          0,
          [],
          [],
          ignored(reason),
        ]),
        true,
        false,
        true,
      ],
    );
  });

  it('F-2104 AC-19 (c79-range-unbindable): a range whose only port nobody listens on but the user cannot bind leaves the window at Setting up SSH tunnel, not connected', async function () {
    // AC-19's Given is the SOCKS path, which needs the local server a Windows client has none of (#3943).
    skipWhereNoLocalServer(this);
    const {port, release} = await unbindablePort();
    try {
      await keepingSettings(async () => {
        const refusal = await new Promise<string | undefined>(resolve => {
          const probe = createServer();
          probe.once('error', error => {
            resolve((error as NodeJS.ErrnoException).code);
          });
          probe.listen(port, '127.0.0.1', () => {
            probe.close();
            resolve(undefined);
          });
        });
        await userSettings({
          [SETTING]: `${String(port)}-${String(port)}`,
          ...PLATFORM,
        });
        const name = 'c79-unbindable';
        appendScript(dismissing(name, 'More Actions...'));
        await openWindow('harness', name);
        await dialogsOf(name, 1);
        const phases = recordLines('progress', name).map(line => line.question);
        // The spec has the dialog and the indicator at the same moment and orders neither (F-2601 5.0 step 3, F-2003 6.4
        // step 2), and the log reveal of a failed connect (#2537) lets core's indicator follow the dialog by about a
        // quarter of a second (measured: 5 of 12 windows read "Opening Remote..." 50 to 80 ms after it, all read
        // "Disconnected" by 320 ms), so the row waits up to a second for it (athena's ruling on #2537).
        await waitFor(
          'the remote indicator to read Disconnected',
          async () =>
            (await statusBarText(name, 'status.host')).startsWith(
              'Disconnected',
            ),
          1000,
        ).catch(() => undefined);
        const indicator = (await statusItem(name, 'status.host')).text;
        await closeWindow(name);
        deepStrictEqual(
          [refusal, phases.includes('Setting up SSH tunnel'), indicator],
          ['EACCES', true, 'Disconnected from SSH: harness'],
        );
      });
    } finally {
      await release();
    }
  });
});
