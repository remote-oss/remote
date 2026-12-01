#!/bin/sh
# apt-fetch.sh <package>...: the apt step of the acceptance hosts' images (Ubuntu 26.04 and 18.04, Debian 12), with
# bounded attempts (#3406). UBUNTU_MIRROR, when set, names the Ubuntu mirror to build from in place of
# archive.ubuntu.com and security.ubuntu.com: in CI the runner's own (tools/ubuntu-mirror.ts), so that an outage of
# Canonical's own mirrors fails no build. It must be an official Ubuntu mirror (archive, security or ports.ubuntu.com,
# or <name>.archive.ubuntu.com). Any of them is as safe as the default, because apt checks every Release file's
# signature against the image's Ubuntu archive keys whichever mirror serves it; nothing here relaxes that check.
# APT_FETCH_SOURCES (default /etc/apt) and APT_FETCH_PAUSES (default "15 60", the seconds before the second and the
# third attempt) are for its test.
set -eu

sources=${APT_FETCH_SOURCES:-/etc/apt}
pauses=${APT_FETCH_PAUSES:-15 60}
mirror=${UBUNTU_MIRROR:-}

if [ -n "$mirror" ]; then
  host=${mirror#*://}
  host=${host%%/*}
  case "$mirror" in
    http://* | https://*) ;;
    *) echo "apt-fetch: $mirror is not an http or https mirror" >&2; exit 1 ;;
  esac
  case "$host" in
    *[!a-z0-9.-]*) echo "apt-fetch: $mirror is not an official Ubuntu mirror" >&2; exit 1 ;;
    archive.ubuntu.com | security.ubuntu.com | ports.ubuntu.com) ;;
    ?*.archive.ubuntu.com)
      case "${host%.archive.ubuntu.com}" in
        *.*) echo "apt-fetch: $mirror is not an official Ubuntu mirror" >&2; exit 1 ;;
      esac
      ;;
    *) echo "apt-fetch: $mirror is not an official Ubuntu mirror" >&2; exit 1 ;;
  esac
  mirror=${mirror%/}
  # A mirror of the archive (/ubuntu) stands in for archive and security.ubuntu.com, one of the ports
  # (/ubuntu-ports, the other architectures') for ports.ubuntu.com: the two hold different architectures.
  rest=${mirror#*://}
  case "$rest" in
    */*) archive=/${rest#*/} ;;
    *) archive= ;;
  esac
  case "$archive:$host" in
    /ubuntu:*) pattern='https?://(archive|security)\.ubuntu\.com/ubuntu/?' ;;
    /ubuntu-ports:ports.ubuntu.com) pattern='https?://ports\.ubuntu\.com/ubuntu-ports/?' ;;
    *) echo "apt-fetch: $mirror is not an official Ubuntu mirror's archive" >&2; exit 1 ;;
  esac
  for file in "$sources/sources.list" "$sources"/sources.list.d/*.list "$sources"/sources.list.d/*.sources; do
    [ -f "$file" ] || continue
    sed -i -E -e "s#$pattern#$mirror/#g" "$file"
  done
  echo "apt-fetch: the Ubuntu sources point at $mirror"
fi

log=${TMPDIR:-/tmp}/apt-fetch-update.log
attempt=1
for pause in $pauses ''; do
  if apt-get update -o Acquire::Retries=3 >"$log" 2>&1; then updated=yes; else updated=no; fi
  cat "$log"
  # apt-get update ends 0 when an index failed to download; those lines are the failure it doesn't report.
  if grep -q -E '^(Err:|E: |W: Failed to fetch|W: Some index files failed)' "$log"; then updated=no; fi
  if [ "$updated" = yes ] \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -o Acquire::Retries=3 "$@"; then
    exit 0
  fi
  if [ -z "$pause" ]; then
    echo "apt-fetch: apt failed in each of $attempt attempts, from ${mirror:-the default sources}" >&2
    exit 1
  fi
  echo "apt-fetch: attempt $attempt failed; the next in $pause s"
  sleep "$pause"
  attempt=$((attempt + 1))
done
