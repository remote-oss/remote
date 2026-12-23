import {deepStrictEqual} from 'node:assert';
import {
  acceptedPasswords,
  appendScript,
  closeWindow,
  connectedWithin,
  heldLines,
  hostPassword,
  isOpen,
  openWindow,
  recordLines,
  waitFor,
} from '../windows/harness.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';

/** The password-only alias of the run's host. */
const PASSWORD_HOST = 'password';

/** The words of the progress of a window that waits for another window's connect (S157). */
const WAITING = 'Waiting for other windows to connect';

/** Closes the windows that are open among `names`. */
async function closed(...names: readonly string[]): Promise<void> {
  for (const name of names) {
    if (isOpen(name)) {
      await closeWindow(name);
    }
  }
}

/**
 * Runs `body`, then closes the windows `names` that are open. When the body failed, its error stands and a failed
 * close is logged, so the close never hides why the row failed.
 */
async function withWindows(
  names: readonly string[],
  body: () => Promise<void>,
): Promise<void> {
  let failed = false;
  try {
    await body();
  } catch (caught) {
    failed = true;
    throw caught;
  } finally {
    await closed(...names).catch((closing: unknown) => {
      if (!failed) {
        throw closing;
      }
      console.log(`closing after the row failed: ${String(closing)}`);
    });
  }
}

describe('connection sharing at a host’s prompts (card #3867, F-2102)', function () {
  this.timeout(300_000);

  it('F-2102 AC-9, AC-10 (c3867-join-password): a window that starts connecting while another waits at the host’s password input shows the wait without a details link and a mirror of the input, and the password entered there connects both windows, neither asks again, and the host accepts one password', async function () {
    skipWhereNoLocalServer(this);
    const owner = 'c3867-join-owner';
    const joiner = 'c3867-join-joiner';
    const accepted = await acceptedPasswords();
    appendScript([
      {
        surface: 'maskedInput',
        match: 'password',
        answer: {text: hostPassword()},
        window: owner,
        after: 'never',
      },
      {
        surface: 'maskedInput',
        match: 'password',
        answer: {text: hostPassword()},
        window: joiner,
      },
    ]);
    await withWindows([owner, joiner], async () => {
      await openWindow(PASSWORD_HOST, owner);
      await waitFor(
        'the first window to wait at its password input',
        () => Promise.resolve(heldLines(owner).length > 0),
        60_000,
      );
      await openWindow(PASSWORD_HOST, joiner);
      // The joiner answers the password, so it is probed first: a probe of the owner while it still waits there would wait
      // with it.
      await connectedWithin(joiner, 120_000);
      await connectedWithin(owner, 120_000);
      deepStrictEqual(
        {
          // The notification's title is its first progress line, and each phase a line after it.
          joinerTitle: recordLines('progress', joiner)[0]?.question,
          joinerWaits: recordLines('progress', joiner)
            .filter(line => line.question === WAITING)
            .map(line => line.details === true),
          joinerInputs: recordLines('maskedInput', joiner).map(
            line => line.answer,
          ),
          ownerInputs: recordLines('maskedInput', owner).map(
            line => line.answer,
          ),
          accepted: (await acceptedPasswords()) - accepted,
        },
        {
          joinerTitle: `Setting up SSH Host ${PASSWORD_HOST}`,
          joinerWaits: [false],
          joinerInputs: ['<supplied>'],
          ownerInputs: ['held', 'withdrawn'],
          accepted: 1,
        },
      );
    });
  });
});
