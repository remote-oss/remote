import {deepStrictEqual} from 'node:assert';
import {windowsLeftBy} from '../tests/acceptance/windows/row-windows.ts';

describe('the windows a failed row left (card #3534)', () => {
  it('#3534: a window the row opened and left open is left behind', () => {
    deepStrictEqual(windowsLeftBy(['local'], ['local', 'c105-offline']), [
      'c105-offline',
    ]);
  });

  it('#3534: the launch’s local window is never left behind, whether or not it was listed before', () => {
    deepStrictEqual(
      [
        windowsLeftBy([], ['local']),
        windowsLeftBy(['local'], ['local']),
        windowsLeftBy([], ['local', 'row-window']),
      ],
      [[], [], ['row-window']],
    );
  });

  it('#3534: a window that was open before the row, such as a suite’s shared window, is not left behind', () => {
    deepStrictEqual(
      windowsLeftBy(['local', 'shared'], ['local', 'shared', 'own']),
      ['own'],
    );
  });

  it('#3534: a window the row closed is not left behind', () => {
    deepStrictEqual(windowsLeftBy(['local'], ['local']), []);
  });

  it('#3534: with nothing changed there is nothing left, and the windows come in the order they are open now', () => {
    deepStrictEqual(
      [
        windowsLeftBy(['a', 'b'], ['a', 'b']),
        windowsLeftBy([], ['z', 'y', 'x']),
      ],
      [[], ['z', 'y', 'x']],
    );
  });
});
