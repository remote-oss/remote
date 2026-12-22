import {deepStrictEqual} from 'node:assert';
import {
  activationLines,
  newlyOpenWindows,
} from '../tests/acceptance/windows/new-windows.ts';

describe('the windows an attach opened among the open ones (card #4802)', () => {
  it('card #4802: a window whose name no earlier window held is new', () => {
    deepStrictEqual(
      newlyOpenWindows(['local', 'empty-3'], ['local', 'empty-2'], ['local']),
      ['empty-3'],
    );
  });

  it('card #4802: a window that carries the name of an earlier window, closed before the attach, is new', () => {
    deepStrictEqual(
      newlyOpenWindows(['local', 'root'], ['local', 'root'], ['local']),
      ['root'],
    );
  });

  it('card #4802: a window that was open when the attach began, and is still open, is not new', () => {
    deepStrictEqual(
      newlyOpenWindows(['local', 'root'], ['local', 'root'], ['local', 'root']),
      [],
    );
  });

  it('card #4802: a window that opened between the caller’s names and the attach’s start is still new', () => {
    deepStrictEqual(
      newlyOpenWindows(['local', 'empty-4'], ['local'], ['local', 'empty-4']),
      ['empty-4'],
    );
  });
});

describe('the activations of a window, for a failure to name (card #4997)', () => {
  it('card #4997: only the activated and deactivated events come, one line each, with their UTC time to the millisecond and in their order', () => {
    deepStrictEqual(
      activationLines('empty-13', [
        {event: 'activated', time: Date.UTC(2026, 11, 8, 20, 44, 30, 864)},
        {event: 'state', time: Date.UTC(2026, 11, 8, 20, 44, 31, 5)},
        {event: 'deactivated', time: Date.UTC(2026, 11, 8, 20, 44, 36, 9)},
      ]),
      ['empty-13 activated 20:44:30.864', 'empty-13 deactivated 20:44:36.009'],
    );
  });

  it('card #4997: a window with no such event gives no line', () => {
    deepStrictEqual(activationLines('local', [{event: 'state', time: 0}]), []);
  });
});
