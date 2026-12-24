/**
 * @fileoverview The registration of the container connector: the resolver of the `dev-container` authority behind the
 * activation's own readiness, the window's label (the named one once a resolve settles with the connection up, the
 * unnamed one once the window is disconnected, never while a failure dialog is open) and the command the progress's
 * "(show log)" link runs. The first connection of a window also stores its Open Recent entry with its label.
 */

import {appleLabelOf} from '../attach/apple-label.ts';
import {appleTargetOf, applePickKeyOf} from '../attach/apple-payload.ts';
import {
  type ContainerTarget,
  type DecodedTarget,
  type LabelFormatterHost,
  type LastResolve,
  enablePortsViewWhenConnected,
  encodeAuthority,
  type PortsViewHost,
  type Registration,
  registerAuthorityLabel,
  registerResolver,
  type ResolverEditor,
  type ResolverEditorOptions,
} from 'lib-authority';
import {wslOuterOfFolder} from '../authority/reopen-in-wsl.ts';
import {editOuterOf} from '../surfaces/failure-dialog.ts';
import type {CommandHost} from 'lib-identifiers';
import type {Logger} from 'lib-log';
import {
  type DevContainerFolder,
  decodedFolderOf,
} from '../authority/payload.ts';
import {attachedSuffixOf} from '../attach/label.ts';
import {attachPickKeyOf} from '../attach/pick-record.ts';
import {attachedTargetOf} from '../attach/payload.ts';
import {k8sLabelOf} from '../attach/k8s-label.ts';
import {k8sPickKeyOf} from '../attach/k8s-pick-record.ts';
import {k8sTargetOf, podShaped} from '../attach/k8s-payload.ts';
import {commands} from '../identifiers.generated.ts';
import type {Forwarder} from '../ports/forwarder.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {attachRecoveryPresenterOf} from '../surfaces/attach-recovery.ts';
import {
  type RecoveryPorts,
  recoveryPresenterOf,
} from '../surfaces/recovery-presenter.ts';
import type {ContainerConnector} from './connector.ts';
import {attachWarningRefused, malformedAuthority} from './failures.ts';
import {phaseTitleOf, startTitleOf} from './progress-titles.ts';
import {windowKindOfPayload} from '../surfaces/window-kind.ts';
import {
  type DevContainerVolume,
  volumeTargetOf,
} from '../volumes/volume-payload.ts';
import type {IntentMemento} from '../state/timed-store.ts';
import {knownName, recordKnownName} from './known-names.ts';
import {
  type RecentLabelPorts,
  storeRecentLabel,
  storeVolumeRecentLabel,
} from './recent-label.ts';
import {type WindowIdentity, workspaceSuffixOf} from './window-identity.ts';
import {
  type RecoveryWindowPorts,
  recoveryWindowConnected,
} from '../volumes/recovery-window.ts';

/** How long a connect runs before its progress shows, so that a connect to a running container shows none. */
const PROGRESS_DELAY_MILLISECONDS = 500;

/** How long the progress shows its title alone when it opens after the clone began, so that the opening is read before the stage. */
const OPENING_BEAT_MILLISECONDS = 300;

/**
 * What the extension decides about its editor adapter: the details link and nothing about ports. The resolver then
 * gives core no tunnel factory, no tunnel features and no candidate port source, so core's own detection and forwards
 * serve the window.
 */
export const RESOLVER_EDITOR_OPTIONS: ResolverEditorOptions = {
  detailsCommand: commands.revealLogTerminal.id,
};

/**
 * The target a label names: the one the editor handed over, its payload followed by the outer hop that was resolved
 * before it when the authority had none, since the window's own authority has it and a label applies to exactly that.
 */
export function labelledTarget(decoded: DecodedTarget): DecodedTarget {
  const {target, rawHostString} = decoded;
  return !('payload' in target) ||
    target.outer === undefined ||
    rawHostString.includes('@')
    ? decoded
    : {
        ...decoded,
        rawHostString: `${rawHostString}@${encodeAuthority(target.outer)}`,
      };
}

/** What the registration needs of the editor. */
export interface ConnectorRegistrationHost {
  resolverEditor: ResolverEditor;
  labels: LabelFormatterHost;
  /** Core's Ports view, which the connected window enables. */
  portsView: PortsViewHost;
  commands: CommandHost;
  presenter: Omit<RecoveryPorts, 'disconnected'>;
  /** The Open Recent entry of the window, which gets its label once the window first connects. */
  recentLabel: RecentLabelPorts;
  /** Whether the open that led to this connect, named by its authority's payload, asked for no Open Recent entry; taken once. */
  noRecentEntry(payload: string): boolean;
  /** The profile's global state, which keeps the names of the folders it connected. */
  knownNames: IntentMemento;
  translate: Translate;
  /** Opens the forwards the connection declares, once core has the connection. */
  forwarder: Forwarder;
  /** What a connected Recovery Container window shows and opens. */
  recovery: RecoveryWindowPorts;
}

