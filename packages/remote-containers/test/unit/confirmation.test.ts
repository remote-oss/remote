import {deepStrictEqual} from 'node:assert';
import {
  confirmedIn,
  type ModalWindow,
} from '../../src/explorer/confirmation.ts';

/** A window that records which dialog it showed with which arguments and answers with `pressed`. */
function windowOf(pressed: string | undefined): {
  window: ModalWindow;
  shown: unknown[][];
} {
  const shown: unknown[][] = [];
  return {
    shown,
    window: {
      showInformationMessage: (...shownWith) => {
        shown.push(['information', ...shownWith]);
        return Promise.resolve(pressed);
      },
      showWarningMessage: (...shownWith) => {
        shown.push(['warning', ...shownWith]);
        return Promise.resolve(pressed);
      },
    },
  };
}

describe('the confirmation dialogs of the views (card containers-167)', () => {
  it('F-0904 6.1: a confirmation with no message shows its detail as the message, with the warning icon and its button, and is confirmed by that button', async () => {
    const {window, shown} = windowOf('Stop');
    const confirmed = await confirmedIn(window, {
      message: '',
      detail: 'Stop it?',
      accept: 'Stop',
    });
    deepStrictEqual(
      [confirmed, shown],
      [true, [['warning', 'Stop it?', {modal: true}, 'Stop']]],
    );
  });

  it('F-0904 6.1 step 7, AC-9: a confirmation of the information kind shows the information dialog and not the warning one', async () => {
    const {window, shown} = windowOf('Remove');
    await confirmedIn(window, {
      message: '',
      detail: 'Remove it?',
      accept: 'Remove',
      severity: 'info',
    });
    deepStrictEqual(shown, [
      ['information', 'Remove it?', {modal: true}, 'Remove'],
    ]);
  });

  it('F-0904 6.1: a confirmation with a message keeps its detail apart, and a dismissed dialog or another button does not confirm', async () => {
    const dismissed = windowOf(undefined);
    const other = windowOf('Cancel');
    const confirmation = {message: 'Sure?', detail: 'It goes.', accept: 'OK'};
    deepStrictEqual(
      [
        await confirmedIn(dismissed.window, confirmation),
        await confirmedIn(other.window, confirmation),
        dismissed.shown,
      ],
      [
        false,
        false,
        [['warning', 'Sure?', {modal: true, detail: 'It goes.'}, 'OK']],
      ],
    );
  });
});
