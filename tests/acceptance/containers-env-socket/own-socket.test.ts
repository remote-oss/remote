/**
 * @fileoverview F-1101 AC-41 (card #4110): an editor that starts with a `DOCKER_HOST` naming the engine's own socket is
 * on a remote engine as far as the ports go: `forwardPorts` goes through the window's tunnel, and `appPort` gives no
 * "Statically Forwarded" row.
 */

import {deepStrictEqual} from 'node:assert';
import {ENGINE_OWN_SOCKET} from '../../../tools/acceptance-launches.ts';
import {
  freePort,
  portsOf,
  portsWindows,
  rowsWhen,
  showPorts,
} from '../containers-ports/ports-support.ts';
import {statusItem, windowTitle} from '../windows/renderer.ts';

describe("the ports of a dev container on an editor whose DOCKER_HOST is the engine's own socket (card #4110)", function () {
  this.timeout(900_000);
  const {connectedWith} = portsWindows();

  it('F-1101 AC-41 (c41-own-socket): with forwardPorts [F] and appPort [A, "H:C"] the title names the socket, F has a Dev Containers row, no row is Statically Forwarded, and the status bar counts F alone', async () => {
    const [forwarded, published, host, container] = [
      await freePort(),
      await freePort(),
      await freePort(),
      await freePort(),
    ];
    const window = await connectedWith('c41-own-socket', {
      forwardPorts: [forwarded],
      appPort: [published, `${String(host)}:${String(container)}`],
    });
    await showPorts(window);
    const rows = await rowsWhen(window, shown => shown.length > 0);
    deepStrictEqual(
      {
        titleNamesSocket: (await windowTitle(window)).includes(
          ` @ ${ENGINE_OWN_SOCKET}]`,
        ),
        rows: rows.map(shown => [shown.port, shown.origin]),
        status: (await statusItem(window, 'status.forwardedPorts')).ariaLabel,
      },
      {
        titleNamesSocket: true,
        rows: [[String(forwarded), 'Dev Containers']],
        status: `Forwarded Ports: ${String(forwarded)}`,
      },
      `the ports of the rows: ${JSON.stringify(portsOf(rows))}`,
    );
  });
});