/** The volume the window `decoded` is on, or none when it is another window. */
function volumeOf(
  decoded: DecodedTarget | undefined,
): DevContainerVolume | undefined {
  return decoded === undefined || !('payload' in decoded.target)
    ? undefined
    : volumeTargetOf(decoded.target.payload);
}

/** The recovery container's volume the window `decoded` is, or none when it is another window. */
function recoveryOf(
  decoded: DecodedTarget | undefined,
): DevContainerVolume | undefined {
  const volume = volumeOf(decoded);
  return volume?.recovery === true ? volume : undefined;
}

/** The path of the configuration file a folder's target names. */
function configFileOf(folder: DevContainerFolder): string {
  return folder.configFile.fsPath ?? folder.configFile.path;
}

/** What the activation hands over: whether the proposed resolvers API is there, and the log. */
export interface ConnectorServed {
  /** Whether the editor grants the resolvers proposal. */
  resolversGranted: boolean;
  /** The extension's log, for a canonical mapping that failed. */
  logger: Logger;
}

/** Registers the resolver, the label and the log command. */
export async function registerContainerResolver(
  host: ConnectorRegistrationHost,
  connector: ContainerConnector,
  served: ConnectorServed,
): Promise<{
  registration: Registration['kind'];
  /** How this window's last settled resolve ended; none before the first. */
  lastResolve(): LastResolve;
  dispose(): void;
}> {
  const {translate} = host;
  let handle:
    Extract<Registration, {kind: 'registered'}>['resolver'] | undefined;
  /** What the connected window `decoded` shows after its folder: the connection's own identity, or the recovery label. */
  function identityOf(decoded: DecodedTarget): WindowIdentity | undefined {
    return recoveryOf(decoded) === undefined
      ? connector.heldIdentity()
      : {
          name: undefined,
          context: connector.heldIdentity()?.context,
          recovery: true,
        };
  }
  function currentTarget(): DevContainerFolder | undefined {
    return decodedFolderOf(handle?.currentConnection()?.decodedTarget);
  }
  let label: {dispose(): void} | undefined;
  /** Whether the held `label` is the one an exploring window registers when its resolve begins. */
  let exploredLabel = false;
  /** Whether a resolve of this extension host has connected: set once, never cleared. */
  let connectedBefore = false;
  let disposed = false;
  let recentLabelStored = false;
  let dialogs = 0;
  /**
   * The label of a window that is disconnected and has none yet: the name the latest attempt read from the
   * configuration, kept once its container was ready, or the name this profile last connected the folder with; never
   * while a dialog is open. With neither a name nor a context the manifest's formatter labels the window, since the
   * editor keeps every formatter it is given and would show a registered one in the next window while its resolve
   * runs. An exploring window's own label is dropped for the same reason, and nothing takes its place, but only when
   * no resolve of the window has connected: a connected Explore window that is stopped from outside keeps Inspect
   * Volume through core's reconnect.
   */
  function registerDisconnectedLabel(): void {
    if (exploredLabel) {
      if (!connectedBefore) {
        label?.dispose();
        label = undefined;
        exploredLabel = false;
      }
      return;
    }
    const target = handle?.currentConnection()?.decodedTarget;
    if (target === undefined || label !== undefined || disposed) {
      return;
    }
    const folder = decodedFolderOf(target);
    const attempt = connector.attemptIdentity();
    const known =
      folder === undefined
        ? undefined
        : knownName(host.knownNames, folder.hostPath, configFileOf(folder));
    const alias = connector.routedAlias();
    const identity =
      attempt ??
      (known === undefined || alias === undefined
        ? known
        : {...known, sshHost: alias});
    if (
      (identity?.name === undefined || identity.name === '') &&
      identity?.context === undefined
    ) {
      return;
    }
    label = registerAuthorityLabel(
      host.labels,
      labelledTarget(target),
      workspaceSuffixOf(identity, translate),
    );
  }
  const dialogPresenter = recoveryPresenterOf(
    {...host.presenter, disconnected: registerDisconnectedLabel},
    () => currentTarget(),
    () => connector.failedContainer(),
    translate,
    () => {
      const decoded = handle?.currentConnection()?.decodedTarget;
      return decoded !== undefined && 'payload' in decoded.target
        ? windowKindOfPayload(decoded.target.payload)
        : 'plain';
    },
    () => {
      const decoded = handle?.currentConnection()?.decodedTarget;
      const outer =
        decoded !== undefined && 'payload' in decoded.target
          ? decoded.target.outer
          : undefined;
      const sshOuter = editOuterOf(outer);
      const folder = decodedFolderOf(decoded);
      return (
        sshOuter ??
        (folder === undefined ? undefined : wslOuterOfFolder(folder))
      );
    },
  );
  /** The connector for the `dev-container` authority, which decodes only its own payloads: one that reads as an attached container or a pod is malformed here. */
  const decoding: ContainerConnector = {
    ...connector,
    connect: input => {
      const {payload} = input.target as ContainerTarget;
      const volume = volumeTargetOf(payload);
      if (volume?.inspectVolume === true) {
        label?.dispose();
        label = registerAuthorityLabel(
          host.labels,
          labelledTarget({
            family: 'dev-container',
            rawHostString: input.rawHostString,
            target: input.target,
          }),
          workspaceSuffixOf(
            {
              name: undefined,
              context: undefined,
              ...(volume.recovery === true
                ? {recovery: true}
                : {explored: true}),
            },
            translate,
          ),
        );
        exploredLabel = true;
      }
      return 'malformed' in attachedTargetOf(payload) && !podShaped(payload)
        ? connector.connect(input)
        : Promise.resolve(malformedAuthority());
    },
  };
  const registration = await registerResolver(
    host.resolverEditor,
    {
      family: 'dev-container',
      connector: decoding,
      presenter: {
        present: async failed => {
          dialogs += 1;
          try {
            return await dialogPresenter.present(failed);
          } finally {
            dialogs -= 1;
          }
        },
      },
      log: {
        info: message => {
          served.logger.info(message);
        },
      },
      cancellable: false,
      determinateStages: true,
      allowsTrust: true,
      titleOf: phase => phaseTitleOf(phase, translate),
      startTitle: () => startTitleOf(translate),
      presentAfterProgressShown: true,
      progressDelayMilliseconds: PROGRESS_DELAY_MILLISECONDS,
      openingBeatMilliseconds: OPENING_BEAT_MILLISECONDS,
      canonical: {
        pathOf: uri => connector.canonicalPathOf(uri.authority, uri.path),
        warn: message => {
          served.logger.warn(message);
        },
      },
    },
    {
      guard: () => Promise.resolve('serving'),
      resolversGranted: () => Promise.resolve(served.resolversGranted),
    },
  );
  if (registration.kind === 'registered') {
    const {resolver} = registration;
    handle = resolver;
    enablePortsViewWhenConnected(resolver, host.portsView, served.logger);
    forwardHeldPortsWhenConnected(
      resolver,
      host.forwarder,
      connector,
      () => disposed,
    );
    resolver.onResolveSettled(() => {
      const connection = resolver.currentConnection();
      if (connection === undefined || disposed) {
        return;
      }
      if (connection.state === 'connected') {
        connectedBefore = true;
        label?.dispose();
        label = registerAuthorityLabel(
          host.labels,
          labelledTarget(connection.decodedTarget),
          workspaceSuffixOf(identityOf(connection.decodedTarget), translate),
        );
        exploredLabel = false;
        const recovery = recoveryOf(connection.decodedTarget);
        if (recovery !== undefined) {
          void recoveryWindowConnected(
            host.recovery,
            encodeAuthority(connection.decodedTarget),
            recovery,
          );
        }
        const folder = decodedFolderOf(connection.decodedTarget);
        if (folder !== undefined) {
          void recordKnownName(
            host.knownNames,
            folder.hostPath,
            configFileOf(folder),
            connector.heldIdentity() ?? {name: undefined, context: undefined},
          ).catch((caught: unknown) => {
            served.logger.warn(
              `the name of the connection could not be kept: ${caught instanceof Error ? caught.message : String(caught)}`,
            );
          });
        }
        const volume = volumeOf(connection.decodedTarget);
        const facts = connector.volumeFacts();
        if (folder !== undefined && !recentLabelStored) {
          recentLabelStored = true;
          if (!host.noRecentEntry(connection.decodedTarget.rawHostString)) {
            void storeRecentLabel(
              host.recentLabel,
              translate,
              served.logger,
              folder,
              connector.heldIdentity()?.context,
            );
          }
        } else if (
          volume !== undefined &&
          volume.recovery !== true &&
          facts !== undefined &&
          !recentLabelStored
        ) {
          recentLabelStored = true;
          if (!host.noRecentEntry(connection.decodedTarget.rawHostString)) {
            void storeVolumeRecentLabel(
              host.recentLabel,
              translate,
              served.logger,
              volume,
              facts,
            );
          }
        }
      } else {
        queueMicrotask(() => {
          if (dialogs === 0) {
            registerDisconnectedLabel();
          }
        });
      }
    });
  }
  return {
    registration: registration.kind,
    lastResolve: () => handle?.lastResolve() ?? 'none',
    dispose: () => {
      disposed = true;
      label?.dispose();
      exploredLabel = false;
      if (registration.kind === 'registered') {
        registration.resolver.dispose();
      }
    },
  };
}

