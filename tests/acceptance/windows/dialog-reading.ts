import {coreButtons} from './platform-forms.ts';

/** The box of core's open dialog, and its buttons inside it ([oss] `src/vs/base/browser/ui/dialog/dialog.ts`). */
export const DIALOG_BOX = '.monaco-dialog-box';

/** The buttons of the open dialog, in the order drawn. */
export const DIALOG_BUTTONS = '.dialog-buttons .monaco-button';

/** The kind of the open dialog, as its icon says: the icon element carries `codicon-dialog-<kind>`. */
export type DialogKind = 'info' | 'warning' | 'error';

/** An open dialog as the page gives it: `null` for what the dialog does not tell. */
export interface PageDialog {
  message: string;
  details: string;
  buttons: string[];
  primary: string | null;
  kind: DialogKind | null;
}

/**
 * A dialog of core's, as the window shows it, read at one instant: its message, its detail, its buttons' labels in order,
 * the one primary button (the button the custom dialog draws without the secondary style, which Enter activates) and its
 * kind. `primary` is `undefined` when no one button is primary, `kind` when the icon names none.
 */
export interface DialogReading {
  message: string;
  details: string;
  buttons: string[];
  primary: string | undefined;
  kind: DialogKind | undefined;
}

/**
 * The dialog a local window shows when the Docker program `written` names isn't there (F-0201 BR-11): on Windows the
 * offer of Docker in WSL (7.E10), elsewhere 7.E1, whose detail names the value unless it is `docker`.
 */
export function missingDockerReading(
  written: string,
  platform: string = process.platform,
): DialogReading {
  if (platform === 'win32') {
    return {
      message: 'Dev Containers require Docker to run.',
      details: 'Do you want to install Docker in WSL?',
      buttons: coreButtons(['Cancel', 'Install'], platform),
      primary: 'Install',
      kind: 'info',
    };
  }
  const licence = 'Check the license for details.';
  return {
    message: 'Docker version 17.12.0 or later required.',
    details:
      written === 'docker'
        ? licence
        : `Command not found: '${written}'. ${licence}`,
    buttons: coreButtons(['License', 'Cancel', 'Install'], platform),
    primary: 'Install',
    kind: 'error',
  };
}

/** The page-side reading of the open dialog: `null` when none is open. */
export const DIALOG_READING_EXPRESSION = `(() => {
  const box = document.querySelector('${DIALOG_BOX}');
  if (box === null) {
    return null;
  }
  const buttons = [...box.querySelectorAll('${DIALOG_BUTTONS}')];
  const primary = buttons.filter(button => !button.classList.contains('secondary'));
  const kind = /codicon-dialog-(info|warning|error)/.exec(box.querySelector('.dialog-icon')?.className ?? '');
  return {
    message: box.querySelector('.dialog-message-text')?.textContent ?? '',
    details: box.querySelector('.dialog-message-detail')?.textContent ?? '',
    buttons: buttons.map(button => button.textContent ?? ''),
    primary: primary.length === 1 ? (primary[0].textContent ?? '') : null,
    kind: kind === null ? null : kind[1],
  };
})()`;

/** The reading of what the page gave: none for no open dialog. */
export function readingOf(page: PageDialog | null): DialogReading | undefined {
  return page === null
    ? undefined
    : {
        ...page,
        primary: page.primary ?? undefined,
        kind: page.kind ?? undefined,
      };
}

/**
 * The four buttons of the failure dialog of a clone or a volume's bootstrap in the order `platform` draws them: Windows
 * puts "Retry", the primary button, first and the cancel button third (observed on the Windows job), so `coreButtons`,
 * which keeps the other buttons in order, does not give it.
 */
export function cloneFailureButtons(
  platform: string = process.platform,
): string[] {
  return platform === 'win32'
    ? [
        'Retry',
        'Edit devcontainer.json in Recovery Container',
        'Close Remote',
        'More Actions...',
      ]
    : [
        'Close Remote',
        'Edit devcontainer.json in Recovery Container',
        'More Actions...',
        'Retry',
      ];
}

/** The buttons of F-0410's generic dialog in the order `platform` draws them: "Retry", the primary one, first on Windows. */
export function recoveryButtons(platform: string = process.platform): string[] {
  return coreButtons(
    ['Edit devcontainer.json Locally', 'More Actions...', 'Retry'],
    platform,
  );
}

/**
 * F-0410's generic dialog with `details`, as the rows expect to read it on `platform` (F-0412 AC-10, AC-38): no message
 * line, the error icon, its three buttons in the order the platform draws them and "Retry" the primary one.
 */
export function recoveryDialog(
  details: string,
  platform: string = process.platform,
): DialogReading {
  return {
    message: '',
    details,
    buttons: recoveryButtons(platform),
    primary: 'Retry',
    kind: 'error',
  };
}
