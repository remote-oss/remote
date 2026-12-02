/**
 * @fileoverview C10's root step for the `vscode` volume (containers contracts §5.2): one fixed script, run as root,
 * settles the volume from its root down so that no other user can change what a server runs from, and moves aside a
 * commit folder that isn't a sealed tree of root's.
 */

import type {HostChannel} from 'lib-host';
import type {Logger} from 'lib-log';
import {type ProductProfile, volumeServerFolder} from 'lib-product';
import {
  cacheFolders,
  parseResult,
  RESULT_BEGIN,
  RESULT_END,
  type ResultBlock,
} from 'lib-server';

/** The platforms whose names may be a folder on the volume. */
const PLATFORM_FOLDER = /^[a-z0-9-]+$/;

/** The volume's mount point in the container. */
const VOLUME_ROOT = '/vscode';

/**
 * The fixed script of the root step. Its folders come in VOLUME_ROOT, SHARED_FOLDER_1 to 3 (the server folder, its
 * `bin` and its platform folder) and SHARED_FOLDER_4 (the extensions cache), its commit folder in SHARED_TREE and the
 * launcher inside it in SHARED_LAUNCHER. Each folder is settled before anything under it is read: the volume root is
 * made the installing user's and closed to writes by any other, then each shared folder that is a link or no folder
 * is moved aside, made when missing, and given to the installing user with its mode. The commit folder is moved aside
 * under a name no install takes unless it is a folder of the installing user's, with its launcher, holding nothing of
 * another user's and nothing another user may write. A commit folder that stays is made readable by every user in place
 * (read on every entry, search on every folder, execute where the archive gave any execute bit), which repairs a tree an
 * earlier version sealed without it. The tree's `extensions` folder then gets a new modification time, which is what makes
 * the server drop the scan of its built-in extensions that it made while their manifests were unreadable.
 * Every tree moved aside under that name in the platform folder, now
 * or by an earlier connect, is then removed, as best it can be; one that stays is reported.
 */
