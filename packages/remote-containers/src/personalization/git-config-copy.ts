/**
 * @fileoverview The copy of the host's Git configuration into the container, once per connection and as the remote
 * user. A probe asks the container what it has; the host's files are read and the main file's text is changed; one
 * script writes whatever target is still missing, never over a file, and then the allow-list file of
 * `gpg.ssh.allowedSignersFile` when a gitconfig file was copied. Nothing here stops a connection: a step that fails is
 * logged, and the copy ends.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {runScriptLines} from '../exec/script-lines.ts';
import type {GitConfigSources} from './git-config-sources.ts';
import {allowListTarget, withoutCoreEditor} from './gitconfig-text.ts';

/** What the host gives the copy. */
export interface HostGitConfig {
  /** The two files, read as the sources are (a main file that can't be read ends the reading). */
  sources(): Promise<GitConfigSources>;
  /**
   * The value of `gpg.ssh.allowedSignersFile` in Git's global scope on the host, with `~` expanded, or `undefined` when
   * unset or when the host has no Git.
   */
  allowedSignersFile(cancellation: AbortSignal): Promise<string | undefined>;
  /** The bytes of the allow-list file, or `undefined` when it isn't there or can't be read. */
  readAllowList(file: string): Promise<Buffer | undefined>;
  /** The host's home folder, and whether its paths are Windows paths. */
  home: string;
  windows: boolean;
}

/** What the connection gives the copy. */
export interface GitConfigCopyRequest {
  /** A channel that runs as the remote user. */
  channel: HostChannel;
  host: HostGitConfig;
  /** `XDG_CONFIG_HOME` of the environment the configuration gives the remote user, when it sets one. */
  containerXdgHome: string | undefined;
  logger: Logger;
  cancellation: AbortSignal;
}

/** What the copy tells the steps after it. */
export interface GitConfigCopyOutcome {
  /** Whether the global credential helper may be set: not after a read failure of a host file. */
  helperAllowed: boolean;
}

/** What the probe found in the container. */
interface Probe {
  home: string;
  hasGit: boolean;
  hasSsh: boolean;
  hasMain: boolean;
  hasXdgFile: boolean;
}

/**
 * The probe: the remote user's home, the `git` and `ssh` programs on `PATH`, and whether each target exists (a link
 * counts), where the XDG target is under `REMOTE_OSS_XDG` or else the home's `.config`. One `name=1` line for each yes.
 */
const PROBE_SCRIPT = [
  'home=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f6)',
  '[ -n "$home" ] || home="$HOME"',
  'echo "home=$home"',
  'if command -v git >/dev/null 2>&1; then echo git=1; fi',
  'if command -v ssh >/dev/null 2>&1; then echo ssh=1; fi',
  'if [ -e "$home/.gitconfig" ] || [ -L "$home/.gitconfig" ]; then echo main=1; fi',
  'xdg="${REMOTE_OSS_XDG:-$home/.config}"',
  'if [ -e "$xdg/git/config" ] || [ -L "$xdg/git/config" ]; then echo xdgFile=1; fi',
].join('\n');

/**
 * The write: each file of the input (a line `main|xdgFile|allowList <base64>`) goes to its target, made beside it and
 * linked into place so that a file that is there is never replaced, mode 644 under umask 022, with the folders made as
 * 755. The allow-list file goes only when a gitconfig file was written, `ssh` is there and the target was free; the
 * global key then names it. A line `wrote <name>` for each file written, and `skipped allowList <folder>` when the
 * allow-list file could not be made in its folder.
 */
const WRITE_SCRIPT = [
  'umask 022',
  'command -v git >/dev/null 2>&1 || exit 0',
  '[ -z "$REMOTE_OSS_XDG" ] || export XDG_CONFIG_HOME="$REMOTE_OSS_XDG"',
  'xdg="${REMOTE_OSS_XDG:-$REMOTE_OSS_HOME/.config}"',
  'put() {',
  '  folder="${1%/*}"',
  '  mkdir -p "$folder" 2>/dev/null || return 1',
  '  part="$1.remote-oss-$$"',
  '  if ! printf "%s" "$2" | base64 -d > "$part" 2>/dev/null; then rm -f "$part"; return 1; fi',
  '  chmod 644 "$part" 2>/dev/null',
  '  if ln "$part" "$1" 2>/dev/null; then rm -f "$part"; return 0; fi',
  '  rm -f "$part"',
  '  return 1',
  '}',
  'copied=',
  'allow=',
  'while read -r name data; do',
  '  case "$name" in',
  '    main) if put "$REMOTE_OSS_HOME/.gitconfig" "$data"; then copied=1; echo "wrote main"; fi ;;',
  '    xdgFile) if put "$xdg/git/config" "$data"; then copied=1; echo "wrote xdgFile"; fi ;;',
  '    allowList) allow="$data" ;;',
  '  esac',
  'done',
  'if [ -n "$copied" ] && [ -n "$allow" ] && [ -n "$REMOTE_OSS_ALLOW_TARGET" ] && command -v ssh >/dev/null 2>&1; then',
  '  if [ -e "$REMOTE_OSS_ALLOW_TARGET" ] || [ -L "$REMOTE_OSS_ALLOW_TARGET" ]; then',
  '    :',
  '  elif put "$REMOTE_OSS_ALLOW_TARGET" "$allow"; then',
  '    echo "wrote allowList"',
  '    git config --global gpg.ssh.allowedSignersFile "$REMOTE_OSS_ALLOW_TARGET" 2>/dev/null',
  '  else',
  '    echo "skipped allowList ${REMOTE_OSS_ALLOW_TARGET%/*}"',
  '  fi',
  'fi',
].join('\n');

