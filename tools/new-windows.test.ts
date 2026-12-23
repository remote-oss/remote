import {deepStrictEqual} from 'node:assert';
import {
  activationLines,
  liveIncarnationsOf,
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

  it('#5587: a window that takes the name of one open at the start, whose agent never deactivated, is new when its name holds more live incarnations', () => {
    deepStrictEqual(
      newlyOpenWindows(
        ['local', 'tmp'],
        ['local', 'tmp'],
        ['local', 'tmp'],
        name => name === 'tmp',
      ),
      ['tmp'],
    );
  });

  it('#5587: a window open at the start whose name holds no more live incarnations is not new, as a reload leaves it', () => {
    deepStrictEqual(
      newlyOpenWindows(
        ['local', 'tmp'],
        ['local', 'tmp'],
        ['local', 'tmp'],
        () => false,
      ),
      [],
    );
  });
});

describe('the live incarnations of a window name (#5587)', () => {
  it('#5587: the activations less the deactivations, so that a reload leaves the number and a name taken by a second window raises it', () => {
    deepStrictEqual(
      [
        liveIncarnationsOf([]),
        liveIncarnationsOf([{event: 'activated'}]),
        liveIncarnationsOf([
          {event: 'activated'},
          {event: 'deactivated'},
          {event: 'activated'},
        ]),
        liveIncarnationsOf([
          {event: 'activated'},
          {event: 'state'},
          {event: 'activated'},
        ]),
      ],
      [0, 1, 1, 2],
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
