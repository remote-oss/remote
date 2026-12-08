import {deepStrictEqual} from 'node:assert';
import {
  WORKBENCH_SETTLED_MILLISECONDS,
  workbenchSettled,
} from '../tests/acceptance/windows/workbench-settle.ts';

describe('the wait for a window to reach core’s last workbench phase (cards #2753, #3762)', () => {
  it('#3762: the default wait is the 15 s the rows were measured with, above the 12 s that showed the dialog', () => {
    deepStrictEqual(WORKBENCH_SETTLED_MILLISECONDS, 15_000);
  });

  it('#3762: the wait ends after the time it is given, not before', async () => {
    const began = Date.now();
    await workbenchSettled(120);
    const waited = Date.now() - began;
    deepStrictEqual([waited >= 110, waited < 1000], [true, true]);
  });
});
