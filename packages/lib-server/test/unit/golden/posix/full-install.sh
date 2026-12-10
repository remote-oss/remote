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
wget_is_busybox() {
  wget --help 2>&1 </dev/null | grep -i busybox >/dev/null 2>&1
}
fetch_archive() {
  FETCH_ERROR=''
  FETCH_STATUS=0
  FETCH_RESPONSE=$( (umask 077; mktemp "${TMPDIR:-/tmp}/remote-oss-fetch-response.XXXXXX") 2>/dev/null ) || FETCH_RESPONSE=$2.response
  [ -f "$FETCH_RESPONSE" ] && [ ! -L "$FETCH_RESPONSE" ] || FETCH_RESPONSE=$2.response
  if have wget; then
    if wget_is_busybox; then
      wget -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &
    elif [ "$USE_CONFIGURATION_FILES" = yes ]; then
      wget -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &
    else
      wget --no-config -q -S -T "$DOWNLOAD_SECONDS" -O "$2" "$1" </dev/null 2>"$FETCH_RESPONSE" 3>&- &
    fi
  elif [ "$WGET_ONLY" != yes ] && have curl; then
    if [ "$USE_CONFIGURATION_FILES" = yes ]; then
      curl -fsSL --max-time "$DOWNLOAD_SECONDS" -D "$FETCH_RESPONSE" -o "$2" "$1" </dev/null 2>>"$FETCH_RESPONSE" 3>&- &
    else
      curl -q -fsSL --max-time "$DOWNLOAD_SECONDS" -D "$FETCH_RESPONSE" -o "$2" "$1" </dev/null 2>>"$FETCH_RESPONSE" 3>&- &
    fi
  else
    rm -f "$FETCH_RESPONSE"
    return 127
  fi
  FETCH_PID=$!
  if [ -n "${FETCH_PROGRESS:-}" ]; then
    progress download 0
    FETCH_LAST=0
    while kill -0 "$FETCH_PID" 2>/dev/null; do
      sleep 1
      FETCH_TOTAL=$(grep -i 'content-length:' "$FETCH_RESPONSE" 2>/dev/null | tail -n 1 | tr -dc '0-9')
      FETCH_BYTES=$(wc -c <"$2" 2>/dev/null | tr -d " ")
      if [ -n "$FETCH_TOTAL" ] && [ "$FETCH_TOTAL" -gt 0 ]; then
        FETCH_PERCENT=$(( ${FETCH_BYTES:-0} * 100 / FETCH_TOTAL ))
        if [ "$FETCH_PERCENT" -le 95 ] && [ $((FETCH_PERCENT - FETCH_LAST)) -ge 5 ]; then
          progress download "$FETCH_PERCENT"
          FETCH_LAST=$FETCH_PERCENT
        fi
      fi
    done
  fi
  wait "$FETCH_PID" || FETCH_STATUS=$?
  FETCH_PID=
  FETCH_ERROR=$(cat "$FETCH_RESPONSE" 2>/dev/null)
  rm -f "$FETCH_RESPONSE"
  if [ "$FETCH_STATUS" = 0 ] && [ -n "${FETCH_PROGRESS:-}" ]; then
    progress download 100
  fi
  [ "$FETCH_STATUS" = 0 ] && return 0
  fact server.downloadError "$(printf '%s\n' "$FETCH_ERROR" | grep -vi 'location:' | sed 's/?[^[:space:]]*//g' | tail -c 500)"
  LAST_RESPONSE=$(printf '%s\n' "$FETCH_ERROR" | grep -o 'HTTP/1\.[01] [0-9][0-9][0-9]' | tail -n 1)
  case $LAST_RESPONSE in
    'HTTP/1.0 404' | 'HTTP/1.1 404') fact server.downloadStatus 404 ;;
    '') case $FETCH_ERROR in *'error: 404'*) fact server.downloadStatus 404 ;; esac ;;
  esac
  return "$FETCH_STATUS"
}
progress() {
  printf '%s %s %s\n' 'remote-oss-server-progress' "$1" "$2"
}
unpack_progress() {
  COUNT=0
  LAST=0
  LAST_LINE=
  LAST_ONE=
  LAST_TWO=
  ANY_LINE=
  while read -r ENTRY_NAME; do
    COUNT=$((COUNT + 1))
    ANY_LINE=$ENTRY_NAME
    case $ENTRY_NAME in
      tar:* | bsdtar:*)
        LAST_TWO=$LAST_ONE
        LAST_ONE=$LAST_LINE
        LAST_LINE=$ENTRY_NAME
        ;;
    esac
    PERCENT=$((COUNT * 100 / $1))
    if [ "$PERCENT" -lt 100 ] && [ $((PERCENT - LAST)) -ge 5 ]; then
      progress unpack "$PERCENT"
      LAST=$PERCENT
    fi
  done
  if [ -n "$LAST_LINE" ]; then
    [ -n "$LAST_TWO" ] && printf '%s\n' "$LAST_TWO" >"$2"
    [ -n "$LAST_ONE" ] && printf '%s\n' "$LAST_ONE" >>"$2"
    printf '%s\n' "$LAST_LINE" >>"$2"
  elif [ -n "$ANY_LINE" ]; then
    printf '%s\n' "$ANY_LINE" >"$2"
  fi
}
unpack_step() {
  UNPACK_STEP=$1
}
unpack_free() {
  UNPACK_FREE=$(df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}')
}
extract_tar() {
  tar -tzf "$1" </dev/null 2>"$2/.unpack-err" >"$2/.unpack-list"
  LIST_CODE=$?
  TOTAL=$(wc -l <"$2/.unpack-list" | tr -d " ")
  rm -f "$2/.unpack-list"
  if [ "$LIST_CODE" != 0 ] || [ "${TOTAL:-0}" -lt 1 ]; then
    [ "$LIST_CODE" = 0 ] || UNPACK_STATUS=$LIST_CODE
    UNPACK_ERROR=$(tail -c 400 "$2/.unpack-err" 2>/dev/null)
    rm -f "$2/.unpack-err"
    unpack_step extract
    return 1
  fi
  progress unpack 0
  { tar -xzvf "$1" -C "$2" </dev/null 2>&1; echo $? >"$2/.unpack-status"; } | unpack_progress "$TOTAL" "$2/.unpack-err"
  EXTRACT_CODE=$(cat "$2/.unpack-status" 2>/dev/null)
  rm -f "$2/.unpack-status"
  if [ "$EXTRACT_CODE" != 0 ]; then
    UNPACK_STATUS=$EXTRACT_CODE
    UNPACK_ERROR=$(tail -c 400 "$2/.unpack-err" 2>/dev/null)
    rm -f "$2/.unpack-err"
    unpack_step extract
    return 1
  fi
  rm -f "$2/.unpack-err"
  progress unpack 100
}
extract_zip() {
  progress unpack 0
  unzip -q "$1" -d "$2" </dev/null 2>"$2/.unpack-err"
  ZIP_CODE=$?
  if [ "$ZIP_CODE" != 0 ]; then
    UNPACK_STATUS=$ZIP_CODE
    UNPACK_ERROR=$(tail -c 400 "$2/.unpack-err" 2>/dev/null)
    rm -f "$2/.unpack-err"
    unpack_step extract
    return 1
  fi
  rm -f "$2/.unpack-err"
  progress unpack 100
}
unpack_commands_present() {
  have tar || { UNPACK_MISSING=tar; return 1; }
  have gzip || { UNPACK_MISSING=gzip; return 1; }
}
unpack_facts() {
  unpack_free "${UNPACK_FOLDER:-}"
  [ -n "${UNPACK_STEP:-}" ] && fact install.unpackStep "$UNPACK_STEP"
  [ -n "${UNPACK_STATUS:-}" ] && fact install.unpackStatus "$UNPACK_STATUS"
  [ -n "${UNPACK_FREE:-}" ] && fact install.unpackFree "$UNPACK_FREE"
  [ -n "${UNPACK_ERROR:-}" ] && fact install.unpackError "$UNPACK_ERROR"
}
leave_unpack_failed() {
  if [ -n "${UNPACK_MISSING:-}" ]; then
    fact install.missing "$UNPACK_MISSING"
    leave CommandMissing
  fi
  unpack_facts
  leave UnpackFailed
}
finish_unpack_failed() {
  if [ -n "${UNPACK_MISSING:-}" ]; then
    fact install.missing "$UNPACK_MISSING"
    finish CommandMissing
  fi
  unpack_facts
  finish UnpackFailed
}
unpack_into() {
  mkdir -p "$2" || { unpack_step stage; return 1; }
  UNPACK_TRIES=1
  UNPACK_STAGE=$2.stage.$$
  until mkdir "$UNPACK_STAGE" 2>/dev/null; do
    [ "$UNPACK_TRIES" -lt 100 ] || { unpack_step stage; return 1; }
    UNPACK_TRIES=$((UNPACK_TRIES + 1))
    UNPACK_STAGE=$2.stage.$$.$UNPACK_TRIES
  done
  unpack_staged "$1" "$2" || {
    rm -rf "$UNPACK_STAGE"
    return 1
  }
}
unpack_staged() {
  case $ARCHIVE_FORMAT in
    zip) extract_zip "$1" "$UNPACK_STAGE" || return 1 ;;
    *) unpack_commands_present && extract_tar "$1" "$UNPACK_STAGE" || return 1 ;;
  esac
  unpack_move_top "$UNPACK_STAGE" "$2"
}
unpack_move_top() {
  ENTRIES=0
  WRAPPER=''
  for ENTRY in "$1"/* "$1"/.[!.]*; do
    [ -e "$ENTRY" ] || continue
    ENTRIES=$((ENTRIES + 1))
    WRAPPER=$ENTRY
  done
  SOURCE=$1
  if [ "$ENTRIES" = 1 ] && [ -d "$WRAPPER" ] && [ ! -L "$WRAPPER" ]; then
    SOURCE=$WRAPPER
  fi
  MOVED=0
  for ENTRY in "$SOURCE"/* "$SOURCE"/.[!.]*; do
    [ -e "$ENTRY" ] || continue
    mv "$ENTRY" "$2"/ || { unpack_step move; return 1; }
    MOVED=1
  done
  rm -rf "$1"
  [ "$MOVED" = 1 ]
}
rewrite_identity() {
  IDENTITY_FILE=$1/product.json
  [ -f "$IDENTITY_FILE" ] || return 1
  IDENTITY_OLD=$(sed -n 's/.*"commit"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$IDENTITY_FILE" </dev/null | head -n 1)
  [ -n "$IDENTITY_OLD" ] || return 1
  [ "$IDENTITY_OLD" != "$COMMIT" ] || return 0
  IDENTITY_TEMP=$IDENTITY_FILE.identity.$$
  if sed 's/\("commit"[[:space:]]*:[[:space:]]*"\)'"$IDENTITY_OLD"'"/\1'"$COMMIT"'"/' "$IDENTITY_FILE" >"$IDENTITY_TEMP" && mv -f "$IDENTITY_TEMP" "$IDENTITY_FILE"; then
    fact server.identityFrom "$IDENTITY_OLD"
    fact server.identityTo "$COMMIT"
    return 0
  fi
  rm -f "$IDENTITY_TEMP"
  return 1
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
  REQUIREMENTS_LINE=1
  fact "server.prerequisites.$REQUIREMENTS_LINE" "libstdc++ is missing, and the server needs it on Alpine. Install it with: apk add libstdc++"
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
UNPACK_FOLDER=${INSTALL_TREE%/*}
STARTED_AT=$(now_seconds)
[ -n "$DATA_ROOT" ] || finish CreateInstallDirFailed
MKDIR_ERROR=$(mkdir -p "$DATA_DIR/bin" "${INSTALL_TREE%/*}" 2>&1) || write_failed "$DATA_DIR/bin" "$MKDIR_ERROR"
take_lock_or_finish "$COMMIT"
if [ -x "$INSTALL_TREE/$LAUNCHER" ]; then
  fact server.treeInstalled no
else
  prepare_environment
  if [ -n "$ARCHIVE_PATH" ]; then
    ARCHIVE=$ARCHIVE_PATH
  else
    have_downloader || leave NoDownloaderAvailable
    ARCHIVE=${INSTALL_TREE}_$STAGING_SUFFIX.archive.$$
    fetch_archive "$ARCHIVE_URL" "$ARCHIVE" || leave ServerDownloadFailed
  fi
  DOWNLOADED_AT=$(now_seconds)
  archive_checked "$ARCHIVE" && install_tree "$ARCHIVE" || UNPACK_FAILED=yes
  [ -n "$ARCHIVE_PATH" ] || rm -f "$ARCHIVE"
  [ -z "${UNPACK_FAILED:-}" ] || leave_unpack_failed
  rewrite_identity "$INSTALL_TREE" || { unpack_step identity; leave_unpack_failed; }
  fact server.treeInstalled yes
  fact timing.download "$(( ( DOWNLOADED_AT - STARTED_AT ) * 1000 ))"
  fact timing.install "$(elapsed_milliseconds "$DOWNLOADED_AT")"
fi
ensure_install_link
[ -x "$INSTALL_DIR/$LAUNCHER" ] || { unpack_step link; leave_unpack_failed; }
fact server.installDir "$INSTALL_DIR"
leave Ok
