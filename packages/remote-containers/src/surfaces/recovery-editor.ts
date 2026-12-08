/**
 * @fileoverview The editor's side of the failure presenter: its modal error, its quick pick and the commands it runs,
 * behind the ports the presenter takes. The editor's module is handed in, so nothing here imports it.
 */

import type {ErrorButton} from './choose.ts';
import type {RecoveryPorts} from './recovery-presenter.ts';
import {modalArguments} from './modal-arguments.ts';

/** The parts of the editor's API the adapters use; the `vscode` namespace has them. */
export interface RecoveryEditor<Address> {
  window: {
    showErrorMessage(
      message: string,
      options: {modal: boolean; detail?: string},
      ...items: ErrorButton[]
    ): PromiseLike<ErrorButton | undefined>;
    showQuickPick(
      items: readonly string[],
      options: {placeHolder: string; ignoreFocusOut?: boolean},
    ): PromiseLike<string | undefined>;
  };
  commands: {
    executeCommand(
      command: string,
      ...parameters: unknown[]
    ): PromiseLike<unknown>;
  };
  env: {openExternal(address: Address): PromiseLike<unknown>};
  Uri: {
    file(path: string): Address;
    parse(address: string): Address;
    from(parts: {scheme: string; authority: string; path: string}): Address;
  };
}

/** The ports of the presenter over the editor; the ones that touch the window's own state are handed in. */
export function recoveryPortsOf<Address>(
  editor: RecoveryEditor<Address>,
  own: Pick<
    RecoveryPorts,
    | 'keepEdit'
    | 'writeAttemptLog'
    | 'fileExists'
    | 'storePausedRetry'
    | 'rebuildContainer'
    | 'openRecoveryContainer'
    | 'logger'
  >,
): Omit<RecoveryPorts, 'disconnected'> {
  return {
    ...own,
    showError: async (message, detail, buttons) =>
      (
        await editor.window.showErrorMessage(
          ...modalArguments(message, detail),
          ...buttons,
        )
      )?.title,
    // The More Actions pick is re-shown after the external open, so it stays open
    // across the focus the open takes.
    pick: (placeholder, labels) =>
      editor.window.showQuickPick(labels, {
        placeHolder: placeholder,
        ignoreFocusOut: true,
      }),
    openLocally: folder =>
      editor.commands.executeCommand(
        'vscode.openFolder',
        editor.Uri.file(folder),
        {forceReuseWindow: true},
      ),
    openInSsh: (authority, folder) =>
      editor.commands.executeCommand(
        'vscode.openFolder',
        editor.Uri.from({scheme: 'vscode-remote', authority, path: folder}),
        {forceReuseWindow: true},
      ),
    reloadWindow: () =>
      editor.commands.executeCommand('workbench.action.reloadWindow'),
    closeRemote: () =>
      editor.commands.executeCommand('workbench.action.remote.close'),
    openRecent: () =>
      editor.commands.executeCommand('workbench.action.openRecent'),
    openExternal: address => editor.env.openExternal(editor.Uri.parse(address)),
    openSetting: setting =>
      editor.commands.executeCommand('workbench.action.openSettingsJson', {
        revealSetting: {key: setting},
      }),
    later: task => {
      setTimeout(task, 0);
    },
  };
}
