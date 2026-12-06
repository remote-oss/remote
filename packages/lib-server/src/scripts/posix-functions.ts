/**
 * @fileoverview The helper functions of the POSIX `sh` bootstrap script, by role, and the server lines it reads. It runs
 * under dash, ash, BusyBox and bash alike: no bash-only syntax, and every command that could read standard input is
 * given /dev/null, because the script itself may be arriving on standard input.
 */

import {PROGRESS_PREFIX} from './progress-line.ts';
import {RESULT_BEGIN, RESULT_END} from './result-block.ts';
import type {FunctionRole} from './steps.ts';

/** The server's own line that says it is ready; the port follows it. */
export const READY_LINE = 'Extension host agent listening on';

/** The start of the server's own line when no port of its `--port` range is free, as a `grep` pattern. */
export const NO_FREE_PORT_PREFIX =
  '--port: Could not find free port in range: ';

/** The server's whole line when it ends for CVE-2020-1416, as a `grep` pattern: its leading `*` is escaped. */
export const CVE_LINE =
  '\\* !!!! Server terminated due to presence of CVE-2020-1416 !!!!';

/** Quote a value for the shell as one word, whatever it holds. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** The functions every step uses: the result block, facts, tools and times. */
const COMMON_FUNCTIONS: readonly string[] = [
  "RESULT_FACTS=''",
  'fact() {',
  "  FACT_VALUE=$(printf '%s' \"$2\" | tr '\\n\\r' '  ')",
  '  RESULT_FACTS="${RESULT_FACTS}${1}=${FACT_VALUE}',
  '"',
  '}',
  'report() {',
  `  printf '\\n%s\\n' ${shellQuote(RESULT_BEGIN)}`,
  '  printf \'status=%s\\n\' "$1"',
  '  printf \'%s\' "$RESULT_FACTS"',
  `  printf '%s\\n' ${shellQuote(RESULT_END)}`,
  '}',
  'finish() {',
  '  if [ "$ARCHIVE_REMOVE" = yes ] && [ -n "$ARCHIVE_PATH" ] && [ "$1" != LockBusy ]; then',
  '    rm -f "$ARCHIVE_PATH"',
  '  fi',
  '  report "$1"',
  '  exit 0',
  '}',
  'have() {',
  '  command -v "$1" >/dev/null 2>&1',
  '}',
  'now_seconds() {',
  '  date +%s',
  '}',
  'elapsed_milliseconds() {',
  '  echo $(( ( $(now_seconds) - $1 ) * 1000 ))',
  '}',
  'case $INSTALL_ROOT in',
  "  '~') INSTALL_ROOT=$HOME ;;",
  "  '~/'*) INSTALL_ROOT=$HOME/${INSTALL_ROOT#'~/'} ;;",
  'esac',
  'DATA_ROOT=${INSTALL_ROOT:-$HOME}',
  'DATA_DIR=$DATA_ROOT/$DATA_FOLDER',
  'INSTALL_DIR=$DATA_DIR/bin/$COMMIT',
  'CLI_STAGING=$DATA_DIR/cli-bin/$COMMIT.$STAGING_SUFFIX.$$',
  'CLI_FILE=$DATA_DIR/$CLI_NAME',
  'BOOT_PREFIX=$DATA_DIR/.$COMMIT',
  '[ -z "$INSTALL_TREE" ] || LOCK_IN_TEMPORARY=yes',
];

/** The port the CLI reports in its log: the first line that is exactly `Listening on 127.0.0.1:<port>`. */
const CLI_FUNCTIONS: readonly string[] = [
  'cli_ready_port() {',
  `  sed -n 's/^Listening on 127\\.0\\.0\\.1:\\([0-9][0-9]*\\)$/\\1/p' "$LOG_FILE" 2>/dev/null | head -n 1`,
  '}',
];

/** Source the environment setup once and export the proxy variables the host's own environment does not set. */
const ENVIRONMENT_FUNCTIONS: readonly string[] = [
  'prepare_environment() {',
  '  if [ -n "$ENVIRONMENT_SETUP" ] && [ -f "$ENVIRONMENT_SETUP" ]; then',
  '    . "$ENVIRONMENT_SETUP" </dev/null',
  '  fi',
  '  if [ -n "$PROXY_HTTP" ] && [ -z "${http_proxy:-}" ]; then',
  '    http_proxy=$PROXY_HTTP',
  '    export http_proxy',
  '  fi',
  '  if [ -n "$PROXY_HTTPS" ] && [ -z "${https_proxy:-}" ]; then',
  '    https_proxy=$PROXY_HTTPS',
  '    export https_proxy',
  '  fi',
  '}',
];

