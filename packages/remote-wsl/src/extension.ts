/**
 * @fileoverview The entry of WSL in the desktop editor: it builds the activation's ports from the editor.
 */

import {release} from 'node:os';
import * as vscode from 'vscode';
import {type CommandManifest, identifierHost} from 'lib-identifiers';
import {createLogger} from 'lib-log';
import {standDownHost} from 'lib-standdown';
import {
  createDistroInventory,
  createWslRunner,
  installWslElevated,
  localFiles,
  localSession,
  localSpawner,
  windowsBuildFromRelease,
} from 'lib-wsl';
import {activateWsl} from './activation.ts';
import {RUNTIME_COMMAND_IDS} from './commands/runtime-commands.ts';
import {pendingHandler, pendingHandlers} from './commands/pending-handlers.ts';
import {withPresenceGate} from './commands/presence-gate.ts';
import {presenceBoundMilliseconds} from './defaults.ts';
import {commands, standDown} from './identifiers.generated.ts';
import {
  DOCUMENTATION_BUTTON,
  INSTALL_NOW_BUTTON,
  INSTALL_WSL_PAGE,
  STAND_DOWN_BUTTON,
  STAND_DOWN_WARNING,
  WSL_NOT_DETECTED,
} from './strings.ts';

/** Called by the editor when the extension activates. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const onWindows = process.platform === 'win32';
  function available(): boolean {
    return onWindows;
  }
  const inventory = createDistroInventory({
    runner: createWslRunner({
      spawner: localSpawner,
      files: localFiles,
      session: localSession(process.env),
    }),
    windowsBuild: windowsBuildFromRelease(release()),
  });
  const logger = createLogger(undefined, {minimumLevel: () => 'info'});
  const closing = new AbortController();
  context.subscriptions.push({
    dispose: () => {
      closing.abort();
    },
  });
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
    handlers: withPresenceGate(pendingHandlers(available), {
      gated: onWindows,
      presence: async cancellation => {
        const presence = await inventory.presence(cancellation);
        if (presence.kind === 'noDistro') {
          void vscode.window.showErrorMessage('Failed to run wsl.exe --list --verbose: no distributions');
        }
        return presence;
      },
      boundMilliseconds: presenceBoundMilliseconds,
      startTimer: (milliseconds, callback) => {
        const timer = setTimeout(callback, milliseconds);
        return () => {
          clearTimeout(timer);
        };
      },
      showError: (message, buttons) =>
        vscode.window.showErrorMessage(message, ...buttons),
      texts: {
        notDetected: vscode.l10n.t(WSL_NOT_DETECTED),
        installNow: vscode.l10n.t(INSTALL_NOW_BUTTON),
        documentation: vscode.l10n.t(DOCUMENTATION_BUTTON),
      },
      openDocumentation: () =>
        vscode.env.openExternal(vscode.Uri.parse(INSTALL_WSL_PAGE)),
      install: cancellation =>
        installWslElevated(
          {spawner: localSpawner, session: localSession(process.env)},
          cancellation,
        ),
      cancellation: closing.signal,
      logger,
    }),
    runtimeHandler: () => pendingHandler(() => true),
  });
  if (result.kind === 'serving') {
    context.subscriptions.push({dispose: result.dispose});
  }
}
