/**
 * @fileoverview Measure for issue #4443: when a declared port whose listener starts right after connect shows a second
 * "Auto Forwarded" row, what Stop Forwarding on that row leaves. Connects until the double shows, then stops the extra
 * row and reads the view, the status bar and whether each remaining forwarded address answers.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {devContainersOf, listenIn, variable} from '../windows/harness.ts';
import {
  type PortsRow,
  portsRows,
  statusItem,
  stopForwardingRow,
} from '../windows/renderer.ts';
import {
  echoes,
  folderOf,
  freePort,
  portsWindows,
  rowsWhen,
  showPorts,
} from './ports-support.ts';

const ATTEMPTS = 40;

const LABEL = 'Declared';

function rowsOfPort(rows: readonly PortsRow[], port: number): PortsRow[] {
  return rows.filter(
    each =>
      each.port.endsWith(`(${String(port)})`) || each.port === String(port),
  );
}

describe('measure #4443: Stop Forwarding on the extra Auto Forwarded row', function () {
  this.timeout(ATTEMPTS * 180_000);
  const {connectedWith, closeNow} = portsWindows();

  it('measure (m4443-stop): the rows, status and answers after Stop Forwarding on the extra row', async () => {
    const port = await freePort();
    const log: unknown[] = [];
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const each = `m4443-${String(attempt)}`;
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
      const shown = rowsOfPort(
        await rowsWhen(window, rows =>
          rowsOfPort(rows, port).some(row => row.runningProcess !== ''),
        ),
        port,
      );
      await new Promise(resolve => setTimeout(resolve, 3_000));
      const before = rowsOfPort(await portsRows(window), port);
      process.stderr.write(
        `m4443 attempt ${String(attempt)}: ${JSON.stringify(before.map(row => [row.port, row.origin, row.forwardedAddress]))}\n`,
      );
      if (
        before.length === 2 &&
        before.some(row => row.origin === 'Auto Forwarded')
      ) {
        const answersBefore = await Promise.all(
          before.map(async row => [row.origin, await echoes(row.forwardedAddress)]),
        );
        const statusBefore = (await statusItem(window, 'status.forwardedPorts'))
          .ariaLabel;
        await stopForwardingRow(window, 'Auto Forwarded');
        await new Promise(resolve => setTimeout(resolve, 5_000));
        const after = rowsOfPort(await portsRows(window), port);
        const answersAfter = await Promise.all(
          after.map(async row => [row.origin, await echoes(row.forwardedAddress)]),
        );
        const statusAfter = (await statusItem(window, 'status.forwardedPorts'))
          .ariaLabel;
        await new Promise(resolve => setTimeout(resolve, 30_000));
        const later = rowsOfPort(await portsRows(window), port);
        const answersLater = await Promise.all(
          later.map(async row => [row.origin, await echoes(row.forwardedAddress)]),
        );
        log.push({
          attempt,
          shown: shown.map(row => [row.port, row.origin, row.forwardedAddress]),
          before: before.map(row => [row.port, row.origin, row.forwardedAddress, row.runningProcess]),
          answersBefore,
          statusBefore,
          after: after.map(row => [row.port, row.origin, row.forwardedAddress, row.runningProcess]),
          answersAfter,
          statusAfter,
          later: later.map(row => [row.port, row.origin, row.forwardedAddress]),
          answersLater,
        });
        process.stderr.write(`m4443 result: ${JSON.stringify(log)}\n`);
        await closeNow(window);
        break;
      }
      await closeNow(window);
    }
    deepStrictEqual(log, ['see m4443 result']);
  });
});
