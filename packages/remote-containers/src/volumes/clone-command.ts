/**
 * @fileoverview Clone Repository in Container Volume, before the reload: the trust confirmation once per profile, the
 * engine check, the source the user gives, the access pre-check on the host, the record that the source was typed,
 * and the reload of the same window into the volume payload. Nothing here creates a Docker object; the reloaded window's resolve does.
 */

import type {Logger} from 'lib-log';
import type {PinnedEngine} from '../engine/effective-engine.ts';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {cloneText} from './clone-strings.ts';
import {uniqueVolumeName} from './volume-name.ts';
import {
  type CloneOrigin,
  cloneSourceOf,
  type CloneSource,
} from './clone-source.ts';
import type {PrecheckOutcome} from './precheck.ts';
import {type PickedRepository, pickedSourceOf} from './source-pick.ts';
import {
  type DevContainerVolume,
  UNIQUE_VOLUME,
  volumePayloadOf,
} from './volume-payload.ts';

/** The user's answer to the trust confirmation. */
export type CloneTrustAnswer = 'gotIt' | 'cancel' | 'learnMore';

/** The clone's trust confirmation: what the profile accepted, the dialog, its record, and our page about it. */
export interface CloneTrustPorts {
  /** Whether the confirmation was accepted in this profile already. */
  accepted(): boolean;
  /** Shows the confirmation; Escape is `cancel`. */
  confirm(): Promise<CloneTrustAnswer>;
  remember(): Promise<void>;
  /** Opens our page about cloning what you trust. */
  learnMore(): void;
  /** Takes the record that the exact address `address` was picked from the table of samples, once: whether there was one. */
  takeSample(address: string): Promise<boolean>;
}

/** What the command needs of the editor and the engine. */
export interface CloneCommandPorts {
  trust: CloneTrustPorts;
  /** The engine check, which shows its own dialog when the engine isn't ready. */
  engineReady(): Promise<boolean>;
  /** The source the user gives: the text typed, the GitHub row, or nothing when the pick was dismissed. */
  pickSource(): Promise<
    {kind: 'typed'; text: string} | {kind: 'github'} | undefined
  >;
  /** Picks a repository on GitHub, and its branch, through the editor's own remote sources; nothing when left. */
  pickGithub(): Promise<PickedRepository | undefined>;
  precheck(
    source: CloneSource,
    origin: CloneOrigin,
    cancellation: AbortSignal,
  ): Promise<PrecheckOutcome>;
  /** The modal error that names the repository that can't be read. */
  cannotAccess(repository: string): Promise<void>;
  /** The repository the window's own volume was cloned from, when the window is a volume workspace. */
  currentRepository(): string | undefined;
  /** The engine the window is pinned to, which the payload carries. */
  engine(): PinnedEngine;
  /**
   * The file of the host that a clone of `url` with no configuration of its own builds from, under the user's
   * `repositoryConfigurationPaths`; none when no root holds one.
   */
  externalConfiguration(url: string): Promise<string | undefined>;
  /** Makes the recovery notice show again for the volume `volumeName`. */
  clearRecoveryNotice(volumeName: string): Promise<void>;
  /** The outer hop of the window that the clone opens, as the authority writes it after `@`: the SSH host's, or none. */
  outerHop(): string | undefined;
  /** Records that the source of `payload` was typed, for the resolve after the reload. */
  recordTyped(payload: string): Promise<void>;
  /** Records that the exact address `address` was picked from the table of samples, for the resolve after the reload. */
  recordSample(address: string): Promise<void>;
  /** Reloads this window on `uri`; core asks to save an untitled workspace first, and its Cancel drops the clone. */
  reload(uri: string): Promise<void>;
  logger: Logger;
}

/** The profile's record that the clone's trust confirmation was accepted (a key of ours). */
export const CLONE_TRUST_KEY =
  'remote-oss.remote-containers.cloneTrustAccepted';

/** Our page about cloning only what you trust, which the confirmation's Learn More opens. */
export const CLONE_TRUST_PAGE =
  'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md#only-clone-what-you-trust';

/** The authority's prefix of a dev container window. */
const AUTHORITY_PREFIX = 'vscode-remote://dev-container+';

