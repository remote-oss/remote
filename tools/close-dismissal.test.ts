import {deepStrictEqual} from 'node:assert';
import {dismissalOf} from '../tests/acceptance/windows/close-dismissal.ts';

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
});
