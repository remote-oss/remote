/**
 * @fileoverview #3844 probe, not for merge: what the `local` window and a connected window report of their page
 * (visibility, focus) and how long a read that waits on a timer takes in each, at three moments after a connect.
 */

import {closeWindow} from '../windows/harness.ts';
import {evaluate} from '../windows/renderer.ts';
import {connectedWindow, removeContainersOf} from './support.ts';

const FACTS = `JSON.stringify({visibility: document.visibilityState, focus: document.hasFocus(), hidden: document.hidden})`;
const TIMED = `(async () => { await new Promise(resolve => setTimeout(resolve, 100)); return 'ok'; })()`;

/** What window `name` says of its page, and how long a timer-bound read of it takes, at most 20 s. */
async function probed(name: string): Promise<string> {
  const started = Date.now();
  try {
    const facts = await evaluate<string>(name, FACTS, 20_000);
    const afterFacts = Date.now() - started;
    const timer = await evaluate<string>(name, TIMED, 20_000);
    return `${name}: ${facts} in ${String(afterFacts)} ms; timer read ${timer} in ${String(Date.now() - started - afterFacts)} ms`;
  } catch (caught) {
    return `${name}: ${caught instanceof Error ? caught.message : String(caught)} after ${String(Date.now() - started)} ms`;
  }
}

describe('probe of the local window next to a connected window (#3844)', function () {
  this.timeout(600_000);

  it('PROBE3844', async () => {
    const connected = await connectedWindow('c3844-probe');
    try {
      for (const waitSeconds of [0, 10, 40]) {
        await new Promise(resolve => setTimeout(resolve, waitSeconds * 1000));
        for (const name of ['local', connected.window]) {
          console.error(
            `PROBE3844 +${String(waitSeconds)} s ${await probed(name)}`,
          );
        }
      }
    } finally {
      await closeWindow(connected.window).catch(() => undefined);
      await removeContainersOf(connected.folder);
    }
  });
});
