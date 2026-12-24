/**
 * @fileoverview The POSIX `sh` script of each bootstrap step: the guard, the parameter block, the helper functions its
 * roles name, and the step's body, which ends in the result block.
 */

import {MANUAL_BOOTSTRAP_ARCHIVE} from 'lib-product';
import {
  CVE_LINE,
  NO_FREE_PORT_PREFIX,
  POSIX_FUNCTIONS,
  READY_LINE,
  shellQuote,
} from './posix-functions.ts';
import {LAUNCHING_LINE} from './result-block.ts';
import {
  type BootstrapRequest,
  parameterValuesOf,
  rolesOf,
  type ScriptParameters,
  type StartParameters,
  startWordsOf,
  type StepwiseAction,
} from './steps.ts';

/**
 * The `set --` line that holds the server's start options: each option and value as one single-quoted word, and the
 * two file variables as words the script expands.
 */
function startOptions(start: StartParameters): string {
  const words = startWordsOf(start).map(word =>
    'text' in word ? shellQuote(word.text) : `"$${word.variable}"`,
  );
  return `set -- ${words.join(' ')}`;
}

/** The output of a launched server: its log file, and none of the script's own descriptors. */
const LAUNCH_REDIRECTS = '</dev/null >"$LOG_FILE" 2>&1 3>&- 8>&- 9>&- &';

/**
 * The lines that launch the server in the background. With `newSession` it runs under `setsid` when the host has it,
 * so the end of the session that started it sends it no hangup; node resets an inherited ignore of that signal. The
 * script has no job control, so the background job is no group leader: `setsid` runs the launcher without a fork, and
 * `$!` stays the server's process id.
 */
function launchLines(start: StartParameters): string[] {
  const launch = `nohup "$INSTALL_DIR/$LAUNCHER" "$@" ${LAUNCH_REDIRECTS}`;
  if (start.newSession !== true) {
    return [`  ${launch}`];
  }
  return [
    '  if command -v setsid >/dev/null 2>&1; then',
    '    fact server.newSession setsid',
    `    nohup setsid "$INSTALL_DIR/$LAUNCHER" "$@" ${LAUNCH_REDIRECTS}`,
    '  else',
    '    fact server.newSession missing',
    `    ${launch}`,
    '  fi',
  ];
}

const GUARD: readonly string[] = [
  'if [ -n "${ZSH_VERSION:-}" ]; then',
  '  emulate sh',
  'fi',
];

const PROBE_BODY: readonly string[] = [
  'fact host.tmp "${TMPDIR:-/tmp}"',
  'fact host.home "${HOME:-}"',
  'OS_NAME=$(uname -s 2>/dev/null)',
  'case $OS_NAME in',
  '  Linux) HOST_OS=linux ;;',
  '  Darwin) HOST_OS=darwin ;;',
  '  *)',
  '    fact host.os "$OS_NAME"',
  '    finish UnsupportedPlatform',
  '    ;;',
  'esac',
  'fact host.os "$HOST_OS"',
  'MACHINE=$(uname -m 2>/dev/null)',
  'case $MACHINE in',
  '  x86_64) HOST_ARCH=x64 ;;',
  '  aarch64 | arm64) HOST_ARCH=arm64 ;;',
  '  armv7l | armv8l) HOST_ARCH=armhf ;;',
  '  ppc64le) HOST_ARCH=ppc64le ;;',
  '  riscv64) HOST_ARCH=riscv64 ;;',
  '  loongarch64) HOST_ARCH=loong64 ;;',
  '  s390x) HOST_ARCH=s390x ;;',
  '  *)',
  '    fact host.arch "$MACHINE"',
  '    finish UnsupportedArch',
  '    ;;',
  'esac',
  'fact host.arch "$HOST_ARCH"',
  'HOST_LIBC=unknown',
  'if [ "$HOST_OS" = linux ]; then',
  '  for LOADER in /lib/ld-musl-* /usr/lib/ld-musl-*; do',
  '    [ ! -e "$LOADER" ] || HOST_LIBC=musl',
  '  done',
  '  if [ "$HOST_LIBC" = unknown ] && have getconf && getconf GNU_LIBC_VERSION >/dev/null 2>&1; then',
  '    HOST_LIBC=glibc',
  '  fi',
  'fi',
  'fact host.libc "$HOST_LIBC"',
  'fact host.kernel "$(uname -r 2>/dev/null)"',
  'RELEASE_ID=$(. /etc/os-release >/dev/null 2>&1 </dev/null; echo "${ID:-}")',
  'fact host.release "${RELEASE_ID:-$OS_NAME}"',
  'PRETTY_NAME_TEXT=$(. /etc/os-release >/dev/null 2>&1 </dev/null; echo "${PRETTY_NAME:-}")',
  'fact host.prettyName "$PRETTY_NAME_TEXT"',
  'for TOOL in wget curl tar unzip flock gzip; do',
  '  if have "$TOOL"; then',
  '    fact "host.tool.$TOOL" yes',
  '  else',
  '    fact "host.tool.$TOOL" no',
  '  fi',
  'done',
  'if have wget && wget_is_busybox; then',
  '  fact host.wgetBusybox yes',
  'else',
  '  fact host.wgetBusybox no',
  'fi',
  'fact host.shell "${SHELL:-}"',
  'fact host.sshAuthSock "${SSH_AUTH_SOCK:-}"',
  'fact host.display "${DISPLAY:-}"',
  'fact server.installDir "$INSTALL_DIR"',
  'if [ -x "$INSTALL_DIR/$LAUNCHER" ]; then',
  '  fact server.installed yes',
  'else',
  '  fact server.installed no',
  'fi',
];

