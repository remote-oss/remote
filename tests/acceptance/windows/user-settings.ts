/**
 * @fileoverview The form a window reports for a user setting, in the terms the rows wait on it. It imports nothing
 * from the harness or the editor, so that the tools project can test it.
 */

/**
 * Whether the form a window reports for a setting matches what a write of `value` leaves: `read` is what `settingIn`
 * reports for the setting's value, `inUserScope` whether the window's user settings hold it. `value` of `undefined`
 * is a removal, so the user scope holds it no more, and the read's form is no part of the wait; `null` is held in the
 * user scope as a key with `null`, which reads as none, so the read's form alone carries it.
 */
export function readsSetting(
  read: unknown,
  inUserScope: boolean,
  value: unknown,
): boolean {
  if (value === undefined) {
    return !inUserScope;
  }
  return (
    JSON.stringify(read) === JSON.stringify(value) &&
    (value === null || inUserScope)
  );
}

/**
 * What a poll of a window in a wait for a setting waits on. `openBefore` whether the window was open when the poll
 * began, `read` whether the window's read of the setting completed and what it said (`null` when it did not answer,
 * `true` when it reads the value, `false` when it reads the old value), `openAfter` whether the window is open once the
 * read ends, `pastOwnBound` whether the window's own 10 s answer bound has elapsed, and `pastOverall` whether the
 * wait's 30 s overall deadline has. A window that was not open when the poll began, or whose read failed and which is
 * closed after, is dropped; a window that reads the value is done; a window that reads the old value holds the wait
 * (`wait`) until the overall deadline cuts it (`deadline`); a window that never answers is skipped for the rest of the
 * wait once its own bound is up (`skip`), and an answered read the overall deadline cut is `deadline`.
 */
export function settingPollOutcome(
  openBefore: boolean,
  read: boolean | null,
  openAfter: boolean,
  pastOwnBound: boolean,
  pastOverall: boolean,
): 'read' | 'wait' | 'drop' | 'skip' | 'deadline' {
  if (!openBefore) {
    return 'drop';
  }
  if (read === true) {
    return 'read';
  }
  if (!openAfter) {
    return 'drop';
  }
  if (read === false) {
    return pastOverall ? 'deadline' : 'wait';
  }
  if (pastOverall) {
    return 'deadline';
  }
  if (pastOwnBound) {
    return 'skip';
  }
  return 'wait';
}

/** The window's own answer bound in the wait for a setting: an open window that has not answered within it is skipped (named). */
const OWN_BOUND_MS = 10_000;

/** The wait's overall bound: a read the overall deadline cuts is reported as cut, not as unanswered. */
export const OVERALL_MS = 30_000;

/**
 * How long the read of a window may take `elapsed` milliseconds into the wait: until its own bound while the window
 * has not answered once, the rest of the overall bound once it has (a window that answered the old value is waited on
 * to the overall deadline, not skipped at its own bound). None when the bound has passed.
 */
export function readBoundOf(elapsed: number, answered: boolean): number {
  return Math.max(0, (answered ? OVERALL_MS : OWN_BOUND_MS) - elapsed);
}

/** What a poll of one window needs of it: whether it is open, and its read bounded by `milliseconds`, `null` when it did not complete. */
export interface SettingPollPorts {
  isOpen(): boolean;
  read(milliseconds: number): Promise<[unknown, boolean] | null>;
}

/** What a poll of a window gives the wait: its outcome, whether any read of it has completed, and what the read said. */
export interface SettingPollResult {
  outcome: ReturnType<typeof settingPollOutcome>;
  answered: boolean;
  report: [unknown, boolean] | null;
}

/**
 * The poll of a window `elapsed` milliseconds into a wait for `value`, the window having `answered` before or not: its
 * read is bounded by `readBoundOf` and none is made when the bound has passed, its outcome is the
 * `settingPollOutcome` of the read and of the two bounds (the window's own only while it has not answered).
 */
export async function pollSetting(
  ports: SettingPollPorts,
  value: unknown,
  elapsed: number,
  answered: boolean,
): Promise<SettingPollResult> {
  const pastOwnBound = !answered && elapsed >= OWN_BOUND_MS;
  const pastOverall = elapsed >= OVERALL_MS;
  const openBefore = ports.isOpen();
  const bound = openBefore ? readBoundOf(elapsed, answered) : 0;
  const report = bound > 0 ? await ports.read(bound) : null;
  const read =
    report === null ? null : readsSetting(report[0], report[1], value);
  return {
    outcome: settingPollOutcome(
      openBefore,
      read,
      ports.isOpen(),
      pastOwnBound,
      pastOverall,
    ),
    answered: answered || report !== null,
    report,
  };
}

/** A poll of one window in a round of the wait: its name, and the `pollSetting` result for it. */
export interface SettingRoundPoll {
  name: string;
  outcome: ReturnType<typeof settingPollOutcome>;
  answered: boolean;
  report: [unknown, boolean] | null;
}

/**
 * One round of the wait for the setting `value` at `elapsed` milliseconds in: each window of `names` is polled with
 * `pollSetting`, a window already in `skipped` giving the skip poll with no read; `answered` and `skipped` are updated
 * from the polls, which are the wait's memory carried from one round to the next; and `done` is whether every window is
 * read, dropped or skipped. `newlySkipped` are the windows that reached the skip in this round.
 */
export async function settingRound(
  names: readonly string[],
  portsOf: (name: string) => SettingPollPorts,
  value: unknown,
  elapsed: number,
  answered: Set<string>,
  skipped: Set<string>,
): Promise<{
  polls: SettingRoundPoll[];
  done: boolean;
  newlySkipped: SettingRoundPoll[];
}> {
  const polls: SettingRoundPoll[] = await Promise.all(
    names.map(async (name): Promise<SettingRoundPoll> => {
      if (skipped.has(name)) {
        return {name, outcome: 'skip', answered: false, report: null};
      }
      const result = await pollSetting(
        portsOf(name),
        value,
        elapsed,
        answered.has(name),
      );
      return {
        name,
        outcome: result.outcome,
        answered: result.answered,
        report: result.report,
      };
    }),
  );
  const newlySkipped: SettingRoundPoll[] = [];
  for (const poll of polls) {
    if (poll.answered) {
      answered.add(poll.name);
    }
    if (poll.outcome === 'skip' && !skipped.has(poll.name)) {
      skipped.add(poll.name);
      newlySkipped.push(poll);
    }
  }
  return {
    polls,
    done: polls.every(
      poll =>
        poll.outcome === 'read' ||
        poll.outcome === 'drop' ||
        poll.outcome === 'skip',
    ),
    newlySkipped,
  };
}
