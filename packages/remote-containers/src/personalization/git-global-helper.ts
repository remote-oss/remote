/**
 * @fileoverview The global-level Git credential helper of one connection: the remote user's global `credential.helper`
 * is set to the connection's helper through Git's own global scope, so the file Git would use is the file written
 * (`GIT_CONFIG_GLOBAL` of the container's environment, else the main file, else the XDG file when it is the only one),
 * and a file that isn't there is made.
 */

import type {HostChannel} from 'lib-host';
import {runScriptLines} from '../exec/script-lines.ts';

/** How setting the global helper ended. */
export type GlobalHelperOutcome =
  {kind: 'set'} | {kind: 'failed'; detail: string};

/**
 * The step, as the remote user: with `git` in the container, the global `credential.helper` becomes the value in
 * `REMOTE_OSS_HELPER`, replacing every earlier entry of the plain `[credential]` section and leaving the rest. A
 * `REMOTE_OSS_XDG` that the dev container configuration gave the remote user is the `XDG_CONFIG_HOME` Git sees.
 */
const GLOBAL_HELPER_SCRIPT = [
  'umask 022',
  'command -v git >/dev/null 2>&1 || exit 0',
  '[ -z "$REMOTE_OSS_XDG" ] || export XDG_CONFIG_HOME="$REMOTE_OSS_XDG"',
  'git config --global --replace-all credential.helper "$REMOTE_OSS_HELPER"',
].join('\n');

/** Sets the remote user's global `credential.helper` to `helper` through a channel that runs as that user. */
export async function setGlobalHelper(
  channel: HostChannel,
  request: {helper: string; containerXdgHome: string | undefined},
  cancellation: AbortSignal,
): Promise<GlobalHelperOutcome> {
  const ended = await runScriptLines(channel, {
    script: GLOBAL_HELPER_SCRIPT,
    interpreter: 'posixShell',
    environment: {
      REMOTE_OSS_HELPER: request.helper,
      REMOTE_OSS_XDG: request.containerXdgHome ?? '',
    },
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  return ended.status === 0
    ? {kind: 'set'}
    : {
        kind: 'failed',
        detail: `the global credential helper was not set (exit ${String(ended.status)}${ended.lines.length === 0 ? '' : `: ${ended.lines.slice(-3).join(' ')}`})`,
      };
}