/** What the probe adds when the server installs into a tree: whether the tree is complete. */
const PROBE_TREE_BODY: readonly string[] = [
  'if [ -x "$INSTALL_TREE/$LAUNCHER" ]; then',
  '  fact server.treeComplete yes',
  'else',
  '  fact server.treeComplete no',
  'fi',
];

function probeBody(installTree: string): readonly string[] {
  return [
    ...PROBE_BODY,
    ...(installTree === '' ? [] : PROBE_TREE_BODY),
    'finish Ok',
  ];
}

/**
 * A manual bootstrap's archive goes into the install folder under the host lock, under its fixed name with its marker
 * file, by a rename of the copy (or a copy and a rename of a file the host reads in place), and is unpacked from
 * there only while the marker is present. A failed unpack leaves the archive and drops the marker; a good one removes
 * both.
 */
const BOOTSTRAP_INTO_INSTALL_LINES: readonly string[] = [
  'if [ "$ARCHIVE_INTO_INSTALL" = yes ] && [ -n "$ARCHIVE_PATH" ]; then',
  `  BOOTSTRAP_ARCHIVE=$INSTALL_DIR/${MANUAL_BOOTSTRAP_ARCHIVE}`,
  '  rm -f "$BOOTSTRAP_ARCHIVE.done"',
  '  if [ "$ARCHIVE_REMOVE" = yes ]; then',
  '    mv -f "$ARCHIVE_PATH" "$BOOTSTRAP_ARCHIVE" || { unpack_step stage; leave_unpack_failed; }',
  '  else',
  '    cp "$ARCHIVE_PATH" "$BOOTSTRAP_ARCHIVE.part.$$" && mv -f "$BOOTSTRAP_ARCHIVE.part.$$" "$BOOTSTRAP_ARCHIVE" || { unpack_step stage; leave_unpack_failed; }',
  '  fi',
  '  printf \'complete\\n\' >"$BOOTSTRAP_ARCHIVE.done" || { unpack_step stage; leave_unpack_failed; }',
  '  ARCHIVE_PATH=$BOOTSTRAP_ARCHIVE',
  '  ARCHIVE_REMOVE=no',
  '  [ -f "$BOOTSTRAP_ARCHIVE.done" ] || { unpack_step stage; leave_unpack_failed; }',
  'fi',
];

const INSTALL_BODY: readonly string[] = [
  'UNPACK_FOLDER=$DATA_DIR/bin',
  'STARTED_AT=$(now_seconds)',
  '[ -n "$DATA_ROOT" ] || finish CreateInstallDirFailed',
  'MKDIR_ERROR=$(mkdir -p "$DATA_DIR" 2>&1) || write_failed "$DATA_DIR" "$MKDIR_ERROR"',
  'if [ ! -x "$INSTALL_DIR/$LAUNCHER" ] && [ -z "$ARCHIVE_PATH" ]; then',
  '  have_downloader || finish NoDownloaderAvailable',
  'fi',
  'MKDIR_ERROR=$(mkdir -p "$INSTALL_DIR" 2>&1) || write_failed "$INSTALL_DIR" "$MKDIR_ERROR"',
  'leave_if_installed() {',
  '  if [ -x "$INSTALL_DIR/$LAUNCHER" ]; then',
  '    fact server.installDir "$INSTALL_DIR"',
  '    leave Ok',
  '  fi',
  '}',
  // The lock is for writing: an installed server needs none, and an install repeats the check under the lock.
  'leave_if_installed',
  'take_lock_or_finish "$COMMIT"',
  'leave_if_installed',
  ...BOOTSTRAP_INTO_INSTALL_LINES,
  'if [ -n "$ARCHIVE_PATH" ]; then',
  '  ARCHIVE=$ARCHIVE_PATH',
  'else',
  '  prepare_environment',
  '  have_downloader || leave NoDownloaderAvailable',
  '  ARCHIVE=$INSTALL_DIR/.archive.$$',
  '  fetch_archive "$ARCHIVE_URL" "$ARCHIVE" || leave ServerDownloadFailed',
  'fi',
  'DOWNLOADED_AT=$(now_seconds)',
  'if alpine_missing_library; then',
  '  [ -n "$ARCHIVE_PATH" ] || rm -f "$ARCHIVE"',
  '  leave LinuxPrereqs',
  'fi',
  'unpack_into "$ARCHIVE" "$INSTALL_DIR" || UNPACK_FAILED=yes',
  'if [ -n "${BOOTSTRAP_ARCHIVE:-}" ]; then',
  '  rm -f "$BOOTSTRAP_ARCHIVE.done"',
  '  [ -n "${UNPACK_FAILED:-}" ] || rm -f "$BOOTSTRAP_ARCHIVE"',
  'fi',
  '[ -n "$ARCHIVE_PATH" ] || rm -f "$ARCHIVE"',
  '[ -z "${UNPACK_FAILED:-}" ] || leave_unpack_failed',
  '[ -x "$INSTALL_DIR/$LAUNCHER" ] || { unpack_step launcherMissing; leave_unpack_failed; }',
  'rewrite_identity "$INSTALL_DIR" || { unpack_step identity; leave_unpack_failed; }',
  'fact server.installDir "$INSTALL_DIR"',
  'fact timing.download "$(( ( DOWNLOADED_AT - STARTED_AT ) * 1000 ))"',
  'fact timing.install "$(elapsed_milliseconds "$DOWNLOADED_AT")"',
  'leave Ok',
];