/** What the attached families' registration needs beyond the container family's. */
export interface AttachedRegistrationPorts {
  /** Reopens the picker of running containers in this window. */
  chooseContainer(): PromiseLike<unknown>;
  /** Whether the user picked the target named `key`: the command or a row action recorded it before it opened the window. */
  picked(key: string): boolean;
  /** Records the target named `key` as picked. */
  record(key: string): Promise<void>;
  /** The attach warning, asked whatever was answered before; whether the user confirmed. */
  confirm(): Promise<boolean>;
}

/**
 * Hands the connection's held ports to the forwarder after every resolve of `resolver` that settles connected, until
 * `isDisposed` holds: the ports the configuration declares go to C17.
 */
function forwardHeldPortsWhenConnected(
  resolver: Extract<Registration, {kind: 'registered'}>['resolver'],
  forwarder: Forwarder,
  connector: ContainerConnector,
  isDisposed: () => boolean,
): void {
  resolver.onResolveSettled(() => {
    if (!isDisposed() && resolver.currentConnection()?.state === 'connected') {
      void forwarder.forward(connector.heldPorts(), {
        clear: () => connector.clearRequireLocalPort(),
        restore: () => connector.restoreRequireLocalPort(),
      });
    }
  });
}

/** What differs between the families that register through the attach family's registration. */
export interface AttachedFamily {
  /** The authority family the resolver is registered for. */
  family: 'attached-container' | 'k8s-container' | 'apple-container';
  /** The name of the target a payload names in the record of picks; none for a payload that names no target. */
  pickKeyOf(payload: string): string | undefined;
  /**
   * The suffix of the window's label, which a resolve that settles connected sets, and a failure that leaves the window
   * disconnected; none when the payload names none.
   */
  labelSuffixOf(decoded: DecodedTarget | undefined): string | undefined;
  /**
   * Whether a connected window forwards the ports its configuration declares: only an attached container has an attach
   * file to declare them; a Kubernetes pod's and an Apple container's windows have none.
   */
  forwardsDeclaredPorts: boolean;
}