/** The host lock: `flock` held on a descriptor, or an atomic hard link; `flock` falls back to the link. */
const LOCK_FUNCTIONS: readonly string[] = [
  'lock_method() {',
  '  if [ "$LOCK_METHOD" = flock ] && have flock; then',
  '    echo flock',
  '  else',
  '    echo link',
  '  fi',
  '}',
  'lock_path() {',
  '  if [ "$LOCK_IN_TEMPORARY" = yes ]; then',
  '    echo "/tmp/$LOCK_PREFIX.$1"',
  '  else',
  '    echo "$DATA_DIR/bin/$1/$LOCK_PREFIX.$1"',
  '  fi',
  '}',
  'lock_owned() {',
  '  [ -n "$(find -L "$1" -maxdepth 0 -user "$(id -u)" 2>/dev/null)" ]',
  '}',
  'lock_file_is_ours() {',
  '  [ "$LOCK_IN_TEMPORARY" = yes ] || return 0',
  '  if [ -L "$LOCK_CANDIDATE" ] || [ ! -f "$LOCK_CANDIDATE" ] || ! lock_owned "$LOCK_CANDIDATE"; then',
  "    LOCK_ERROR='not a file of the user alone'",
  '    return 1',
  '  fi',
  '}',
  'lock_opened_is_ours() {',
  '  [ "$LOCK_IN_TEMPORARY" = yes ] || return 0',
  '  if [ ! -L "$LOCK_CANDIDATE" ] && [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ] && [ -f /dev/fd/9 ] && lock_owned /dev/fd/9; then',
  '    return 0',
  '  fi',
  '  exec 9>&-',
  "  LOCK_ERROR='not a file of the user alone'",
  '  return 1',
  '}',
  'lock_link() {',
  '  if LOCK_ERROR=$(ln "$LOCK_CANDIDATE" "$LOCK_CANDIDATE.target" 2>&1); then',
  "    LOCK_ERROR=''",
  '    return 0',
  '  fi',
  '  [ ! -e "$LOCK_CANDIDATE.target" ] || return 1',
  '  return 2',
  '}',
  'lock_descriptor() {',
  '  LOCK_TRIES=0',
  '  while [ "$LOCK_TRIES" -lt 3 ]; do',
  '    LOCK_TRIES=$((LOCK_TRIES + 1))',
  '    if LOCK_ERROR=$(flock -n 9 2>&1); then',
  "      LOCK_ERROR=''",
  '      if [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ]; then',
  '        lock_opened_is_ours || return 2',
  '        return 0',
  '      fi',
  '      LOCK_SESSION=',
  '      [ -d "${LOCK_CANDIDATE%/*}" ] || mkdir -p "${LOCK_CANDIDATE%/*}" 2>/dev/null',
  '      LOCK_ERROR=$( ( exec 9>>"$LOCK_CANDIDATE" ) 2>&1 ) || return 2',
  '      exec 9>>"$LOCK_CANDIDATE"',
  '    else',
  '      [ -z "$LOCK_ERROR" ] || return 2',
  '      return 1',
  '    fi',
  '  done',
  '  return 1',
  '}',
  'lock_take() {',
  '  LOCK_CANDIDATE=$(lock_path "$1")',
  "  LOCK_ERROR=''",
  '  if [ "$LOCK_IN_TEMPORARY" = yes ]; then',
  '    if [ -L "$LOCK_CANDIDATE" ] || { [ -e "$LOCK_CANDIDATE" ] && [ ! -f "$LOCK_CANDIDATE" ]; }; then',
  "      LOCK_ERROR='not a regular file'",
  '      return 2',
  '    fi',
  '    if [ -e "$LOCK_CANDIDATE" ] && ! lock_owned "$LOCK_CANDIDATE"; then',
  "      LOCK_ERROR='not a file of the user alone'",
  '      return 2',
  '    fi',
  '  fi',
  '  if [ "$(lock_method)" = flock ]; then',
  '    LOCK_SESSION=',
  '    if ( : >&9 ) 2>/dev/null && [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ]; then',
  '      LOCK_SESSION=yes',
  '    else',
  '      [ -d "${LOCK_CANDIDATE%/*}" ] || mkdir -p "${LOCK_CANDIDATE%/*}" 2>/dev/null',
  '      LOCK_ERROR=$( ( exec 9>>"$LOCK_CANDIDATE" ) 2>&1 ) || return 2',
  '      exec 9>>"$LOCK_CANDIDATE"',
  '      lock_opened_is_ours || return 2',
  '    fi',
  '    lock_descriptor || return $?',
  '    [ -z "$LOCK_SESSION" ] || fact server.lockHeld yes',
  '  else',
  '    for LOCK_ATTEMPT in 1 2; do',
  '      LOCK_ERROR=$( { true >>"$LOCK_CANDIDATE"; } 2>&1 ) || return 2',
  '      lock_file_is_ours || return 2',
  '      lock_link',
  '      LOCK_STATUS=$?',
  '      [ "$LOCK_STATUS" = 2 ] || break',
  '    done',
  '    [ "$LOCK_STATUS" = 0 ] || return "$LOCK_STATUS"',
  '  fi',
  '  LOCK_HELD=$LOCK_CANDIDATE',
  "  trap 'exit 1' HUP INT TERM",
  "  trap 'lock_release' EXIT",
  '}',
  'write_failed() {',
  '  fact server.writeFailedPath "$1"',
  '  fact server.writeFailedError "$2"',
  '  finish CreateInstallDirFailed',
  '}',
  'write_failed_leave() {',
  '  lock_release',
  '  write_failed "$1" "$2"',
  '}',
  'take_lock_or_finish() {',
  '  lock_take "$1"',
  '  case $? in',
  '    0) ;;',
  '    1) fact server.lockPath "$LOCK_CANDIDATE"; finish LockBusy ;;',
  '    *)',
  '      fact server.lockPath "$LOCK_CANDIDATE"',
  '      fact server.lockInTemporary "$LOCK_IN_TEMPORARY"',
  '      write_failed "$LOCK_CANDIDATE" "$LOCK_ERROR"',
  '      ;;',
  '  esac',
  '}',
  'write_failed_start() {',
  '  fact server.lockPath "$START_LOCK"',
  '  fact server.lockInTemporary "$LOCK_IN_TEMPORARY"',
  '  write_failed "$START_LOCK" "$LOCK_ERROR"',
  '}',
  'take_start_lock_or_finish() {',
  '  if [ "$(lock_method)" != flock ]; then',
  '    take_lock_or_finish "$COMMIT"',
  '    return',
  '  fi',
  '  START_LOCK=$DATA_DIR/.$COMMIT.start.lock',
  '  LOCK_ERROR=$( ( exec 8>>"$START_LOCK" ) 2>&1 ) || write_failed_start',
  '  exec 8>>"$START_LOCK"',
  '  if LOCK_ERROR=$(flock -n 8 2>&1); then',
  "    LOCK_ERROR=''",
  '  elif [ -z "$LOCK_ERROR" ]; then',
  '    fact server.lockPath "$START_LOCK"',
  '    finish LockBusy',
  '  else',
  '    write_failed_start',
  '  fi',
  '}',
  'lock_release() {',
  '  [ -n "${LOCK_HELD:-}" ] || return 0',
  '  [ -z "${FETCH_PID:-}" ] || kill "$FETCH_PID" 2>/dev/null',
  '  [ -z "${FETCH_RESPONSE:-}" ] || rm -f "$FETCH_RESPONSE"',
  '  if [ "$(lock_method)" = flock ]; then',
  '    exec 9>&-',
  '  else',
  '    rm -f "$LOCK_HELD" "$LOCK_HELD.target"',
  '  fi',
  "  LOCK_HELD=''",
  '}',
];

