/**
 * @fileoverview The entry of WSL in the desktop editor: it builds the activation's ports from the editor.
 */

import {appendFileSync} from 'node:fs';
import {release} from 'node:os';
import * as vscode from 'vscode';
import {type CommandManifest, identifierHost} from 'lib-identifiers';
import {acceptanceTerminalPortFor, type EditorLogPort} from 'lib-log';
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
import {addDistro, type InstallPickItem} from './commands/add-distro.ts';
import {acceptanceInstallEffectsFor} from './commands/install-effects.ts';
import {pendingHandler, pendingHandlers} from './commands/pending-handlers.ts';
import {withPresenceGate} from './commands/presence-gate.ts';
import {presenceBoundMilliseconds} from './defaults.ts';
import {commands, standDown} from './identifiers.generated.ts';
import {wslLogOf} from './log/wsl-log.ts';
import {
  ADD_DISTRO_PLACEHOLDER,
  BROWSE_STORE_TEMPLATE,
  DOCUMENTATION_BUTTON,
  INSTALL_NOW_BUTTON,
  INSTALL_WSL_PAGE,
  STAND_DOWN_BUTTON,
  STAND_DOWN_WARNING,
  WSL_NOT_DETECTED,
  WSL_TERMINAL_NAME,
} from './strings.ts';

/**
 * The editor's terminals and output channels as the log uses them: a terminal over a pseudoterminal that is transient
 * and ignores what is typed into it (BR-4). What is written before the editor opens the pseudoterminal is kept and
 * written when it opens.
 */
function editorLogPortOf(): EditorLogPort {
  return {
    createOutputChannel: name => vscode.window.createOutputChannel(name),
    createTerminalWriter: name => {
      const written = new vscode.EventEmitter<string>();
      const early: string[] = [];
      const closeListeners: Array<() => void> = [];
      let ready = false;
      const terminal = vscode.window.createTerminal({
        name,
        isTransient: true,
        // eslint-disable-next-line id-length -- the editor's name for the option
        pty: {
          onDidWrite: written.event,
          open: () => {
            ready = true;
            for (const text of early.splice(0)) {
              written.fire(text);
            }
          },
          close: () => undefined,
          handleInput: () => undefined,
        },
      });
      const closed = vscode.window.onDidCloseTerminal(each => {
        if (each === terminal) {
          for (const listener of closeListeners) {
            listener();
          }
        }
      });
      return {
        write: text => {
          if (ready) {
            written.fire(text);
          } else {
            early.push(text);
          }
        },
        show: preserveFocus => {
          terminal.show(preserveFocus);
        },
        onDidClose: listener => {
          closeListeners.push(listener);
        },
        dispose: () => {
          closed.dispose();
          terminal.dispose();
          written.dispose();
        },
      };
    },
  };
}

/**
 * The install picker in the editor: open at once and busy, single select, with an empty filter and the first item
 * focused once `items` has arrived; the picked item, or nothing when the picker is dismissed.
 */
function pickInstallItem(
  placeholder: string,
  items: Promise<readonly InstallPickItem[]>,
): Promise<InstallPickItem | undefined> {
  return new Promise(settle => {
    const picker = vscode.window.createQuickPick<
      vscode.QuickPickItem & {entry: InstallPickItem}
    >();
    picker.placeholder = placeholder;
    picker.busy = true;
    let settled = false;
    function finish(entry: InstallPickItem | undefined): void {
      if (!settled) {
        settled = true;
        picker.dispose();
        settle(entry);
      }
    }
    picker.onDidAccept(() => {
      const entry = picker.selectedItems[0]?.entry;
      if (entry !== undefined) {
        finish(entry);
      }
    });
    picker.onDidHide(() => {
      finish(undefined);
    });
    picker.show();
    items.then(
      list => {
        if (!settled) {
          picker.items = list.map(entry => ({label: entry.label, entry}));
          picker.activeItems = picker.items.slice(0, 1);
          picker.busy = false;
        }
      },
      () => {
        finish(undefined);
      },
    );
  });
}

/** Called by the editor when the extension activates. */
export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  const log = wslLogOf(
    acceptanceTerminalPortFor(
      process.env,
      'REMOTE_OSS_ACCEPTANCE_WSL_TERMINAL',
      editorLogPortOf(),
      appendFileSync,
    ),
    vscode.l10n.t(WSL_TERMINAL_NAME),
    Date.now,
  );
  context.subscriptions.push(log);
  const {logger} = log;
  logger.info(
    `${context.extension.id} ${(context.extension.packageJSON as {version?: string}).version ?? 'unknown'}`,
  );
  logger.info(`localisation bundle: ${vscode.l10n.uri?.toString() ?? 'none'}`);
  logger.info(`starting up on ${process.platform}`);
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
  const installEffects = acceptanceInstallEffectsFor(
    process.env,
    'REMOTE_OSS_ACCEPTANCE_WSL_INSTALL',
    {
      createTerminal: name => {
        const terminal = vscode.window.createTerminal({name});
        return {
          show: () => {
            terminal.show(false);
          },
          sendText: text => {
            terminal.sendText(text);
          },
        };
      },
      openExternal: link => vscode.env.openExternal(vscode.Uri.parse(link)),
    },
    appendFileSync,
  );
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
    handlers: {
      ...withPresenceGate(pendingHandlers(available), {
        gated: onWindows,
        presence: cancellation => inventory.presence(cancellation),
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
      // Add a Distro: the install picker; it installs nothing without a pick, even with WSL absent (AC-14, AC-17).
      addDistro: {
        isAvailable: available,
        execute: async () => {
          const outcome = await addDistro({
            catalogue: cancellation => inventory.onlineCatalogue(cancellation),
            pick: pickInstallItem,
            ...installEffects,
            cancellation: closing.signal,
            logger,
            texts: {
              placeholder: vscode.l10n.t(ADD_DISTRO_PLACEHOLDER),
              browseStore: vscode.l10n.t(BROWSE_STORE_TEMPLATE, '$(globe)'),
              terminalName: vscode.l10n.t(WSL_TERMINAL_NAME),
            },
          });
          logger.debug(`add a distro: ${outcome.kind}`);
        },
      },
      // Shows the log in every window and on every platform: it starts, stops and writes nothing.
      showLog: {
        isAvailable: () => true,
        execute: () => {
          log.reveal(false);
        },
      },
    },
    runtimeHandler: () => pendingHandler(() => true),
  });
  if (result.kind === 'serving') {
    context.subscriptions.push({dispose: result.dispose});
  }
}
