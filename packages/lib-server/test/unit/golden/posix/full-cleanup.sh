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
DEBUG_TRACE='no'
CLI_NAME='codium-abc1230000000000000000000000000000000000'
CLI_DATA='/home/u/.cli'
CLI_STOP_PID='4242'
[ "$INSTALL_UMASK" = inherit ] || umask "$INSTALL_UMASK"
if [ "$DEBUG_TRACE" = yes ]; then
  set -x
fi
RESULT_FACTS=''
fact() {
  { set +x; } 2>/dev/null
  FACT_VALUE=$(printf '%s' "$2" | tr '\n\r' '  ')
  RESULT_FACTS="${RESULT_FACTS}${1}=${FACT_VALUE}
"
  if [ "$DEBUG_TRACE" = yes ]; then set -x; fi
}
report() {
  { set +x; } 2>/dev/null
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
folder_kind() {
  HEAD_PART=$(printf '%s' "$1" | cut -c1-40)
  case $HEAD_PART in
    *[!0-9a-f]*) echo other; return ;;
  esac
  if [ "${#HEAD_PART}" != 40 ]; then
    echo other
  elif [ "${#1}" = 40 ]; then
    echo commit
  else
    case $1 in
      "$HEAD_PART"-*) echo leftover ;;
      *) echo other ;;
    esac
  fi
}
remove_install() {
  if lock_take "$1"; then
    rm -rf "${DATA_DIR:?}/bin/$1" "$DATA_DIR/.$1.log" "$DATA_DIR/.$1.pid" "$DATA_DIR/.$1.token" "$DATA_DIR/.$1.socket.log" "$DATA_DIR/.$1.socket.pid" "$DATA_DIR/.$1.socket.token"
    lock_release
  fi
}
[ -n "$DATA_ROOT" ] && [ -n "$DATA_FOLDER" ] || finish Ok
[ -d "$DATA_DIR/bin" ] || finish Ok
INDEX=0
# The current install is always kept and is one of the installs the policy keeps, whenever it was modified.
[ "$CLEANUP_KIND" != keepNewest ] || [ ! -d "$DATA_DIR/bin/$COMMIT" ] || INDEX=1
ls -t "$DATA_DIR/bin" 2>/dev/null | while IFS= read -r NAME; do
  [ "$NAME" != "$COMMIT" ] || continue
  KIND=$(folder_kind "$NAME")
  [ "$CLEANUP_KIND" != keepNewest ] || [ "$KIND" != commit ] || INDEX=$((INDEX + 1))
  case $CLEANUP_KIND in
    keepNewest)
      case $KIND in
        commit) [ "$INDEX" -le "$KEEP_COUNT" ] || remove_install "$NAME" ;;
        leftover)
          # A leftover is also a stepwise install in progress, which holds no lock: only an old one goes.
          [ -z "$(find "$DATA_DIR/bin" -maxdepth 1 -name "$NAME" -mmin +60 2>/dev/null)" ] || remove_install "$NAME"
          ;;
      esac
      ;;
    onlyCurrentRemoveLeftovers)
      [ "$KIND" = other ] || remove_install "$NAME"
      ;;
    *)
      [ "$KIND" != commit ] || remove_install "$NAME"
      ;;
  esac
done
if [ -d "$DATA_DIR/cli-bin" ]; then
  ls -t "$DATA_DIR/cli-bin" 2>/dev/null | while IFS= read -r NAME; do
    case $NAME in
      *.*.*) ;;
      *) continue ;;
    esac
    REST=${NAME#*.}
    REST=${REST#*.}
    RUN_PID=${REST%%.*}
    case $REST in
      *.*) SUFFIX=${REST#*.} ;;
      *) SUFFIX= ;;
    esac
    case $SUFFIX in
      ""|stage.*|archive.*) ;;
      *) continue ;;
    esac
    case $RUN_PID in
      ""|*[!0-9]*) continue ;;
    esac
    kill -0 "$RUN_PID" 2>/dev/null && continue
    [ -n "$(ps -o pid= -p "$RUN_PID" 2>/dev/null)" ] && continue
    [ -n "$(find "$DATA_DIR/cli-bin/$NAME" -maxdepth 0 -mmin +10 -print -quit)" ] || continue
    rm -rf "$DATA_DIR/cli-bin/$NAME"
  done
  rmdir "$DATA_DIR/cli-bin" 2>/dev/null
fi
finish Ok
