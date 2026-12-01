import {deepStrictEqual} from 'node:assert';
import {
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

describe('the poll of a window in the wait for a setting (card #3546)', () => {
  it('#3546: a window that is not open when the poll begins is dropped, whatever its read says', () => {
    deepStrictEqual(
      [
        settingPollOutcome(false, null, false),
        settingPollOutcome(false, true, false),
      ],
      ['drop', 'drop'],
    );
  });

  it('#3546: a window that reads the value is done, and one that reads another stays', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, true, true),
        settingPollOutcome(true, false, true),
      ],
      ['read', 'wait'],
    );
  });

  it('#3546: an unread whose window closed is dropped, and one whose window reloaded stays', () => {
    deepStrictEqual(
      [
        settingPollOutcome(true, null, false),
        settingPollOutcome(true, null, true),
      ],
      ['drop', 'wait'],
    );
  });
});