/** The tree's install under the lock: a complete tree is not touched, and an incomplete one is fetched and unpacked. */
const TREE_INSTALL_LINES: readonly string[] = [
  'if [ -x "$INSTALL_TREE/$LAUNCHER" ]; then',
  '  fact server.treeInstalled no',
  'else',
  '  prepare_environment',
  '  if [ -n "$ARCHIVE_PATH" ]; then',
  '    ARCHIVE=$ARCHIVE_PATH',
  '  else',
  '    have_downloader || leave NoDownloaderAvailable',
  '    ARCHIVE=${INSTALL_TREE}_$STAGING_SUFFIX.archive.$$',
  '    fetch_archive "$ARCHIVE_URL" "$ARCHIVE" || leave ServerDownloadFailed',
  '  fi',
  '  DOWNLOADED_AT=$(now_seconds)',
  '  archive_checked "$ARCHIVE" && install_tree "$ARCHIVE" || UNPACK_FAILED=yes',
  '  [ -n "$ARCHIVE_PATH" ] || rm -f "$ARCHIVE"',
  '  [ -z "${UNPACK_FAILED:-}" ] || leave_unpack_failed',
  '  rewrite_identity "$INSTALL_TREE" || { unpack_step identity; leave_unpack_failed; }',
  '  fact server.treeInstalled yes',
  '  fact timing.download "$(( ( DOWNLOADED_AT - STARTED_AT ) * 1000 ))"',
  '  fact timing.install "$(elapsed_milliseconds "$DOWNLOADED_AT")"',
  'fi',
];

/**
 * The install into a tree: the lock is the container's own, in the temporary folder; a complete tree is not
 * touched, and the link `bin/<commit>` is made whether the tree was installed now or by another container.
 */
const INSTALL_TREE_BODY: readonly string[] = [
  'UNPACK_FOLDER=${INSTALL_TREE%/*}',
  'STARTED_AT=$(now_seconds)',
  '[ -n "$DATA_ROOT" ] || finish CreateInstallDirFailed',
  'MKDIR_ERROR=$(mkdir -p "$DATA_DIR/bin" "${INSTALL_TREE%/*}" 2>&1) || write_failed "$DATA_DIR/bin" "$MKDIR_ERROR"',
  'take_lock_or_finish "$COMMIT"',
  ...TREE_INSTALL_LINES,
  'ensure_install_link',
  '[ -x "$INSTALL_DIR/$LAUNCHER" ] || { unpack_step link; leave_unpack_failed; }',
  'fact server.installDir "$INSTALL_DIR"',
  'leave Ok',
];

/**
 * The install of the tree alone: its lock is in the temporary folder and no data folder or link is made, so no home is
 * written; the archive is unpacked only when it has the hash the client gave, and the tree is sealed before it is named.
 */
function installTreeOnlyBody(archiveSha256: string): readonly string[] {
  return [
    'UNPACK_FOLDER=${INSTALL_TREE%/*}',
    'STARTED_AT=$(now_seconds)',
    'LOCK_IN_TEMPORARY=yes',
    'TREE_SEALED=yes',
    'ARCHIVE_CHECK=yes',
    `ARCHIVE_SHA256=${shellQuote(archiveSha256)}`,
    'MKDIR_ERROR=$(mkdir -p "${INSTALL_TREE%/*}" 2>&1) || write_failed "${INSTALL_TREE%/*}" "$MKDIR_ERROR"',
    'take_lock_or_finish "$COMMIT"',
    ...TREE_INSTALL_LINES,
    'fact server.installDir "$INSTALL_TREE"',
    'leave Ok',
  ];
}

const INSTALL_CLI_BODY: readonly string[] = [
  'clear_staging() {',
  '  rm -rf "$CLI_STAGING" "$CLI_STAGING".stage.*',
  '  rmdir "$DATA_DIR/cli-bin" 2>/dev/null',
  '}',
  'STARTED_AT=$(now_seconds)',
  '[ -n "$DATA_ROOT" ] && [ -n "$CLI_NAME" ] || finish CreateInstallDirFailed',
  'MKDIR_ERROR=$(mkdir -p "$DATA_DIR" 2>&1) || write_failed "$DATA_DIR" "$MKDIR_ERROR"',
  'if [ -x "$CLI_FILE" ]; then',
  '  fact cli.path "$CLI_FILE"',
  '  leave Ok',
  'fi',
  'MKDIR_ERROR=$(mkdir -p "$CLI_STAGING" 2>&1) || write_failed_leave "$CLI_STAGING" "$MKDIR_ERROR"',
  'prepare_environment',
  'if [ -n "$ARCHIVE_PATH" ]; then',
  '  ARCHIVE=$ARCHIVE_PATH',
  'else',
  '  have_downloader || { clear_staging; leave NoDownloaderAvailable; }',
  '  ARCHIVE=$CLI_STAGING.archive.$$',
  '  FETCH_PROGRESS=yes',
  '  fetch_archive "$ARCHIVE_URL" "$ARCHIVE" || { rm -f "$ARCHIVE"; clear_staging; leave ServerDownloadFailed; }',
  'fi',
  'DOWNLOADED_AT=$(now_seconds)',
  'unpack_into "$ARCHIVE" "$CLI_STAGING" || UNPACK_FAILED=yes',
  '[ -n "$ARCHIVE_PATH" ] || rm -f "$ARCHIVE"',
  'if [ -n "${UNPACK_FAILED:-}" ]; then',
  '  clear_staging',
  '  leave_unpack_failed',
  'fi',
  'if [ ! -f "$CLI_STAGING/$LAUNCHER" ]; then',
  '  clear_staging',
  '  leave UnpackFailed',
  'fi',
  'if [ -x "$CLI_FILE" ]; then',
  '  clear_staging',
  '  fact cli.path "$CLI_FILE"',
  '  leave Ok',
  'fi',
  'chmod +x "$CLI_STAGING/$LAUNCHER" && mv "$CLI_STAGING/$LAUNCHER" "$CLI_FILE" || { clear_staging; leave UnpackFailed; }',
  'clear_staging',
  'fact cli.path "$CLI_FILE"',
  'fact timing.download "$(( ( DOWNLOADED_AT - STARTED_AT ) * 1000 ))"',
  'fact timing.install "$(elapsed_milliseconds "$DOWNLOADED_AT")"',
  'leave Ok',
];