export const VOLUME_FOLDERS_SCRIPT = [
  'set -u',
  'uid=$(id -u)',
  'owner="$uid:$(id -g)"',
  'status=Ok',
  'created=',
  'repaired=',
  'movedAside=',
  'asideRemoved=',
  'asideLeft=',
  'failedPath=',
  'failedError=',
  'fail() {',
  '  if [ "$status" = Ok ]; then',
  '    status=CreateInstallDirFailed',
  '    failedPath=$1',
  `    failedError=$(printf '%s' "$2" | tr '\n' ' ')`,
  '  fi',
  '}',
  'owned() {',
  '  target=$1',
  '  shift',
  '  [ -n "$(find "$target" -maxdepth 0 -user "$uid" "$@" 2>/dev/null)" ]',
  '}',
  'settle_root() {',
  '  owned "$VOLUME_ROOT" ! -perm -020 ! -perm -002 && return 0',
  '  if output=$( { chown -- "$owner" "$VOLUME_ROOT" && chmod -- go-w "$VOLUME_ROOT"; } 2>&1); then',
  '    repaired="$repaired $VOLUME_ROOT"',
  '  else',
  '    fail "$VOLUME_ROOT" "$output"',
  '  fi',
  '}',
  'settle() {',
  '  [ "$status" = Ok ] || return 0',
  '  if [ -L "$1" ] || { [ -e "$1" ] && [ ! -d "$1" ]; }; then',
  '    output=$(mv -- "$1" "$1.replaced.$$" 2>&1) || { fail "$1" "$output"; return 0; }',
  '    movedAside="$movedAside $1"',
  '  fi',
  '  if [ ! -d "$1" ]; then',
  '    if output=$(mkdir -- "$1" 2>&1); then',
  '      created="$created $1"',
  '    elif [ -L "$1" ] || [ ! -d "$1" ]; then',
  '      fail "$1" "$output"',
  '      return 0',
  '    fi',
  '  fi',
  '  owned "$1" -perm "$2" && return 0',
  '  if output=$( { chown -- "$owner" "$1" && chmod -- "$2" "$1"; } 2>&1); then',
  '    case " $created " in *" $1 "*) ;; *) repaired="$repaired $1" ;; esac',
  '  else',
  '    fail "$1" "$output"',
  '  fi',
  '}',
  'sealed_tree() {',
  '  [ ! -L "$1" ] && [ -d "$1" ] && [ -x "$1/$SHARED_LAUNCHER" ] &&',
  '    [ -z "$(find "$1" ! -user "$uid" -o ! -type l -perm -020 -o ! -type l -perm -002 2>/dev/null | head -n 1)" ]',
  '}',
  // A moved-aside tree is closed to every other user before it is removed, so nothing inside it can be swapped for a
  // link while root walks it.
  'clear_aside() {',
  '  if [ -L "$1" ] || [ ! -d "$1" ]; then',
  '    rm -f -- "$1" 2>/dev/null',
  '  else',
  '    chown -- "$owner" "$1" 2>/dev/null && chmod 0700 -- "$1" 2>/dev/null && rm -rf -- "$1" 2>/dev/null',
  '  fi',
  '  if [ -e "$1" ] || [ -L "$1" ]; then',
  '    asideLeft="$asideLeft $1"',
  '  else',
  '    asideRemoved="$asideRemoved $1"',
  '  fi',
  '}',
  'settle_root',
  'settle "$SHARED_FOLDER_1" 0755',
  'settle "$SHARED_FOLDER_2" 0755',
  'settle "$SHARED_FOLDER_3" 0755',
  'settle "$SHARED_FOLDER_4" 1777',
  'if [ "$status" = Ok ] && { [ -e "$SHARED_TREE" ] || [ -L "$SHARED_TREE" ]; } && ! sealed_tree "$SHARED_TREE"; then',
  '  if output=$(mv -- "$SHARED_TREE" "${SHARED_TREE}_replaced.$$" 2>&1); then',
  '    movedAside="$movedAside $SHARED_TREE"',
  '  else',
  '    fail "$SHARED_TREE" "$output"',
  '  fi',
  'fi',
  'if [ "$status" = Ok ] && [ -d "$SHARED_TREE" ] &&',
  '  [ -n "$(find "$SHARED_TREE" ! -type l \\( ! -perm -004 -o -type d ! -perm -001 \\) 2>/dev/null | head -n 1)" ]; then',
  '  if ! output=$( { find "$SHARED_TREE" ! -type l -exec chmod a+rX {} + && touch -c "$SHARED_TREE/extensions"; } 2>&1); then',
  '    fail "$SHARED_TREE" "$output"',
  '  fi',
  'fi',
  'if [ "$status" = Ok ]; then',
  '  for aside in "$SHARED_FOLDER_3"/*_replaced.*; do',
  '    case ${aside##*_replaced.} in "" | *[!0-9]*) continue ;; esac',
  '    { [ -e "$aside" ] || [ -L "$aside" ]; } && clear_aside "$aside"',
  '  done',
  'fi',
  `printf '%s\\n' '${RESULT_BEGIN}' "status=$status" "server.created=\${created# }" "server.repaired=\${repaired# }" "server.movedAside=\${movedAside# }" "server.asideRemoved=\${asideRemoved# }" "server.asideLeft=\${asideLeft# }"`,
  'if [ -n "$failedPath" ]; then',
  `  printf '%s\\n' "server.writeFailedPath=$failedPath" "server.writeFailedError=$failedError"`,
  'fi',
  `printf '%s\\n' '${RESULT_END}'`,
  '',
].join('\n');

/**
 * The volume's shared folders for `platform`, parents first (contracts §5.2), and the shared extensions cache; nothing
 * for a platform that isn't a folder name.
 */
export function sharedFoldersOf(
  profile: ProductProfile,
  platform: string,
): readonly string[] | undefined {
  if (!PLATFORM_FOLDER.test(platform)) {
    return undefined;
  }
  const serverFolder = `${VOLUME_ROOT}/${volumeServerFolder(profile.applicationName)}`;
  return [
    serverFolder,
    `${serverFolder}/bin`,
    `${serverFolder}/bin/${platform}`,
    cacheFolders(profile, profile.commit, platform, true).extensionsCache,
  ];
}

