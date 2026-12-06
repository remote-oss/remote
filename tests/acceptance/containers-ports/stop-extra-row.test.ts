/**
 * @fileoverview Measure for issue #4443: when a declared port whose listener starts right after connect shows a second
 * "Auto Forwarded" row, what Stop Forwarding on that row leaves, and what each remedy then gives: forwarding the port
 * again (the remaining row stopped, then Forward a Port), or Reload Window. The product on this branch holds the declared
 * forwards back 8 s, so that core's detection forwards the port first and the double comes on purpose.
 */

import {execFileSync} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  connectedToContainer,
  devContainersOf,
  inWindow,
  listenIn,
  reloadWindow,
  variable,
} from '../windows/harness.ts';
import {
  inputBoxOf,
  type PortsRow,
  portsRows,
  pressEnter,
  pressEscape,
  statusItem,
  stopForwardingRow,
  typeInQuickPick,
} from '../windows/renderer.ts';
import {
  echoes,
  folderOf,
  freePort,
  portsWindows,
  rowsWhen,
  showPorts,
} from './ports-support.ts';

const ATTEMPTS = 90;

const KILLED_CONNECTS = 3;

const LABEL = 'Declared';

function rowsOfPort(rows: readonly PortsRow[], port: number): PortsRow[] {
  return rows.filter(
    each =>
      each.port.endsWith(`(${String(port)})`) || each.port === String(port),
  );
}

async function pause(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}

describe('measure #4443: Stop Forwarding on the extra Auto Forwarded row, and the remedies', function () {
  this.timeout(ATTEMPTS * 180_000);
  const {connectedWith, closeNow} = portsWindows();

  async function reading(window: string, port: number): Promise<unknown> {
    const rows = rowsOfPort(await portsRows(window), port);
    return {
      rows: rows.map(row => [
        row.port,
        row.origin,
        row.forwardedAddress,
        row.runningProcess,
      ]),
      answers: await Promise.all(
        rows.map(async row => [row.origin, await echoes(row.forwardedAddress)]),
      ),
      status: (await statusItem(window, 'status.forwardedPorts')).ariaLabel,
    };
  }

  async function measured(
    name: string,
    remedy: (window: string, port: number) => Promise<void>,
  ): Promise<unknown[]> {
    const port = await freePort();
    const log: unknown[] = [];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const each = `${name}-${String(attempt)}`;
      const devcontainer = path.join(folderOf(each), '.devcontainer');
      mkdirSync(devcontainer, {recursive: true});
      writeFileSync(
        path.join(devcontainer, 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n`,
      );
      const window = await connectedWith(each, {
        image: undefined,
        build: {dockerfile: 'Dockerfile'},
        forwardPorts: [port],
        portsAttributes: {[String(port)]: {label: LABEL}},
      });
      const [containerId = ''] = await devContainersOf(folderOf(each));
      await listenIn(containerId, port);
      await showPorts(window);
      await rowsWhen(window, rows =>
        rowsOfPort(rows, port).some(row => row.runningProcess !== ''),
      );
      await pause(12_000);
      const before = rowsOfPort(await portsRows(window), port);
      process.stderr.write(
        `${name} attempt ${String(attempt)}: ${JSON.stringify(before.map(row => [row.port, row.origin, row.forwardedAddress]))}\n`,
      );
      const doubled =
        before.length === 2 &&
        before.some(row => row.origin === 'Auto Forwarded');
      const shared =
        doubled && before[0]?.forwardedAddress === before[1]?.forwardedAddress;
      if (doubled && !shared) {
        const separate = await reading(window, port);
        await stopForwardingRow(window, 'Auto Forwarded');
        await pause(5_000);
        log.push({
          attempt,
          variant: 'separate',
          doubled: separate,
          stopped: await reading(window, port),
        });
        process.stderr.write(
          `${name} separate: ${JSON.stringify(log.at(-1))}\n`,
        );
      }
      if (shared) {
        const first = await reading(window, port);
        await stopForwardingRow(window, 'Auto Forwarded');
        await pause(5_000);
        const stopped = await reading(window, port);
        await remedy(window, port);
        await pause(5_000);
        const remedied = await reading(window, port);
        await pause(30_000);
        const later = await reading(window, port);
        log.push({
          attempt,
          variant: 'shared',
          doubled: first,
          stopped,
          remedied,
          later,
        });
        process.stderr.write(`${name} result: ${JSON.stringify(log)}\n`);
        await closeNow(window);
        break;
      }
      await closeNow(window);
    }
    return log;
  }

  it.skip('measure (m4443-forward): the extra row stopped, then the remaining row stopped and the port forwarded again with Forward a Port', async () => {
    const log = await measured('m4443f', async (window, port) => {
      await stopForwardingRow(window, 'Dev Containers');
      await pause(3_000);
      const remaining = await reading(window, port);
      const forwarding = inWindow(
        window,
        'remote.tunnel.forwardCommandPalette',
      );
      await typeInQuickPick(window, String(port));
      await pause(1_000);
      const typed = await inputBoxOf(window);
      await pressEnter(window);
      await pause(3_000);
      const entered = await inputBoxOf(window);
      if (entered !== undefined) {
        await pressEscape(window);
      }
      await forwarding.catch(() => undefined);
      process.stderr.write(
        `m4443f remedy steps: ${JSON.stringify({remaining, typed, entered})}\n`,
      );
    });
    deepStrictEqual(log, ['see the result line']);
  });

  it.skip('measure (m4443-reload): the extra row stopped, then Reload Window', async () => {
    const log = await measured('m4443r', async (window, port) => {
      await reloadWindow(window);
      await connectedToContainer(window);
      await showPorts(window);
      await rowsWhen(window, rows =>
        rowsOfPort(rows, port).some(row => row.runningProcess !== ''),
      );
    });
    deepStrictEqual(log, ['see the result line']);
  });

  it('measure (m4443-killed): the local port killed under its one row, then Reload Window', async () => {
    const port = await freePort();
    const log: unknown[] = [];
    for (let attempt = 1; attempt <= KILLED_CONNECTS; attempt += 1) {
      const each = `m4443k-${String(attempt)}`;
      const window = await connectedWith(each, {
        forwardPorts: [port],
        portsAttributes: {[String(port)]: {label: LABEL}},
      });
      const [containerId = ''] = await devContainersOf(folderOf(each));
      await listenIn(containerId, port);
      await showPorts(window);
      await rowsWhen(window, rows =>
        rowsOfPort(rows, port).some(row => row.runningProcess !== ''),
      );
      await pause(5_000);
      const connected = await reading(window, port);
      const local = rowsOfPort(await portsRows(window), port).map(
        row => row.forwardedAddress.split(':').at(-1) ?? '',
      );
      const killing = local.map(localPort =>
        execFileSync('sudo', ['ss', '-K', '-t', 'state', 'listening', `( sport = :${localPort} )`], {encoding: 'utf8'}),
      );
      await pause(3_000);
      const killed = await reading(window, port);
      await reloadWindow(window);
      await connectedToContainer(window);
      await showPorts(window);
      await rowsWhen(window, rows =>
        rowsOfPort(rows, port).some(row => row.runningProcess !== ''),
      );
      await pause(5_000);
      const reloaded = await reading(window, port);
      await pause(30_000);
      const later = await reading(window, port);
      log.push({attempt, connected, killing, killed, reloaded, later});
      process.stderr.write(`m4443k result: ${JSON.stringify(log.at(-1))}\n`);
      await closeNow(window);
    }
    deepStrictEqual(log, ['see the result lines']);
  });
});
