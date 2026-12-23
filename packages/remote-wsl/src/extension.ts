/**
 * @fileoverview The entry of WSL in the desktop editor: it builds the activation's ports from the editor.
 */

import {randomBytes} from 'node:crypto';
import {appendFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {homedir, release, tmpdir} from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  openRemote,
  probeApiOf,
  probeProposals,
  registerResolver,
  resolverEditorOf,
  WSL_RESOLVER_OPTIONS,
} from 'lib-authority';
import {
  type CommandHandler,
  type CommandManifest,
  identifierHost,
} from 'lib-identifiers';
import {acceptanceTerminalPortFor, type EditorLogPort} from 'lib-log';
import {profileOf} from 'lib-product';
import {
  acceptanceStoreOf,
  CLIENT_DOWNLOAD_BOUNDS,
  DISCARD_DEADLINE_MILLISECONDS,
  downloadPortOf,
  hostLockLoopOf,
  keptArchiveHashesOf,
  licenceModalOf,
  nodeClientFiles,
  nodeCredentialsPort,
  probe,
  startOrReuse,
  transfer,
} from 'lib-server';
import {standDownHost} from 'lib-standdown';
import {
  createDistroInventory,
  createPathMapper,
  createWslRunner,
  installWslElevated,
  localFiles,
  localSession,
  localSpawner,
  windowsBuildFromRelease,
} from 'lib-wsl';
import {activateWsl} from './activation.ts';
import {
  enginePortsOf,
  type HostMemory,
  type WslConnectRuntime,
} from './connect/connect-assembly.ts';
import type {HeldSession} from './connect/connect-engine.ts';
import {distroLabelsOf} from './connect/distro-labels.ts';
import {
  wslConnectorOf,
  wslPresenterOf,
  wslStageTextOf,
} from './connect/resolver-front.ts';
import {distroProxyOf} from './proxy/distro-proxy.ts';
import {nodeDistroProxyPorts} from './proxy/node-proxy-ports.ts';
import {ensureServer} from './server/ensure-server.ts';
import {
  type WindowKind,
  wslOverrideOf,
  wslOverridePolicy,
  wslServerSettingsOf,
} from './server/server-policy.ts';
import {
  connectHandlers,
  type ConnectPorts,
} from './commands/connect-commands.ts';
import {RUNTIME_COMMAND_IDS} from './commands/runtime-commands.ts';
import {addDistro, type InstallPickItem} from './commands/add-distro.ts';
import {acceptanceInstallEffectsFor} from './commands/install-effects.ts';
import {
  pendingHandler,
  pendingHandlers,
  type TARGETS_COMMANDS,
} from './commands/pending-handlers.ts';
import {withPresenceGate} from './commands/presence-gate.ts';
import {presenceBoundMilliseconds} from './defaults.ts';
import {
  commands,
  runtimeCommands,
  standDown,
  views,
} from './identifiers.generated.ts';
import {
  createTargetsView,
  type DistroNode,
  type TargetsPorts,
  type TargetsView,
} from './targets/targets-view.ts';
import {wslLogOf} from './log/wsl-log.ts';
import {
  ADD_DISTRO_BUTTON,
  CONNECTED_HOVER,
  DEFAULT_DISTRO_DESCRIPTION,
  DELETE_DISTRO_BUTTON,
  DELETE_DISTRO_QUESTION,
  NOT_CONNECTED_HOVER,
  ADD_DISTRO_PLACEHOLDER,
  BROWSE_STORE_TEMPLATE,
  DOCUMENTATION_BUTTON,
  INSTALL_NEW_ITEM,
  INSTALL_NOW_BUTTON,
  INSTALL_WSL_PAGE,
  STAND_DOWN_BUTTON,
  NO_DISTRO_FOUND,
  PICKER_PLACEHOLDER,
  STAND_DOWN_WARNING,
  WSL_NOT_DETECTED,
  WSL_ONE_DESCRIPTION,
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
  const runner = createWslRunner({
    spawner: localSpawner,
    files: localFiles,
    session: localSession(process.env),
  });
  const inventory = createDistroInventory({
    runner,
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
  const connecting = connectHandlers(
    available,
    connectPortsOf(inventory, logger, closing.signal),
  );
  const targets = createTargetsView(
    targetsPortsOf(inventory, logger, closing.signal),
  );
  const targeting: Record<(typeof TARGETS_COMMANDS)[number], CommandHandler> = {
    openDistroInCurrentWindow: {
      isAvailable: available,
      execute: (node: unknown) => targets.openInCurrentWindow(node),
    },
    openDistroInNewWindow: {
      isAvailable: available,
      execute: (node: unknown) => targets.openInNewWindow(node),
    },
    setDefaultDistro: {
      isAvailable: available,
      execute: (node: unknown) => targets.setDefault(node),
    },
    deleteDistro: {
      isAvailable: available,
      execute: (node: unknown) => targets.deleteDistro(node),
    },
    refresh: {isAvailable: available, execute: () => targets.refresh()},
  };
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
      ...withPresenceGate(
        {...pendingHandlers(available), ...connecting, ...targeting},
        {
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
        },
      ),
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
    runtimeHandler: commandId =>
      commandId === runtimeCommands.connectToWSLDefault
        ? connecting.connect
        : pendingHandler(() => true),
  });
  if (result.kind !== 'serving') {
    return;
  }
  context.subscriptions.push({dispose: result.dispose});
  context.subscriptions.push(registerTargetsView(targets));
  await registerConnect(context, {runner, inventory, logger, onWindows});
}

