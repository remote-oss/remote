/**
 * @fileoverview F-1101 BR-28 and AC-42 (card #4236): a port that `forwardPorts` declares and that has a listener is one
 * row of the Ports view, Origin "Dev Containers" with its label, and the status bar counts it once, at connect and
 * after half a minute; each row repeats its connect, since a doubled row shows only when core's own forward of the
 * port overlaps the window's.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {devContainersOf, listenIn, variable} from '../windows/harness.ts';
import {type PortsRow, statusItem} from '../windows/renderer.ts';
import {
  folderOf,
  freePort,
  portsWindows,
  rowsWhen,
  showPorts,
} from './ports-support.ts';

/** How many connects each row makes. */
const REPEATS = 10;

/** How long a connected window is left alone before the second read. */
const QUIET_MILLISECONDS = 30_000;

/** The label the declared port's attributes give it. */
const LABEL = 'Declared';

/** What one read of the window shows for the declared port. */
interface PortReading {
  rows: string[][];
  status: string;
}

/** The rows of `port` among `rows`, each as its Port column, Origin and whether it names a running process. */
function rowsOfPort(rows: readonly PortsRow[], port: number): string[][] {
  return rows
    .filter(
      each =>
        each.port.endsWith(`(${String(port)})`) || each.port === String(port),
    )
    .map(each => [
      each.port,
      each.origin,
      each.runningProcess === '' ? 'no process' : 'process',
    ]);
}

describe('one Ports row for a declared port that has a listener (card #4236)', function () {
  this.timeout(REPEATS * 180_000);
  const {connectedWith, closeNow} = portsWindows();

  /**
   * Connects `REPEATS` windows named after `name`, each with its own container built with `dockerfileLines` after the
   * run's image and `configuration` over the build, starts a listener on `port` in the container once the window is
   * connected when `listenAfterConnect` says so, and gives what each showed for `port` at connect and after the quiet.
   */
  async function readings(
    name: string,
    port: number,
    dockerfileLines: string,
    configuration: Readonly<Record<string, unknown>>,
    listenAfterConnect = false,
  ): Promise<PortReading[][]> {
    const all: PortReading[][] = [];
    for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
      const each = `${name}-${String(repeat)}`;
      const devcontainer = path.join(folderOf(each), '.devcontainer');
      mkdirSync(devcontainer, {recursive: true});
      writeFileSync(
        path.join(devcontainer, 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n${dockerfileLines}`,
      );
      const window = await connectedWith(each, {
        image: undefined,
        build: {dockerfile: 'Dockerfile'},
        forwardPorts: [port],
        ...configuration,
      });
      if (listenAfterConnect) {
        const [containerId = ''] = await devContainersOf(folderOf(each));
        await listenIn(containerId, port);
      }
      await showPorts(window);
      // Core names the row's process once its finder has seen the listener, which can be a moment after the row shows.
      async function read(): Promise<PortReading> {
        return {
          rows: rowsOfPort(
            await rowsWhen(window, shown =>
              rowsOfPort(shown, port).some(portRow => portRow[2] === 'process'),
            ),
            port,
          ),
          status: (await statusItem(window, 'status.forwardedPorts')).ariaLabel,
        };
      }
      const atConnect = await read();
      await new Promise(resolve => setTimeout(resolve, QUIET_MILLISECONDS));
      all.push([atConnect, await read()]);
      await closeNow(window);
    }
    return all;
  }

  /** What every connect should show for `port`: one row of the window's, with its label and process, counted once. */
  function oneRow(port: number): PortReading[][] {
    const reading = {
      rows: [[`${LABEL} (${String(port)})`, 'Dev Containers', 'process']],
      status: `Forwarded Ports: ${String(port)}`,
    };
    return Array.from({length: REPEATS}, () => [reading, reading]);
  }

  it('F-1101 AC-42 (c4158-start-command): a declared port with a label that the image’s own start command listens on is one Dev Containers row with the label and the process, and counted once in the status bar, at connect and after 30 s, on every connect', async () => {
    const port = await freePort();
    const seen = await readings(
      'c4158-start-command',
      port,
      `CMD ["nc", "-lk", "-p", "${String(port)}", "-e", "cat"]\n`,
      {
        overrideCommand: false,
        portsAttributes: {[String(port)]: {label: LABEL}},
      },
    );
    deepStrictEqual(seen, oneRow(port), JSON.stringify(seen));
  });

  it.skip('F-1101 AC-42 (c4158-after-connect): Editor limitation #4443 (core’s TunnelModel race): by BR-28, a declared port with a label whose listener starts in the container right after the window connects is one Dev Containers row with the label and the process, and counted once in the status bar, at connect and after 30 s, on every connect', async () => {
    const port = await freePort();
    const seen = await readings(
      'c4158-after-connect',
      port,
      '',
      {portsAttributes: {[String(port)]: {label: LABEL}}},
      true,
    );
    deepStrictEqual(seen, oneRow(port), JSON.stringify(seen));
  });

  it('F-1101 AC-42 (c4158-notify): by BR-28, a declared port whose entry sets its own onAutoForward "notify", and that the image’s own start command listens on, is one Dev Containers row with the label and the process, and counted once in the status bar, at connect and after 30 s, on every connect', async () => {
    const port = await freePort();
    const seen = await readings(
      'c4158-notify',
      port,
      `CMD ["nc", "-lk", "-p", "${String(port)}", "-e", "cat"]\n`,
      {
        overrideCommand: false,
        portsAttributes: {
          [String(port)]: {label: LABEL, onAutoForward: 'notify'},
        },
      },
    );
    deepStrictEqual(seen, oneRow(port), JSON.stringify(seen));
  });

  it.skip('F-1101 AC-42 (c4158-notify-after-connect): Editor limitation #4443 (core’s TunnelModel race): by BR-28, a declared port whose entry sets its own onAutoForward "notify", and whose listener starts in the container right after the window connects, is one Dev Containers row with the label and the process, and counted once in the status bar, at connect and after 30 s, on every connect', async () => {
    const port = await freePort();
    const seen = await readings(
      'c4158-notify-after-connect',
      port,
      '',
      {
        portsAttributes: {
          [String(port)]: {label: LABEL, onAutoForward: 'notify'},
        },
      },
      true,
    );
    deepStrictEqual(seen, oneRow(port), JSON.stringify(seen));
  });
});