/** Whether the host's `wget` is BusyBox's, which takes fewer options than GNU's. */
const BUSYBOX_FUNCTIONS: readonly string[] = [
  'wget_is_busybox() {',
  '  wget --help 2>&1 </dev/null | grep -i busybox >/dev/null 2>&1',
  '}',
];

/**
 * The download with the first downloader the host has, `wget` before `curl`, configuration files skipped. The
 * response file is a fresh regular file `mktemp` makes in TMPDIR under `umask 077`, under a name no one could
 * have planted at, so that the headers, which can hold a token, never land in a file that is not the fetch's
 * own; a host without `mktemp`, or a TMPDIR it cannot write, takes the file beside the archive, and a guard
 * sends the headers away from anything but a plain regular file.
 */
const FETCH_FUNCTIONS: readonly string[] = [
  'fetch_archive() {',
  "  FETCH_ERROR=''",
  '  FETCH_STATUS=0',
  '  FETCH_RESPONSE=$( (umask 077; mktemp "${TMPDIR:-/tmp}/remote-oss-fetch-response.XXXXXX") 2>/dev/null ) || FETCH_RESPONSE=$2.response',
  '  [ -f "$FETCH_RESPONSE" ] && [ ! -L "$FETCH_RESPONSE" ] || FETCH_RESPONSE=$2.response',
  '  if have wget; then',
  '    if wget_is_busybox; then',
  '      wget -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &',
  '    elif [ "$USE_CONFIGURATION_FILES" = yes ]; then',
  '      wget -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &',
  '    else',
  '      wget --no-config -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &',
  '    fi',
  '  elif have curl; then',
  '    if [ "$USE_CONFIGURATION_FILES" = yes ]; then',
  '      curl -fsSL --max-time "$DOWNLOAD_SECONDS" -D "$FETCH_RESPONSE" -o "$2" "$1" </dev/null 2>>"$FETCH_RESPONSE" 3>&- &',
  '    else',
  '      curl -q -fsSL --max-time "$DOWNLOAD_SECONDS" -D "$FETCH_RESPONSE" -o "$2" "$1" </dev/null 2>>"$FETCH_RESPONSE" 3>&- &',
  '    fi',
  '  else',
  '    rm -f "$FETCH_RESPONSE"',
  '    return 127',
  '  fi',
  '  FETCH_PID=$!',
  '  if [ -n "${FETCH_PROGRESS:-}" ]; then',
  '    progress download 0',
  '    FETCH_LAST=0',
  '    while kill -0 "$FETCH_PID" 2>/dev/null; do',
  '      sleep 1',
  "      FETCH_TOTAL=$(grep -i 'content-length:' \"$FETCH_RESPONSE\" 2>/dev/null | tail -n 1 | tr -dc '0-9')",
  '      FETCH_BYTES=$(wc -c <"$2" 2>/dev/null | tr -d " ")',
  '      if [ -n "$FETCH_TOTAL" ] && [ "$FETCH_TOTAL" -gt 0 ]; then',
  '        FETCH_PERCENT=$(( ${FETCH_BYTES:-0} * 100 / FETCH_TOTAL ))',
  '        if [ "$FETCH_PERCENT" -lt 100 ] && [ $((FETCH_PERCENT - FETCH_LAST)) -ge 5 ]; then',
  '          progress download "$FETCH_PERCENT"',
  '          FETCH_LAST=$FETCH_PERCENT',
  '        fi',
  '      fi',
  '    done',
  '  fi',
  '  wait "$FETCH_PID" || FETCH_STATUS=$?',
  '  FETCH_PID=',
  '  FETCH_ERROR=$(cat "$FETCH_RESPONSE" 2>/dev/null)',
  '  rm -f "$FETCH_RESPONSE"',
  '  if [ "$FETCH_STATUS" = 0 ] && [ -n "${FETCH_PROGRESS:-}" ]; then',
  '    progress download 100',
  '  fi',
  '  [ "$FETCH_STATUS" = 0 ] && return 0',
  "  LAST_RESPONSE=$(printf '%s\\n' \"$FETCH_ERROR\" | grep -o 'HTTP/1\\.[01] [0-9][0-9][0-9]' | tail -n 1)",
  '  case $LAST_RESPONSE in',
  "    'HTTP/1.0 404' | 'HTTP/1.1 404') fact server.downloadStatus 404 ;;",
  "    '') case $FETCH_ERROR in *'error: 404'*) fact server.downloadStatus 404 ;; esac ;;",
  '  esac',
  '  return "$FETCH_STATUS"',
  '}',
];

