import {deepStrictEqual} from 'node:assert';
import {
  pollSetting,
  readBoundOf,
  readsSetting,
  settingPollOutcome,
  settingRound,
  type SettingPollPorts,
} from '../tests/acceptance/windows/user-settings.ts';

/** A window that answers each read with the next of `reports` (`null` for one that does not complete), and the bounds it was asked with. */
function window(
  reports: ReadonlyArray<[unknown, boolean] | null>,
  open = true,
) {
  const bounds: number[] = [];
  const ports: SettingPollPorts = {
    isOpen: () => open,
    read: milliseconds => {
      bounds.push(milliseconds);
      return Promise.resolve(reports[bounds.length - 1] ?? null);
    },
  };
  return {ports, bounds};
}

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

  it('#3546: a read is bounded by the window’s own 10 s until it has answered, by the rest of the 30 s after, and by none past its bound', () => {
    deepStrictEqual(
      [
        readBoundOf(0, false),
        readBoundOf(9_000, false),
        readBoundOf(10_000, false),
        readBoundOf(15_000, false),
        readBoundOf(0, true),
        readBoundOf(12_000, true),
        readBoundOf(30_000, true),
        readBoundOf(40_000, true),
      ],
      [10_000, 1_000, 0, 0, 30_000, 18_000, 0, 0],
    );
  });

  it('#3546: a window that answered the old value is read again after its own 10 s and holds the wait until it reads the value', async () => {
    const oldValue: [unknown, boolean] = ['old', true];
    const fresh: [unknown, boolean] = ['new', true];
    const slow = window([oldValue, oldValue, oldValue, fresh]);
    const polls = [];
    let answered = false;
    for (const elapsed of [9_000, 10_100, 29_000, 29_500]) {
      const poll = await pollSetting(slow.ports, 'new', elapsed, answered);
      answered = poll.answered;
      polls.push(poll.outcome);
    }
    deepStrictEqual(
      [polls, slow.bounds],
      [
        ['wait', 'wait', 'wait', 'read'],
        [1_000, 19_900, 1_000, 500],
      ],
    );
  });

  it('#3546: a window that never answered is skipped from its own bound without another read, and cut by the deadline from the overall one', async () => {
    const silent = window([]);
    const first = await pollSetting(silent.ports, 'new', 9_500, false);
    const skipped = await pollSetting(silent.ports, 'new', 10_100, false);
    const cutOut = await pollSetting(silent.ports, 'new', 30_000, false);
    deepStrictEqual(
      [
        first.outcome,
        first.answered,
        skipped.outcome,
        skipped.answered,
        cutOut.outcome,
        silent.bounds,
      ],
      ['wait', false, 'skip', false, 'deadline', [500]],
    );
  });

  it('#3546: an answered window whose later read does not complete is waited on, not skipped, and cut only by the deadline', async () => {
    const lost = window([['old', true], null, null]);
    const answers = await pollSetting(lost.ports, 'new', 5_000, false);
    const later = await pollSetting(
      lost.ports,
      'new',
      12_000,
      answers.answered,
    );
    const cutOut = await pollSetting(lost.ports, 'new', 30_000, later.answered);
    deepStrictEqual(
      [
        answers.outcome,
        answers.answered,
        later.outcome,
        later.answered,
        cutOut.outcome,
        lost.bounds,
      ],
      ['wait', true, 'wait', true, 'deadline', [5_000, 18_000]],
    );
  });

  it('#3546: a window that is not open is dropped without a read, and one that closes during its read is dropped', async () => {
    const shut = window([], false);
    const dropped = await pollSetting(shut.ports, 'new', 1_000, false);
    let open = true;
    const closing: SettingPollPorts = {
      isOpen: () => open,
      read: () => {
        open = false;
        return Promise.resolve(['old', true]);
      },
    };
    const closed = await pollSetting(closing, 'new', 1_000, false);
    deepStrictEqual(
      [dropped.outcome, shut.bounds, closed.outcome],
      ['drop', [], 'drop'],
    );
  });
});

describe('the round of the wait that carries the answered and skipped windows (card #3546)', () => {
  it('#3546: a window that answered the old value is read again and waited past its own bound, and one that never answered is skipped without a read and no longer polled', async () => {
    const slow = window([
      ['old', true],
      ['old', true],
      ['new', true],
    ]);
    const silent = window([]);
    function portsOf(name: string): SettingPollPorts {
      return name === 'slow' ? slow.ports : silent.ports;
    }
    const answered = new Set<string>();
    const skipped = new Set<string>();
    const names = ['slow', 'silent'];
    const round1 = await settingRound(
      names,
      portsOf,
      'new',
      2_000,
      answered,
      skipped,
    );
    const round2 = await settingRound(
      names,
      portsOf,
      'new',
      12_000,
      answered,
      skipped,
    );
    const round3 = await settingRound(
      names,
      portsOf,
      'new',
      20_000,
      answered,
      skipped,
    );
    deepStrictEqual(
      [
        round1.polls.map(poll => [poll.name, poll.outcome]),
        round1.done,
        round2.polls.map(poll => [poll.name, poll.outcome]),
        round2.done,
        round3.polls.map(poll => [poll.name, poll.outcome]),
        round3.done,
        slow.bounds,
        silent.bounds,
      ],
      [
        [
          ['slow', 'wait'],
          ['silent', 'wait'],
        ],
        false,
        [
          ['slow', 'wait'],
          ['silent', 'skip'],
        ],
        false,
        [
          ['slow', 'read'],
          ['silent', 'skip'],
        ],
        true,
        [8_000, 18_000, 10_000],
        [8_000],
      ],
    );
  });
});