/**
 * The check of the host's connection token file: a regular file, not a link, that only its owner can read or write,
 * holding 1 to 128 characters of the server's token form.
 */
const CONNECTION_TOKEN_CHECK: readonly string[] = [
  'connection_token_usable() {',
  '  [ -f "$1" ] && [ ! -L "$1" ] || return 1',
  '  case $(ls -ln "$1" 2>/dev/null) in -rw-------*|-r--------*) ;; *) return 1 ;; esac',
  '  TOKEN_TEXT=$(cat "$1" 2>/dev/null) || return 1',
  "  case $TOKEN_TEXT in ''|*[!0-9A-Za-z_-]*) return 1 ;; esac",
  '  [ "${#TOKEN_TEXT}" -le 128 ]',
  '}',
];

const START_CLI_BODY: readonly string[] = [
  ...CONNECTION_TOKEN_CHECK,
  '[ -x "$CLI_FILE" ] || finish ServerFailedToStart',
  '[ -n "${VSCODE_CLI_REQUIRE_TOKEN:-}" ] || { fact cli.tokenMissing yes; finish ServerFailedToStart; }',
  'TOKEN_FILE=$CLI_DATA/connection-token',
  '(umask 077; mkdir -p "$CLI_DATA") || finish ServerFailedToStart',
  'if [ ! -e "$TOKEN_FILE" ] && [ ! -L "$TOKEN_FILE" ]; then',
  '  TOKEN_TEMPORARY=$TOKEN_FILE.$$',
  '  (umask 077; tr -dc \'A-Za-z0-9\' </dev/urandom | head -c 32 >"$TOKEN_TEMPORARY")',
  '  TOKEN_LENGTH=$(wc -c <"$TOKEN_TEMPORARY" 2>/dev/null)',
  '  [ "$((TOKEN_LENGTH + 0))" -eq 32 ] && ln "$TOKEN_TEMPORARY" "$TOKEN_FILE" 2>/dev/null',
  '  rm -f "$TOKEN_TEMPORARY"',
  'fi',
  '[ -e "$TOKEN_FILE" ] || [ -L "$TOKEN_FILE" ] || finish ServerFailedToStart',
  '{ set +x; } 2>/dev/null',
  'connection_token_usable "$TOKEN_FILE" || { fact cli.tokenInvalid yes; finish ServerFailedToStart; }',
  'fact cli.connectionToken "$(cat "$TOKEN_FILE")"',
  'LOG_FILE=$DATA_DIR/.cli.$COMMIT.log',
  '(umask 077; printf \'\' >"$LOG_FILE") || finish ServerFailedToStart',
  'nohup "$CLI_FILE" command-shell --on-host 127.0.0.1 --on-port 0 --cli-data-dir "$CLI_DATA" --parent-process-id "$PPID" </dev/null >"$LOG_FILE" 2>&1 3>&- 9>&- &',
  'CLI_PID=$!',
  'if sleep 0.2 2>/dev/null; then TICK=0.2; TICKS=$((READY_SECONDS * 5)); else TICK=1; TICKS=$READY_SECONDS; fi',
  'WAITED=0',
  'while [ "$WAITED" -lt "$TICKS" ]; do',
  '  CLI_PORT=$(cli_ready_port)',
  '  if [ -n "$CLI_PORT" ]; then',
  '    fact cli.port "$CLI_PORT"',
  '    fact cli.pid "$CLI_PID"',
  '    fact cli.log "$LOG_FILE"',
  '    finish Ok',
  '  fi',
  '  kill -0 "$CLI_PID" 2>/dev/null || finish ServerFailedToStart',
  '  sleep "$TICK"',
  '  WAITED=$((WAITED + 1))',
  'done',
  'kill "$CLI_PID" 2>/dev/null',
  'finish ServerFailedToStart',
];

