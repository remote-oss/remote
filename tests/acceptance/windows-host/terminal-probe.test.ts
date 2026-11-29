/**
 * @fileoverview A diagnostic, not an acceptance row (card #2829): why a terminal's rows are never found on the run's
 * Windows host. In a window opened on the host and in the local window, after the terminal command, it prints what
 * the window's agent says of its terminals, what the page draws of them and the setting that picks the renderer. It
 * asserts that the page drew `.xterm-rows` in each window at its last read, which `terminal.integrated.gpuAcceleration`
 * `off` is to give (reading-2829-terminal-renderer), and is deleted once the rows' reads are shown to work.
 */

import {deepStrictEqual} from 'node:assert';
import {
  inWindow,
  settingIn,
  terminalFacts,
  windowState,
} from '../windows/harness.ts';
import {terminalRendererFacts} from '../windows/renderer.ts';
import {whileConnectedOnWinhost} from './winhost-support.ts';

/** A line of the run's readout. */
function readout(what: string): void {
  process.stdout.write(`readout ${new Date().toISOString()} ${what}\n`);
}

/** Waits `seconds`. */
function wait(seconds: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, seconds * 1000);
  });
}

/** Opens a terminal in window `name`, waits, and prints what the agent and the page say of it; gives the rows the page drew at the last read. */
async function readTerminal(label: string, name: string): Promise<number> {
  const before = await terminalFacts(name);
  await inWindow(name, 'workbench.action.terminal.new');
  let rows = 0;
  let waited = 0;
  for (const seconds of [2, 10, 20]) {
    await wait(seconds - waited);
    waited = seconds;
    const agent = await terminalFacts(name);
    const page = await terminalRendererFacts(name);
    const acceleration = await settingIn(
      name,
      'terminal.integrated.gpuAcceleration',
    );
    rows = page === 'unavailable' ? 0 : page.rows;
    readout(
      `${label} ${String(seconds)} s after terminal.new: the agent's terminals ${JSON.stringify(agent.terminals)} (before: ${JSON.stringify(before.terminals)}), active ${JSON.stringify(agent.active)}, stuck ${JSON.stringify(agent.stuck)}; the page draws ${JSON.stringify(page)}; terminal.integrated.gpuAcceleration ${JSON.stringify(acceleration)}; remote ${JSON.stringify((await windowState(name)).remoteName)}`,
    );
  }
  return rows;
}

describe('probe: what the page draws of a terminal on the Windows host (card #2829, diagnostic)', function () {
  this.timeout(600_000);

  it('probe: the terminal of the local window', async () => {
    deepStrictEqual((await readTerminal('local window', 'local')) > 0, true);
  });

  it('probe: the terminal of a window opened on the Windows host', async () => {
    deepStrictEqual(
      (await whileConnectedOnWinhost('winhost', 'r2829-probe', name =>
        readTerminal('winhost window', name),
      )) > 0,
      true,
    );
  });
});