/**
 * Unpack an archive into a folder, then move the archive's one top folder up into the target. A tar archive is listed
 * first so that the unpack can report whole percents, at most once per 5 points and once at 100.
 */
const UNPACK_FUNCTIONS: readonly string[] = [
  'progress() {',
  `  printf '%s %s %s\\n' ${shellQuote(PROGRESS_PREFIX)} "$1" "$2"`,
  '}',
  'unpack_progress() {',
  '  COUNT=0',
  '  LAST=0',
  '  while read -r ENTRY_NAME; do',
  '    COUNT=$((COUNT + 1))',
  '    PERCENT=$((COUNT * 100 / $1))',
  '    if [ "$PERCENT" -lt 100 ] && [ $((PERCENT - LAST)) -ge 5 ]; then',
  '      progress unpack "$PERCENT"',
  '      LAST=$PERCENT',
  '    fi',
  '  done',
  '}',
  'extract_tar() {',
  '  TOTAL=$(tar -tzf "$1" </dev/null 2>/dev/null | wc -l | tr -d " ")',
  '  [ "${TOTAL:-0}" -gt 0 ] || return 1',
  '  progress unpack 0',
  '  { tar -xzvf "$1" -C "$2" </dev/null 2>&1; echo $? >"$2.status"; } | unpack_progress "$TOTAL"',
  '  EXTRACT_CODE=$(cat "$2.status" 2>/dev/null)',
  '  rm -f "$2.status"',
  '  [ "$EXTRACT_CODE" = 0 ] || return 1',
  '  progress unpack 100',
  '}',
  'extract_zip() {',
  '  progress unpack 0',
  '  unzip -q "$1" -d "$2" </dev/null || return 1',
  '  progress unpack 100',
  '}',
  'unpack_commands_present() {',
  '  have tar || { UNPACK_MISSING=tar; return 1; }',
  '  have gzip || { UNPACK_MISSING=gzip; return 1; }',
  '}',
  'leave_unpack_failed() {',
  '  if [ -n "${UNPACK_MISSING:-}" ]; then',
  '    fact install.missing "$UNPACK_MISSING"',
  '    leave CommandMissing',
  '  fi',
  '  leave UnpackFailed',
  '}',
  'finish_unpack_failed() {',
  '  if [ -n "${UNPACK_MISSING:-}" ]; then',
  '    fact install.missing "$UNPACK_MISSING"',
  '    finish CommandMissing',
  '  fi',
  '  finish UnpackFailed',
  '}',
  'unpack_into() {',
  '  UNPACK_STAGE=$2.stage.$$',
  '  rm -rf "$UNPACK_STAGE"',
  '  mkdir -p "$UNPACK_STAGE" "$2" || return 1',
  '  case $ARCHIVE_FORMAT in',
  '    zip) extract_zip "$1" "$UNPACK_STAGE" || return 1 ;;',
  '    *) unpack_commands_present && extract_tar "$1" "$UNPACK_STAGE" || return 1 ;;',
  '  esac',
  '  unpack_move_top "$UNPACK_STAGE" "$2"',
  '}',
  'unpack_move_top() {',
  '  ENTRIES=0',
  "  WRAPPER=''",
  '  for ENTRY in "$1"/* "$1"/.[!.]*; do',
  '    [ -e "$ENTRY" ] || continue',
  '    ENTRIES=$((ENTRIES + 1))',
  '    WRAPPER=$ENTRY',
  '  done',
  '  SOURCE=$1',
  '  if [ "$ENTRIES" = 1 ] && [ -d "$WRAPPER" ] && [ ! -L "$WRAPPER" ]; then',
  '    SOURCE=$WRAPPER',
  '  fi',
  '  MOVED=0',
  '  for ENTRY in "$SOURCE"/* "$SOURCE"/.[!.]*; do',
  '    [ -e "$ENTRY" ] || continue',
  '    mv "$ENTRY" "$2"/ || return 1',
  '    MOVED=1',
  '  done',
  '  rm -rf "$1"',
  '  [ "$MOVED" = 1 ]',
  '}',
];