const STEPWISE_BODIES: Readonly<Record<StepwiseAction, readonly string[]>> = {
  prepare: [
    '[ -n "$DATA_ROOT" ] || finish CreateInstallDirFailed',
    'STAGING=$DATA_DIR/bin/$COMMIT-$STAGING_SUFFIX',
    'MKDIR_ERROR=$(mkdir -p "$STAGING" 2>&1) || write_failed "$STAGING" "$MKDIR_ERROR"',
    'fact server.stagingDir "$STAGING"',
    'finish Ok',
  ],
  unpack: [
    'STAGING=$DATA_DIR/bin/$COMMIT-$STAGING_SUFFIX',
    'UNPACK_FOLDER=${STAGING%/*}',
    'cat >"$STAGING.archive" || { unpack_step stage; finish_unpack_failed; }',
    'if alpine_missing_library; then',
    '  rm -f "$STAGING.archive"',
    '  finish LinuxPrereqs',
    'fi',
    'unpack_into "$STAGING.archive" "$STAGING" || UNPACK_FAILED=yes',
    'rm -f "$STAGING.archive"',
    '[ -z "${UNPACK_FAILED:-}" ] || finish_unpack_failed',
    '[ -x "$STAGING/$LAUNCHER" ] || { unpack_step launcherMissing; finish_unpack_failed; }',
    'rewrite_identity "$STAGING" || { unpack_step identity; finish_unpack_failed; }',
    'finish Ok',
  ],
  activate: [
    'STAGING=$DATA_DIR/bin/$COMMIT-$STAGING_SUFFIX',
    'UNPACK_FOLDER=${STAGING%/*}',
    'if [ -x "$INSTALL_DIR/$LAUNCHER" ]; then',
    '  rm -rf "$STAGING"',
    '  fact server.installDir "$INSTALL_DIR"',
    '  finish Ok',
    'fi',
    '[ -x "$STAGING/$LAUNCHER" ] || { unpack_step launcherMissing; finish_unpack_failed; }',
    'ASIDE=$INSTALL_DIR.old.$$',
    'if [ -d "$INSTALL_DIR" ]; then',
    '  mv "$INSTALL_DIR" "$ASIDE" || { unpack_step rename; finish_unpack_failed; }',
    'fi',
    'if ! mv "$STAGING" "$INSTALL_DIR"; then',
    '  [ ! -d "$ASIDE" ] || mv "$ASIDE" "$INSTALL_DIR"',
    '  { unpack_step rename; finish_unpack_failed; }',
    'fi',
    'rm -rf "${ASIDE:?}"',
    'fact server.installDir "$INSTALL_DIR"',
    'finish Ok',
  ],
};

/**
 * What a launch does first under the `bundledHelper` policy: it runs the server's own requirements helper through `sh`.
 * Exit 99 is `LinuxPrereqs`, with the helper's output as facts inside the result block (ADR-0010 rule 1): up to 20 lines
 * of 500 characters, read from a here-document so that the loop runs in the script's own shell. Any other exit
 * launches the server. A server with no helper is not checked, and the fact says so. The lines of the here-document
 * start in the first column, because its end marker must.
 */
const REQUIREMENTS_HELPER_LINES: readonly string[] = [
  'if [ "$REQUIREMENTS_HELPER" = yes ]; then',
  '  REQUIREMENTS_SCRIPT=$INSTALL_DIR/bin/helpers/check-requirements.sh',
  '  if [ -f "$REQUIREMENTS_SCRIPT" ]; then',
  '    REQUIREMENTS_STATUS=0',
  '    REQUIREMENTS_OUTPUT=$(sh "$REQUIREMENTS_SCRIPT" 2>&1) || REQUIREMENTS_STATUS=$?',
  '    if [ "$REQUIREMENTS_STATUS" = 99 ]; then',
  '      REQUIREMENTS_LINE=0',
  '      if [ -n "$REQUIREMENTS_OUTPUT" ]; then',
  '        while IFS= read -r REQUIREMENTS_TEXT; do',
  '          [ "$REQUIREMENTS_LINE" -lt 20 ] || break',
  '          REQUIREMENTS_LINE=$((REQUIREMENTS_LINE + 1))',
  "          REQUIREMENTS_TEXT=$(printf '%s' \"$REQUIREMENTS_TEXT\" | tr -d '\\r' | cut -c1-500)",
  '          fact "server.prerequisites.$REQUIREMENTS_LINE" "$REQUIREMENTS_TEXT"',
  '        done <<REQUIREMENTS_END',
  '$REQUIREMENTS_OUTPUT',
  'REQUIREMENTS_END',
  '      fi',
  '      leave LinuxPrereqs',
  '    fi',
  '  else',
  '    fact server.prerequisitesHelper missing',
  '  fi',
  'fi',
];

