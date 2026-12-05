import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {
  attachedWithFile,
  closedWindowsBut,
  docker,
  leftAttachRow,
  removeGroup,
} from '../windows/attach-support.ts';
import {openWindowNames, waitFor} from '../windows/harness.ts';
import {
  notificationCentre,
  rememberPage,
  statusItem,
} from '../windows/renderer.ts';
import {
  ensureListening,
  listenInTerminal,
  portsOf,
  rowsWhen,
  showPorts,
} from '../containers-ports/ports-support.ts';

const NAME = 'c3829-ports';

/** The remote user's machine settings file in the container, as the server of the profile keeps it. */
const MACHINE_SETTINGS =
  '/root/.vscodium-server-insiders/data/Machine/settings.json';

/** The node inspect port: core's notice heuristic skips it, though it is below 10000. */
const NODE_INSPECT_PORT = 9229;

/**
 * A port below 10000 that no process of the host listens on: core shows the notice of `notify` only for such a port (or
 * a multiple of 1000), and a port the harness picks at random is far above it. Never the node inspect port, which
 * core's heuristic skips.
 */
async function lowPort(taken: readonly number[] = []): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = 9000 + Math.floor(Math.random() * 900);
    if (port === NODE_INSPECT_PORT || taken.includes(port)) {
      continue;
    }
    const free = await new Promise<boolean>(resolve => {
      const server = createServer();
      server.once('error', () => {
        resolve(false);
      });
      server.listen(port, () =>
        server.close(() => {
          resolve(true);
        }),
      );
    });
    if (free) {
      return port;
    }
  }
  throw new Error('no free port below 10000');
}

/** The text of the notice that a port is available, with the number of the port. */
function availableOf(port: number): string {
  return `Your application running on port ${String(port)} is available.`;
}

/** Whether the notification centre of `window` holds the notice for `port`. */
async function noticeShown(window: string, port: number): Promise<boolean> {
  return (await notificationCentre(window)).some(text =>
    text.includes(availableOf(port)),
  );
}

/** The ports the status bar says are forwarded in `window`, once `ready` holds for them. */
async function forwardedWhen(
  window: string,
  ready: (ports: string[]) => boolean,
): Promise<string[]> {
  let ports: string[] = [];
  await waitFor(
    'the status bar to list the forwarded ports',
    async () => {
      const label = (await statusItem(window, 'status.forwardedPorts'))
        .ariaLabel;
      ports = label.includes(':')
        ? label
            .slice(label.indexOf(':') + 1)
            .split(',')
            .map(text => text.trim())
        : [];
      return ready(ports);
    },
    60_000,
  );
  return ports;
}

describe('The port attributes of an attach file (card #3829, F-0602)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(leftAttachRow);

  /** The `remote.portsAttributes` the container's machine settings hold once they do. */
  async function portsAttributes(): Promise<unknown> {
    let text = '';
    await waitFor(
      'the machine settings to hold the port attributes',
      async () => {
        text = await docker(
          'exec',
          NAME,
          'sh',
          '-c',
          `cat ${MACHINE_SETTINGS} 2>/dev/null || true`,
        );
        return text.includes('remote.portsAttributes');
      },
      60_000,
    );
    return (JSON.parse(text) as Record<string, unknown>)[
      'remote.portsAttributes'
    ];
  }

  it('F-0602 AC-58 (c3829-port-replaced): a file’s entry for a port replaces the image label’s entry for that port whole: the connection gives the window the file’s entry alone, the notice carries no name, and the Ports view row shows no label', async () => {
    const port = await lowPort();
    const kept = await lowPort([port]);
    const open = openWindowNames();
    try {
      const {window, containerId} = await attachedWithFile(
        NAME,
        'ports',
        [
          {
            portsAttributes: {
              [String(port)]: {label: 'Application', onAutoForward: 'silent'},
              [String(kept)]: {label: 'Kept', onAutoForward: 'silent'},
            },
          },
        ],
        {portsAttributes: {[String(port)]: {onAutoForward: 'notify'}}},
      );
      const attributes = await portsAttributes();
      await ensureListening(containerId, port, () =>
        listenInTerminal(window, containerId, port),
      );
      await forwardedWhen(window, ports => ports.includes(String(port)));
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        portsOf(shown).includes(String(port)),
      );
      await waitFor(
        `the notice for port ${String(port)}`,
        () => noticeShown(window, port),
        60_000,
      );
      deepStrictEqual(
        [
          attributes,
          portsOf(rows),
          (await notificationCentre(window)).some(text =>
            text.includes('Application'),
          ),
        ],
        [
          {
            [String(port)]: {onAutoForward: 'notify'},
            [String(kept)]: {label: 'Kept', onAutoForward: 'silent'},
          },
          [String(port)],
          false,
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  it('F-0602 AC-20 (c3829-port-actions): with silent on one port and ignore on another in the file, the first is forwarded with no notice, the second is not forwarded, and a third is forwarded with the notice; the image file is not given forwardPorts', async () => {
    const silent = await lowPort();
    const ignored = await lowPort([silent]);
    const other = await lowPort([silent, ignored]);
    const open = openWindowNames();
    try {
      const {window, containerId, imageFile} = await attachedWithFile(
        NAME,
        'ports',
        [],
        {
          portsAttributes: {
            [String(silent)]: {onAutoForward: 'silent'},
            [String(ignored)]: {onAutoForward: 'ignore'},
          },
        },
      );
      for (const port of [silent, ignored, other]) {
        await ensureListening(containerId, port, () =>
          listenInTerminal(window, containerId, port),
        );
      }
      await forwardedWhen(window, ports =>
        [silent, other].every(port => ports.includes(String(port))),
      );
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        [silent, other].every(port => portsOf(shown).includes(String(port))),
      );
      await waitFor(
        `the notice for port ${String(other)}`,
        () => noticeShown(window, other),
        60_000,
      );
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(
        [
          portsOf(await rowsWhen(window, () => true)).sort(),
          portsOf(rows).includes(String(ignored)),
          await Promise.all(
            [silent, ignored, other].map(port => noticeShown(window, port)),
          ),
          readFileSync(imageFile, 'utf8').includes('forwardPorts'),
        ],
        [
          [String(silent), String(other)].sort(),
          false,
          [false, false, true],
          false,
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });
});
