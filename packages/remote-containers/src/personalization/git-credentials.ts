/**
 * @fileoverview The system-level Git credential helper of one connection, in the container: the relay's client, which
 * the remote user owns, and a shell wrapper, which root owns, so the wrapper is a program the container's root can run
 * without running anything the remote user could have changed. The system `credential.helper` names the wrapper.
 */

import {type HostChannel, posixQuote} from 'lib-host';
import {runScriptLines} from '../exec/script-lines.ts';
import {IPC_VARIABLE} from '../relays/credential-relay.ts';

/** The folder of the wrappers, owned by root: a wrapper is never in a folder the remote user can write. */
export const CREDENTIAL_WRAPPER_FOLDER = '/usr/local/share/remote-oss';

/** How reading the remote user's id ended. */
export type RemoteUserId =
  {kind: 'id'; id: string; groups: string} | {kind: 'failed'; detail: string};

/** Asks the channel, which runs as the remote user, for that user's numeric id and the ids of its groups. */
export async function remoteUserId(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<RemoteUserId> {
  const ended = await runScriptLines(channel, {
    script: 'id -u && id -G',
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  const [digits, groups] = ended.lines.map(line => line.trim());
  return ended.status === 0 &&
    /^\d+$/u.test(digits ?? '') &&
    /^\d+( \d+)*$/u.test(groups ?? '')
    ? {kind: 'id', id: digits ?? '', groups: groups ?? ''}
    : {
        kind: 'failed',
        detail: `the remote user's id was not read (exit ${String(ended.status)})`,
      };
}

/**
 * The wrapper's text. It does nothing for a process of another user, or one without the connection's variable, so
 * root's own Git runs no client; for the remote user it runs the server's `node` on the client with Git's operation.
 */
export function credentialWrapperText(request: {
  userId: string;
  nodePath: string;
  clientPath: string;
}): string {
  return [
    '#!/bin/sh',
    `[ "$(id -u)" = ${posixQuote(request.userId)} ] || exit 0`,
    `[ -n "$${IPC_VARIABLE}" ] || exit 0`,
    `exec ${posixQuote(request.nodePath)} ${posixQuote(request.clientPath)} git-credential "$@"`,
    '',
  ].join('\n');
}

/** What installing the system helper ended in: set (with the `credential.helper` value) or not, and why. */
export type SystemHelperOutcome =
  {kind: 'set'; helper: string} | {kind: 'failed'; detail: string};

/**
 * The step. With `git` in the container: the wrapper's folder is made, and it and every folder above it up to `/` must
 * belong to the user the step runs as, be writable by no other user, and be group-writable only for a group that the
 * remote user (`REMOTE_OSS_GROUPS`, the ids of its groups) isn't in, so the folder can't be swapped for another after
 * the step; a folder that fails ends the step with status 3. The wrapper (the step's input) is written there, mode
 * 0755; and the system configuration's `credential.helper` is set to the value in `REMOTE_OSS_HELPER`, replacing every
 * earlier entry of the plain `[credential]` section and leaving the rest. Git resolves the file from the container's own
 * environment, so a `GIT_CONFIG_SYSTEM` is honoured; a file that was there keeps its mode and owner.
 */
const SYSTEM_HELPER_SCRIPT = [
  'set -e',
  'umask 022',
  'command -v git >/dev/null 2>&1 || exit 0',
  'folder="${REMOTE_OSS_WRAPPER%/*}"',
  'mkdir -p "$folder"',
  'shared() {',
  `  info=$(stat -c '%u %g %a' "$1") || return 0`,
  '  owner="${info%% *}"',
  '  rest="${info#* }"',
  '  group="${rest%% *}"',
  '  mode="${rest#* }"',
  '  [ "$owner" = "$(id -u)" ] || return 0',
  '  [ $((0$mode & 02)) -eq 0 ] || return 0',
  '  if [ $((0$mode & 020)) -ne 0 ]; then',
  '    for member in $REMOTE_OSS_GROUPS; do',
  '      [ "$member" != "$group" ] || return 0',
  '    done',
  '  fi',
  '  return 1',
  '}',
  'path="$folder"',
  'while :; do',
  '  if shared "$path"; then',
  '    echo "$path is not private to the user of this step" >&2',
  '    exit 3',
  '  fi',
  '  [ "$path" != "${REMOTE_OSS_CEILING:-/}" ] || break',
  '  path="${path%/*}"',
  '  [ -n "$path" ] || path=/',
  'done',
  'cat > "$REMOTE_OSS_WRAPPER.part"',
  'chmod 0755 "$REMOTE_OSS_WRAPPER.part"',
  'mv -f "$REMOTE_OSS_WRAPPER.part" "$REMOTE_OSS_WRAPPER"',
  'file="${GIT_CONFIG_SYSTEM:-/etc/gitconfig}"',
  'before=',
  `[ ! -e "$file" ] || before=$(stat -c '%a %u:%g' "$file")`,
  'git config --system --replace-all credential.helper "$REMOTE_OSS_HELPER"',
  'if [ -n "$before" ]; then',
  '  chmod "${before% *}" "$file"',
  '  chown "${before#* }" "$file" 2>/dev/null || true',
  'fi',
].join('\n');

/**
 * Writes the wrapper `text` as `name` in the wrappers' folder and sets the system-level `credential.helper` to it,
 * through a channel that runs as root. `groups` is the ids of the remote user's groups. `folder` is the wrappers' folder, root's own unless a test names another, and `ceiling` the highest folder the step checks, `/` unless a test names another.
 */
export async function setSystemHelper(
  rootChannel: HostChannel,
  request: {
    name: string;
    text: string;
    groups: string;
    folder?: string;
    ceiling?: string;
  },
  cancellation: AbortSignal,
): Promise<SystemHelperOutcome> {
  const wrapper = `${request.folder ?? CREDENTIAL_WRAPPER_FOLDER}/git-credential-${request.name}.sh`;
  const helper = `!${posixQuote(wrapper)}`;
  const ended = await runScriptLines(rootChannel, {
    script: SYSTEM_HELPER_SCRIPT,
    interpreter: 'posixShell',
    environment: {
      REMOTE_OSS_WRAPPER: wrapper,
      REMOTE_OSS_HELPER: helper,
      REMOTE_OSS_GROUPS: request.groups,
      ...(request.ceiling === undefined
        ? {}
        : {REMOTE_OSS_CEILING: request.ceiling}),
    },
    input: {kind: 'text', text: request.text},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  return ended.status === 0
    ? {kind: 'set', helper}
    : {
        kind: 'failed',
        detail: `the system credential helper was not set (exit ${String(ended.status)}${ended.lines.length === 0 ? '' : `: ${ended.lines.slice(-3).join(' ')}`})`,
      };
}
