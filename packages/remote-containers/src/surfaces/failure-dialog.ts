/**
 * @fileoverview The failure dialog of a connect that did not end in a connection, and the quick pick that
 * its More Actions... button opens: their texts, their order and the action of each choice. Pure.
 */

import type {Failed} from 'lib-authority';
import type {DevContainerFolder} from '../authority/payload.ts';
import type {Translate} from './engine-dialogs.ts';
import {failureText, reasonText} from './failure-strings.ts';

/** The page "Learn More" opens when a Dockerfile build fails on the archived Debian 8 update repository. */
export const CONTAINERS_DEBIAN_EIGHT =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#the-base-image-uses-debian-8';

/** Going back to the configuration's folder: on this machine, or on the SSH host the window was reached through. */
type EditChoice =
  | {action: 'editLocally'; folder: DevContainerFolder}
  | {action: 'editInSsh'; folder: DevContainerFolder; authority: string};

/** One button of the dialog and what choosing it does; Edit Locally names the folder it goes back to. */
type FailureButton =
  | {
      label: string;
      action: 'retry' | 'moreActions' | 'closeRemote' | 'recovery';
    }
  | {label: string; action: 'learnMore'; address?: string}
  | ({label: string} & EditChoice);

/**
 * What kind of window failed to connect: a plain one, a clone in a volume (which has no folder to go back to but a recovery
 * container to edit the configuration in), or one that explores a volume (which has no configuration of the user's to edit).
 */
export type WindowKind = 'plain' | 'clone' | 'explore';

/** A modal error dialog: its message, its detail and its buttons, in the order they are passed to the editor. */
export interface FailureDialog {
  message: string;
  detail: string;
  buttons: readonly FailureButton[];
}

/** One item of the quick pick and what choosing it does. */
type PickItem =
  | {
      label: string;
      action:
        | 'reload'
        | 'rebuild'
        | 'openRecent'
        | 'openDocumentation'
        | 'openRepository'
        | 'recovery';
    }
  | ({label: string} & EditChoice);

/** The quick pick of More Actions...: its placeholder and its items. */
export interface QuickPick {
  placeholder: string;
  items: readonly PickItem[];
}

/** The Edit button or item for the folder of `target`; it goes back through the SSH host `sshOuter` names when the window came from one. */
function editChoiceOf(
  target: DevContainerFolder,
  sshOuter: string | undefined,
  translate: Translate,
): {label: string} & EditChoice {
  const configPath = target.configFile.path;
  const name = [configPath.slice(configPath.lastIndexOf('/') + 1)];
  return sshOuter === undefined
    ? {
        label: failureText('S158', name, translate),
        action: 'editLocally',
        folder: target,
      }
    : {
        label: failureText('S160', name, translate),
        action: 'editInSsh',
        folder: target,
        authority: sshOuter,
      };
}

/**
 * The dialog of a failure, for the folder the window was opening (none when its authority names no folder); a clone in a
 * volume, which has no folder to go back to, offers Close Remote and the recovery container in Edit Locally's place, and a
 * window that explores a volume, which has nothing to edit, offers Close Remote alone.
 */
export function failureDialogOf(
  failed: Failed,
  target: DevContainerFolder | undefined,
  translate: Translate,
  windowKind: WindowKind = 'plain',
  sshOuter?: string,
): FailureDialog {
  const requirements = failed.kind === 'requirementsNotMet';
  // On Linux and macOS the editor's modal layout moves the close affordance to second place and reverses the list, so
  // this order shows "Close Remote" before "Edit devcontainer.json in Recovery Container".
  const closeButton: FailureButton = {
    label: failureText('S076', [], translate),
    action: 'closeRemote',
  };
  const closeRemote: FailureButton[] =
    windowKind === 'clone'
      ? [
          {
            label:
              sshOuter === undefined
                ? failureText('S159', [], translate)
                : failureText('S160', ['devcontainer.json'], translate),
            action: 'recovery',
          },
          closeButton,
        ]
      : windowKind === 'explore'
        ? [closeButton]
        : [];
  const edit: FailureButton[] =
    target === undefined
      ? closeRemote
      : [editChoiceOf(target, sshOuter, translate)];
  const first: FailureButton = requirements
    ? {label: failureText('S218', [], translate), action: 'learnMore'}
    : {label: failureText('S297', [], translate), action: 'retry'};
  if (failed.kind === 'disallowedFeature') {
    const address = failed.hints[0]?.resources[0];
    return {
      message: reasonText(failed.reason, translate),
      detail: failureText('S275', [], translate),
      buttons: [
        ...(address === undefined
          ? []
          : [
              {
                label: failureText('S218', [], translate),
                action: 'learnMore' as const,
                address,
              },
            ]),
        ...edit,
        {label: failureText('S227', [], translate), action: 'moreActions'},
      ],
    };
  }
  if (
    failed.kind === 'buildFailed' &&
    failed.reason !== undefined &&
    'id' in failed.reason &&
    failed.reason.id === 'S343'
  ) {
    return {
      message: '',
      detail: reasonText(failed.reason, translate),
      buttons: [
        {label: failureText('S297', [], translate), action: 'retry'},
        ...edit,
        {
          label: failureText('S218', [], translate),
          action: 'learnMore',
          address: CONTAINERS_DEBIAN_EIGHT,
        },
        {label: failureText('S227', [], translate), action: 'moreActions'},
      ],
    };
  }
  return {
    message: requirements ? failureText('S346', [], translate) : '',
    detail:
      failed.reason === undefined
        ? failureText('S034', [], translate)
        : reasonText(failed.reason, translate),
    buttons: [
      first,
      ...edit,
      {label: failureText('S227', [], translate), action: 'moreActions'},
    ],
  };
}

/**
 * The quick pick that More Actions... opens; it offers a rebuild when the failed connect found a container and its
 * configuration file is there, and the recovery container and Open Repository in Edit Locally's place for a clone in a
 * volume.
 */
export function quickPickOf(
  target: DevContainerFolder | undefined,
  containerFound: boolean,
  translate: Translate,
  windowKind: WindowKind = 'plain',
  sshOuter?: string,
): QuickPick {
  const openRepository: PickItem[] =
    windowKind === 'clone'
      ? [
          {label: failureText('S159', [], translate), action: 'recovery'},
          {label: failureText('S261', [], translate), action: 'openRepository'},
        ]
      : [];
  const edit: PickItem[] =
    target === undefined
      ? openRepository
      : [editChoiceOf(target, sshOuter, translate)];
  const rebuild: PickItem[] = containerFound
    ? [
        {
          label: failureText('S285', [], translate),
          action: 'rebuild',
        },
      ]
    : [];
  return {
    placeholder: failureText('S272', [], translate),
    items: [
      {label: failureText('S289', [], translate), action: 'reload'},
      ...rebuild,
      ...edit,
      {label: failureText('S260', [], translate), action: 'openRecent'},
      {label: failureText('S256', [], translate), action: 'openDocumentation'},
    ],
  };
}
