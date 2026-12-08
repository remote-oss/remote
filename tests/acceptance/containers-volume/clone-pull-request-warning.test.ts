/**
 * @fileoverview The pull request command's clone warning, in a launch of its own: its profile is fresh, so the warning
 * has never been given in it, and the row asserts that it shows before the input box and not again once Got It answered it
 * (card #5004). The row gives the warning, so no other row may share its profile.
 */

import {deepStrictEqual} from 'node:assert';
import {closeWindow, startInWindow, waitFor} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  inputBoxOf,
  pressEscape,
} from '../windows/renderer.ts';
import {
  PULL_REQUEST_COMMAND,
  PULL_REQUEST_MESSAGE_VALID,
} from './clone-fixtures.ts';
import {CLONE_WARNING} from './volume-clones.ts';

/** The placeholder of the input box. */
const PLACEHOLDER = 'e.g. https://github.com/owner/repo/pull/123';

describe('The pull request command’s clone warning in a profile that never gave it (card containers-153)', function () {
  this.timeout(600_000);

  it('F-0703 AC-2, AC-3 (c153-box): the trust dialog shows before the input box in a profile that has not accepted it, and not again once it has; the box has no title, no items, the placeholder and the message of the text it holds', async () => {
    const local = await openMemoryWindow();
    await startInWindow(local, PULL_REQUEST_COMMAND);
    await waitFor(
      'the clone warning',
      async () => (await dialogOf(local)) !== undefined,
      60_000,
    );
    const warned = {
      dialog: (await dialogOf(local))?.message,
      boxWhileAsked: await inputBoxOf(local),
    };
    await answerDialog(local, 'Got It');
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const opened = await inputBoxOf(local);
    await pressEscape(local);
    await waitFor(
      'the input box to close',
      async () => (await inputBoxOf(local)) === undefined,
      30_000,
    );
    await startInWindow(local, PULL_REQUEST_COMMAND);
    await waitFor(
      'the input box again',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const again = {dialog: await dialogOf(local)};
    await pressEscape(local);
    deepStrictEqual(
      {
        warned,
        opened: {
          title: opened?.title,
          items: opened?.items,
          placeholder: opened?.placeholder,
          message: opened?.message,
        },
        again,
      },
      {
        warned: {dialog: CLONE_WARNING, boxWhileAsked: undefined},
        opened: {
          title: '',
          items: 0,
          placeholder: PLACEHOLDER,
          message: PULL_REQUEST_MESSAGE_VALID,
        },
        again: {dialog: undefined},
      },
    );
    await closeWindow(local);
  });
});
