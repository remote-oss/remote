/**
 * @fileoverview The texts of the dialog that a failed start of the server in a WSL distribution shows: a message per
 * kind of failure, and one detail that sends the user to the WSL terminal.
 */

import {
  CHECK_WSL_TERMINAL,
  PROXY_FAILED,
  SERVER_CLOSED_UNEXPECTEDLY,
  SERVER_NODE_MISSING,
  SERVER_SILENT,
} from '../strings.ts';

/** The kinds of a failed start whose dialog texts this module gives. */
export type StartFailureKind =
  | 'serverStartFailed'
  | 'serverStartSilent'
  | 'serverNodeMissing'
  | 'prerequisiteMissing'
  | 'proxyFailed';

/** The seconds of silence that end a step in the distribution. */
const SILENT_SECONDS = '90';

/**
 * The message and detail of the failure dialog for `kind`. `cause` fills the proxy failure's text and is used by
 * nothing else: the cause of a missing prerequisite goes only to the log.
 */
export function startFailureText(
  kind: StartFailureKind,
  translate: (text: string, ...values: string[]) => string,
  cause?: string,
): {message: string; detail: string} {
  const messages: Record<StartFailureKind, string> = {
    serverStartFailed: translate(SERVER_CLOSED_UNEXPECTEDLY),
    prerequisiteMissing: translate(SERVER_CLOSED_UNEXPECTEDLY),
    serverStartSilent: translate(SERVER_SILENT, SILENT_SECONDS),
    serverNodeMissing: translate(SERVER_NODE_MISSING),
    proxyFailed: translate(PROXY_FAILED, cause ?? ''),
  };
  return {message: messages[kind], detail: translate(CHECK_WSL_TERMINAL)};
}
