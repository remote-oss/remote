import {deepStrictEqual} from 'node:assert';
import {runInNewContext} from 'node:vm';
import {
  DIALOG_READING_EXPRESSION,
  missingDockerReading,
  readingOf,
  cloneFailureButtons,
  recoveryButtons,
  recoveryDialog,
  type PageDialog,
} from '../tests/acceptance/windows/dialog-reading.ts';

/** A node of the fake page: what the dialog's expression reads of an element. */
interface FakeNode {
  textContent: string;
  className: string;
  classList: {contains(name: string): boolean};
  querySelector(selector: string): FakeNode | null;
  querySelectorAll(selector: string): FakeNode[];
}

function element(
  className: string,
  textContent: string,
  inside: Readonly<Record<string, FakeNode[]>> = {},
): FakeNode {
  return {
    textContent,
    className,
    classList: {contains: name => className.split(' ').includes(name)},
    querySelector: selector => inside[selector]?.[0] ?? null,
    querySelectorAll: selector => inside[selector] ?? [],
  };
}

/** The reading the expression gives on a page whose open dialog is `open`, or on a page without one. */
function read(open: FakeNode | null): unknown {
  const page = {
    querySelector: (selector: string) =>
      selector === '.monaco-dialog-box' ? open : null,
  };
  return JSON.parse(
    JSON.stringify(
      runInNewContext(DIALOG_READING_EXPRESSION, {document: page}),
    ),
  );
}

/** A dialog box with `buttons` (a label and whether it is drawn secondary) and the icon class `icon`. */
function dialogBox(
  buttons: ReadonlyArray<readonly [string, boolean]>,
  icon: string | null,
): FakeNode {
  return element('monaco-dialog-box', '', {
    '.dialog-message-text': [element('', 'An error occurred.')],
    '.dialog-message-detail': [element('', 'Because.')],
    '.dialog-buttons .monaco-button': buttons.map(([label, secondary]) =>
      element(secondary ? 'monaco-button secondary' : 'monaco-button', label),
    ),
    '.dialog-icon': icon === null ? [] : [element(`dialog-icon ${icon}`, '')],
  });
}

