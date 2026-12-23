import {deepStrictEqual} from 'node:assert';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {
  isNoRecentValue,
  leaveNoRecentEntry,
  NO_RECENT_ENTRIES_KEY,
  takeNoRecentEntry,
} from '../../src/open/no-recent-entry.ts';
import {
  handoffFolderOf,
  noRecentHandoffsOn,
  writeRawHandoff,
} from './handoff-kinds.fixture.ts';

describe('the hand-off of an open with no Open Recent entry (card #5718, F-0109 AC-31)', () => {
  it('F-0109 AC-31: a left hand-off is taken once by another host, and its file is gone', async () => {
    const files = new MemoryFiles();
    await leaveNoRecentEntry(noRecentHandoffsOn(files), 'first');
    const taker = noRecentHandoffsOn(files);
    deepStrictEqual(
      [
        takeNoRecentEntry(taker, 'first'),
        takeNoRecentEntry(taker, 'first'),
        files.names(handoffFolderOf('no-recent-entry')),
      ],
      [true, false, []],
    );
  });

  it('F-0109 AC-31: the host that left it does not take it, so the window that follows can', async () => {
    const files = new MemoryFiles();
    const leaver = noRecentHandoffsOn(files, 'one');
    await leaveNoRecentEntry(leaver, 'first');
    deepStrictEqual(
      [
        takeNoRecentEntry(leaver, 'first'),
        takeNoRecentEntry(noRecentHandoffsOn(files, 'two'), 'first'),
      ],
      [false, true],
    );
  });

  it('F-0109 AC-31: a hand-off nothing takes is dropped unread after five minutes', async () => {
    const files = new MemoryFiles();
    await leaveNoRecentEntry(noRecentHandoffsOn(files), 'first');
    files.clock += 300_001;
    deepStrictEqual(
      [
        takeNoRecentEntry(noRecentHandoffsOn(files), 'first'),
        files.names(handoffFolderOf('no-recent-entry')),
      ],
      [false, []],
    );
  });

  it('F-0109 AC-31: a hand-off for another payload, or of another shape, is never taken', async () => {
    const files = new MemoryFiles();
    await leaveNoRecentEntry(noRecentHandoffsOn(files), 'first');
    writeRawHandoff(
      files,
      'no-recent-entry',
      'second',
      JSON.stringify({storedAt: 1000, value: {noRecentEntry: false}}),
    );
    const taker = noRecentHandoffsOn(files);
    deepStrictEqual(
      [
        takeNoRecentEntry(taker, 'other'),
        takeNoRecentEntry(taker, 'second'),
        [null, 'text', {noRecentEntry: true}, {hostId: 'one'}].map(
          isNoRecentValue,
        ),
        NO_RECENT_ENTRIES_KEY,
      ],
      [
        false,
        false,
        [false, false, false, false],
        'remote-oss.remote-containers.noRecentEntries',
      ],
    );
  });
});
