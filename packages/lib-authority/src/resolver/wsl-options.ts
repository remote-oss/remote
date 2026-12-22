/**
 * @fileoverview What the WSL family sets on the resolver host: the host options that are on for it and off for ssh and
 * containers, the link that names the distro in the progress title, and the bar's position for each stage of a connect.
 */

import type {ConnectPhase, ResolverOptions} from './host.ts';

/** The command the distro's link in the progress title runs. */
const SHOW_LOG_COMMAND = 'remote-wsl.showLog';

/** How long after a resolve starts the progress opens, in milliseconds. */
const WSL_PROGRESS_DELAY_MILLISECONDS = 1500;

/** The bar's position at the start of an installation, in percent. */
const INSTALL_BAR_START = 1;

/** The bar's position at the end of unpacking, in percent. */
const UNPACK_BAR_END = 45;

/** The bar's position while the server of an already installed distro starts, in percent. */
const INSTALLED_START_BAR = 90;

/** The host options the WSL family turns on. */
export const WSL_RESOLVER_OPTIONS: Required<
  Pick<
    ResolverOptions,
    | 'malformedHandled'
    | 'emptyStageClearsText'
    | 'barFromConnector'
    | 'titleFromConnector'
    | 'presentInsideProgress'
    | 'progressDelayMilliseconds'
  >
> = {
  malformedHandled: true,
  emptyStageClearsText: true,
  barFromConnector: true,
  titleFromConnector: true,
  presentInsideProgress: true,
  progressDelayMilliseconds: WSL_PROGRESS_DELAY_MILLISECONDS,
};

/** `registered` as the link of the progress title that shows the log, with each backslash, bracket and parenthesis escaped in one pass. */
export function distroLink(registered: string): string {
  const escaped = registered.replaceAll(/[\\[\]()]/g, '\\$&');
  return `[${escaped}](command:${SHOW_LOG_COMMAND})`;
}

/** The share of the archive unpacked, held to 0 to 100. */
function clamped(percent: number): number {
  return Math.min(100, Math.max(0, percent));
}

/**
 * The bar's position after `phase` in percent, or none while the bar is indefinite: the distro starting. An
 * installation starts the bar at 1 % and unpacking carries it to 45 %, which the start that follows keeps; a server
 * that was installed already starts at 90 %. `installedBefore` tells which of the two this connect is.
 */
export function barPositionOf(
  phase: Pick<ConnectPhase, 'name' | 'percent'>,
  installedBefore: boolean,
): number | undefined {
  switch (phase.name) {
    case 'startingSubsystem':
      return undefined;
    case 'unpackingPercent':
      return Math.round(
        INSTALL_BAR_START +
          ((UNPACK_BAR_END - INSTALL_BAR_START) * clamped(phase.percent ?? 0)) /
            100,
      );
    case 'startingServer':
      return installedBefore ? INSTALLED_START_BAR : UNPACK_BAR_END;
    default:
      return INSTALL_BAR_START;
  }
}