/** The attached container family: the label of the container the attempt found, with the engine the payload pins. */
export function attachedContainerFamilyOf(
  connector: ContainerConnector,
  translate: Translate,
): AttachedFamily {
  return {
    family: 'attached-container',
    forwardsDeclaredPorts: true,
    pickKeyOf: payload => {
      const target = attachedTargetOf(payload);
      return 'malformed' in target ? undefined : attachPickKeyOf(target);
    },
    labelSuffixOf: decoded => {
      const target =
        decoded !== undefined && 'payload' in decoded.target
          ? attachedTargetOf(decoded.target.payload)
          : undefined;
      if (target === undefined || 'malformed' in target) {
        return undefined;
      }
      const found = connector.attachedContainer();
      return attachedSuffixOf(
        found === undefined
          ? undefined
          : {image: found.image, name: found.name},
        target,
        translate,
        connector.routedAlias(),
      );
    },
  };
}

/** The Kubernetes pod family: the label of the container the payload names, which it carries itself. */
export function k8sContainerFamilyOf(translate: Translate): AttachedFamily {
  return {
    family: 'k8s-container',
    forwardsDeclaredPorts: false,
    pickKeyOf: payload => {
      const target = k8sTargetOf(payload);
      return 'malformed' in target ? undefined : k8sPickKeyOf(target);
    },
    labelSuffixOf: decoded => {
      const target =
        decoded !== undefined && 'payload' in decoded.target
          ? k8sTargetOf(decoded.target.payload)
          : undefined;
      return target === undefined || 'malformed' in target
        ? undefined
        : k8sLabelOf(target, translate);
    },
  };
}

