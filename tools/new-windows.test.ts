import {deepStrictEqual} from 'node:assert';
import {newlyOpenWindows} from '../tests/acceptance/windows/new-windows.ts';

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