/** How many milliseconds an install tries for a sibling name no other install holds. */
const SIBLING_TRIES = 100;

/**
 * The install into a shared tree: the unpack goes into a sibling of the tree that is renamed once it is whole, and
 * `bin/<commit>` is a link to the tree. A tree is complete exactly when its launcher is executable. The sibling is made
 * with `mkdir`, so it is this install's own: a name another install holds, at the same millisecond or left by an
 * interrupted one, is never reused, and the next millisecond is tried, a bounded number of times. A rename that fails
 * because another container's complete tree landed first, between the check and the rename, ends as the check would
 * have: the own sibling is removed and the tree is used. An install that fails after making its sibling removes the
 * sibling and the unpack's stage beside it, and leaves alone every sibling it did not make.
 */
const TREE_FUNCTIONS: readonly string[] = [
  // A tree-only install unpacks only the archive whose hash the client gave, read right before the unpack.
  'archive_checked() {',
  '  [ "${ARCHIVE_CHECK:-}" = yes ] || return 0',
  '  [ -n "$ARCHIVE_SHA256" ] || return 1',
  '  [ "$(sha256sum <"$1" 2>/dev/null | cut -d " " -f 1)" = "$ARCHIVE_SHA256" ]',
  '}',
  // An archive unpacked by root keeps the owners and modes it names, so the tree is given to the installing user, closed
  // to writes by any other and open to reads and searches by every user (the containers of the shared volume run their
  // servers as different users) before it is named.
  'seal_tree() {',
  '  chown -R -h "$(id -u):$(id -g)" "$1" || return 1',
  '  find "$1" ! -type l -exec chmod go-w,a+rX {} + || return 1',
  '}',
  'ensure_install_link() {',
  '  if [ -L "$INSTALL_DIR" ]; then',
  '    if [ "$(readlink "$INSTALL_DIR")" = "$INSTALL_TREE" ]; then',
  '      fact server.installLink kept',
  '      return 0',
  '    fi',
  '    rm -f "$INSTALL_DIR"',
  '  elif [ -d "$INSTALL_DIR" ]; then',
  '    if [ -x "$INSTALL_DIR/$LAUNCHER" ]; then',
  '      fact server.installLink realFolder',
  '      return 0',
  '    fi',
  '    rm -rf "$INSTALL_DIR"',
  '  fi',
  '  LINK_ERROR=$(mkdir -p "$DATA_DIR/bin" 2>&1) || write_failed_leave "$DATA_DIR/bin" "$LINK_ERROR"',
  '  LINK_ERROR=$(ln -s "$INSTALL_TREE" "$INSTALL_DIR" 2>&1) || {',
  '    if [ -L "$INSTALL_DIR" ] && [ "$(readlink "$INSTALL_DIR")" = "$INSTALL_TREE" ]; then',
  '      fact server.installLink kept',
  '      return 0',
  '    fi',
  '    write_failed_leave "$INSTALL_DIR" "$LINK_ERROR"',
  '  }',
  '  fact server.installLink made',
  '}',
  'fill_tree_staging() {',
  '  unpack_into "$1" "$TREE_STAGING" || return 1',
  '  [ -x "$TREE_STAGING/$LAUNCHER" ] || return 1',
  '  [ "${TREE_SEALED:-}" != yes ] || seal_tree "$TREE_STAGING"',
  '}',
  'install_tree() {',
  '  TREE_SUFFIX=$STAGING_SUFFIX',
  '  TREE_TRIES=1',
  '  until mkdir "${INSTALL_TREE}_$TREE_SUFFIX" 2>/dev/null; do',
  `    [ "$TREE_TRIES" -lt ${String(SIBLING_TRIES)} ] || return 1`,
  '    TREE_TRIES=$((TREE_TRIES + 1))',
  '    TREE_SUFFIX=$((TREE_SUFFIX + 1))',
  '  done',
  '  TREE_STAGING=${INSTALL_TREE}_$TREE_SUFFIX',
  '  fill_tree_staging "$1" || {',
  '    rm -rf "$TREE_STAGING" "$TREE_STAGING.stage.$$"',
  '    return 1',
  '  }',
  '  if [ -x "$INSTALL_TREE/$LAUNCHER" ]; then',
  '    rm -rf "$TREE_STAGING"',
  '    return 0',
  '  fi',
  '  mv "$TREE_STAGING" "$INSTALL_TREE" || {',
  '    rm -rf "$TREE_STAGING"',
  '    [ -x "$INSTALL_TREE/$LAUNCHER" ]',
  '    return',
  '  }',
  '  rm -rf "${INSTALL_TREE:?}/${TREE_STAGING##*/}"',
  '  [ -x "$INSTALL_TREE/$LAUNCHER" ]',
  '}',
];

