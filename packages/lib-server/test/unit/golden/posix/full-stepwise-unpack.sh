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
STAGING=$DATA_DIR/bin/$COMMIT-$STAGING_SUFFIX
UNPACK_FOLDER=${STAGING%/*}
cat >"$STAGING.archive" || { unpack_step stage; finish_unpack_failed; }
if alpine_missing_library; then
  rm -f "$STAGING.archive"
  finish LinuxPrereqs
fi
unpack_into "$STAGING.archive" "$STAGING" || UNPACK_FAILED=yes
rm -f "$STAGING.archive"
[ -z "${UNPACK_FAILED:-}" ] || finish_unpack_failed
[ -x "$STAGING/$LAUNCHER" ] || { unpack_step launcherMissing; finish_unpack_failed; }
rewrite_identity "$STAGING" || { unpack_step identity; finish_unpack_failed; }
finish Ok
