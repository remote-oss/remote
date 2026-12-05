import {deepStrictEqual} from 'node:assert';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import type {S045Event} from 'lib-server';
import {downloadStall} from '../../src/cli/download-stall.ts';

const BOUND = 120_000;
const SHOW: S045Event = {kind: 'show'};
const HOLD: S045Event = {kind: 'hold'};

function percent(value: number): S045Event {
  return {kind: 'percent', value};
}

/** A watch over a fake clock, and whether it has settled. */
function watched() {
  const clock = new FakeClock();
  const stall = downloadStall(clock.scheduler(), BOUND);
  let settled = false;
  void stall.stalled.then(() => {
    settled = true;
  });
  /** Lets the promise's reaction run, then says whether the stall settled. */
  async function hasStalled(): Promise<boolean> {
    await Promise.resolve();
    await Promise.resolve();
    return settled;
  }
  return {clock, stall, hasStalled};
}

describe('the watch on a download that stops making progress (card #4082)', () => {
  it('F-3902 AC-25: a download shown and then silent stalls once the bound has passed, and not before', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    clock.advance(BOUND - 1);
    const before = await hasStalled();
    clock.advance(1);
    deepStrictEqual([before, await hasStalled()], [false, true]);
  });

  it('F-3902 AC-25: with no download shown there is no clock: a server folder that is there never stalls', async () => {
    const {clock, hasStalled} = watched();
    clock.advance(10 * BOUND);
    deepStrictEqual(await hasStalled(), false);
  });

  it('F-3902 AC-25: a percentage without a shown download starts no clock', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(percent(2));
    clock.advance(10 * BOUND);
    deepStrictEqual(await hasStalled(), false);
  });

  it('F-3902 AC-25: a slow link, a line about every 100 s against the bound of 120 s, never stalls', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    for (let step = 1; step <= 20; step += 1) {
      clock.advance(100_000);
      stall.onEvent(percent(step));
    }
    deepStrictEqual(await hasStalled(), false);
  });

  it('F-3902 AC-25: after the last line the bound runs again from it', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    clock.advance(100_000);
    stall.onEvent(percent(50));
    clock.advance(BOUND - 1);
    const before = await hasStalled();
    clock.advance(1);
    deepStrictEqual([before, await hasStalled()], [false, true]);
  });

  it('F-3902 AC-25: the event that holds the download at 100 % ends the watch', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    stall.onEvent(HOLD);
    clock.advance(10 * BOUND);
    deepStrictEqual(await hasStalled(), false);
  });

  it('F-3902 AC-25: no event after the hold starts the clock again', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    stall.onEvent(HOLD);
    stall.onEvent(SHOW);
    stall.onEvent(percent(10));
    clock.advance(10 * BOUND);
    deepStrictEqual(await hasStalled(), false);
  });

  it('F-3902 AC-25: stopping the watch leaves no clock running', async () => {
    const {clock, stall, hasStalled} = watched();
    stall.onEvent(SHOW);
    stall.stop();
    clock.advance(10 * BOUND);
    deepStrictEqual(await hasStalled(), false);
  });
});
