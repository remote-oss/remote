import {deepStrictEqual} from 'node:assert';
import {
  announce,
  NO_BACKGROUND_DOWNLOAD_LINE,
  recordUse,
} from '../../src/server/background-download.ts';

describe('the announcement and the use record of the background download (no download in the background)', () => {
  it('with the setting on, announce writes the one line that no server is downloaded in the background', () => {
    const lines: string[] = [];
    announce(true, line => {
      lines.push(line);
    });
    deepStrictEqual(lines, [NO_BACKGROUND_DOWNLOAD_LINE]);
  });

  it('with the setting false, unset or the text "true", announce writes nothing', () => {
    const lines: string[] = [];
    for (const value of [false, undefined, 'true']) {
      announce(value, line => {
        lines.push(line);
      });
    }
    deepStrictEqual(lines, []);
  });

  it('recordUse sets usageTime.<platform> to the time in epoch milliseconds', async () => {
    const updates: unknown[][] = [];
    await recordUse(
      'linux-x64',
      {
        update: (key, value) => {
          updates.push([key, value]);
          return Promise.resolve();
        },
      },
      () => 1_700_000_000_000,
    );
    deepStrictEqual(updates, [['usageTime.linux-x64', 1_700_000_000_000]]);
  });

  it('recordUse with a store that rejects still resolves', async () => {
    const settled = await recordUse(
      'linux-x64',
      {update: () => Promise.reject(new Error('the store is read-only'))},
      () => 1,
    ).then(
      () => 'resolved',
      () => 'rejected',
    );
    deepStrictEqual(settled, 'resolved');
  });
});