/** The volume payload of a source: a unique volume, named when the clone runs. */
export function uniqueVolumeTargetOf(
  source: CloneSource,
  engine: PinnedEngine,
  externalConfiguration?: string,
): DevContainerVolume {
  return {
    kind: 'volume',
    repositoryPath: source.repositoryPath,
    volumeName: UNIQUE_VOLUME,
    folder: source.repositoryName,
    cloneInfo: {
      urlToClone: source.urlToClone,
      ...(source.ref === undefined ? {} : {ref: source.ref}),
      ...(source.pullRequestId === undefined
        ? {}
        : {pullRequestId: source.pullRequestId}),
      ...(source.pullRequestCheckout === undefined
        ? {}
        : {pullRequest: source.pullRequestCheckout}),
    },
    ...(externalConfiguration === undefined ? {} : {externalConfiguration}),
    inspectVolume: false,
    ...engine,
  };
}

/**
 * The target of a new clone of `source`, with the external configuration it would build from: the clone makes the
 * volume's recovery notice show again, so that the recovery window it may lead to is not quiet from an earlier choice.
 */
async function targetOfSource(
  ports: CloneCommandPorts,
  source: CloneSource,
): Promise<DevContainerVolume> {
  await ports.clearRecoveryNotice(uniqueVolumeName(source));
  return uniqueVolumeTargetOf(
    source,
    ports.engine(),
    await ports.externalConfiguration(source.urlToClone),
  );
}

/** The URI of a volume target's window: its folder under `/workspaces`, in the authority of the outer hop `outerHop` when there is one. */
export function volumeWindowUriOf(
  target: DevContainerVolume,
  outerHop?: string,
): string {
  const authority = `${volumePayloadOf(target)}${outerHop === undefined ? '' : `@${outerHop}`}`;
  return `${AUTHORITY_PREFIX}${authority}/workspaces/${encodeURIComponent(target.folder)}`;
}

/** What the confirmation's dialog needs of the editor. */
export interface CloneConfirmationPorts {
  /** Shows the modal warning with its detail and the buttons; the one chosen, or none for core's Cancel or Escape. */
  show(
    message: string,
    detail: string,
    buttons: readonly string[],
  ): PromiseLike<string | undefined>;
  translate: Translate;
}

/**
 * Shows the confirmation and gives the answer. The buttons are registered Got It first: on Linux and macOS core puts the
 * first one last and primary, beside its own Cancel, and on Windows first, so the dialog reads "Learn More | Cancel |
 * Got It" with Got It primary on the first two and "Got It | Learn More | Cancel" on Windows.
 */
export async function cloneTrustAnswerOf(
  ports: CloneConfirmationPorts,
): Promise<CloneTrustAnswer> {
  const gotIt = cloneText('gotIt', ports.translate);
  const learnMore = cloneText('learnMore', ports.translate);
  const answer = await ports.show(
    cloneText('S075', ports.translate),
    cloneText('S252', ports.translate),
    [gotIt, learnMore],
  );
  if (answer === gotIt) {
    return 'gotIt';
  }
  return answer === learnMore ? 'learnMore' : 'cancel';
}

/**
 * Whether the confirmation lets the clone go on, asking it the first time in the profile. A clone whose source the
 * command took from the user, typed, was asked before its reload.
 */
export async function cloneConsented(trust: CloneTrustPorts): Promise<boolean> {
  if (trust.accepted()) {
    return true;
  }
  const answer = await trust.confirm();
  if (answer === 'learnMore') {
    trust.learnMore();
  }
  if (answer !== 'gotIt') {
    return false;
  }
  await trust.remember();
  return true;
}

/**
 * Whether the resolve of a window cloning `repositoryPath` may go on: the address is read as a link's is, and one the
 * command recorded as picked from the table of samples, once, needs no confirmation; any other asks as the profile's
 * record says. Nothing in the window's authority stands for the record.
 */
export async function resolveConsented(
  trust: CloneTrustPorts,
  repositoryPath: string,
): Promise<boolean> {
  const source = cloneSourceOf(repositoryPath, 'link');
  if (
    'repositoryPath' in source &&
    (await trust.takeSample(source.repositoryPath))
  ) {
    return true;
  }
  return cloneConsented(trust);
}

/** The source text the user gives: typed, or the repository picked on GitHub; nothing when either pick was left. */
async function sourceTextOf(
  ports: CloneCommandPorts,
): Promise<string | undefined> {
  const picked = await ports.pickSource();
  if (picked?.kind !== 'github') {
    return picked?.text;
  }
  const repository = await ports.pickGithub();
  return repository === undefined ? undefined : pickedSourceOf(repository);
}

/**
 * The source `given` names once it is refused or found unreachable, each shown with S052, or, when `ownRefused`, found
 * to be the window's own repository; undefined in all those cases, and when the check was cancelled.
 */