function startBody(start: StartParameters, installTree: string): string[] {
  return [
    'if [ "$SOCKET_MODE" = yes ]; then KIND_PREFIX=$BOOT_PREFIX.socket; else KIND_PREFIX=$BOOT_PREFIX; fi',
    'PID_FILE=$KIND_PREFIX.pid',
    'LOG_FILE=$KIND_PREFIX.log',
    'TOKEN_FILE=$KIND_PREFIX.token',
    'STARTED_AT=$(now_seconds)',
    'ready_port() {',
    '  if [ "$SOCKET_MODE" = yes ]; then',
    `    sed -n 's/^${READY_LINE} \\(\\/[^ ]*\\)$/\\1/p' "$LOG_FILE" 2>/dev/null | tail -n 1`,
    '  else',
    `    sed -n 's/^${READY_LINE} \\([0-9][0-9]*\\)$/\\1/p' "$LOG_FILE" 2>/dev/null | tail -n 1`,
    '  fi',
    '}',
    'cve_terminated() {',
    `  grep -q '^${CVE_LINE}$' "$LOG_FILE" 2>/dev/null`,
    '}',
    'start_failed() {',
    `  if grep -q '^${NO_FREE_PORT_PREFIX}' "$LOG_FILE" 2>/dev/null; then`,
    '    fact server.failure noFreePort',
    '  elif cve_terminated; then',
    '    fact server.failure cveTerminated',
    '  fi',
    '  leave ServerFailedToStart',
    '}',
    'started() {',
    '  [ -s "$TOKEN_FILE" ] || start_failed',
    '  case $SOCKET_MODE:$1 in',
    '    yes:/*) fact server.socketPath "$1" ;;',
    '    no:*[!0-9]*|no:|no:0*) start_failed ;;',
    '    no:*) fact server.port "$1" ;;',
    '    *) start_failed ;;',
    '  esac',
    '  fact server.pid "$2"',
    '  { set +x; } 2>/dev/null',
    '  fact server.token "$(cat "$TOKEN_FILE" 2>/dev/null)"',
    '  fact server.log "$LOG_FILE"',
    '  if [ "$LAUNCHED" = yes ]; then',
    '    fact server.reused no',
    '  else',
    '    fact server.reused yes',
    '  fi',
    '  fact host.kernel "$(uname -r 2>/dev/null)"',
    '  fact timing.start "$(elapsed_milliseconds "$STARTED_AT")"',
    '  leave Ok',
    '}',
    ...(installTree === '' ? [] : ['ensure_install_link']),
    '[ -x "$INSTALL_DIR/$LAUNCHER" ] || finish ServerFailedToStart',
    'RUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)',
    // The lock is for launching: a live server is reused without it, and a launch repeats the check under the lock.
    'if ! is_server_process "$RUNNING_PID" "$INSTALL_DIR"; then',
    '  take_start_lock_or_finish',
    '  RUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)',
    'fi',
    'if is_server_process "$RUNNING_PID" "$INSTALL_DIR"; then',
    '  SERVER_PID=$RUNNING_PID',
    '  LAUNCHED=no',
    'else',
    '  prepare_environment',
    ...REQUIREMENTS_HELPER_LINES,
    '  if [ ! -s "$TOKEN_FILE" ]; then',
    '    WRITE_ERROR=$( (umask 077; tr -dc \'A-Za-z0-9\' </dev/urandom | head -c 32 >"$TOKEN_FILE") 2>&1 )',
    '  fi',
    '  [ -s "$TOKEN_FILE" ] || write_failed_leave "$TOKEN_FILE" "${WRITE_ERROR:-the token file is empty}"',
    '  if [ "$SOCKET_MODE" = yes ]; then',
    "    SOCKET_HEX=$(tr -dc 'a-f0-9' </dev/urandom | head -c 32)",
    "    SOCKET_VARIANT=$(tr -dc '89ab' </dev/urandom | head -c 1)",
    `    SOCKET_NAME=$(printf '%s' "$SOCKET_HEX" | sed "s/^\\(........\\)\\(....\\).\\(...\\).\\(...\\)\\(............\\)$/\\1-\\2-4\\3-$SOCKET_VARIANT\\4-\\5/")`,
    "    TAB=$(printf '\\t')",
    "    NEWLINE='",
    "'",
    '    if [ -z "${TMPDIR+set}" ]; then',
    '      SOCKET_FOLDER=/tmp',
    '    else',
    '      case $TMPDIR in',
    "        '') SOCKET_FOLDER=/tmp; fact server.socketFolderFallback empty ;;",
    '        *" "*|*"$TAB"*|*"$NEWLINE"*) SOCKET_FOLDER=/tmp; fact server.socketFolderFallback whiteSpace ;;',
    '        /*) if [ -d "$TMPDIR" ] && [ -w "$TMPDIR" ]; then',
    '             SOCKET_FOLDER=$TMPDIR',
    '           else',
    '             SOCKET_FOLDER=/tmp; fact server.socketFolderFallback unusable',
    '           fi ;;',
    '        *) SOCKET_FOLDER=/tmp; fact server.socketFolderFallback relative ;;',
    '      esac',
    '    fi',
    '    SOCKET_FILE="$SOCKET_FOLDER/code-$SOCKET_NAME"',
    '  fi',
    `  ${startOptions(start)}`,
    '  WRITE_ERROR=$( (umask 077; printf \'\' >"$LOG_FILE") 2>&1 ) || write_failed_leave "$LOG_FILE" "$WRITE_ERROR"',
    `  printf '%s\\n' ${shellQuote(LAUNCHING_LINE)}`,
    '  fact server.launching yes',
    ...launchLines(start),
    '  SERVER_PID=$!',
    '  WRITE_ERROR=$( { echo "$SERVER_PID" >"$PID_FILE"; } 2>&1 ) || { kill "$SERVER_PID" 2>/dev/null; write_failed_leave "$PID_FILE" "$WRITE_ERROR"; }',
    '  LAUNCHED=yes',
    'fi',
    'if sleep 0.2 2>/dev/null; then TICK=0.2; TICKS=$((READY_SECONDS * 5)); else TICK=1; TICKS=$READY_SECONDS; fi',
    'WAITED=0',
    'while [ "$WAITED" -lt "$TICKS" ]; do',
    '  SERVER_PORT_READ=$(ready_port)',
    '  [ -z "$SERVER_PORT_READ" ] || started "$SERVER_PORT_READ" "$SERVER_PID"',
    '  if ! kill -0 "$SERVER_PID" 2>/dev/null; then',
    '    [ "$LAUNCHED" = yes ] || start_failed',
    '    ! cve_terminated || start_failed',
    '  fi',
    '  sleep "$TICK"',
    '  WAITED=$((WAITED + 1))',
    'done',
    'start_failed',
  ];
}

/**
 * Installs each extension with the installed server's own command line, one after the other, and reports one answer
 * per extension: `server.extension.<position>.status` is `installed` or `failed`, and `message` is the last line the
 * command printed. A failure of one extension never stops the others, and the step itself ends `Ok`.
 */