/** The keys and bounds of the connect that the editor's runtime has no say in. */
const KEPT_ARCHIVE_HASHES_KEY = 'remote-oss.remote-wsl.keptArchiveHashes';
const LOCK_ATTEMPTS = 30;
const LOCK_INTERVAL_MILLISECONDS = 1000;

/** What the window opens, for the settings a connect reads. */
function windowKindOf(): WindowKind {
  if (vscode.workspace.workspaceFile !== undefined) {
    return 'workspaceFile';
  }
  return vscode.workspace.workspaceFolders === undefined ? 'empty' : 'folder';
}

/** The layers of `key` as the editor holds them, for the window's first folder when `withFolderResource` says so. */
function inspectSetting(
  key: string,
  withFolderResource: boolean,
): {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
} {
  const folder = withFolderResource
    ? vscode.workspace.workspaceFolders?.[0]?.uri
    : undefined;
  return (
    vscode.workspace.getConfiguration(undefined, folder).inspect(key) ?? {}
  );
}

/** Registers the `wsl` resolver on every platform, with the connect's ports made from the editor's runtime. */
async function registerConnect(
  context: vscode.ExtensionContext,
  parts: Pick<
    WslConnectRuntime,
    'runner' | 'inventory' | 'logger' | 'onWindows'
  >,
): Promise<void> {
  const {logger} = parts;
  const manifest = context.extension.packageJSON as {displayName: string};
  const profile = profileOf(
    await readFile(path.join(vscode.env.appRoot, 'product.json'), 'utf8'),
  );
  function translate(text: string, ...values: string[]): string {
    return vscode.l10n.t(text, ...values);
  }
  const proxyPorts = nodeDistroProxyPorts({
    runtime: process.execPath,
    platform: process.platform,
    script: context.asAbsolutePath(path.join('dist', 'proxy-helper.js')),
    logLine: line => {
      logger.info(line);
    },
  });
  const [resolvers] = await probeProposals(probeApiOf(vscode), {
    proposals: ['resolvers'],
    viewIds: [],
  });
  const granted = resolvers?.state !== 'missing';
  const runtime: WslConnectRuntime = {
    ...parts,
    product: profile.applicationName,
    commit: granted ? vscode.env.appCommit : undefined,
    mapper: createPathMapper(parts.runner),
    proxy: distroProxyOf(proxyPorts),
    fetchVersion: proxyPorts.fetchVersion,
    notifyError: message => {
      void vscode.window.showErrorMessage(message);
    },
    registerLabels: distroLabelsOf(vscode.workspace, translate),
    translate,
    settings: () => wslServerSettingsOf(inspectSetting, windowKindOf()),
    setTimer: (milliseconds, callback) => {
      const timer = setTimeout(callback, milliseconds);
      return () => {
        clearTimeout(timer);
      };
    },
    profile,
    override: wslOverrideOf(inspectSetting),
    windowsHome: homedir(),
    clientFolder: tmpdir(),
    server: {
      store: acceptanceStoreOf(context.globalState),
      modal: licenceModalOf(
        {
          showModal: (message, detail, buttons) =>
            vscode.window.showWarningMessage(
              message,
              {modal: true, detail},
              ...buttons,
            ),
        },
        translate,
        {
          displayName: manifest.displayName,
          hostPlace: 'in this distro',
        },
      ),
      download: downloadPortOf((address, init) => fetch(address, init)),
      credentials: nodeCredentialsPort({
        environment: process.env,
        homeFolder: homedir(),
        platform: process.platform,
      }),
      files: nodeClientFiles,
      lockLoop: hostLockLoopOf(
        {
          now: Date.now,
          wait: milliseconds =>
            new Promise<void>(resolve => {
              setTimeout(resolve, milliseconds);
            }),
        },
        LOCK_ATTEMPTS,
        LOCK_INTERVAL_MILLISECONDS,
      ),
      logger,
      downloadBounds: CLIENT_DOWNLOAD_BOUNDS,
      hashes: keptArchiveHashesOf(context.globalState, KEPT_ARCHIVE_HASHES_KEY),
      newTemporaryToken: () => randomBytes(8).toString('hex'),
      discardDeadlineMilliseconds: DISCARD_DEADLINE_MILLISECONDS,
      overridePolicy: wslOverridePolicy(),
      runTransfer: transfer,
    },
    now: Date.now,
    operations: {probe, startOrReuse, ensureServer},
  };
  const memory: HostMemory = {
    sessions: new Map<string, HeldSession>(),
    logged: new Set<string>(),
  };
  const registration = await registerResolver(
    resolverEditorOf(vscode, {detailsCommand: commands.showLog.id}),
    {
      ...WSL_RESOLVER_OPTIONS,
      family: 'wsl',
      connector: wslConnectorOf({
        portsOf: phase => enginePortsOf(runtime, memory, phase),
        revealLog: () => {
          void vscode.commands.executeCommand(commands.showLog.id);
        },
      }),
      presenter: wslPresenterOf({
        showModalError: (message, detail) =>
          vscode.window.showErrorMessage(message, {modal: true, detail}),
        translate,
      }),
      log: {
        info: message => {
          logger.info(message);
        },
      },
      cancellable: false,
      allowsTrust: false,
      titleOf: phase => wslStageTextOf(phase, translate),
      startTitle: () => '',
    },
    {
      guard: () => Promise.resolve('serving'),
      resolversGranted: () => Promise.resolve(granted),
    },
  );
  if (registration.kind === 'registered') {
    context.subscriptions.push(registration.resolver);
  }
}

