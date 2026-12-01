import {deepStrictEqual} from 'node:assert';
import {
  entriesForWait,
  entriesOrNone,
} from '../tests/acceptance/windows/folder-listing.ts';
import {waitFor} from '../tests/acceptance/windows/harness.ts';

/** What the rejection of a program carries: its error output. */
function failure(stderr: string): Error {
  return Object.assign(new Error('Command failed'), {stderr});
}

/** The message of what `work` threw, or the value it gave. */
async function outcomeOf<Value>(
  work: () => Promise<Value>,
): Promise<Value | string> {
  return work().then(
    value => value,
    (caught: unknown) =>
      `threw: ${caught instanceof Error ? caught.message : String(caught)}`,
  );
}

/** A listing that prints `stdout`. */
function printing(stdout: string): () => Promise<{stdout: string}> {
  return () => Promise.resolve({stdout});
}

/** A listing that fails with `reason`. */
function failing(reason: unknown): () => Promise<{stdout: string}> {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- rows reject with reasons that are not errors on purpose
  return () => Promise.reject(reason);
}

const MISSING = failure(
  'ls: /home/x/.vscode/extensions: No such file or directory\n',
);

describe('the listing of a folder that may not exist yet (card #3120)', () => {
  it('#3120: the entries are the non-empty lines of what the program printed', async () => {
    deepStrictEqual(
      await outcomeOf(() => entriesOrNone(printing('a\nb\n\nc\n'))),
      ['a', 'b', 'c'],
    );
  });

  it('#3120: a folder the program says is missing has no entries', async () => {
    deepStrictEqual(await outcomeOf(() => entriesOrNone(failing(MISSING))), []);
  });

  it('#3120: any other failure is thrown as it came, whatever its shape', async () => {
    deepStrictEqual(
      [
        await outcomeOf(() =>
          entriesOrNone(
            failing(
              failure(
                'Error response from daemon: container abc is not running',
              ),
            ),
          ),
        ),
        await outcomeOf(() => entriesOrNone(failing(failure('')))),
        await outcomeOf(() =>
          entriesOrNone(failing(new Error('spawn docker ENOENT'))),
        ),
        await outcomeOf(() =>
          entriesOrNone(failing(Object.assign(new Error('odd'), {stderr: 5}))),
        ),
        await outcomeOf(() => entriesOrNone(failing(null))),
        await outcomeOf(() => entriesOrNone(failing('plain text'))),
      ],
      [
        'threw: Command failed',
        'threw: Command failed',
        'threw: spawn docker ENOENT',
        'threw: odd',
        'threw: null',
        'threw: plain text',
      ],
    );
  });

  it('#3120: a wait keeps polling through a failed listing and goes on when it answers', async () => {
    let calls = 0;
    const outcome = await outcomeOf(async () => {
      await waitFor(
        'the extension folders',
        async () => {
          calls += 1;
          const listing =
            calls < 3
              ? failing(
                  failure(
                    'Error response from daemon: Container abc is restarting',
                  ),
                )
              : printing('dracula-1.0.0\n');
          return (await entriesForWait(listing)).length > 0;
        },
        5000,
      );
      return calls;
    });
    deepStrictEqual(outcome, 3);
  });

  it('#3120: a wait that keeps failing ends at its bound naming the last failure', async () => {
    const outcome = await outcomeOf(() =>
      waitFor(
        'the extension folders',
        async () =>
          (
            await entriesForWait(
              failing(
                failure('Error response from daemon: no such container\n'),
              ),
            )
          ).length > 0,
        250,
      ),
    );
    deepStrictEqual(
      outcome,
      'threw: timed out waiting for the extension folders (the last check could not tell: the listing failed: Error response from daemon: no such container)',
    );
  });

  it('#3120: a failure that is not the listing`s own, such as the product file, ends the wait at once', async () => {
    let calls = 0;
    const outcome = await outcomeOf(() =>
      waitFor(
        'the extension folders',
        () => {
          calls += 1;
          return Promise.reject(
            new Error(
              "ENOENT: no such file or directory, open '/x/product.json'",
            ),
          );
        },
        5000,
      ),
    );
    deepStrictEqual(
      [outcome, calls],
      ["threw: ENOENT: no such file or directory, open '/x/product.json'", 1],
    );
  });

  it('#3120: a folder that is missing is no failure to a wait: it has no entries yet', async () => {
    deepStrictEqual(
      await outcomeOf(() => entriesForWait(failing(MISSING))),
      [],
    );
  });
});