/** Whether a process id is a live process whose command line holds a folder, as the server under it does. */
const PROCESS_FUNCTIONS: readonly string[] = [
  'is_server_process() {',
  "  case $1 in ''|*[!0-9]*|0|1) return 1 ;; esac",
  '  kill -0 "$1" 2>/dev/null || return 1',
  '  if [ -r "/proc/$1/cmdline" ]; then',
  "    PROCESS_LINE=$(tr '\\0' ' ' <\"/proc/$1/cmdline\" 2>/dev/null)",
  '  else',
  '    PROCESS_LINE=$(ps -p "$1" -o args= 2>/dev/null)',
  '    if [ -z "$PROCESS_LINE" ]; then',
  '      PROCESS_LINE=$(ps -o pid= -o args= 2>/dev/null | sed -n "s/^ *$1 //p")',
  '    fi',
  '  fi',
  '  case $PROCESS_LINE in',
  '    *"$2"*) return 0 ;;',
  '  esac',
  '  return 1',
  '}',
];

/**
 * Whether a process belongs to a server tree under the folder its second argument names: the file it runs is under that
 * folder, or it is a POSIX shell running a script there, as a server's launcher does. The arguments of the command line
 * are read as fields, so that a program that only names a path under the folder, such as `tail -f` or an editor, is not
 * taken for a server.
 */