/** The connect commands' ports from the editor. */
function connectPortsOf(
  inventory: ConnectPorts['inventory'],
  logger: ConnectPorts['logger'],
  cancellation: AbortSignal,
): ConnectPorts {
  return {
    inventory,
    showQuickPick: async (items, placeholder) => {
      const picked = await vscode.window.showQuickPick([...items], {
        placeHolder: placeholder,
      });
      return picked === undefined ? undefined : items.indexOf(picked);
    },
    showInformation: (message, buttons) =>
      vscode.window.showInformationMessage(message, ...buttons),
    openRemote: (authority, target) =>
      openRemote(editorOpener(), authority, {pathKind: 'folder', target}),
    addDistro: () => vscode.commands.executeCommand(commands.addDistro.id),
    texts: {
      placeholder: vscode.l10n.t(PICKER_PLACEHOLDER),
      defaultDistro: vscode.l10n.t(DEFAULT_DISTRO_DESCRIPTION),
      wslOne: vscode.l10n.t(WSL_ONE_DESCRIPTION),
      installNew: vscode.l10n.t(INSTALL_NEW_ITEM, '$(plus)'),
      noDistro: vscode.l10n.t(NO_DISTRO_FOUND),
      addDistro: vscode.l10n.t(ADD_DISTRO_BUTTON),
    },
    logger,
    cancellation,
    inWslWindow: () => vscode.env.remoteName === 'wsl',
  };
}

/** The view's ports from the editor. */
function targetsPortsOf(
  inventory: TargetsPorts['inventory'],
  logger: TargetsPorts['logger'],
  cancellation: AbortSignal,
): TargetsPorts {
  return {
    inventory,
    windowOf: () => ({
      remoteName: vscode.env.remoteName,
      authority: vscode.env.remoteAuthority,
    }),
    confirmDelete: async (question, deleteButton) =>
      (await vscode.window.showInformationMessage(
        '',
        {modal: true, detail: question},
        deleteButton,
      )) === deleteButton,
    openRemote: (authority, target) =>
      openRemote(editorOpener(), authority, {pathKind: 'folder', target}),
    texts: {
      defaultDistro: vscode.l10n.t(DEFAULT_DISTRO_DESCRIPTION),
      wslOne: vscode.l10n.t(WSL_ONE_DESCRIPTION),
      connected: vscode.l10n.t(CONNECTED_HOVER),
      notConnected: vscode.l10n.t(NOT_CONNECTED_HOVER),
      deleteQuestion: name => vscode.l10n.t(DELETE_DISTRO_QUESTION, name),
      deleteButton: vscode.l10n.t(DELETE_DISTRO_BUTTON),
    },
    logger,
    cancellation,
  };
}

/** Registers the WSL Targets view over `targets`. */
function registerTargetsView(targets: TargetsView): vscode.Disposable {
  const changed = new vscode.EventEmitter<undefined>();
  const subscription = targets.onDidChange(() => {
    changed.fire(undefined);
  });
  const treeView = vscode.window.createTreeView<DistroNode>(views.targetsWsl, {
    treeDataProvider: {
      onDidChangeTreeData: changed.event,
      getChildren: async element =>
        element === undefined ? [...(await targets.children())] : [],
      getTreeItem: node => {
        const item = new vscode.TreeItem(
          node.label,
          vscode.TreeItemCollapsibleState.None,
        );
        item.id = node.id;
        item.description = node.description ?? false;
        item.tooltip = node.tooltip;
        item.iconPath = new vscode.ThemeIcon(node.icon);
        item.contextValue = node.contextValue;
        return item;
      },
    },
  });
  return vscode.Disposable.from(treeView, changed, subscription);
}

/** The editor's side of opening a window on a remote authority. */
function editorOpener(): Parameters<typeof openRemote>[0] {
  return {
    executeCommand: (command: string, ...parameters: unknown[]) =>
      vscode.commands.executeCommand(command, ...parameters),
    addressOf: (parts: {scheme: string; authority?: string; path: string}) =>
      vscode.Uri.from(parts),
  };
}
