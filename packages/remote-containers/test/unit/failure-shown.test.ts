import {deepStrictEqual} from 'node:assert';
import type {ModalOptions} from '../../src/surfaces/modal-arguments.ts';
import {withFailureShown} from '../../src/surfaces/failure-shown.ts';

/** What `command` shows when run on a route that shows its failure, and how the route ends. */
async function shownBy(
  command: () => PromiseLike<unknown>,
): Promise<[Array<[string, ModalOptions]>, string]> {
  const shown: Array<[string, ModalOptions]> = [];
  const ending = await withFailureShown(command, (message, options) => {
    shown.push([message, options]);
    return Promise.resolve(undefined);
  }).then(
    () => 'resolved',
    () => 'rejected',
  );
  return [shown, ending];
}

describe('a route that shows its command’s failure (card #2157, F-0207 7.E7)', () => {
  it('F-0207 AC-30: a failure is shown in a modal error with its message, and the route itself ends quietly', async () => {
    deepStrictEqual(
      [
        await shownBy(() => Promise.reject(new Error('no distro "nosuch"'))),
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a route that rejects with a text, on purpose
        await shownBy(() => Promise.reject('plain text')),
      ],
      [
        [[['no distro "nosuch"', {modal: true}]], 'resolved'],
        [[['plain text', {modal: true}]], 'resolved'],
      ],
    );
  });

  it('F-0207 BR-17: a command that ends well shows nothing', async () => {
    deepStrictEqual(await shownBy(() => Promise.resolve('done')), [
      [],
      'resolved',
    ]);
  });
});
