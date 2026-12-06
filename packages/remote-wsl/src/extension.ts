/**
 * @fileoverview The entry of WSL in the desktop editor: it builds the activation's ports from the editor.
 */

import * as vscode from 'vscode';
import {type CommandManifest, identifierHost} from 'lib-identifiers';
import {standDownHost} from 'lib-standdown';
import {activateWsl} from './activation.ts';
import {RUNTIME_COMMAND_IDS} from './commands/runtime-commands.ts';
import {pendingHandler, pendingHandlers} from './commands/pending-handlers.ts';
import {commands, standDown} from './identifiers.generated.ts';
import {STAND_DOWN_BUTTON, STAND_DOWN_WARNING} from './strings.ts';

/** Called by the editor when the extension activates. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const onWindows = process.platform === 'win32';
  function available(): boolean {
    return onWindows;
  }
  const host = identifierHost(
    vscode,
    context.extension.packageJSON as CommandManifest,
  );
  const result = await activateWsl({
    table: {
      commands,
      runtimeCommandIds: RUNTIME_COMMAND_IDS,
      standDown,
    },
    standDownTexts: {
      warning: vscode.l10n.t(STAND_DOWN_WARNING),
      button: vscode.l10n.t(STAND_DOWN_BUTTON),
    },
    standDown: standDownHost(vscode),
    commands: host,
    handlers: pendingHandlers(available),
    runtimeHandler: () => pendingHandler(() => true),
  });
  if (result.kind === 'serving') {
    context.subscriptions.push({dispose: result.dispose});
  }
}
