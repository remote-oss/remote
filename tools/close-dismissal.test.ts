import {deepStrictEqual} from 'node:assert';
import {
  dismissalOf,
  dismissedWith,
  SAVE_PROMPT_MILLISECONDS,
  SAVE_PROMPT_POLL_MILLISECONDS,
} from '../tests/acceptance/windows/close-dismissal.ts';

/** A window whose dialogs are the `shown` lists in turn (the last one stays), on a clock that its waits advance. */
function windowShowing(shown: ReadonlyArray<readonly string[] | 'gone'>): {
  calls: string[];
  run: () => Promise<void>;
} {
  const calls: string[] = [];
  let read = 0;
  let time = 0;
  return {
    calls,
    run: () =>
      dismissedWith({
        buttonsOf: () => {
          const now = shown[Math.min(read, shown.length - 1)];
          read += 1;
          return now === 'gone'
            ? Promise.reject(new Error('the page is gone'))
            : Promise.resolve(now ?? []);
        },
        answer: button => {
          calls.push(`answer ${button}`);
          return Promise.resolve();
        },
        escape: () => {
          calls.push('escape');
          return Promise.resolve();
        },
        wait: milliseconds => {
          time += milliseconds;
          calls.push(`wait ${String(milliseconds)}`);
          return Promise.resolve();
        },
        now: () => time,
      }),
  };
}

describe('what answers the dialog that stops a window from closing (card #3122)', () => {
  it('#3122: the save prompt is answered with its Don’t Save button, whichever apostrophe it has, and any other dialog or none with Escape', () => {
    deepStrictEqual(
      [
        dismissalOf(["Don't Save", 'Cancel', 'Save']),
        dismissalOf(['Don’t Save', 'Cancel', 'Save']),
        dismissalOf(['Cancel', 'Save']),
        dismissalOf(["Don't Save Anyway"]),
        dismissalOf(["Please Don't Save"]),
        dismissalOf(["don't save", "DON'T SAVE"]),
        dismissalOf(['Don‘t Save']),
        dismissalOf([]),
      ],
      [
        {button: "Don't Save"},
        {button: 'Don’t Save'},
        'escape',
        'escape',
        'escape',
        'escape',
        'escape',
        'escape',
      ],
    );
  });
  it('#5711: the save prompt is answered at once; a dialog is dismissed with Escape and the save prompt that follows is answered; no dialog gets one Escape and no wait', async () => {
    const prompt = windowShowing([["Don't Save", 'Cancel', 'Save']]);
    const reconnect = windowShowing([
      ['Cancel', 'Reload Window'],
      ['Cancel', 'Reload Window'],
      ["Don't Save", 'Cancel', 'Save'],
    ]);
    const none = windowShowing([[]]);
    await Promise.all([prompt.run(), reconnect.run(), none.run()]);
    deepStrictEqual(
      [prompt.calls, reconnect.calls, none.calls],
      [
        ["answer Don't Save"],
        ['escape', 'wait 500', 'wait 500', "answer Don't Save"],
        ['escape'],
      ],
    );
  });

  it('#5711: a dismissed dialog that no save prompt follows is waited on for the bound and no longer, and a window that goes away ends the wait', async () => {
    const stays = windowShowing([['Cancel', 'Reload Window']]);
    const gone = windowShowing([['Cancel', 'Reload Window'], 'gone']);
    await Promise.all([stays.run(), gone.run()]);
    deepStrictEqual(
      [
        stays.calls.length,
        stays.calls.filter(call => call === 'wait 500').length,
        gone.calls,
      ],
      [
        1 + SAVE_PROMPT_MILLISECONDS / SAVE_PROMPT_POLL_MILLISECONDS,
        SAVE_PROMPT_MILLISECONDS / SAVE_PROMPT_POLL_MILLISECONDS,
        ['escape', 'wait 500'],
      ],
    );
  });
});
