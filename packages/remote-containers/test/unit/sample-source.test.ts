import {deepStrictEqual} from 'node:assert';
import {TIMED_ENTRY_MILLISECONDS} from '../../src/state/timed-store.ts';
import {
  storeSampleSource,
  takeSampleSource,
} from '../../src/volumes/sample-source.ts';
import {mementoOf} from './fake-memento.ts';

const URL_ONE = 'https://github.com/remote-oss/vscode-remote-try-node';

describe('the record of a picked sample (card containers-158)', () => {
  it('F-0808 AC-2: the address picked from the table is taken once, and no other address is taken', async () => {
    const memento = mementoOf();
    await storeSampleSource(memento, URL_ONE, 1000);
    deepStrictEqual(
      [
        await takeSampleSource(memento, `${URL_ONE}-other`, 1001),
        await takeSampleSource(memento, URL_ONE, 1002),
        await takeSampleSource(memento, URL_ONE, 1003),
      ],
      [false, true, false],
    );
  });

  it('F-0808 AC-2: a record older than five minutes is not taken, and a value that is not ours is not taken', async () => {
    const memento = mementoOf();
    await storeSampleSource(memento, URL_ONE, 0);
    const late = await takeSampleSource(
      memento,
      URL_ONE,
      TIMED_ENTRY_MILLISECONDS + 1,
    );
    memento.value = {[URL_ONE]: {storedAt: 0, value: 'yes'}};
    deepStrictEqual(
      [late, await takeSampleSource(memento, URL_ONE, 10)],
      [false, false],
    );
  });
});
