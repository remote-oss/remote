/**
 * @fileoverview The copy of the host's `~/.ssh/known_hosts` into a container: the file
 * is tested for first and never overwritten, it is made byte for byte and mode 644 by the user the channel runs as, and
 * a host with no such file creates nothing in the container. Nothing here stops a connection: a step that fails is
 * logged, and the copy ends.
 */

import {readFile} from 'node:fs/promises';
import path from 'node:path';
import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {runScriptLines} from '../exec/script-lines.ts';

/** What the copy needs of the connection and the host. */
export interface KnownHostsCopyRequest {
  /** A channel that runs as the user whose home gets the file: the remote user, or root for a bootstrap container. */
  channel: HostChannel;
  /** The host's file, or `undefined` when it isn't there or can't be read. */
  hostFile(): Promise<Buffer | undefined>;
  logger: Logger;
  cancellation: AbortSignal;
}

/**
 * The write: the file's base64 is the input, the target is the user's `~/.ssh/known_hosts`, made beside itself and
 * linked into place so that a file that is there, a link included, is never replaced; mode 644 under umask 022, the
 * folder made as 700. `wrote` when it landed.
 */
const WRITE_SCRIPT = [
  'umask 022',
  'home=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)',
  '[ -n "$home" ] || home="$HOME"',
  'target="$home/.ssh/known_hosts"',
  'if [ -e "$target" ] || [ -L "$target" ]; then exit 0; fi',
  'read -r data',
  'mkdir -p -m 700 "$home/.ssh" 2>/dev/null || exit 0',
  'part="$target.remote-oss-$$"',
  'if ! printf "%s" "$data" | base64 -d > "$part" 2>/dev/null; then rm -f "$part"; exit 0; fi',
  'chmod 644 "$part" 2>/dev/null',
  'if ln "$part" "$target" 2>/dev/null; then echo wrote; fi',
  'rm -f "$part"',
].join('\n');

/** Copies the host's `known_hosts` into the container's home when the container has none. It never rejects. */
export async function copyKnownHosts(
  request: KnownHostsCopyRequest,
): Promise<void> {
  const {channel, logger, cancellation} = request;
  try {
    const bytes = await request.hostFile();
    if (bytes === undefined) {
      return;
    }
    const written = await runScriptLines(channel, {
      script: WRITE_SCRIPT,
      interpreter: 'posixShell',
      environment: {},
      input: {kind: 'text', text: `${bytes.toString('base64')}\n`},
      cancellation,
    });
    if (written.kind === 'failed') {
      logger.warn(`the known_hosts file was not copied: ${written.detail}`);
    } else if (written.status !== 0) {
      logger.warn(
        `the known_hosts file was not copied: its script ended with status ${String(written.status)}`,
      );
    } else if (written.lines.includes('wrote')) {
      logger.info('the host known_hosts file was copied into the container');
    } else {
      logger.info("the container's known_hosts file was kept");
    }
  } catch (error) {
    logger.warn(`the known_hosts file was not copied: ${String(error)}`);
  }
}

/** The bytes of `known_hosts` in the `.ssh` folder of `home`, or `undefined` when there is no such file or it can't be read. */
export async function readHostKnownHosts(
  home: string,
): Promise<Buffer | undefined> {
  try {
    return await readFile(path.join(home, '.ssh', 'known_hosts'));
  } catch {
    return undefined;
  }
}
