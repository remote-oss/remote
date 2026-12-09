import {strictEqual, deepStrictEqual} from 'node:assert';
import {fileWatcherPolling} from '../../src/server/file-watcher-polling.ts';

describe('the value of the server’s file-watcher polling for WSL (F-6601)', () => {
  it('F-6601 AC-2 (c5241-polling-ac2-part): polling true on WSL 1 with no interval gives 5000', () => {
    strictEqual(fileWatcherPolling(1, true, undefined), 5000);
  });

  it('F-6601 AC-3 (c5241-polling-ac3-part): an interval of 15000 gives 15000', () => {
    strictEqual(fileWatcherPolling(1, true, 15000), 15000);
  });

  it('F-6601 AC-4 (c5241-polling-ac4-part): 0, -1, 1.5, 499, 501, 2500.4, 100000 and 2500.7 give 500, 500, 500, 500, 501, 2501, 100000 and 2501', () => {
    deepStrictEqual(
      [0, -1, 1.5, 499, 501, 2500.4, 100000, 2500.7].map(interval =>
        fileWatcherPolling(1, true, interval),
      ),
      [500, 500, 500, 500, 501, 2501, 100000, 2501],
    );
  });

  it('F-6601 AC-5 (c5241-polling-ac5-part): a string interval, and NaN, give 5000', () => {
    deepStrictEqual(
      ['abc', '6000', Number.NaN].map(interval =>
        fileWatcherPolling(1, true, interval),
      ),
      [5000, 5000, 5000],
    );
  });

  it('F-6601 AC-6 (c5241-polling-ac6-part): polling unset, false or the text "true" gives no option', () => {
    deepStrictEqual(
      [undefined, false, 'true'].map(polling =>
        fileWatcherPolling(1, polling, 15000),
      ),
      [0, 0, 0],
    );
  });

  it('F-6601 AC-7 (c5241-polling-ac7-part): polling true on WSL 2 gives no option', () => {
    strictEqual(fileWatcherPolling(2, true, 15000), 0);
  });

  it('F-6601 AC-8 (c5241-polling-ac8-part): the value is the interval alone, written as a decimal integer', () => {
    deepStrictEqual(
      [
        String(fileWatcherPolling(1, true, 2500.4)),
        /^\d+$/.test(String(fileWatcherPolling(1, true, 2500.4))),
      ],
      ['2501', true],
    );
  });

  it('F-6601 AC-4 (c5241-polling-infinity-part): an infinite interval is not a number and gives 5000', () => {
    deepStrictEqual(
      [Infinity, -Infinity].map(interval =>
        fileWatcherPolling(1, true, interval),
      ),
      [5000, 5000],
    );
  });

  it('F-6601 AC-4 (c5241-polling-clamp-part): an interval above the largest safe integer gives that integer, written as digits', () => {
    deepStrictEqual(
      [1e300, 2 ** 53, 1e21].map(interval =>
        String(fileWatcherPolling(1, true, interval)),
      ),
      ['9007199254740991', '9007199254740991', '9007199254740991'],
    );
  });
});