/**
 * The environment of the root step for `platform`: the volume root, the shared folders, the running commit's folder and
 * the launcher inside it; nothing for a platform that isn't a folder name.
 */
function rootStepEnvironment(
  profile: ProductProfile,
  platform: string,
): Record<string, string> | undefined {
  const folders = sharedFoldersOf(profile, platform);
  const tree = cacheFolders(profile, profile.commit, platform, true).serverTree;
  if (folders === undefined || tree === undefined) {
    return undefined;
  }
  return {
    VOLUME_ROOT,
    ...Object.fromEntries(
      folders.map((folder, index) => [
        `SHARED_FOLDER_${String(index + 1)}`,
        folder,
      ]),
    ),
    SHARED_TREE: tree,
    SHARED_LAUNCHER: `bin/${profile.serverApplicationName}`,
  };
}

/** The line that says the step did not run to its end. */
function notPrepared(reason: string): string {
  return `the volume's shared folders were not prepared: ${reason}`;
}

/** The folders a fact of the result block lists. */
function foldersIn(fact: string | undefined): string[] {
  return (fact ?? '').split(' ').filter(folder => folder !== '');
}

/** The log lines of a step that ran as root and gave its result `block`. */
function outcomeLines(block: ResultBlock): string[] {
  const {serverFacts} = block;
  if (block.status !== 'Ok') {
    return [
      `the volume's shared folder ${serverFacts.writeFailedPath ?? ''} could not be settled: ${serverFacts.writeFailedError ?? ''}`,
    ];
  }
  const changes = [
    ['were created', foldersIn(serverFacts.created)],
    [
      'were made root’s and closed to other users',
      foldersIn(serverFacts.repaired),
    ],
    ['were moved aside', foldersIn(serverFacts.movedAside)],
    ['moved aside were removed', foldersIn(serverFacts.asideRemoved)],
    ['moved aside could not be removed', foldersIn(serverFacts.asideLeft)],
  ] as const;
  const lines = changes
    .filter(([, folders]) => folders.length > 0)
    .map(
      ([change, folders]) =>
        `the volume's shared folders ${change}: ${folders.join(', ')}`,
    );
  return lines.length === 0 ? ["the volume's shared folders all exist"] : lines;
}

/**
 * Runs the script over `rootChannel` for the folders of `platform` and logs what happened; it never fails the connect
 * (contracts §5.2). Gives why the volume's server tree can't be used, when the container ran no command as root or the
 * step could not settle the volume, so that the server is installed in the remote user's own folder instead.
 */
export async function prepareVolumeFolders(
  rootChannel: HostChannel,
  profile: ProductProfile,
  platform: string,
  logger: Logger,
  cancellation: AbortSignal,
): Promise<string | undefined> {
  const environment = rootStepEnvironment(profile, platform);
  if (environment === undefined) {
    const reason = `the platform "${platform}" is not a folder name`;
    logger.info(notPrepared(reason));
    return reason;
  }
  const lines: string[] = [];
  const outcome = await rootChannel.runScript(
    {
      script: VOLUME_FOLDERS_SCRIPT,
      interpreter: 'posixShell',
      environment,
      input: {kind: 'text', text: ''},
      cancellation,
    },
    line => {
      lines.push(line);
    },
  );
  const parsed = outcome.kind === 'failed' ? undefined : parseResult(lines);
  if (parsed === undefined || 'failure' in parsed) {
    const refusal =
      outcome.kind === 'failed'
        ? `${outcome.failure.kind}: ${outcome.failure.detail}`
        : `the root step gave no result (exit ${String(outcome.status)}: ${lines.at(-1) ?? ''})`;
    logger.info(notPrepared(refusal));
    return `the container ran no command as root: ${refusal}`;
  }
  const logged = outcomeLines(parsed.block);
  for (const line of logged) {
    logger.info(line);
  }
  return parsed.block.status === 'Ok'
    ? undefined
    : `the root step could not settle the volume: ${logged.join('; ')}`;
}