const SERVER_TREE_FUNCTIONS: readonly string[] = [
  'is_server_tree_process() {',
  "  case $1 in ''|*[!0-9]*|0|1) return 1 ;; esac",
  '  [ -r "/proc/$1/cmdline" ] || return 1',
  "  TREE_FIELDS=$(tr '\\0' '\\n' <\"/proc/$1/cmdline\" 2>/dev/null | head -n 2)",
  '  TREE_PROGRAM=$(printf \'%s\\n\' "$TREE_FIELDS" | sed -n 1p)',
  '  TREE_FIRST=$(printf \'%s\\n\' "$TREE_FIELDS" | sed -n 2p)',
  '  case $TREE_PROGRAM in',
  '    "$2"*) return 0 ;;',
  '  esac',
  '  case ${TREE_PROGRAM##*/} in',
  '    sh|bash|dash|ash)',
  '      case $TREE_FIRST in',
  '        "$2"*) return 0 ;;',
  '      esac',
  '      ;;',
  '  esac',
  '  return 1',
  '}',
];

/**
 * Stop the servers of the data folder: those of a direct install, whose process ids are recorded in it and whose command
 * lines hold `bin/`, and every process of a server tree, found by the file it runs being under `bin/` or `cli/servers/`.
 * The sweep reaches a server's extension host and file watcher, which outlive a main process that ended. A process that
 * is not a server, such as the CLI's `command-shell` and its supervisor, which run the CLI file, is left alone. A
 * `grep` over the processes' command lines picks the candidates, run by `find` in as few batches as the argument limit
 * allows. Whether `find` can do that is asked once, before the sweep: a `find` that cannot, or none, hands every command
 * line to one `grep` instead. What the `find` path prints is kept whatever its exit, since processes that end while it
 * walks make it exit non-zero. The sweep costs a handful of processes however many the host runs, and only the
 * candidates get the exact check.
 */
const STOP_FUNCTIONS: readonly string[] = [
  'stop_servers() {',
  '  for PID_FILE in "$DATA_DIR"/.*.pid; do',
  '    [ -f "$PID_FILE" ] || continue',
  '    SERVER_PID=$(cat "$PID_FILE" 2>/dev/null)',
  '    is_server_process "$SERVER_PID" "$DATA_DIR/bin/" || continue',
  '    if have pkill; then',
  '      pkill -P "$SERVER_PID" 2>/dev/null',
  '    fi',
  '    kill "$SERVER_PID" 2>/dev/null',
  '  done',
  '  if find /proc -mindepth 0 -maxdepth 0 -path /proc -exec true {} + 2>/dev/null; then',
  '    SERVER_CANDIDATES=$(find /proc -mindepth 2 -maxdepth 2 -path \'/proc/[0-9]*/cmdline\' -exec grep -alsF -e "$DATA_DIR/bin/" -e "$DATA_DIR/cli/servers/" {} + 2>/dev/null)',
  '  else',
  '    SERVER_CANDIDATES=$(grep -alsF -e "$DATA_DIR/bin/" -e "$DATA_DIR/cli/servers/" /proc/[0-9]*/cmdline 2>/dev/null)',
  '  fi',
  '  for PROC_FILE in $SERVER_CANDIDATES; do',
  '    PROC_DIR=${PROC_FILE%/cmdline}',
  '    SERVER_PID=${PROC_DIR#/proc/}',
  '    [ "$SERVER_PID" != "$$" ] || continue',
  '    is_server_tree_process "$SERVER_PID" "$DATA_DIR/bin/" ||',
  '      is_server_tree_process "$SERVER_PID" "$DATA_DIR/cli/servers/" ||',
  '      continue',
  '    if have pkill; then',
  '      pkill -P "$SERVER_PID" 2>/dev/null',
  '    fi',
  '    kill "$SERVER_PID" 2>/dev/null',
  '  done',
  '}',
];

