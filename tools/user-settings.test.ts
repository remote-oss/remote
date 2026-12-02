import {deepStrictEqual} from 'node:assert';
import {
  OWN_BOUND_MS,
  OVERALL_MS,
  readBoundOf,
  readsSetting,
  settingPollOutcome,
} from '../tests/acceptance/windows/user-settings.ts';

describe('the form a read of a user setting takes, as the rows wait on it (card #3546)', () => {
  it('#3546: a removal reads as such when the user scope holds the setting no more, whatever the read holds', () => {
    deepStrictEqual(
      [
        readsSetting('a', false, undefined),
        readsSetting(null, false, undefined),
        readsSetting('a', true, undefined),
      ],
      [true, true, false],
    );
  });

  it('#3546: a null write reads as such in the form alone, since a key with null reads as none in the user scope', () => {
    deepStrictEqual(
      [
        readsSetting(null, false, null),
        readsSetting(null, true, null),
        readsSetting('a', false, null),
      ],
      [true, true, false],
    );
  });

  it('#3546: a value reads as written when the user scope holds it, and not when it does not or the read differs in form', () => {
    deepStrictEqual(
      [
        readsSetting('a', true, 'a'),
        readsSetting('a', false, 'a'),
        readsSetting('1', true, 1),
        readsSetting('b', true, 'a'),
      ],
      [true, false, false, false],
    );
  });

  it('#3546: a read that reports no value is no read of the value', () => {
    deepStrictEqual(
      [readsSetting(undefined, true, 'a'), readsSetting(undefined, true, null)],
      [false, false],
    );
  });
});

describe('the bound on the next read in the wait for a setting (card #3546)', () => {
  it('#3546: an unanswered window is bounded by its own answer bound: one second before it, one second remains; at it, none, so it is skipped', () => {
    deepStrictEqual(
      [
        readBoundOf(OWN_BOUND_MS - 1_000, false),
        readBoundOf(OWN_BOUND_MS, false),
      ],
      [1_000, 0],
    );
  });

  it('#3546: an answered window is bounded by the wait’s overall deadline instead: at 12 s, 18 s remain, so it keeps reading after its own bound is up', () => {
    deepStrictEqual(readBoundOf(12_000, true), 18_000);
  });

  it('#3546: at the overall deadline no read remains, whether the window had answered or not', () => {
    deepStrictEqual(
      [readBoundOf(OVERALL_MS, true), readBoundOf(OVERALL_MS, false)],
      [0, 0],
    );
  });
});

describe('the poll of a window in the wait for a setting (card #3546)', () => {
  it('#3546: a window that is not open when the poll begins is dropped, whatever its read says', () => {
    deepStrictEqual(
      [
        settingPollOutcome(false, null, false, false, false),
        settingPollOutcome(false, true, false, false, false),
      ],
      ['drop', 'drop'],
    );
  });

  it('#3546: a window that reads the value is done, and one that reads another stays', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, true, true, false, false),
        settingPollOutcome(true, false, true, false, false),
      ],
      ['read', 'wait'],
    );
  });

  it('#3546: an unread whose window closed is dropped, and one whose window reloaded stays', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, null, false, false, false),
        settingPollOutcome(true, null, true, false, false),
      ],
      ['drop', 'wait'],
    );
  });

  it('#3546: a window that does not answer within its own 10 s bound is skipped for the rest of the wait, and one within it is still waited for', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, null, true, true, false),
        settingPollOutcome(true, null, true, false, false),
      ],
      ['skip', 'wait'],
    );
  });

  it('#3546: a window that answers with the old value still holds the wait, even once its own bound is up', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, false, true, true, false),
        settingPollOutcome(true, false, true, false, false),
      ],
      ['wait', 'wait'],
    );
  });

  it('#3546: a window that closes during the wait is dropped, whatever it read, while one that read the value is done', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, null, false, true, false),
        settingPollOutcome(true, false, false, true, false),
        settingPollOutcome(true, true, false, true, false),
      ],
      ['drop', 'drop', 'read'],
    );
  });

  it('#3546: a read the overall deadline cuts is named as cut (not as skipped), whatever it had read, and a not-answered read whose own bound is up but the overall is not is skipped', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, false, true, true, true),
        settingPollOutcome(true, null, true, true, true),
        settingPollOutcome(true, null, true, true, false),
      ],
      ['deadline', 'deadline', 'skip'],
    );
  });
});
