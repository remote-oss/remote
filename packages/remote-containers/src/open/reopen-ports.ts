/**
 * @fileoverview The ports of the Reopen in Container command and its rebuild variants: what it reads of the window, the file system, the settings
 * and the engine, and the CLI and the opener it calls. Types only; the editor's adapters are made in `extension.ts`.
 */

import type path from 'node:path';
import type {DecodedTarget, OpenerHost} from 'lib-authority';
import type {Logger} from 'lib-log';
import type {SerializedUri} from '../authority/payload.ts';
import type {CliBridge} from '../cli/cli-bridge.ts';
import type {SshHost} from '../connect/ssh-connect.ts';
import type {ProblematicPorts} from '../features/problematic-check.ts';
import type {ConfigurationPorts} from '../config/choose-configuration.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import type {EngineDialogPort, FirstCheckResult} from '../engine/preflight.ts';
import type {RebuildHandoffs} from './rebuild-intent.ts';
import type {CommandChecksPorts} from './pre-reload.ts';
import type {ReloadPorts} from './reload.ts';
import type {TrustOutcome} from '../trust/trust-gate.ts';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import type {AuthoringPort} from './author-first.ts';
import type {HostRequirementsPorts} from './host-requirements-step.ts';
import type {OpenGatePorts} from './open-gate.ts';
import type {PreReloadProgressPorts} from './pre-reload-progress.ts';
import type {WorkspaceFolderPorts} from './workspace-folders.ts';

/** What the host route of a window reached through another remote came to. */
export type HostRouteOutcome =
  /** The editor's exec server for the window was refused, or the host could not be made from it. */
  | {kind: 'refused'; reason: string}
  /** The ports over the host, the window's own authority as the outer hop of the container's, and the host itself. */
  | {kind: 'routed'; ports: ReopenPorts; outer: DecodedTarget; host: SshHost};

/** What the distro route of a Remote - WSL window came to. */
export type DistroRouteOutcome =
  /** No WSL on this editor, an authority that names no distro, or a distro WSL's list doesn't hold. */
  | {kind: 'refused'; reason: string}
  /** The ports over the window's own distro, reached through `wsl.exe`. */
  | {kind: 'routed'; ports: ReopenPorts};

/** A host route that went through. */
export type RoutedHost = Extract<HostRouteOutcome, {kind: 'routed'}>;

/** What the command reads of the window it runs in, at each call. */
interface WindowPort {
  /** The name of the remote the window is on; none for a local window. */
  remoteName(): string | undefined;
  /** Whether the manifest offers command `commandId` in this window. */
  admits(commandId: string): boolean;
  /** The folders the window has open, by scheme, path on this machine and path in the folder's own file system. */
  folders(): ReadonlyArray<{scheme: string; fsPath: string; path: string}>;
  /**
   * The workspace file the window shows: a `file` one for a saved workspace of a local window, a `vscode-remote` one
   * for a saved workspace of a remote window, an `untitled` one for an unsaved one; none for a folder. `path` is the
   * path in the file's own file system.
   */
  workspaceFile(): {scheme: string; fsPath: string; path: string} | undefined;
  /** The editor's URI for a local file, as the payload writes it. */
  serializedFile(file: string): SerializedUri;
  /**
   * The window URI Reopen in Container opens in a Recovery Container window: the volume's own clone, which builds the
   * volume's working tree as it is. None in any other window.
   */
  recoveryRetry(): string | undefined;
  /** Opens the window URI `uri` in this window. */
  reopenAt(uri: string): PromiseLike<unknown>;
}

/** The Docker checks, over the package's engine. */
interface EnginePort {
  /** The first check, with the given dialogs. */
  firstCheck(
    base: string | undefined,
    dialogs: EngineDialogPort,
    cancellation?: AbortSignal,
  ): Promise<FirstCheckResult>;
  /** The engine the window is pinned to; empty for the default one. */
  pinnedEngine(dockerFile: string): Promise<PinnedEngine>;
}

/** Everything the command needs. */
export interface ReopenPorts extends AuthoringPort, WorkspaceFolderPorts {
  /** The guard of the open path, which holds the command back while a proposal it needs is missing. */
  gate: OpenGatePorts;
  window: WindowPort;
  /**
   * Asks the editor for the exec server of the window's remote authority and makes the ports of the host from it. The
   * command calls it first in a window reached through SSH or a tunnel, and in no other.
   */
  hostRoute(): Promise<HostRouteOutcome>;
  /**
   * Makes the ports of the window's own distro, whose engine and CLI are reached through `wsl.exe` with no exec server.
   * The command calls it first in a Remote - WSL window, and in no other.
   */
  distroRoute(): Promise<DistroRouteOutcome>;
  /**
   * The failure of a command on the local window's Windows folder `folder` whose WSL distro, from the settings or the
   * folder's share, can't be had; none when it can or when the folder's engine stays local. Read at each call.
   */
  distroRefusal(folder: string): Promise<string | undefined>;
  /** The trust check of the window's folder, which asks the editor's dialog when the folder isn't trusted yet. */
  ensureTrusted(commandTitle: string): Promise<TrustOutcome>;
  /** Where a rebuild leaves its intent for the resolve that follows the reload. */
  intents: RebuildHandoffs;
  now(): number;
  /**
   * The platform the Docker program of the window's folder `base` runs on, which reads a relative `dockerPath` that has
   * no folder to resolve against: Linux when the engine is in a WSL distro, this machine's otherwise.
   */
  platformOf(base: string | undefined): string;
  /** The path functions of the client's own file system, which join the path of a local workspace file. */
  clientPath: Pick<typeof path, 'join'>;
  config: Omit<ConfigurationPorts, 'cli' | 'logger'>;
  settings: {
    dockerPath(): unknown;
    /** The user's value of `dev.containers.experimentalMountGitWorktreeCommonDir`, `undefined` when unset. */
    mountGitWorktreeCommonDir(): unknown;
    /** The user's value of `dev.containers.defaultFeatures`, `undefined` when unset. */
    defaultFeatures(): unknown;
    /** The user's value of `dev.containers.lockfile`, `undefined` when unset. */
    lockfile(): unknown;
  };
  engine: EnginePort;
  /** The dialogs of the first check. */
  dialogs: EngineDialogPort;
  /** Tells the user, in a modal information dialog with the detail `text` and one OK button, that the command cannot go on. */
  informModal(text: string): PromiseLike<unknown>;
  translate: Translate;
  /** The progress that shows while the checks before the reload take long. */
  progress: PreReloadProgressPorts;
  /** The time now, in milliseconds. */
  clock(): number;
  bridge: Pick<CliBridge, 'readConfiguration'>;
  readBridge?: NonNullable<CommandChecksPorts['readBridge']>;
  /** What the check of the daemon's host requirements needs. */
  requirements: HostRequirementsPorts;
  /** The check of the Features against the control manifest, once a configuration is chosen. */
  problematic: ProblematicPorts;
  opener: OpenerHost;
  /** Tells the shutdown helper that this window leaves the container it holds, before the window reloads elsewhere. */
  shutdown: ReloadPorts['shutdown'];
  /** Hands the chosen configuration's container over before the checks after the choice; see CommandChecksPorts. */
  handOverChosen?: NonNullable<CommandChecksPorts['handOverChosen']>;
  logger: Logger;
}
