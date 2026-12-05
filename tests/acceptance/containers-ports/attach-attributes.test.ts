/**
 * @fileoverview F-0602 AC-23 (card #4348): the `label`, `protocol`, `requireLocalPort` and `elevateIfNeeded` of an
 * attach file's port attributes act as the same attributes of devcontainer.json do (F-1101). Each case attaches to a
 * container whose attach file carries the attribute and reads what the F-1101 row of that attribute reads.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  attachedWithFile,
  closedWindowsBut,
  leftAttachRow,
  removeGroup,
} from '../windows/attach-support.ts';
import {forwardByHand} from '../windows/forward-support.ts';
import {openWindowNames} from '../windows/harness.ts';
import {
  dialogOf,
  editorTabs,
  notificationCentre,
  portRowAction,
  portsRows,
  rememberPage,
  statusItem,
} from '../windows/renderer.ts';
import {
  browserOpens,
  ensureListening,
  freePort,
  listenInTerminal,
  localPortOf,
  occupy,
  portsOf,
  recordBrowserOpens,
  rowsWhen,
  showPorts,
} from './ports-support.ts';

const NAME = 'c4348-attrs';
const GROUP = 'attrs';

/** The first local port that a user of the host may bind, as the kernel says. */
function firstUnprivilegedPort(): number {
  return Number(
    readFileSync('/proc/sys/net/ipv4/ip_unprivileged_port_start', 'utf8'),
  );
}

describe('the port attributes of an attach file act as the configuration’s (card #4348, F-0602 AC-23)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(leftAttachRow);

  /** Attaches to a container whose attach file is `file`, runs `body` on it, and closes the windows and the container. */
  async function attached<Result>(
    file: Readonly<Record<string, unknown>>,
    body: (attachment: {
      window: string;
      containerId: string;
    }) => Promise<Result>,
  ): Promise<Result> {
    const open = openWindowNames();
    try {
      return await body(await attachedWithFile(NAME, GROUP, [], file));
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
    }
  }

  it('F-0602 AC-23 (c4348-label): a label on a declared port is the row from the connect, and a listener changes the process, not the label', async () => {
    const port = await freePort();
    const column = `Application (${String(port)})`;
    await attached(
      {
        forwardPorts: [port],
        portsAttributes: {
          [String(port)]: {label: 'Application', onAutoForward: 'notify'},
        },
      },
      async ({window, containerId}) => {
        await showPorts(window);
        const before = portsOf(
          await rowsWhen(window, shown => portsOf(shown).includes(column)),
        ).sort();
        await ensureListening(containerId, port, () =>
          listenInTerminal(window, containerId, port),
        );
        await rowsWhen(window, shown =>
          shown.some(each => each.runningProcess !== ''),
        );
        await new Promise(resolve => setTimeout(resolve, 3000));
        const rows = await rowsWhen(window, () => true);
        deepStrictEqual(
          [
            before,
            portsOf(rows),
            rows.some(each => each.runningProcess !== ''),
          ],
          [[column], [column], true],
        );
      },
    );
  });

  it('F-0602 AC-23 (c4348-protocol): Open in Browser on a port with protocol https opens the https scheme', async () => {
    const port = await freePort();
    const logFile = recordBrowserOpens();
    await attached(
      {
        forwardPorts: [port],
        portsAttributes: {[String(port)]: {protocol: 'https'}},
      },
      async ({window}) => {
        await showPorts(window);
        await rowsWhen(window, shown => shown.length > 0);
        await portRowAction(window, String(port), 'Open in Browser');
        await new Promise(resolve => setTimeout(resolve, 15_000));
        deepStrictEqual(
          {
            opens: browserOpens(logFile),
            tabs: (await editorTabs(window))
              .map(entry => entry.label)
              .filter(label => label.startsWith('localhost:')),
          },
          {opens: [`https://localhost:${String(port)}/`], tabs: []},
        );
      },
    );
  });

  it('F-0602 AC-23 (c4348-require-local): a declared port whose local port is taken is silently forwarded to a different local port, with no dialog and no notification', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {
          forwardPorts: [port],
          portsAttributes: {[String(port)]: {requireLocalPort: true}},
        },
        async ({window}) => {
          await showPorts(window);
          await rowsWhen(window, shown => shown.length > 0);
          const local = await localPortOf(window, port);
          const status = await statusItem(window, 'status.forwardedPorts');
          deepStrictEqual(
            [
              local === port,
              await dialogOf(window),
              (await notificationCentre(window)).filter(text =>
                text.includes(String(port)),
              ),
              status.ariaLabel,
            ],
            [false, undefined, [], `Forwarded Ports: ${String(port)}`],
          );
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-elevate): with elevateIfNeeded on privileged ports, neither the declared batch nor the manual path prompts, and both fall back to an unprivileged local port', async function () {
    const unprivileged = firstUnprivilegedPort();
    if (unprivileged <= 82) {
      // The host binds every port here, so the condition cannot be made.
      this.skip();
    }
    await attached(
      {
        forwardPorts: [81],
        portsAttributes: {'81': {elevateIfNeeded: true}},
        otherPortsAttributes: {elevateIfNeeded: true},
      },
      async ({window}) => {
        await showPorts(window);
        await rowsWhen(window, shown => shown.length > 0);
        await forwardByHand(window, 82);
        await rowsWhen(window, shown => shown.length > 1);
        deepStrictEqual(
          [
            (await localPortOf(window, 81)) >= unprivileged,
            (await localPortOf(window, 82)) >= unprivileged,
            await dialogOf(window),
            (await portsRows(window)).map(shown => shown.origin).sort(),
          ],
          [true, true, undefined, ['Dev Containers', 'User Forwarded']],
        );
      },
    );
  });
});