/** The probe's lines as what they say. */
function probeOf(lines: readonly string[]): Probe | undefined {
  const home = lines.find(line => line.startsWith('home='))?.slice(5);
  if (!home?.startsWith('/')) {
    return undefined;
  }
  return {
    home,
    hasGit: lines.includes('git=1'),
    hasSsh: lines.includes('ssh=1'),
    hasMain: lines.includes('main=1'),
    hasXdgFile: lines.includes('xdgFile=1'),
  };
}

/** What a connection logs when the container already holds a Git configuration file and nothing is written over it. */
const KEPT_LINE = "the container's Git configuration was kept";

/** The base64 of `bytes`, as one line. */
function lineOf(name: string, bytes: Buffer): string {
  return `${name} ${bytes.toString('base64')}\n`;
}

/**
 * Copies the host's Git configuration into the container as the remote user. A target that exists is left alone. With
 * `git` missing nothing is written, the missing git is logged and the global helper isn't allowed. A host file that
 * exists and can't be read is logged, nothing more is written, and the global helper isn't allowed (an unreadable XDG
 * file still lets the main file land, as it was read).
 */
export async function copyGitConfig(
  request: GitConfigCopyRequest,
): Promise<GitConfigCopyOutcome> {
  const {channel, host, logger, cancellation} = request;
  const probe = await runScriptLines(channel, {
    script: PROBE_SCRIPT,
    interpreter: 'posixShell',
    environment: {REMOTE_OSS_XDG: request.containerXdgHome ?? ''},
    input: {kind: 'text', text: ''},
    cancellation,
  });
  const found =
    probe.kind === 'ran' && probe.status === 0
      ? probeOf(probe.lines)
      : undefined;
  if (found === undefined) {
    logger.warn(
      `the container's Git configuration was not probed${probe.kind === 'failed' ? `: ${probe.detail}` : ''}`,
    );
    return {helperAllowed: true};
  }
  if (!found.hasGit) {
    logger.info(
      "the container has no git: the host's Git configuration is not copied and no credential helper is set",
    );
    return {helperAllowed: false};
  }
  if (found.hasMain && found.hasXdgFile) {
    logger.info(KEPT_LINE);
    return {helperAllowed: true};
  }
  const sources = await host.sources();
  if (sources.main.kind === 'unreadable') {
    logger.error(
      `the Git configuration file ${sources.main.file} was not read: ${sources.main.detail}`,
    );
    return {helperAllowed: false};
  }
  const unreadableXdg = sources.xdgFile.kind === 'unreadable';
  if (sources.xdgFile.kind === 'unreadable') {
    logger.error(
      `the Git configuration file ${sources.xdgFile.file} was not read: ${sources.xdgFile.detail}`,
    );
  }
  const lines: string[] = [];
  if (sources.main.kind === 'read') {
    const original = sources.main.bytes;
    const text = unreadableXdg
      ? original
      : Buffer.from(withoutCoreEditor(original.toString('latin1')), 'latin1');
    lines.push(lineOf('main', text));
  }
  if (!unreadableXdg && sources.xdgFile.kind === 'read') {
    lines.push(lineOf('xdgFile', sources.xdgFile.bytes));
  }
  let allowTarget = '';
  // The write script's own `command -v ssh` is the check that decides; this one only keeps the host's file unread.
  if (!unreadableXdg && found.hasSsh && lines.length > 0) {
    const target = await allowListOf(host, found.home, cancellation, lines);
    allowTarget = target ?? '';
  }
  if (lines.length === 0) {
    return {helperAllowed: !unreadableXdg};
  }
  const written = await runScriptLines(channel, {
    script: WRITE_SCRIPT,
    interpreter: 'posixShell',
    environment: {
      REMOTE_OSS_HOME: found.home,
      REMOTE_OSS_XDG: request.containerXdgHome ?? '',
      REMOTE_OSS_ALLOW_TARGET: allowTarget,
    },
    input: {kind: 'text', text: lines.join('')},
    cancellation,
  });
  if (written.kind === 'failed' || written.status !== 0) {
    logger.warn(
      `the Git configuration was not copied: ${written.kind === 'failed' ? written.detail : `exit ${String(written.status)}`}`,
    );
  } else {
    const copied = written.lines.filter(line => line.startsWith('wrote '));
    if (copied.length > 0) {
      logger.info(
        `the Git configuration was copied: ${copied.map(line => line.replace('wrote ', '')).join(', ')}`,
      );
    } else if (found.hasMain || found.hasXdgFile) {
      logger.info(KEPT_LINE);
    }
    for (const line of written.lines) {
      if (line.startsWith('skipped allowList ')) {
        logger.info(
          `the allow-list file was not copied: ${line.slice('skipped allowList '.length)} is not writable`,
        );
      }
    }
  }
  return {helperAllowed: !unreadableXdg};
}

/**
 * The allow-list file the host's global configuration names, when it's there: its content is added to `lines` and its
 * target in the container is given. A host without the key, without the file, or whose path has no place under the
 * remote home gives none, and nothing is logged.
 */
async function allowListOf(
  host: HostGitConfig,
  remoteHome: string,
  cancellation: AbortSignal,
  lines: string[],
): Promise<string | undefined> {
  const file = await host.allowedSignersFile(cancellation);
  if (file === undefined) {
    return undefined;
  }
  const target = allowListTarget({
    hostFile: file,
    hostHome: host.home,
    remoteHome,
    windows: host.windows,
  });
  const bytes =
    target === undefined ? undefined : await host.readAllowList(file);
  if (target === undefined || bytes === undefined) {
    return undefined;
  }
  lines.push(lineOf('allowList', bytes));
  return target;
}