describe('the dialog the window shows, read at one instant (card #3600)', () => {
  it('#3600: the message, the details and the buttons in the order drawn, the one primary button and the kind of the icon', () => {
    deepStrictEqual(
      read(
        dialogBox(
          [
            ['Cancel', true],
            ['Retry', false],
            ['Details', true],
          ],
          'codicon codicon-dialog-error',
        ),
      ),
      {
        message: 'An error occurred.',
        details: 'Because.',
        buttons: ['Cancel', 'Retry', 'Details'],
        primary: 'Retry',
        kind: 'error',
      },
    );
  });

  it('#3600: a dialog with no message element and no details element reads both as the empty text', () => {
    deepStrictEqual(
      read(
        element('monaco-dialog-box', '', {
          '.dialog-buttons .monaco-button': [element('monaco-button', 'Retry')],
        }),
      ),
      {
        message: '',
        details: '',
        buttons: ['Retry'],
        primary: 'Retry',
        kind: null,
      },
    );
  });

  it('#3600: the kind is the icon’s whichever of the three it names', () => {
    deepStrictEqual(
      ['info', 'warning', 'error'].map(
        kind =>
          (
            read(dialogBox([['OK', false]], `codicon-dialog-${kind}`)) as {
              kind: string;
            }
          ).kind,
      ),
      ['info', 'warning', 'error'],
    );
  });

  it('#3600: no one primary button (none, or two) and an icon that names no kind are null', () => {
    deepStrictEqual(
      [
        read(dialogBox([['A', true]], 'codicon-dialog-info')),
        read(
          dialogBox(
            [
              ['A', false],
              ['B', false],
            ],
            'codicon-dialog-info',
          ),
        ),
        read(dialogBox([['A', false]], 'codicon-loading')),
        read(dialogBox([['A', false]], null)),
      ].map(each => {
        const {primary, kind} = each as PageDialog;
        return {primary, kind};
      }),
      [
        {primary: null, kind: 'info'},
        {primary: null, kind: 'info'},
        {primary: 'A', kind: null},
        {primary: 'A', kind: null},
      ],
    );
  });

  it('#3600: F-0410’s generic dialog is read as no message, the three buttons in the order drawn, Retry primary and the error icon', () => {
    deepStrictEqual(
      read(
        dialogBox(
          [
            ['Edit devcontainer.json Locally', true],
            ['More Actions...', true],
            ['Retry', false],
          ],
          'codicon-dialog-error',
        ),
      ),
      {
        ...recoveryDialog('Because.', 'linux'),
        message: 'An error occurred.',
      },
    );
  });

  it('#3600: on Windows F-0410’s generic dialog draws Retry first, the others as they are', () => {
    deepStrictEqual(recoveryDialog('Because.', 'win32').buttons, [
      'Retry',
      'Edit devcontainer.json Locally',
      'More Actions...',
    ]);
  });

  it('#4941: the generic dialog’s buttons are those of the recovery dialog, Retry first on Windows and last elsewhere', () => {
    deepStrictEqual(
      [
        recoveryButtons('linux'),
        recoveryButtons('win32'),
        recoveryButtons('linux'),
      ],
      [
        recoveryDialog('Because.', 'linux').buttons,
        recoveryDialog('Because.', 'win32').buttons,
        ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
      ],
    );
  });

  it('#4949: the failure dialog of a clone has its four buttons with Retry last elsewhere and first on Windows, whose cancel button is third', () => {
    deepStrictEqual(
      [cloneFailureButtons('linux'), cloneFailureButtons('win32')],
      [
        [
          'Close Remote',
          'Edit devcontainer.json in Recovery Container',
          'More Actions...',
          'Retry',
        ],
        [
          'Retry',
          'Edit devcontainer.json in Recovery Container',
          'Close Remote',
          'More Actions...',
        ],
      ],
    );
  });

  it('#3600: a page without an open dialog gives none', () => {
    deepStrictEqual([read(null), readingOf(null)], [null, undefined]);
  });

  it('#3600: the reading turns what the page did not tell into undefined and keeps the rest', () => {
    deepStrictEqual(
      [
        readingOf({
          message: 'm',
          details: 'd',
          buttons: ['B'],
          primary: null,
          kind: null,
        }),
        readingOf({
          message: 'm',
          details: '',
          buttons: [],
          primary: '',
          kind: 'warning',
        }),
      ],
      [
        {
          message: 'm',
          details: 'd',
          buttons: ['B'],
          primary: undefined,
          kind: undefined,
        },
        {message: 'm', details: '', buttons: [], primary: '', kind: 'warning'},
      ],
    );
  });
});

describe('the missing-Docker dialog of a local window (card #4902)', () => {
  it('F-0201 BR-11: on Windows the info offer of Docker in WSL, and elsewhere 7.E1 naming the value unless it is docker', () => {
    deepStrictEqual(
      [
        missingDockerReading('dk', 'win32'),
        missingDockerReading('dk', 'linux'),
        missingDockerReading('docker', 'darwin'),
      ],
      [
        {
          message: 'Dev Containers require Docker to run.',
          details: 'Do you want to install Docker in WSL?',
          buttons: ['Install', 'Cancel'],
          primary: 'Install',
          kind: 'info',
        },
        {
          message: 'Docker version 17.12.0 or later required.',
          details: "Command not found: 'dk'. Check the license for details.",
          buttons: ['License', 'Cancel', 'Install'],
          primary: 'Install',
          kind: 'error',
        },
        {
          message: 'Docker version 17.12.0 or later required.',
          details: 'Check the license for details.',
          buttons: ['License', 'Cancel', 'Install'],
          primary: 'Install',
          kind: 'error',
        },
      ],
    );
  });
});
