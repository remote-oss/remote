import {deepStrictEqual} from 'node:assert';
import {entriesOrNone} from '../tests/acceptance/windows/folder-listing.ts';

/** What the rejection of a program carries: its error output. */
function failure(stderr: string): Error {
  return Object.assign(new Error('Command failed'), {stderr});
}

/** The outcome of listing with `list`: the entries, or the message of what was thrown. */
async function outcomeOf(
  list: () => Promise<{stdout: string}>,
): Promise<string[] | string> {
  return entriesOrNone(list).then(
    entries => entries,
    (caught: unknown) =>
      `threw: ${caught instanceof Error ? caught.message : String(caught)}`,
  );
}

describe('the listing of a folder that may not exist yet (card #3120)', () => {
  it('#3120: the entries are the non-empty lines of what the program printed', async () => {
    deepStrictEqual(
      await outcomeOf(() => Promise.resolve({stdout: 'a\nb\n\nc\n'})),
      ['a', 'b', 'c'],
    );
  });

  it('#3120: a folder the program says is missing has no entries', async () => {
    deepStrictEqual(
      await outcomeOf(() =>
        Promise.reject(
          failure(
            'ls: /home/x/.vscode/extensions: No such file or directory\n',
          ),
        ),
      ),
      [],
    );
  });

  it('#3120: any other failure is thrown, whatever it says on its error output', async () => {
    deepStrictEqual(
      [
        await outcomeOf(() =>
          Promise.reject(
            failure('Error response from daemon: container abc is not running'),
          ),
        ),
        await outcomeOf(() => Promise.reject(failure(''))),
        await outcomeOf(() =>
          Promise.reject(
            Object.assign(
              new Error(
                "ENOENT: no such file or directory, open '/x/product.json'",
              ),
              {code: 'ENOENT'},
            ),
          ),
        ),
        await outcomeOf(() => Promise.reject(new Error('spawn docker ENOENT'))),
      ],
      [
        'threw: Command failed',
        'threw: Command failed',
        "threw: ENOENT: no such file or directory, open '/x/product.json'",
        'threw: spawn docker ENOENT',
      ],
    );
  });
});
