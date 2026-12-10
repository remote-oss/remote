if [ -n "${ZSH_VERSION:-}" ]; then
  emulate sh
fi
INSTALL_ROOT='/opt/root dir'
DATA_FOLDER='.server-data'
LAUNCHER='bin/launcher'
COMMIT='abc1230000000000000000000000000000000000'
ARCHIVE_URL='https://example.invalid/server.tar.gz'
ARCHIVE_PATH='/tmp/a b.tar.gz'
ARCHIVE_REMOVE='yes'
ARCHIVE_INTO_INSTALL='no'
ARCHIVE_FORMAT='tar.gz'
STAGING_SUFFIX='1700000000000'
INSTALL_TREE='/srv/tree'
PROXY_HTTP='http://proxy:3128'
PROXY_HTTPS='http://it'\''s:3129'
USE_CONFIGURATION_FILES='yes'
WGET_ONLY='no'
ALPINE_PROBE='no'
DOWNLOAD_SECONDS='45'
LOCK_METHOD='flock'
LOCK_IN_TEMPORARY='yes'
LOCK_PREFIX='lock.u'
ENVIRONMENT_SETUP='/etc/profile.d/x.sh'
INSTALL_UMASK='022'
CLEANUP_KIND='keepNewest'
KEEP_COUNT='2'
BIND_HOST='127.0.0.1'
SERVER_PORT='8000-9000'
REQUIREMENTS_HELPER='yes'
READY_SECONDS='3'
SOCKET_MODE='yes'
CLI_NAME='codium-abc1230000000000000000000000000000000000'
CLI_DATA='/home/u/.cli'
CLI_STOP_PID='4242'
[ "$INSTALL_UMASK" = inherit ] || umask "$INSTALL_UMASK"
RESULT_FACTS=''
fact() {
  FACT_VALUE=$(printf '%s' "$2" | tr '\n\r' '  ')
  RESULT_FACTS="${RESULT_FACTS}${1}=${FACT_VALUE}
"
}
report() {
  printf '\n%s\n' 'remote-oss-server-result-begin'
  printf 'status=%s\n' "$1"
  printf '%s' "$RESULT_FACTS"
  printf '%s\n' 'remote-oss-server-result-end'
}
finish() {
  if [ "$ARCHIVE_REMOVE" = yes ] && [ -n "$ARCHIVE_PATH" ] && [ "$1" != LockBusy ]; then
    rm -f "$ARCHIVE_PATH"
  fi
  report "$1"
  exit 0
}
have() {
  command -v "$1" >/dev/null 2>&1
}
alpine_missing_library() {
  [ "$ALPINE_PROBE" = yes ] || return 1
  ALPINE_MUSL=no
  for LOADER in /lib/ld-musl-* /usr/lib/ld-musl-*; do
    [ ! -e "$LOADER" ] || ALPINE_MUSL=yes
  done
  [ "$ALPINE_MUSL" = yes ] || return 1
  for LIBRARY in /usr/lib/libstdc++.so.6 /lib/libstdc++.so.6; do
    [ ! -e "$LIBRARY" ] || return 1
  done
  fact server.prerequisites.1 "libstdc++ is missing, and the server needs it on Alpine. Install it with: apk add libstdc++"
}
have_downloader() {
  have wget || { [ "$WGET_ONLY" != yes ] && have curl; }
}
now_seconds() {
  date +%s
}
elapsed_milliseconds() {
  echo $(( ( $(now_seconds) - $1 ) * 1000 ))
}
case $INSTALL_ROOT in
  '~') INSTALL_ROOT=$HOME ;;
  '~/'*) INSTALL_ROOT=$HOME/${INSTALL_ROOT#'~/'} ;;
esac
DATA_ROOT=${INSTALL_ROOT:-$HOME}
DATA_DIR=$DATA_ROOT/$DATA_FOLDER
INSTALL_DIR=$DATA_DIR/bin/$COMMIT
CLI_STAGING=$DATA_DIR/cli-bin/$COMMIT.$STAGING_SUFFIX.$$
CLI_FILE=$DATA_DIR/$CLI_NAME
BOOT_PREFIX=$DATA_DIR/.$COMMIT
[ -z "$INSTALL_TREE" ] || LOCK_IN_TEMPORARY=yes
prepare_environment() {
  if [ -n "$ENVIRONMENT_SETUP" ] && [ -f "$ENVIRONMENT_SETUP" ]; then
    . "$ENVIRONMENT_SETUP" </dev/null
  fi
  if [ -n "$PROXY_HTTP" ] && [ -z "${http_proxy:-}" ]; then
    http_proxy=$PROXY_HTTP
    export http_proxy
  fi
  if [ -n "$PROXY_HTTPS" ] && [ -z "${https_proxy:-}" ]; then
    https_proxy=$PROXY_HTTPS
    export https_proxy
  fi
}
lock_method() {
  if [ "$LOCK_METHOD" = flock ] && have flock; then
    echo flock
  else
    echo link
  fi
}
lock_path() {
  if [ "$LOCK_IN_TEMPORARY" = yes ]; then
    echo "/tmp/$LOCK_PREFIX.$1"
  else
    echo "$DATA_DIR/bin/$1/$LOCK_PREFIX.$1"
  fi
}
lock_owned() {
  [ -n "$(find -L "$1" -maxdepth 0 -user "$(id -u)" 2>/dev/null)" ]
}
lock_file_is_ours() {
  [ "$LOCK_IN_TEMPORARY" = yes ] || return 0
  if [ -L "$LOCK_CANDIDATE" ] || [ ! -f "$LOCK_CANDIDATE" ] || ! lock_owned "$LOCK_CANDIDATE"; then
    LOCK_ERROR='not a file of the user alone'
    return 1
  fi
}
lock_opened_is_ours() {
  [ "$LOCK_IN_TEMPORARY" = yes ] || return 0
  if [ ! -L "$LOCK_CANDIDATE" ] && [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ] && [ -f /dev/fd/9 ] && lock_owned /dev/fd/9; then
    return 0
  fi
  exec 9>&-
  LOCK_ERROR='not a file of the user alone'
  return 1
}
lock_link() {
  if LOCK_ERROR=$(ln "$LOCK_CANDIDATE" "$LOCK_CANDIDATE.target" 2>&1); then
    LOCK_ERROR=''
    return 0
  fi
  [ ! -e "$LOCK_CANDIDATE.target" ] || return 1
  return 2
}
lock_descriptor() {
  LOCK_TRIES=0
  while [ "$LOCK_TRIES" -lt 3 ]; do
    LOCK_TRIES=$((LOCK_TRIES + 1))
    if LOCK_ERROR=$(flock -n 9 2>&1); then
      LOCK_ERROR=''
      if [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ]; then
        lock_opened_is_ours || return 2
        return 0
      fi
      LOCK_SESSION=
      [ -d "${LOCK_CANDIDATE%/*}" ] || mkdir -p "${LOCK_CANDIDATE%/*}" 2>/dev/null
      LOCK_ERROR=$( ( exec 9>>"$LOCK_CANDIDATE" ) 2>&1 ) || return 2
      exec 9>>"$LOCK_CANDIDATE"
    else
      [ -z "$LOCK_ERROR" ] || return 2
      return 1
    fi
  done
  return 1
}
lock_take() {
  LOCK_CANDIDATE=$(lock_path "$1")
  LOCK_ERROR=''
  if [ "$LOCK_IN_TEMPORARY" = yes ]; then
    if [ -L "$LOCK_CANDIDATE" ] || { [ -e "$LOCK_CANDIDATE" ] && [ ! -f "$LOCK_CANDIDATE" ]; }; then
      LOCK_ERROR='not a regular file'
      return 2
    fi
    if [ -e "$LOCK_CANDIDATE" ] && ! lock_owned "$LOCK_CANDIDATE"; then
      LOCK_ERROR='not a file of the user alone'
      return 2
    fi
  fi
  if [ "$(lock_method)" = flock ]; then
    LOCK_SESSION=
    if ( : >&9 ) 2>/dev/null && [ "$LOCK_CANDIDATE" -ef /dev/fd/9 ]; then
      LOCK_SESSION=yes
    else
      [ -d "${LOCK_CANDIDATE%/*}" ] || mkdir -p "${LOCK_CANDIDATE%/*}" 2>/dev/null
      LOCK_ERROR=$( ( exec 9>>"$LOCK_CANDIDATE" ) 2>&1 ) || return 2
      exec 9>>"$LOCK_CANDIDATE"
      lock_opened_is_ours || return 2
    fi
    lock_descriptor || return $?
    [ -z "$LOCK_SESSION" ] || fact server.lockHeld yes
  else
    for LOCK_ATTEMPT in 1 2; do
      LOCK_ERROR=$( { true >>"$LOCK_CANDIDATE"; } 2>&1 ) || return 2
      lock_file_is_ours || return 2
      lock_link
      LOCK_STATUS=$?
      [ "$LOCK_STATUS" = 2 ] || break
    done
    [ "$LOCK_STATUS" = 0 ] || return "$LOCK_STATUS"
  fi
  LOCK_HELD=$LOCK_CANDIDATE
  trap 'exit 1' HUP INT TERM
  trap 'lock_release' EXIT
}
write_failed() {
  fact server.writeFailedPath "$1"
  fact server.writeFailedError "$2"
  finish CreateInstallDirFailed
}
write_failed_leave() {
  lock_release
  write_failed "$1" "$2"
}
take_lock_or_finish() {
  lock_take "$1"
  case $? in
    0) ;;
    1) fact server.lockPath "$LOCK_CANDIDATE"; finish LockBusy ;;
    *)
      if [ "$LOCK_IN_TEMPORARY" = yes ] && [ -e "$LOCK_CANDIDATE" ] && [ ! -O "$LOCK_CANDIDATE" ]; then
        fact server.lockPath "$LOCK_CANDIDATE"; finish LockBusy
      else
        fact server.lockPath "$LOCK_CANDIDATE"
        fact server.lockInTemporary "$LOCK_IN_TEMPORARY"
        write_failed "$LOCK_CANDIDATE" "$LOCK_ERROR"
      fi
      ;;
  esac
}
write_failed_start() {
  fact server.lockPath "$START_LOCK"
  fact server.lockInTemporary "$LOCK_IN_TEMPORARY"
  write_failed "$START_LOCK" "$LOCK_ERROR"
}
take_start_lock_or_finish() {
  if [ "$(lock_method)" != flock ]; then
    take_lock_or_finish "$COMMIT"
    return
  fi
  START_LOCK=$DATA_DIR/.$COMMIT.start.lock
  LOCK_ERROR=$( ( exec 8>>"$START_LOCK" ) 2>&1 ) || write_failed_start
  exec 8>>"$START_LOCK"
  if LOCK_ERROR=$(flock -n 8 2>&1); then
    LOCK_ERROR=''
  elif [ -z "$LOCK_ERROR" ]; then
    fact server.lockPath "$START_LOCK"
    finish LockBusy
  else
    write_failed_start
  fi
}
lock_release() {
  [ -n "${LOCK_HELD:-}" ] || return 0
  [ -z "${FETCH_PID:-}" ] || kill "$FETCH_PID" 2>/dev/null
  [ -z "${FETCH_RESPONSE:-}" ] || rm -f "$FETCH_RESPONSE"
  if [ "$(lock_method)" = flock ]; then
    exec 9>&-
  else
    rm -f "$LOCK_HELD" "$LOCK_HELD.target"
  fi
  LOCK_HELD=''
}
is_server_process() {
  case $1 in ''|*[!0-9]*|0|1) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  if [ -r "/proc/$1/cmdline" ]; then
    PROCESS_LINE=$(tr '\0' ' ' <"/proc/$1/cmdline" 2>/dev/null)
  else
    PROCESS_LINE=$(ps -p "$1" -o args= 2>/dev/null)
    if [ -z "$PROCESS_LINE" ]; then
      PROCESS_LINE=$(ps -o pid= -o args= 2>/dev/null | sed -n "s/^ *$1 //p")
    fi
  fi
  case $PROCESS_LINE in
    *"$2"*) return 0 ;;
  esac
  return 1
}
leave() {
  lock_release
  finish "$1"
}
archive_checked() {
  [ "${ARCHIVE_CHECK:-}" = yes ] || return 0
  [ -n "$ARCHIVE_SHA256" ] || { unpack_step archiveCheck; return 1; }
  [ "$(sha256sum <"$1" 2>/dev/null | cut -d " " -f 1)" = "$ARCHIVE_SHA256" ] || { unpack_step archiveCheck; return 1; }
}
seal_tree() {
  chown -R -h "$(id -u):$(id -g)" "$1" 2>"$1/.unpack-seal-err"
  SEAL_CODE=$?
  if [ "$SEAL_CODE" != 0 ]; then
    UNPACK_ERROR=$(tail -c 400 "$1/.unpack-seal-err" 2>/dev/null)
    rm -f "$1/.unpack-seal-err"
    unpack_step seal
    return 1
  fi
  find "$1" ! -type l -exec chmod go-w,a+rX {} + 2>"$1/.unpack-seal-err"
  SEAL_CODE=$?
  if [ "$SEAL_CODE" != 0 ]; then
    UNPACK_ERROR=$(tail -c 400 "$1/.unpack-seal-err" 2>/dev/null)
    rm -f "$1/.unpack-seal-err"
    unpack_step seal
    return 1
  fi
  rm -f "$1/.unpack-seal-err"
}
ensure_install_link() {
  if [ -L "$INSTALL_DIR" ]; then
    if [ "$(readlink "$INSTALL_DIR")" = "$INSTALL_TREE" ]; then
      fact server.installLink kept
      return 0
    fi
    rm -f "$INSTALL_DIR"
  elif [ -d "$INSTALL_DIR" ]; then
    if [ -x "$INSTALL_DIR/$LAUNCHER" ]; then
      fact server.installLink realFolder
      return 0
    fi
    rm -rf "$INSTALL_DIR"
  fi
  LINK_ERROR=$(mkdir -p "$DATA_DIR/bin" 2>&1) || write_failed_leave "$DATA_DIR/bin" "$LINK_ERROR"
  LINK_ERROR=$(ln -s "$INSTALL_TREE" "$INSTALL_DIR" 2>&1) || {
    if [ -L "$INSTALL_DIR" ] && [ "$(readlink "$INSTALL_DIR")" = "$INSTALL_TREE" ]; then
      fact server.installLink kept
      return 0
    fi
    write_failed_leave "$INSTALL_DIR" "$LINK_ERROR"
  }
  fact server.installLink made
}
fill_tree_staging() {
  unpack_into "$1" "$TREE_STAGING" || return 1
  [ -x "$TREE_STAGING/$LAUNCHER" ] || { unpack_step launcherMissing; return 1; }
  [ "${TREE_SEALED:-}" != yes ] || seal_tree "$TREE_STAGING"
}
install_tree() {
  TREE_SUFFIX=$STAGING_SUFFIX
  TREE_TRIES=1
  until mkdir "${INSTALL_TREE}_$TREE_SUFFIX" 2>/dev/null; do
    [ "$TREE_TRIES" -lt 100 ] || { unpack_step sibling; return 1; }
    TREE_TRIES=$((TREE_TRIES + 1))
    TREE_SUFFIX=$((TREE_SUFFIX + 1))
  done
  TREE_STAGING=${INSTALL_TREE}_$TREE_SUFFIX
  fill_tree_staging "$1" || {
    rm -rf "$TREE_STAGING"
    return 1
  }
  if [ -x "$INSTALL_TREE/$LAUNCHER" ]; then
    rm -rf "$TREE_STAGING"
    return 0
  fi
  mv "$TREE_STAGING" "$INSTALL_TREE" || {
    rm -rf "$TREE_STAGING"
    unpack_step rename
    [ -x "$INSTALL_TREE/$LAUNCHER" ]
    return
  }
  rm -rf "${INSTALL_TREE:?}/${TREE_STAGING##*/}"
  [ -x "$INSTALL_TREE/$LAUNCHER" ]
}
if [ "$SOCKET_MODE" = yes ]; then KIND_PREFIX=$BOOT_PREFIX.socket; else KIND_PREFIX=$BOOT_PREFIX; fi
PID_FILE=$KIND_PREFIX.pid
LOG_FILE=$KIND_PREFIX.log
TOKEN_FILE=$KIND_PREFIX.token
STARTED_AT=$(now_seconds)
ready_port() {
  if [ "$SOCKET_MODE" = yes ]; then
    sed -n 's/^Extension host agent listening on \(\/[^ ]*\)$/\1/p' "$LOG_FILE" 2>/dev/null | tail -n 1
  else
    sed -n 's/^Extension host agent listening on \([0-9][0-9]*\)$/\1/p' "$LOG_FILE" 2>/dev/null | tail -n 1
  fi
}
cve_terminated() {
  grep -q '^\* !!!! Server terminated due to presence of CVE-2020-1416 !!!!$' "$LOG_FILE" 2>/dev/null
}
start_failed() {
  if grep -q '^--port: Could not find free port in range: ' "$LOG_FILE" 2>/dev/null; then
    fact server.failure noFreePort
  elif cve_terminated; then
    fact server.failure cveTerminated
  fi
  leave ServerFailedToStart
}
started() {
  [ -s "$TOKEN_FILE" ] || start_failed
  case $SOCKET_MODE:$1 in
    yes:/*) fact server.socketPath "$1" ;;
    no:*[!0-9]*|no:|no:0*) start_failed ;;
    no:*) fact server.port "$1" ;;
    *) start_failed ;;
  esac
  fact server.pid "$2"
  fact server.token "$(cat "$TOKEN_FILE" 2>/dev/null)"
  fact server.log "$LOG_FILE"
  if [ "$LAUNCHED" = yes ]; then
    fact server.reused no
  else
    fact server.reused yes
  fi
  fact host.kernel "$(uname -r 2>/dev/null)"
  fact timing.start "$(elapsed_milliseconds "$STARTED_AT")"
  leave Ok
}
ensure_install_link
[ -x "$INSTALL_DIR/$LAUNCHER" ] || finish ServerFailedToStart
RUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)
if ! is_server_process "$RUNNING_PID" "$INSTALL_DIR"; then
  take_start_lock_or_finish
  RUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)
fi
if is_server_process "$RUNNING_PID" "$INSTALL_DIR"; then
  SERVER_PID=$RUNNING_PID
  LAUNCHED=no
else
  prepare_environment
if [ "$REQUIREMENTS_HELPER" = yes ]; then
  REQUIREMENTS_SCRIPT=$INSTALL_DIR/bin/helpers/check-requirements.sh
  if [ -f "$REQUIREMENTS_SCRIPT" ]; then
    REQUIREMENTS_STATUS=0
    REQUIREMENTS_OUTPUT=$(sh "$REQUIREMENTS_SCRIPT" 2>&1) || REQUIREMENTS_STATUS=$?
    if [ "$REQUIREMENTS_STATUS" = 99 ]; then
      REQUIREMENTS_LINE=0
      if [ -n "$REQUIREMENTS_OUTPUT" ]; then
        while IFS= read -r REQUIREMENTS_TEXT; do
          [ "$REQUIREMENTS_LINE" -lt 20 ] || break
          REQUIREMENTS_LINE=$((REQUIREMENTS_LINE + 1))
          REQUIREMENTS_TEXT=$(printf '%s' "$REQUIREMENTS_TEXT" | tr -d '\r' | cut -c1-500)
          fact "server.prerequisites.$REQUIREMENTS_LINE" "$REQUIREMENTS_TEXT"
        done <<REQUIREMENTS_END
$REQUIREMENTS_OUTPUT
REQUIREMENTS_END
      fi
      leave LinuxPrereqs
    fi
  else
    fact server.prerequisitesHelper missing
  fi
fi
  if [ ! -s "$TOKEN_FILE" ]; then
    WRITE_ERROR=$( (umask 077; tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32 >"$TOKEN_FILE") 2>&1 )
  fi
  [ -s "$TOKEN_FILE" ] || write_failed_leave "$TOKEN_FILE" "${WRITE_ERROR:-the token file is empty}"
  if [ "$SOCKET_MODE" = yes ]; then
    SOCKET_HEX=$(tr -dc 'a-f0-9' </dev/urandom | head -c 32)
    SOCKET_VARIANT=$(tr -dc '89ab' </dev/urandom | head -c 1)
    SOCKET_NAME=$(printf '%s' "$SOCKET_HEX" | sed "s/^\(........\)\(....\).\(...\).\(...\)\(............\)$/\1-\2-4\3-$SOCKET_VARIANT\4-\5/")
    TAB=$(printf '\t')
    NEWLINE='
'
    if [ -z "${TMPDIR+set}" ]; then
      SOCKET_FOLDER=/tmp
    else
      case $TMPDIR in
        '') SOCKET_FOLDER=/tmp; fact server.socketFolderFallback empty ;;
        *" "*|*"$TAB"*|*"$NEWLINE"*) SOCKET_FOLDER=/tmp; fact server.socketFolderFallback whiteSpace ;;
        /*) if [ -d "$TMPDIR" ] && [ -w "$TMPDIR" ]; then
             SOCKET_FOLDER=$TMPDIR
           else
             SOCKET_FOLDER=/tmp; fact server.socketFolderFallback unusable
           fi ;;
        *) SOCKET_FOLDER=/tmp; fact server.socketFolderFallback relative ;;
      esac
    fi
    SOCKET_FILE="$SOCKET_FOLDER/code-$SOCKET_NAME"
  fi
  set -- '--start-server' '--socket-path' "$SOCKET_FILE" '--connection-token-file' "$TOKEN_FILE" '--telemetry-level' 'off' '--enable-remote-auto-shutdown' '--accept-server-license-terms' '--reconnection-grace-time' '10800' '--install-extension' 'a.b' '--install-extension' 'c.d' '--file-watcher-polling' '500' '--use-host-proxy' '--force-disable-user-env'
  WRITE_ERROR=$( (umask 077; printf '' >"$LOG_FILE") 2>&1 ) || write_failed_leave "$LOG_FILE" "$WRITE_ERROR"
  printf '%s\n' 'server.launching=yes'
  fact server.launching yes
  nohup "$INSTALL_DIR/$LAUNCHER" "$@" </dev/null >"$LOG_FILE" 2>&1 3>&- 8>&- 9>&- &
  SERVER_PID=$!
  WRITE_ERROR=$( { echo "$SERVER_PID" >"$PID_FILE"; } 2>&1 ) || { kill "$SERVER_PID" 2>/dev/null; write_failed_leave "$PID_FILE" "$WRITE_ERROR"; }
  LAUNCHED=yes
fi
if sleep 0.2 2>/dev/null; then TICK=0.2; TICKS=$((READY_SECONDS * 5)); else TICK=1; TICKS=$READY_SECONDS; fi
WAITED=0
while [ "$WAITED" -lt "$TICKS" ]; do
  SERVER_PORT_READ=$(ready_port)
  [ -z "$SERVER_PORT_READ" ] || started "$SERVER_PORT_READ" "$SERVER_PID"
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    [ "$LAUNCHED" = yes ] || start_failed
    ! cve_terminated || start_failed
  fi
  sleep "$TICK"
  WAITED=$((WAITED + 1))
done
start_failed
