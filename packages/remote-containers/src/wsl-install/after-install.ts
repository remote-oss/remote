/**
 * @fileoverview The checks of Install Docker in WSL that say what the command does next: whether this Windows can run
 * WSL 2, whether `wsl.exe` can be started, whether WSL is there, whether it has a distro, and, after an install, whether
 * what was installed can be found. Every check reads from scratch; nothing is kept between runs. The texts are the
 * command's own error notifications: they are given back for the caller to show, and nothing here shows anything.
 */

import {type DistroInventory, parseStatus, type WslRunner} from 'lib-wsl';
import type {Translate} from '../surfaces/engine-dialogs.ts';
import {filled} from '../surfaces/filled.ts';

/** The English templates of the checks, by their string ids. */
const AFTER_INSTALL_TEMPLATES = {
  S063: 'Checking if WSL is installed.',
  S062: 'Checking WSL version.',
  S020: "A required feature is missing. Please reboot your machine to finalize the WSL setup if you haven't done so yet.",
  S400: 'WSL is not installed. Please install WSL manually and retry.',
  S401: 'WSL not found after install.',
  S234: 'No WSL distro found after install.',
  S402: 'WSL version 2 is required to run Docker and that is only available since Windows build {0}.',
  S123: 'Distro must not start with a dash: {0}',
} as const;

/** The first Windows build that has WSL 2: Windows 10 version 2004. */
const FIRST_WSL2_BUILD = 19_041;

/** What the checks read and run. */
export interface WslChecksPorts {
  runner: WslRunner;
  inventory: DistroInventory;
  /** The build of this Windows, when it is known. */
  windowsBuild: number | undefined;
  /** Whether an earlier run of the command asked for a reboot that this machine has not made since. */
  rebootRequested(): boolean;
  /** Tells the user the step the checks are at. */
  progress(text: string): void;
  translate: Translate;
}

/** What the checks found, and so what comes next. */
export type WslChecksOutcome =
  | {readonly kind: 'ready'; readonly wslVersion: string | undefined}
  | {readonly kind: 'installPlatform'}
  | {readonly kind: 'installDistro'}
  | {readonly kind: 'stopped'; readonly message: string}
  | {readonly kind: 'cancelled'};

/** What looking again after an install found. */
export type RecheckOutcome =
  | {readonly kind: 'found'}
  | {readonly kind: 'stopped'; readonly message: string}
  | {readonly kind: 'cancelled'};

/** What looking for the distro after its install found: the name it is registered under. */
export type DistroRecheckOutcome =
  | {readonly kind: 'found'; readonly name: string}
  | {readonly kind: 'stopped'; readonly message: string}
  | {readonly kind: 'cancelled'};

/** The stop with the text of `template`. */
function stoppedWith(
  ports: Pick<WslChecksPorts, 'translate'>,
  template: string,
  texts: readonly string[] = [],
): {readonly kind: 'stopped'; readonly message: string} {
  return {kind: 'stopped', message: filled(ports.translate, template, texts)};
}

/**
 * Reads what `wsl.exe` and the Windows build say, in the order the command needs it: a build too old for WSL 2 stops
 * before anything runs, a `wsl.exe` that cannot be found stops with the manual-install text instead of an install, WSL
 * that is absent while a reboot is still owed stops with the reboot text, absent otherwise needs the platform install,
 * and WSL without a distro needs a distro. WSL that is there has its version read and is ready.
 */
export async function checkWsl(
  ports: WslChecksPorts,
  cancellation: AbortSignal,
): Promise<WslChecksOutcome> {
  if (
    ports.windowsBuild !== undefined &&
    ports.windowsBuild < FIRST_WSL2_BUILD
  ) {
    return stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S402, [
      String(FIRST_WSL2_BUILD),
    ]);
  }
  ports.progress(ports.translate(AFTER_INSTALL_TEMPLATES.S063));
  const located = await ports.runner.locate();
  if (located.kind === 'failed') {
    return stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S400);
  }
  const presence = await ports.inventory.presence(cancellation);
  if (cancellation.aborted) {
    return {kind: 'cancelled'};
  }
  if (presence.kind === 'absent') {
    return ports.rebootRequested()
      ? stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S020)
      : {kind: 'installPlatform'};
  }
  if (presence.kind === 'noDistro') {
    return {kind: 'installDistro'};
  }
  ports.progress(ports.translate(AFTER_INSTALL_TEMPLATES.S062));
  const version = await ports.runner.manage({
    verb: 'version',
    operands: [],
    cancellation,
  });
  if (version.kind === 'failed' && version.failure.kind === 'cancelled') {
    return {kind: 'cancelled'};
  }
  return {
    kind: 'ready',
    wslVersion:
      version.kind === 'ran' && version.status === 0
        ? (parseStatus(version.text).wslVersion ?? presence.wslVersion)
        : presence.wslVersion,
  };
}

/** Looks for WSL again after the elevated install ended: WSL that still cannot be found stops with its own text. */
export async function recheckAfterPlatformInstall(
  ports: Pick<WslChecksPorts, 'inventory' | 'translate'>,
  cancellation: AbortSignal,
): Promise<RecheckOutcome> {
  const presence = await ports.inventory.presence(cancellation);
  if (cancellation.aborted) {
    return {kind: 'cancelled'};
  }
  return presence.kind === 'absent'
    ? stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S401)
    : {kind: 'found'};
}

/**
 * Lists the distros again after a distro was installed: the default one, or the first when none is marked, is the
 * distro to go on with; a list with none, or that cannot be read, stops with its own text.
 */
export async function recheckAfterDistroInstall(
  ports: Pick<WslChecksPorts, 'inventory' | 'translate'>,
  cancellation: AbortSignal,
): Promise<DistroRecheckOutcome> {
  const listed = await ports.inventory.distros(
    {includeDockerDesktop: false},
    cancellation,
  );
  if (cancellation.aborted) {
    return {kind: 'cancelled'};
  }
  if (listed.kind !== 'rows') {
    return stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S234);
  }
  const chosen = listed.rows.find(entry => entry.isDefault) ?? listed.rows[0];
  return chosen === undefined
    ? stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S234)
    : {kind: 'found', name: chosen.name};
}

/** The name of a distro that was read from `wsl.exe`, as the argument of a later run, or the stop for a name that starts with a dash. */
export function distroArgumentOf(
  name: string,
  ports: Pick<WslChecksPorts, 'translate'>,
):
  | {readonly kind: 'argument'; readonly name: string}
  | {readonly kind: 'stopped'; readonly message: string} {
  return name.startsWith('-')
    ? stoppedWith(ports, AFTER_INSTALL_TEMPLATES.S123, [name])
    : {kind: 'argument', name};
}
