import {deepStrictEqual} from 'node:assert';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {
  isPickValue,
  leaveAttachPick,
  takeAttachPick,
} from '../../src/attach/pick-handoff.ts';
import {
  attachPickHandoffsOn,
  handoffFolderOf,
} from './handoff-kinds.fixture.ts';

const PICK_KEY = '["/web",{}]';

describe('the pick of an attach target, handed to the window that opens for it (card containers-165, ruling-2186-attach-gate)', () => {
  it('F-0106 AC-25 (c165-handoff): a pick that was left is taken, and only once, and its file is gone', async () => {
    const files = new MemoryFiles();
    const handoffs = attachPickHandoffsOn(files);
    await leaveAttachPick(handoffs, PICK_KEY);
    const first = takeAttachPick(handoffs, PICK_KEY);
    const second = takeAttachPick(handoffs, PICK_KEY);
    deepStrictEqual(
      [first, second, files.names(handoffFolderOf('attach-pick'))],
      [true, false, []],
    );
  });

  it('F-0106 AC-25 (c165-handoff-other): a pick of another target is not taken for this one, and none left is none', async () => {
    const files = new MemoryFiles();
    const handoffs = attachPickHandoffsOn(files);
    const none = takeAttachPick(handoffs, PICK_KEY);
    await leaveAttachPick(handoffs, '["/db",{}]');
    deepStrictEqual([none, takeAttachPick(handoffs, PICK_KEY)], [false, false]);
  });

  it('F-0106 AC-25 (c165-handoff-expired): a pick that was left long ago is not taken', async () => {
    const files = new MemoryFiles();
    const handoffs = attachPickHandoffsOn(files);
    await leaveAttachPick(handoffs, PICK_KEY);
    files.clock += 6 * 60 * 1000;
    deepStrictEqual(takeAttachPick(handoffs, PICK_KEY), false);
  });

  it('F-0106 AC-25 (c165-handoff-shape): only a stored pick of the right shape counts', () => {
    deepStrictEqual(
      [
        isPickValue({picked: true}),
        isPickValue({picked: false}),
        isPickValue(null),
        isPickValue('yes'),
      ],
      [true, false, false, false],
    );
  });
});
