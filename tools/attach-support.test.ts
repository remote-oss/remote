/**
 * @fileoverview attach-support: the driver rows of the transport-connected wait, which the container-removal rows
 * make before they remove or stop the container of an attached window (card #4999).
 */

import {equal, rejects} from 'node:assert';
import {
  TRANSPORT_WAIT_MILLISECONDS,
  transportConnected,
  transportConnectedLine,
} from '../tests/acceptance/windows/attach-support.ts';

/** The renderer log line of a window whose extension host socket connected, as the editor writes it. */
const CONNECTED =
  '2026-12-08 22:31:08.745 [info] Creating a socket (renderer-ExtensionHost-b9f01fd4-2cc1-40bb-9a51-a39602f0b687) was successful after 176 ms.';

it('the extension host socket line says the transport is connected', () => {
  equal(transportConnectedLine(CONNECTED), true);
});

it('the management socket line does not say it: the extension host socket is made later', () => {
  equal(
    transportConnectedLine(
      '2026-12-08 22:31:08.643 [info] Creating a socket (renderer-Management-57f9da12-8e11-4249-a953-2f6cc7a6674a) was successful after 74 ms.',
    ),
    false,
  );
});

it('the socket line without its success does not say it', () => {
  equal(
    transportConnectedLine(
      '2026-12-08 22:31:08.569 [info] Creating a socket (renderer-ExtensionHost-b9f01fd4-2cc1-40bb-9a51-a39602f0b687)...',
    ),
    false,
  );
});

it('the wait does not end until the log line comes', async () => {
  let reads = 0;
  function lines() {
    reads += 1;
    return reads < 3 ? [] : [CONNECTED];
  }
  await transportConnected('empty-1', lines, 5_000);
  equal(reads, 3);
});

it('the default bound of the wait is two minutes', () => {
  equal(TRANSPORT_WAIT_MILLISECONDS, 120_000);
});

it('the wait fails naming the window when the line never comes', async () => {
  await rejects(
    transportConnected('empty-1', () => [], 300),
    /timed out waiting for the window empty-1 to connect its transport/,
  );
});