function installExtensionsBody(start: StartParameters): string[] {
  const words = start.extensions.map(extension => shellQuote(extension));
  return [
    '[ -x "$INSTALL_DIR/$LAUNCHER" ] || finish ServerFailedToStart',
    'prepare_environment',
    `set -- ${words.join(' ')}`,
    'POSITION=0',
    'EXTENSION_LOG=$BOOT_PREFIX.extension.$$',
    'for EXTENSION in "$@"; do',
    '  if "$INSTALL_DIR/$LAUNCHER" --install-extension "$EXTENSION" </dev/null >"$EXTENSION_LOG" 2>&1; then',
    '    EXTENSION_STATUS=installed',
    '  else',
    '    EXTENSION_STATUS=failed',
    '  fi',
    '  fact "server.extension.$POSITION.status" "$EXTENSION_STATUS"',
    '  fact "server.extension.$POSITION.message" "$(tail -n 1 "$EXTENSION_LOG" 2>/dev/null | cut -c1-300)"',
    '  POSITION=$((POSITION + 1))',
    'done',
    'rm -f "$EXTENSION_LOG"',
    'finish Ok',
  ];
}

const KILL_BODY: readonly string[] = [
  '[ -n "$DATA_ROOT" ] && [ -n "$DATA_FOLDER" ] || finish Ok',
  'stop_servers',
  'rm -f "${DATA_DIR:?}"/.*.pid',
  'rm -rf "${DATA_DIR:?}/bin"',
  'finish Ok',
];

const DISCARD_BODY: readonly string[] = ['finish Ok'];

const UNINSTALL_BODY: readonly string[] = [
  '[ -n "$DATA_ROOT" ] && [ -n "$DATA_FOLDER" ] || finish Ok',
  'stop_servers',
  'if [ "$DATA_ROOT" != "$HOME" ]; then',
  '  [ -n "$HOME" ] || finish Ok',
  '  DATA_DIR=$HOME/$DATA_FOLDER',
  '  stop_servers',
  'fi',
  'rm -rf "${DATA_DIR:?}"',
  'finish Ok',
];

const CLEANUP_BODY: readonly string[] = [
  '[ -n "$DATA_ROOT" ] && [ -n "$DATA_FOLDER" ] || finish Ok',
  '[ -d "$DATA_DIR/bin" ] || finish Ok',
  'INDEX=0',
  '# The current install is always kept and is one of the installs the policy keeps, whenever it was modified.',
  '[ "$CLEANUP_KIND" != keepNewest ] || [ ! -d "$DATA_DIR/bin/$COMMIT" ] || INDEX=1',
  'ls -t "$DATA_DIR/bin" 2>/dev/null | while IFS= read -r NAME; do',
  '  [ "$NAME" != "$COMMIT" ] || continue',
  '  KIND=$(folder_kind "$NAME")',
  '  [ "$CLEANUP_KIND" != keepNewest ] || [ "$KIND" != commit ] || INDEX=$((INDEX + 1))',
  '  case $CLEANUP_KIND in',
  '    keepNewest)',
  '      case $KIND in',
  '        commit) [ "$INDEX" -le "$KEEP_COUNT" ] || remove_install "$NAME" ;;',
  '        leftover)',
  '          # A leftover is also a stepwise install in progress, which holds no lock: only an old one goes.',
  '          [ -z "$(find "$DATA_DIR/bin" -maxdepth 1 -name "$NAME" -mmin +60 2>/dev/null)" ] || remove_install "$NAME"',
  '          ;;',
  '      esac',
  '      ;;',
  '    onlyCurrentRemoveLeftovers)',
  '      [ "$KIND" = other ] || remove_install "$NAME"',
  '      ;;',
  '    *)',
  '      [ "$KIND" != commit ] || remove_install "$NAME"',
  '      ;;',
  '  esac',
  'done',
  // A killed CLI run leaves its per-run stage: <commit>.<stamp>.<pid>, and its .stage. and .archive. entries beside it.
  // The pid the name carries decides: a running pid keeps its stage, an invisible one (another user's) does too, so does
  // a name that carries no pid, and a dead one's goes only past a sweep floor of ten minutes by its own mtime. An empty
  // cli-bin goes with its contents.
  'if [ -d "$DATA_DIR/cli-bin" ]; then',
  '  ls -t "$DATA_DIR/cli-bin" 2>/dev/null | while IFS= read -r NAME; do',
  '    case $NAME in',
  '      *.*.*) ;;',
  '      *) continue ;;',
  '    esac',
  '    REST=${NAME#*.}',
  '    REST=${REST#*.}',
  '    RUN_PID=${REST%%.*}',
  '    case $REST in',
  '      *.*) SUFFIX=${REST#*.} ;;',
  '      *) SUFFIX= ;;',
  '    esac',
  '    case $SUFFIX in',
  '      ""|stage.*|archive.*) ;;',
  '      *) continue ;;',
  '    esac',
  '    case $RUN_PID in',
  '      ""|*[!0-9]*) continue ;;',
  '    esac',
  '    kill -0 "$RUN_PID" 2>/dev/null && continue',
  '    [ -n "$(ps -o pid= -p "$RUN_PID" 2>/dev/null)" ] && continue',
  '    [ -n "$(find "$DATA_DIR/cli-bin/$NAME" -maxdepth 0 -mmin +10 -print -quit)" ] || continue',
  '    rm -rf "$DATA_DIR/cli-bin/$NAME"',
  '  done',
  '  rmdir "$DATA_DIR/cli-bin" 2>/dev/null',
  'fi',
  'finish Ok',
];

/**
 * Whether the server the data folder's commit recorded still runs, and the port its log last named, for a window that
 * takes up a running server; it starts nothing, takes no lock and changes nothing.
 */
