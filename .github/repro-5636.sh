#!/bin/bash
# The server archive's extract in a fresh Alpine container on colima, in a loop (#5636, Q3): the copy, the sha256, the
# list and the extract as the tree install runs them, each in a new container and volume. Branch-only, never merged.
set -u
work="$RUNNER_TEMP/repro"
mkdir -p "$work"
archive_url=https://github.com/VSCodium/vscodium-insiders/releases/download/1.140.06829-insider/vscodium-reh-alpine-x64-1.140.06829-insider.tar.gz

echo "== the runner and the VM"
sw_vers
sysctl -n machdep.cpu.brand_string
colima list
limactl list
colima ssh -- uname -a
colima ssh -- nproc
colima ssh -- free -m
colima ssh -- sh -c 'grep -m1 "model name" /proc/cpuinfo; grep -m1 "^flags" /proc/cpuinfo'
colima ssh -- sh -c 'ls /proc/sys/fs/binfmt_misc/'
docker version --format 'server {{.Server.Os}}/{{.Server.Arch}} {{.Server.Version}}'

echo "== the image and its tar"
docker build --load -q -t repro5636 tests/acceptance/devcontainer-image
if [ "${REPRO_TAR:-busybox}" = gnu ]; then
  printf 'FROM repro5636\nRUN apk add --no-cache tar\n' | docker build --load -q -t repro5636 -
fi
docker image inspect --format '{{.Os}}/{{.Architecture}}' repro5636
docker run --rm repro5636 sh -c 'busybox | head -1; cat /etc/alpine-release; ls -l "$(command -v tar)"; tar --version 2>&1 | head -1'

echo "== the archive"
curl -fsSL --retry 3 -o "$work/server.tar.gz" "$archive_url"
shasum -a 256 "$work/server.tar.gz"
stat -f '%z bytes' "$work/server.tar.gz"

# One extract: a new volume and container, the archive copied as a ustar on docker exec's stdin, then in the container
# the sha256, the list and the extract with its output piped to a reader, as extract_tar does, and the sha256 again.
one() {
  local name="r5636-$1-$2" started out copy
  docker volume create "$name" >/dev/null
  docker run -d --name "$name" -v "$name:/vscode" repro5636 sleep 3600 >/dev/null
  started=$(date +%s)
  docker exec "$name" mkdir -p /vscode/dl /vscode/x
  tar --format ustar -cf - -C "$work" server.tar.gz | docker exec -i "$name" tar -xf - -C /vscode/dl
  copy=$?
  out=$(docker exec "$name" sh -c '
    a=/vscode/dl/server.tar.gz
    before=$(sha256sum <"$a" | cut -d " " -f 1)
    tar -tzf "$a" </dev/null >/tmp/list 2>/tmp/list-err
    listed=$?
    entries=$(wc -l </tmp/list | tr -d " ")
    { tar -xzvf "$a" -C /vscode/x </dev/null 2>&1; echo $? >/vscode/status; } |
      { lines=0; last=""; while IFS= read -r line; do lines=$((lines + 1)); last=$line; done; printf "%s %s\n" "$lines" "$last" >/vscode/progress; }
    after=$(sha256sum <"$a" | cut -d " " -f 1)
    echo "sha=${before%"${before#????????}"} list=$listed entries=$entries extract=$(cat /vscode/status) read=$(cut -d " " -f 1 /vscode/progress) after=${after%"${after#????????}"} last=$(cut -d " " -f 2- /vscode/progress | tail -c 120)"
  ' 2>&1)
  echo "$1 $2 copy=$copy $out seconds=$(( $(date +%s) - started ))"
  case "$out" in
    *" extract=0 "*) ;;
    *)
      echo "::warning::$1 $2 did not extract"
      colima ssh -- sudo dmesg | tail -n 50
      ;;
  esac
  docker rm -f "$name" >/dev/null
  docker volume rm "$name" >/dev/null
}

echo "== 30 extracts, straight after the start"
for index in $(seq 1 30); do one start "$index"; done
echo "== 5 minutes idle"
sleep 300
echo "== 30 extracts after the idle"
for index in $(seq 1 30); do one idle "$index"; done

echo "== the VM kernel's lines about crashes and the disk"
colima ssh -- sudo dmesg | grep -i -E 'segfault|traps:|general protection|i/o error|ext4-fs|blk_update|virtio|oops|bug:' | tail -n 60 || true