async function reachableSource(
  ports: CloneCommandPorts,
  given: string,
  origin: CloneOrigin,
  cancellation: AbortSignal,
  ownRefused: boolean,
): Promise<CloneSource | undefined> {
  const source = cloneSourceOf(given, origin);
  if ('refused' in source) {
    ports.logger.info(`the source was refused: ${source.refused}`);
    await ports.cannotAccess(given.trim());
    return undefined;
  }
  if (ownRefused && ports.currentRepository() === source.repositoryPath) {
    ports.logger.info('the window is the clone of this repository already');
    return undefined;
  }
  const checked = await ports.precheck(source, origin, cancellation);
  if (checked === 'unreachable') {
    await ports.cannotAccess(source.repositoryPath);
  }
  return checked === 'reachable' ? source : undefined;
}

/** Whether the clone may go on: the confirmation is given and the engine is ready. */
async function ready(ports: CloneCommandPorts): Promise<boolean> {
  return (await cloneConsented(ports.trust)) && (await ports.engineReady());
}

/**
 * The steps both clone commands share, up to the volume: the consent, the engine check, the source the user gives and
 * its check. A window that is the clone of the source already is not refused here: a named volume may take another clone.
 */
export async function givenSourceOf(
  ports: CloneCommandPorts,
  cancellation: AbortSignal,
): Promise<CloneSource | undefined> {
  if (!(await ready(ports))) {
    return undefined;
  }
  const given = await sourceTextOf(ports);
  return given === undefined
    ? undefined
    : reachableSource(ports, given, 'typed', cancellation, false);
}

/**
 * Runs the command once, up to the reload; every way it ends before then leaves the window as it was. A `link` is a
 * source the extension was handed, such as the remote of a repository: it is read as a link, not as the user's own
 * input, and nothing is asked for it.
 */
export async function cloneInUniqueVolume(
  ports: CloneCommandPorts,
  cancellation: AbortSignal,
  link?: string,
): Promise<void> {
  if (!(await ready(ports))) {
    return;
  }
  const origin: CloneOrigin = link === undefined ? 'typed' : 'link';
  const given = link ?? (await sourceTextOf(ports));
  if (given === undefined) {
    return;
  }
  const source = await reachableSource(
    ports,
    given,
    origin,
    cancellation,
    true,
  );
  if (source === undefined) {
    return;
  }
  const target = await targetOfSource(ports, source);
  if (origin === 'typed') {
    await ports.recordTyped(volumePayloadOf(target));
  }
  await ports.reload(volumeWindowUriOf(target, ports.outerHop()));
}

/**
 * Clones the repository an "Open in Dev Containers" link names, up to the reload. The engine and the repository are
 * checked before the confirmation, so a link that can't be cloned shows S052 alone; nothing is picked or recorded. A
 * link that names its repository more than once stops after the confirmation, with one line logged and nothing opened.
 */
export async function cloneFromLink(
  ports: CloneCommandPorts,
  link: string,
  repeated: boolean,
  cancellation: AbortSignal,
): Promise<void> {
  if (!(await ports.engineReady())) {
    return;
  }
  const source = await reachableSource(ports, link, 'link', cancellation, true);
  if (source === undefined || !(await cloneConsented(ports.trust))) {
    return;
  }
  if (repeated) {
    ports.logger.info(
      'the link names its repository more than once; nothing is opened',
    );
    return;
  }
  await ports.reload(
    volumeWindowUriOf(await targetOfSource(ports, source), ports.outerHop()),
  );
}

/**
 * Clones the sample repository at `address`, which the extension's own table names, up to the reload: it is read as a
 * link, and nothing is asked for it, neither the trust confirmation nor the access check. The address is recorded as
 * picked from the table, once, so that the window's resolve asks no confirmation either. A window that is the clone of this
 * repository already is left as it is.
 */
export async function cloneSample(
  ports: CloneCommandPorts,
  address: string,
): Promise<void> {
  const source = cloneSourceOf(address, 'link');
  if ('refused' in source) {
    ports.logger.info(`the sample was refused: ${source.refused}`);
    return;
  }
  if (ports.currentRepository() === source.repositoryPath) {
    ports.logger.info('the window is the clone of this sample already');
    return;
  }
  await ports.recordSample(source.repositoryPath);
  await ports.reload(
    volumeWindowUriOf(
      uniqueVolumeTargetOf(source, ports.engine()),
      ports.outerHop(),
    ),
  );
}