const HELD_SERVER_BODY: readonly string[] = [
  'HELD_PID=$(cat "$BOOT_PREFIX.pid" 2>/dev/null)',
  'if is_server_process "$HELD_PID" "$INSTALL_DIR"; then',
  '  fact server.alive yes',
  `  fact server.port "$(sed -n 's/^${READY_LINE} \\([0-9][0-9]*\\)$/\\1/p' "$BOOT_PREFIX.log" 2>/dev/null | tail -n 1)"`,
  'else',
  '  fact server.alive no',
  'fi',
  'finish Ok',
];

/**
 * Ends the CLI that `startCli` started, only while its process is still that CLI: its first argument is the CLI's own
 * file and its second `command-shell`, read field by field from `/proc`, so neither a recycled process id nor a
 * process that merely mentions the file passes. Without `/proc` the fields can't be read, and nothing is ended.
 */
const STOP_CLI_BODY: readonly string[] = [
  'is_cli_process() {',
  "  case $1 in ''|*[!0-9]*|0|1) return 1 ;; esac",
  '  [ -r "/proc/$1/cmdline" ] || return 1',
  "  CLI_ARGUMENT_0=$(tr '\\0' '\\n' <\"/proc/$1/cmdline\" 2>/dev/null | sed -n 1p)",
  "  CLI_ARGUMENT_1=$(tr '\\0' '\\n' <\"/proc/$1/cmdline\" 2>/dev/null | sed -n 2p)",
  '  [ "$CLI_ARGUMENT_0" = "$CLI_FILE" ] && [ "$CLI_ARGUMENT_1" = command-shell ]',
  '}',
  'if is_cli_process "$CLI_STOP_PID"; then',
  '  kill "$CLI_STOP_PID" 2>/dev/null',
  '  fact cli.stopped yes',
  'else',
  '  fact cli.stopped no',
  'fi',
  'finish Ok',
];

type BodyStep = Exclude<
  BootstrapRequest['step'],
  'start' | 'installExtensions' | 'probe' | 'install'
>;

function bodyOf(step: BodyStep): readonly string[] {
  switch (step) {
    case 'installCli':
      return INSTALL_CLI_BODY;
    case 'startCli':
      return START_CLI_BODY;
    case 'stopCli':
      return STOP_CLI_BODY;
    case 'discard':
      return DISCARD_BODY;
    case 'kill':
      return KILL_BODY;
    case 'uninstall':
      return UNINSTALL_BODY;
    case 'cleanup':
      return CLEANUP_BODY;
    case 'heldServer':
      return HELD_SERVER_BODY;
    default:
      return STEPWISE_BODIES[step];
  }
}

/** The install's body: into the data folder, into a tree and its link, or into the tree alone. */
function installBodyOf(parameters: ScriptParameters): readonly string[] {
  if (parameters.installTree === '') {
    return INSTALL_BODY;
  }
  return parameters.treeOnly === true
    ? installTreeOnlyBody(parameters.archiveSha256 ?? '')
    : INSTALL_TREE_BODY;
}

function stepBody(
  request: BootstrapRequest,
  parameters: ScriptParameters,
): readonly string[] {
  switch (request.step) {
    case 'start':
      return startBody(parameters.start, parameters.installTree);
    case 'installExtensions':
      return installExtensionsBody(parameters.start);
    case 'probe':
      return probeBody(parameters.installTree);
    case 'install':
      return installBodyOf(parameters);
    default:
      return bodyOf(request.step);
  }
}

/** The lines every POSIX script starts with: the guard, the parameters, and the policy's umask. */
function preambleOf(parameters: ScriptParameters): readonly string[] {
  return [
    ...GUARD,
    ...parameterValuesOf(parameters).map(
      ([name, value]) => `${name}=${shellQuote(value)}`,
    ),
    // The install and start scripts set the policy's umask; the token and log files keep their own.
    '[ "$INSTALL_UMASK" = inherit ] || umask "$INSTALL_UMASK"',
  ];
}

/** The POSIX script of one request: the guard, the parameters, the role functions and the step's body. */
export function posixScript(
  request: BootstrapRequest,
  parameters: ScriptParameters,
): string {
  const body = stepBody(request, parameters);
  return [
    ...preambleOf(parameters),
    `C6010_STEP=${request.step}`,
    'read C6010_UP C6010_IDLE </proc/uptime',
    `printf 'c6010-host %s start %s\\n' "$C6010_STEP" "$C6010_UP"`,
    'if [ "$DEBUG_TRACE" = yes ]; then',
    '  set -x',
    'fi',
    ...rolesOf(request, parameters).flatMap(role => POSIX_FUNCTIONS[role]),
    ...body,
    '',
  ].join('\n');
}

/** The line that names the lock method the host will use, as `lockPathScript` prints it. */
export const LOCK_METHOD_LINE = 'lock-method=';

/** The line that names the lock file's path, as `lockPathScript` prints it. */
export const LOCK_PATH_LINE = 'lock-path=';

/**
 * The script that prints the method and the path of the host lock of `parameters`, from the script's own lock
 * functions, and makes the folder the lock file is in: the session shell opens the file itself before the step runs.
 */
export function lockPathScript(parameters: ScriptParameters): string {
  return [
    ...preambleOf(parameters),
    ...POSIX_FUNCTIONS.common,
    ...POSIX_FUNCTIONS.lock,
    'LOCK_CANDIDATE=$(lock_path "$COMMIT")',
    'mkdir -p "${LOCK_CANDIDATE%/*}" 2>/dev/null || true',
    `printf '${LOCK_METHOD_LINE}%s\\n' "$(lock_method)"`,
    `printf '${LOCK_PATH_LINE}%s\\n' "$LOCK_CANDIDATE"`,
    '',
  ].join('\n');
}
