/**
 * @fileoverview The commands whose behaviour is not built yet: each gets one shared handler that does nothing, behind
 * the window's availability. A command leaves this list when its own handler is registered.
 */

import type {CommandHandler} from 'lib-identifiers';
import type {commands} from '../identifiers.generated.ts';

/** The commands still on the shared handler. */
export const PENDING_COMMANDS = [
  'openFolder',
  'reopenFromRecommendation',
  'reopenInWSL',
  'reopenInWindows',
  'showLog',
  'getHelp',
  'getStarted',
  'provideFeedback',
  'reportIssue',
  'revealInExplorer',
  'connectInCurrentWindow',
  'explorerConnectInNewWindow',
  'removeFolder',
] as const satisfies ReadonlyArray<keyof typeof commands>;

/** The commands of the WSL Targets view's distro rows and its Refresh, which the desktop's handlers answer and the browser leaves quiet. */
export const TARGETS_COMMANDS = [
  'openDistroInCurrentWindow',
  'openDistroInNewWindow',
  'setDefaultDistro',
  'deleteDistro',
  'refresh',
] as const satisfies ReadonlyArray<keyof typeof commands>;

/** A handler that does nothing, available when `available` says so. */
export function pendingHandler(available: () => boolean): CommandHandler {
  return {isAvailable: available, execute: () => undefined};
}

/** The shared handler for every pending command. */
export function pendingHandlers(
  available: () => boolean,
): Record<(typeof PENDING_COMMANDS)[number], CommandHandler> {
  const handler = pendingHandler(available);
  return Object.fromEntries(
    PENDING_COMMANDS.map(name => [name, handler]),
  ) as Record<(typeof PENDING_COMMANDS)[number], CommandHandler>;
}