/** The kind of a folder under `bin/`: a 40-character commit, a `<commit>-<suffix>` leftover, or something else. */
const FOLDER_KIND_FUNCTIONS: readonly string[] = [
  'folder_kind() {',
  '  HEAD_PART=$(printf \'%s\' "$1" | cut -c1-40)',
  '  case $HEAD_PART in',
  '    *[!0-9a-f]*) echo other; return ;;',
  '  esac',
  '  if [ "${#HEAD_PART}" != 40 ]; then',
  '    echo other',
  '  elif [ "${#1}" = 40 ]; then',
  '    echo commit',
  '  else',
  '    case $1 in',
  '      "$HEAD_PART"-*) echo leftover ;;',
  '      *) echo other ;;',
  '    esac',
  '  fi',
  '}',
  'remove_install() {',
  '  if lock_take "$1"; then',
  '    rm -rf "${DATA_DIR:?}/bin/$1" "$DATA_DIR/.$1.log" "$DATA_DIR/.$1.pid" "$DATA_DIR/.$1.token" "$DATA_DIR/.$1.socket.log" "$DATA_DIR/.$1.socket.pid" "$DATA_DIR/.$1.socket.token"',
  '    lock_release',
  '  fi',
  '}',
];

/**
 * Makes the unpacked server's `product.json` name the client's commit, so that the server answers the handshake the
 * client expects: a server from an earlier release keeps its own commit otherwise. The file is edited through a
 * temporary file, because BSD `sed` has no `-i`. An equal commit leaves the file untouched; a file with no commit of
 * 40 lowercase hex digits is a failure.
 */
const IDENTITY_FUNCTIONS: readonly string[] = [
  'rewrite_identity() {',
  '  IDENTITY_FILE=$1/product.json',
  '  [ -f "$IDENTITY_FILE" ] || return 1',
  `  IDENTITY_OLD=$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\\([0-9a-f]\\{40\\}\\)".*/\\1/p' "$IDENTITY_FILE" </dev/null | head -n 1)`,
  '  [ -n "$IDENTITY_OLD" ] || return 1',
  '  [ "$IDENTITY_OLD" != "$COMMIT" ] || return 0',
  '  IDENTITY_TEMP=$IDENTITY_FILE.identity.$$',
  `  if sed 's/\\("commit"[[:space:]]*:[[:space:]]*"\\)'"$IDENTITY_OLD"'"/\\1'"$COMMIT"'"/' "$IDENTITY_FILE" >"$IDENTITY_TEMP" && mv -f "$IDENTITY_TEMP" "$IDENTITY_FILE"; then`,
  '    fact server.identityFrom "$IDENTITY_OLD"',
  '    fact server.identityTo "$COMMIT"',
  '    return 0',
  '  fi',
  '  rm -f "$IDENTITY_TEMP"',
  '  return 1',
  '}',
];

/** Ends the script with a status after releasing the lock it holds. */
const LEAVE_FUNCTIONS: readonly string[] = [
  'leave() {',
  '  lock_release',
  '  finish "$1"',
  '}',
];

/** The text of each function role in the POSIX script. */
export const POSIX_FUNCTIONS: Readonly<
  Record<FunctionRole, readonly string[]>
> = {
  common: COMMON_FUNCTIONS,
  environment: ENVIRONMENT_FUNCTIONS,
  lock: LOCK_FUNCTIONS,
  busybox: BUSYBOX_FUNCTIONS,
  fetch: FETCH_FUNCTIONS,
  unpack: UNPACK_FUNCTIONS,
  identity: IDENTITY_FUNCTIONS,
  leave: LEAVE_FUNCTIONS,
  process: PROCESS_FUNCTIONS,
  secretToken: [],
  serverTree: SERVER_TREE_FUNCTIONS,
  stop: STOP_FUNCTIONS,
  cliStart: CLI_FUNCTIONS,
  folderKind: FOLDER_KIND_FUNCTIONS,
  tree: TREE_FUNCTIONS,
};
