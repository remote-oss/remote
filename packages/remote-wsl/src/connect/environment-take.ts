/**
 * @fileoverview The reading side of the shell environment a `code` call in a distro leaves for the window it opens. The
 * record is a file `remote-oss-wsl-env-<key>.<random>` in a private directory of the distro user: `$XDG_RUNTIME_DIR`,
 * `/run/user/<uid>` or `~/.cache/remote-oss-wsl`, each used only when it is the user's with mode 0700. Its key is the
 * SHA-256, in hexadecimal, of the outer authority (empty on the local route), the distro's registered name and the
 * folder or workspace path, each ended by one NUL byte. Its text is `NAME=value` entries, each ended by one NUL byte.
 * A take reads the newest record of the key once and deletes every record of the key, used or not.
 */
import {createHash} from 'node:crypto';
import type {HostChannel, ScriptRequest} from 'lib-host';

/** The variable that holds the record's key. */
const KEY_VARIABLE = 'REMOTE_OSS_ENV_KEY';

/** The variable that says whether the record is used (`1`) or only deleted (`0`). */
const USE_VARIABLE = 'REMOTE_OSS_ENV_USE';

/** The most bytes a record may have. */
export const RECORD_LIMIT_BYTES = 1_048_576;

/** How old a record may be, in seconds, to be used. */
export const RECORD_LIFETIME_SECONDS = 60;

/** The names the shell's own process holds, which are never handed over. */
const SHELL_OWN_NAMES: ReadonlySet<string> = new Set([
  'PWD',
  'OLDPWD',
  'SHLVL',
  '_',
  'WSL_INTEROP',
  'WSLENV',
]);

/** A name a record may carry. */
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The take script (POSIX sh). It prints one line: `record <base64 of the record>`, or `none <why>` where why is
 * `absent`, `disabled`, `stale`, `owner`, `mode` or `size`. It exits 0 in every case.
 */
export const ENVIRONMENT_TAKE_SCRIPT: string = [
  `key=$${KEY_VARIABLE}`,
  `case $key in ''|*[!0-9a-f]*) echo 'none absent'; exit 0 ;; esac`,
  'uid=$(id -u)',
  'newest=""',
  'newestTime=-1',
  'set --',
  'for dir in "${XDG_RUNTIME_DIR:-}" "/run/user/$uid" "$HOME/.cache/remote-oss-wsl"; do',
  '  [ -n "$dir" ] && [ -d "$dir" ] || continue',
  '  [ "$(stat -c \'%u %a\' "$dir" 2>/dev/null)" = "$uid 700" ] || continue',
  '  for file in "$dir"/remote-oss-wsl-env-"$key".*; do',
  '    [ -f "$file" ] || continue',
  '    set -- "$@" "$file"',
  '    time=$(stat -c %Y "$file" 2>/dev/null) || continue',
  '    if [ "$time" -gt "$newestTime" ]; then newest=$file; newestTime=$time; fi',
  '  done',
  'done',
  'verdict=absent',
  'if [ -n "$newest" ]; then',
  `  if [ "$${USE_VARIABLE}" != 1 ]; then verdict=disabled`,
  `  elif [ $(( $(date +%s) - newestTime )) -gt ${String(RECORD_LIFETIME_SECONDS)} ]; then verdict=stale`,
  '  elif [ "$(stat -c %u "$newest")" != "$uid" ]; then verdict=owner',
  '  elif [ "$(stat -c %a "$newest")" != 600 ]; then verdict=mode',
  `  elif [ "$(stat -c %s "$newest")" -gt ${String(RECORD_LIMIT_BYTES)} ]; then verdict=size`,
  '  else verdict=record; text=$(base64 -w 0 < "$newest") || verdict=absent',
  '  fi',
  'fi',
  'rm -f -- "$@"',
  'if [ "$verdict" = record ]; then echo "record $text"; else echo "none $verdict"; fi',
].join('\n');