/** The Apple container family: the label of the container the payload names, which it carries itself. */
export function appleContainerFamilyOf(): AttachedFamily {
  return {
    family: 'apple-container',
    forwardsDeclaredPorts: false,
    pickKeyOf: payload => {
      const target = appleTargetOf(payload);
      return 'malformed' in target ? undefined : applePickKeyOf(target);
    },
    labelSuffixOf: decoded => {
      const target =
        decoded !== undefined && 'payload' in decoded.target
          ? appleTargetOf(decoded.target.payload)
          : undefined;
      return target === undefined || 'malformed' in target
        ? undefined
        : appleLabelOf(target);
    },
  };
}

/**
 * Registers the resolver of an attached family's authority: the same connector, the attach family's presenter, shared by
 * the families (S033 and its recovery picker), and the window's label, which every resolve that settles connected and
 * a failure that leaves the window disconnected set from `family`. The label the attach command registered in the
 * window it ran in reaches this window only through the editor's cache of labels, which a new window may read first.
 */
export async function registerAttachedResolver(
  host: ConnectorRegistrationHost,
  connector: ContainerConnector,
  served: ConnectorServed,
  attached: AttachedRegistrationPorts,
  family: AttachedFamily,
): Promise<{registration: Registration['kind']; dispose(): void}> {
  const {translate} = host;
  let handle:
    Extract<Registration, {kind: 'registered'}>['resolver'] | undefined;
  let label: {dispose(): void} | undefined;
  let disposed = false;
  /** The window's label, from what the family reads of its payload; it replaces the one registered before. */
  function registerWindowLabel(): void {
    const decoded = handle?.currentConnection()?.decodedTarget;
    const suffix = family.labelSuffixOf(decoded);
    if (decoded === undefined || suffix === undefined) {
      return;
    }
    label?.dispose();
    label = registerAuthorityLabel(
      host.labels,
      labelledTarget(decoded),
      suffix,
    );
  }
  const presenter = attachRecoveryPresenterOf(
    {
      showError: (message, detail, buttons) =>
        host.presenter.showError(message, detail, buttons),
      pick: (placeholder, labels) => host.presenter.pick(placeholder, labels),
      startContainer: () => connector.startAttachedContainer(),
      chooseContainer: () => attached.chooseContainer(),
      reloadWindow: () => host.presenter.reloadWindow(),
      openRecent: () => host.presenter.openRecent(),
      openExternal: address => host.presenter.openExternal(address),
      later: task => {
        host.presenter.later(task);
      },
      disconnected: registerWindowLabel,
      logger: served.logger,
    },
    translate,
  );
  /**
   * The connector behind the gate (`ruling-2186-attach-gate`): a target the user didn't pick, such as one a link or an
   * old recent entry names, is connected only after the attach warning is confirmed, and confirming records it. Nothing
   * runs in the target before the answer.
   */
  const gated: ContainerConnector = {
    ...connector,
    connect: async input => {
      const payload = (input.target as ContainerTarget).payload;
      const key = family.pickKeyOf(payload);
      if (key === undefined) {
        return malformedAuthority();
      }
      if (!attached.picked(key)) {
        if (!(await attached.confirm())) {
          served.logger.info('the attach warning was not confirmed');
          return attachWarningRefused();
        }
        await attached.record(key);
      }
      return connector.connect(input);
    },
  };
  const registration = await registerResolver(
    host.resolverEditor,
    {
      family: family.family,
      connector: gated,
      presenter,
      cancellable: false,
      determinateStages: true,
      allowsTrust: true,
      titleOf: phase => phaseTitleOf(phase, translate),
      startTitle: () => startTitleOf(translate),
      progressDelayMilliseconds: PROGRESS_DELAY_MILLISECONDS,
      openingBeatMilliseconds: OPENING_BEAT_MILLISECONDS,
    },
    {
      guard: () => Promise.resolve('serving'),
      resolversGranted: () => Promise.resolve(served.resolversGranted),
    },
  );
  if (registration.kind === 'registered') {
    handle = registration.resolver;
    enablePortsViewWhenConnected(
      registration.resolver,
      host.portsView,
      served.logger,
    );
    if (family.forwardsDeclaredPorts) {
      forwardHeldPortsWhenConnected(
        registration.resolver,
        host.forwarder,
        connector,
        () => disposed,
      );
    }
    registration.resolver.onResolveSettled(() => {
      if (
        !disposed &&
        registration.resolver.currentConnection()?.state === 'connected'
      ) {
        registerWindowLabel();
      }
    });
  }
  return {
    registration: registration.kind,
    dispose: () => {
      disposed = true;
      label?.dispose();
      if (registration.kind === 'registered') {
        registration.resolver.dispose();
      }
    },
  };
}
