/**
 * @fileoverview The Docker credential helper of one connection, in the container: the program Docker's CLI finds
 * by its name, `/usr/local/bin/docker-credential-<value>`, which root owns, and the remote user's
 * `~/.docker/config.json` naming it as `credsStore`. The helper is made before the file is written, and a helper that
 * can't be made leaves the file alone; a file that can't be written leaves the helper.
 */

import {type HostChannel, posixQuote} from 'lib-host';
import {runScriptLines} from '../exec/script-lines.ts';
import {readMarkedFile} from '../settings/machine-settings.ts';
import {planConfigurationFile} from './docker-config-file.ts';

/** The folder of the helpers, which the Docker CLI finds on the `PATH` by their names. */
const DOCKER_HELPER_FOLDER = '/usr/local/bin';

/** The helper's text: the server's `node` on the client, with the subcommand Docker's CLI passes. */
export function dockerHelperText(request: {
  nodePath: string;
  clientPath: string;
}): string {
  return [
    '#!/bin/sh',
    `exec ${posixQuote(request.nodePath)} ${posixQuote(request.clientPath)} docker-credential "$1"`,
    '',
  ].join('\n');
}

/** What a step of the Docker credentials ended in. */
export type DockerStep<Value> =
  {kind: 'done'; value: Value} | {kind: 'failed'; detail: string};

/** Whether the remote user's `PATH` holds a program named `docker`: existence only, a symlink to a no-op program counts. */
export async function dockerOnPath(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<DockerStep<boolean>> {
  const ended = await runScriptLines(channel, {
    script: 'command -v docker >/dev/null 2>&1',
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  return ended.kind === 'failed'
    ? ended
    : {kind: 'done', value: ended.status === 0};
}

/** The remote user's home folder, as the user's own shell has it. */
async function homeOf(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<DockerStep<string>> {
  const ended = await runScriptLines(channel, {
    script: 'printf "%s\\n" "$HOME"',
    interpreter: 'posixShell',
    environment: {},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  if (ended.kind === 'failed') {
    return ended;
  }
  const home = ended.lines[0]?.trim() ?? '';
  return ended.status === 0 && home.startsWith('/')
    ? {kind: 'done', value: home}
    : {
        kind: 'failed',
        detail: `the remote user's home folder was not read (exit ${String(ended.status)})`,
      };
}

/** Makes the helper as root: written beside its name and moved into place, so a helper is never half there. */
const HELPER_SCRIPT = [
  'set -e',
  'umask 022',
  'trap \'rm -f "$REMOTE_OSS_HELPER.part"\' EXIT',
  'cat > "$REMOTE_OSS_HELPER.part"',
  'chmod 0755 "$REMOTE_OSS_HELPER.part"',
  'mv -f "$REMOTE_OSS_HELPER.part" "$REMOTE_OSS_HELPER"',
].join('\n');

/** Writes the file as the remote user: the folder when it is missing, then the file itself, in place. */
const FILE_SCRIPT = [
  'umask 022',
  'folder="${REMOTE_OSS_FILE%/*}"',
  '[ -d "$folder" ] || mkdir "$folder" || exit 3',
  'cat > "$REMOTE_OSS_FILE" || rm -f "$REMOTE_OSS_FILE"',
].join('\n');

/** The failure a script that ended with `status` and printed `lines` is, with what it said last. */
function failureOf(
  what: string,
  status: number,
  lines: readonly string[],
): {kind: 'failed'; detail: string} {
  return {
    kind: 'failed',
    detail: `${what} (exit ${String(status)}${lines.length === 0 ? '' : `: ${lines.slice(-3).join(' ')}`})`,
  };
}

/**
 * The text of `.docker/config.json` in the home of the user `channel` runs as, none when the file is not there or a step
 * of reading it failed; the host check of a window that works on an SSH host reads the host's file this way.
 */
export async function readDockerFile(
  channel: HostChannel,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const home = await homeOf(channel, cancellation);
  if (home.kind === 'failed') {
    return undefined;
  }
  const read = await readMarkedFile(
    channel,
    `${home.value}/.docker/config.json`,
    undefined,
    cancellation,
  );
  return read.kind === 'read' && read.present ? read.text : undefined;
}

/** What the step did for a connection. */
export type DockerCredentialsOutcome =
  /** The file holds another tool's `credsStore`: nothing was made. */
  | {kind: 'kept'}
  /** The helper was made, and the file was written or, for JSON that is no object, left as it was. */
  | {kind: 'set'; helper: string; wroteFile: boolean};

/** What the step needs: the two channels, the files of the server, and the connection's fresh value. */
export interface DockerCredentialsRequest {
  /** Runs as the remote user. */
  userChannel: HostChannel;
  /** Runs as root. */
  rootChannel: HostChannel;
  nodePath: string;
  clientPath: string;
  /** The connection's `dev-containers-<uuid>`. */
  value: string;
  /** The folder of the helpers, `/usr/local/bin` unless a test names another. */
  helperFolder?: string;
}

/**
 * The step, when the container has a `docker` and the host a credential source: the remote user's configuration file is
 * read and planned, then the helper is made as root and the file written as the remote user, in that order.
 */
export async function setDockerCredentials(
  request: DockerCredentialsRequest,
  cancellation: AbortSignal,
): Promise<DockerStep<DockerCredentialsOutcome>> {
  const home = await homeOf(request.userChannel, cancellation);
  if (home.kind === 'failed') {
    return home;
  }
  const file = `${home.value}/.docker/config.json`;
  const read = await readMarkedFile(
    request.userChannel,
    file,
    undefined,
    cancellation,
  );
  if (read.kind !== 'read') {
    return {
      kind: 'failed',
      detail: `the Docker configuration was not read: ${read.kind === 'failed' ? read.detail : 'the reading found a marker, not the file'}`,
    };
  }
  const plan = planConfigurationFile(
    read.present ? read.text : undefined,
    request.value,
  );
  if (plan.kind === 'keep') {
    return {kind: 'done', value: {kind: 'kept'}};
  }
  const helper = `${request.helperFolder ?? DOCKER_HELPER_FOLDER}/docker-credential-${request.value}`;
  const made = await runScriptLines(request.rootChannel, {
    script: HELPER_SCRIPT,
    interpreter: 'posixShell',
    environment: {REMOTE_OSS_HELPER: helper},
    input: {kind: 'text', text: dockerHelperText(request)},
    cancellation,
  });
  if (made.kind === 'failed') {
    return made;
  }
  if (made.status !== 0) {
    return failureOf(
      'the Docker credential helper was not made',
      made.status,
      made.lines,
    );
  }
  if (plan.kind === 'helperOnly') {
    return {kind: 'done', value: {kind: 'set', helper, wroteFile: false}};
  }
  const written = await runScriptLines(request.userChannel, {
    script: FILE_SCRIPT,
    interpreter: 'posixShell',
    environment: {REMOTE_OSS_FILE: file},
    input: {kind: 'text', text: plan.text},
    cancellation,
  });
  if (written.kind === 'failed') {
    return written;
  }
  return written.status === 0
    ? {kind: 'done', value: {kind: 'set', helper, wroteFile: true}}
    : failureOf(
        'the Docker configuration was not written',
        written.status,
        written.lines,
      );
}