/** The key of the record a `code` call left for `path` in `distro`, behind the outer authority `outer` (empty when local). */
export function recordKeyOf(
  outer: string,
  distro: string,
  path: string,
): string {
  return createHash('sha256')
    .update(`${outer}\0${distro}\0${path}\0`, 'utf8')
    .digest('hex');
}

/**
 * The path in the distro a window's workspace stands for: the path of its `vscode-remote` URI, decoded; none for a
 * window with no workspace or one whose URI does not parse.
 */
export function workspacePathOf(
  windowWorkspace: string | undefined,
): string | undefined {
  if (windowWorkspace === undefined) {
    return undefined;
  }
  try {
    return decodeURIComponent(new URL(windowWorkspace).pathname);
  } catch {
    return undefined;
  }
}

/**
 * The environment of a record's text, without the shell's own names; none when an entry has a name that is not one, has
 * no `=`, or the text does not end with a NUL byte.
 */
export function environmentOfRecord(
  text: string,
): Readonly<Record<string, string>> | undefined {
  if (text === '' || !text.endsWith('\0')) {
    return undefined;
  }
  const environment: Record<string, string> = {};
  for (const entry of text.slice(0, -1).split('\0')) {
    const equals = entry.indexOf('=');
    const name = equals < 0 ? '' : entry.slice(0, equals);
    if (!NAME_PATTERN.test(name)) {
      return undefined;
    }
    if (!SHELL_OWN_NAMES.has(name)) {
      environment[name] = entry.slice(equals + 1);
    }
  }
  return environment;
}

/** The request of a take of the record `key`, which uses the record when `using` is true and only deletes it otherwise. */
export function environmentTakeRequest(
  key: string,
  using: boolean,
  cancellation: AbortSignal,
): ScriptRequest {
  return {
    script: ENVIRONMENT_TAKE_SCRIPT,
    interpreter: 'posixShell',
    environment: {[KEY_VARIABLE]: key, [USE_VARIABLE]: using ? '1' : '0'},
    input: {kind: 'text', text: ''},
    cancellation,
  };
}

/** What a take needs: the distro's channel, the setting, and where it says whether a record was there. */
export interface EnvironmentTakePorts {
  channel: HostChannel;
  /** `remote.WSL.useShellEnvironment` as the user set it. */
  useShellEnvironment: boolean;
  /** Gets the take's one line, which names no value. */
  log: (line: string) => void;
}

/**
 * Takes the record of `distro` and `windowWorkspace` on the local route: the environment it holds, or none when there
 * is none, it may not be used, or the take fails. The record is gone after the take in every case it could run.
 */
export async function takeEnvironment(
  ports: EnvironmentTakePorts,
  distro: string,
  windowWorkspace: string | undefined,
  cancellation: AbortSignal,
): Promise<Readonly<Record<string, string>> | undefined> {
  const path = workspacePathOf(windowWorkspace);
  if (path === undefined) {
    ports.log('the shell environment: none, the window has no workspace');
    return undefined;
  }
  const lines: string[] = [];
  const outcome = await ports.channel.runScript(
    environmentTakeRequest(
      recordKeyOf('', distro, path),
      ports.useShellEnvironment,
      cancellation,
    ),
    line => {
      lines.push(line);
    },
  );
  const answer = lines.find(each => /^(record|none) /.test(each));
  if (outcome.kind !== 'exited' || answer === undefined) {
    ports.log('the shell environment: none, the take did not run');
    return undefined;
  }
  if (answer.startsWith('none ')) {
    ports.log(`the shell environment: none, ${answer.slice('none '.length)}`);
    return undefined;
  }
  const environment = environmentOfRecord(
    Buffer.from(answer.slice('record '.length), 'base64').toString('utf8'),
  );
  ports.log(
    environment === undefined
      ? 'the shell environment: none, the record does not parse'
      : `the shell environment: a record of ${String(Object.keys(environment).length)} names`,
  );
  return environment;
}
