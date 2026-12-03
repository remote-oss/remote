/**
 * @fileoverview The entry of Remote - Tunnels in the editor: it builds the activation's ports from the editor and
 * runs the activation.
 */

import * as vscode from 'vscode';
import {standDownHost} from 'lib-standdown';
import {activateTunnels} from './activation.ts';
import {COMMAND_ROWS} from './commands.ts';
import {standDown} from './identifiers.generated.ts';
import {outputChannel} from './output.ts';

/** The coexistence warning when the extension it stands down for is enabled in the window. */
const STAND_DOWN_WARNING =
  'Remote - Tunnels (ms-vscode.remote-server) is enabled in this window. This extension stays inactive while it is enabled because both use the same commands, settings and remote resolver. Disable one of the two extensions and reload the window.';

/** The button of the coexistence warning. */
const STAND_DOWN_BUTTON = 'Show Remote - Tunnels Extension';

/** Called by the editor when the extension activates. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const channel = outputChannel(name =>
    vscode.window.createOutputChannel(name, {log: true}),
  );
  const outcome = await activateTunnels({
    standsDownFor: standDown.standsDownFor,
    standingDownKey: standDown.contextKey,
    standDownTexts: {
      warning: vscode.l10n.t(STAND_DOWN_WARNING),
      button: vscode.l10n.t(STAND_DOWN_BUTTON),
    },
    standDown: standDownHost(vscode),
    rows: COMMAND_ROWS,
    register: commandRow =>
      vscode.commands.registerCommand(commandRow.id, commandRow.run),
    channel,
  });
  if (outcome.kind === 'serving') {
    context.subscriptions.push({dispose: outcome.dispose});
  }
}
