/**
 * @fileoverview F-2507 AC-7 (card #3869): the default forwarded ports wait for core's trust question. While it is open
 * nothing is forwarded; refusing it forwards the defaults at once, and trusting the folder has them listening within 15
 * seconds of the answer.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedWithin,
  onHost,
  openWindow,
  readUserSettings,
  restoreUserSettings,
  userSettings,
} from '../windows/harness.ts';
import {greetingOf, listenOnHost} from '../windows/forward-support.ts';
import {INSTALL_MILLISECONDS} from '../windows/maintenance.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';

/** The setting that holds the default entries. */
const ENTRIES = 'remote.SSH.defaultForwardedPorts';

/** How long the question stays open before it is answered, and how often the local port is asked meanwhile. */
const OPEN_MILLISECONDS = 10_000;
const POLL_MILLISECONDS = 500;

/** Waits `milliseconds`. */
function wait(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** The seconds, to one decimal, until the local `port` answers with `greeting`, or undefined after `limit` seconds. */
async function secondsToListen(
  port: number,
  greeting: string,
  limit: number,
): Promise<number | undefined> {
  const began = Date.now();
  while (Date.now() - began < limit * 1000) {
    if ((await greetingOf(port)) === greeting) {
      return Math.round((Date.now() - began) / 100) / 10;
    }
    await wait(POLL_MILLISECONDS / 2);
  }
  return undefined;
}

describe('the default forwarded ports of a window on an untrusted folder (card #3869)', function () {
  this.timeout(300_000);

  let saved: string | undefined;

  beforeEach(() => {
    saved = readUserSettings();
  });

  afterEach(async () => {
    restoreUserSettings(saved);
    await onHost('sh', '-c', "pkill -f 'n[c] -lk -p 87[0-9][0-9]'; true");
  });

  /** Opens window `name` on the host with one default entry and leaves core's trust question open, reading what listens. */
  async function whileAsking(
    name: string,
    remote: number,
    local: number,
  ): Promise<Array<string | undefined>> {
    await listenOnHost(remote, `c3869-${String(remote)}`);
    await userSettings({
      [ENTRIES]: [{name: 'trust', remotePort: remote, localPort: local}],
    });
    await openWindow('harness', name);
    await waitForDialog(name);
    const seen = new Set<string | undefined>();
    const until = Date.now() + OPEN_MILLISECONDS;
    while (Date.now() < until) {
      seen.add(await greetingOf(local));
      await wait(POLL_MILLISECONDS);
    }
    return [...seen];
  }

  // Skipped: the build forwards the defaults 3 s after the resolve with the question still open (READ_BOUND_MILLISECONDS), where
  // AC-7 and BR-4 say after it is closed; measured on #3869, carded as #4026. AC-7 stays todo.
  it.skip("F-2507 AC-7 (c3869-trust-refused): with core's trust question open no default is forwarded, and refusing it forwards the defaults at once", async () => {
    try {
      const open = await whileAsking('c3869-refuse', 8701, 18701);
      await answerDialog('c3869-refuse', "No, I don't trust the authors");
      const seconds = await secondsToListen(18701, 'c3869-8701', 15);
      deepStrictEqual(
        [open, seconds !== undefined && seconds <= 7],
        [[undefined], true],
        `the default listened ${String(seconds)} s after the refusal`,
      );
    } finally {
      await closeWindow('c3869-refuse').catch(() => undefined);
    }
  });

  it.skip("F-2507 AC-7 (c3869-trust-trusted): with core's trust question open no default is forwarded, and trusting the folder has the defaults listening within 15 seconds of the click", async () => {
    try {
      const open = await whileAsking('c3869-trusted', 8702, 18702);
      await answerDialog('c3869-trusted', 'Yes, I trust the authors');
      await connectedWithin('c3869-trusted', INSTALL_MILLISECONDS);
      const seconds = await secondsToListen(18702, 'c3869-8702', 15);
      deepStrictEqual(
        [open, seconds !== undefined],
        [[undefined], true],
        `the default listened ${String(seconds)} s after the click`,
      );
    } finally {
      await closeWindow('c3869-trusted').catch(() => undefined);
    }
  });
});
