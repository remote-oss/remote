/**
 * @fileoverview The entry of WSL in the desktop editor: it builds the activation's ports from the editor.
 */

import {randomBytes} from 'node:crypto';
import {appendFileSync, mkdirSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {homedir, release, tmpdir} from 'node:os';
import path from 'node:path';
import * as vscode from 'vscode';
import {
  probeApiOf,
  probeProposals,
  registerResolver,
  resolverEditorOf,
  WSL_RESOLVER_OPTIONS,
} from 'lib-authority';
import {type CommandManifest, identifierHost} from 'lib-identifiers';
import {createLogger, defaultFormat} from 'lib-log';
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
  const runner = createWslRunner({
    spawner: localSpawner,
    files: localFiles,
    session: localSession(process.env),
  });
  const inventory = createDistroInventory({
    runner,
    windowsBuild: windowsBuildFromRelease(release()),
  });
  mkdirSync(context.logUri.fsPath, {recursive: true});
  process.env.REMOTE_OSS_WSL_PROXY_LOG ??= path.join(
    context.logUri.fsPath,
    'proof-helper.log',
  );
  const logger = createLogger(
    {
      write: line => {
        appendFileSync(
          path.join(context.logUri.fsPath, 'proof-connect.log'),
          `${defaultFormat(line)}\n`,
        );
      },
    },
    {minimumLevel: () => 'debug', clock: () => Date.now()},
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
    handlers: withPresenceGate(pendingHandlers(available), {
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
    runtimeHandler: () => pendingHandler(() => true),
  });
  if (result.kind !== 'serving') {
    return;
  }
  context.subscriptions.push({dispose: result.dispose});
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
