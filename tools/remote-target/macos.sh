#!/bin/bash
# The macOS side of tools/remote-target.ts, for macOS's own bash 3.2: the run phase in the SSH session, the job phase in
# the account's desktop (Aqua) session as a LaunchAgent of the run's own, and the cancel phase.
#
#   macos.sh --phase run --run-id <id> --commit <sha> --launches <entries> --target <name>
#            [--image-version-file <file>] [--engine-image-sums <file>] [--minutes <n>]
#   macos.sh --phase cancel --run-id <id>
#
# One run at a time holds ~/remote-target/run.lock. The run's LaunchAgent is written into the run's folder from a plist,
# bootstrapped into the account's own GUI domain, read back, and booted out when the run ends, cancelled or not. Its job
# checks the engine's disk image against its pin when the target has one, starts colima's default engine afresh with the
# hosted macOS job's mounts, checks that the engine sees the run base,
# prints the fidelity block and runs the launches; its exit code reaches the run phase through a file.
set -u

# The run phase exits with 0 when the launches passed, else with one of its own codes: the launches failed, or the job
# failed before they ended; refused; another run holds run.lock; the run passed its minutes; the job ended with no exit
# file. The launches' own code, a count of failures, is never passed on, since it could read as one of these.
readonly LAUNCHES_FAILED=1 REFUSED=65 BUSY=75 TIMED_OUT=124 NO_EXIT_FILE=126
readonly RUN_BASE_MOUNT=/tmp/colima
readonly PLUGINS=/usr/local/lib/docker/cli-plugins

phase='' run_id='' commit='' launches='' target='' image_version_file='' engine_image_sums='' minutes=90
while [ $# -gt 1 ]; do
  case "$1" in
  --phase) phase=$2 ;;
  --run-id) run_id=$2 ;;
  --commit) commit=$2 ;;
  --launches) launches=$2 ;;
  --target) target=$2 ;;
  --image-version-file) image_version_file=$2 ;;
  --engine-image-sums) engine_image_sums=$2 ;;
  --minutes) minutes=$2 ;;
  *) break ;;
  esac
  shift 2
done
if [ $# -ne 0 ] || ! [[ "$run_id" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$ ]]; then
  echo "remote-target: usage: macos.sh --phase run|job|cancel --run-id <id> [...]" >&2
  exit 2
fi

readonly BASE=$HOME/remote-target
readonly RUNS=$BASE/runs
readonly CLONE=$BASE/remote
readonly LOCK_FILE=$BASE/run.lock
readonly RUN_FOLDER=$RUNS/$run_id
readonly LABEL=remote-target.$run_id
readonly PLIST=$RUN_FOLDER/job.plist
readonly CONSOLE=$RUN_FOLDER/console.log
readonly EXIT_FILE=$RUN_FOLDER/exit
readonly PID_FILE=$RUN_FOLDER/job.pid
readonly STARTED_FILE=$RUN_FOLDER/started
DOMAIN=gui/$(id -u)
readonly DOMAIN
export PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

say() { echo "remote-target: $*"; }

# The names of the environment's variables that may hold a token.
token_names() { env | sed -n 's/^\([A-Za-z0-9_]*_TOKEN\)=.*/\1/p' | sort | tr '\n' ' ' | sed 's/ $//'; }

# A process's start time as ps prints it, or nothing when it is gone.
started_at() { ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//;s/ *$//'; }

# The pids under $1, at every depth.
descendants() {
  ps -axo pid=,ppid= | awk -v root="$1" '
    { children[$2] = children[$2] " " $1 }
    END {
      queue = root
      while (queue != "") {
        count = split(queue, parents, " ")
        queue = ""
        for (item = 1; item <= count; item++) {
          found = split(children[parents[item]], kids, " ")
          for (kid = 1; kid <= found; kid++) { print kids[kid]; queue = queue " " kids[kid] }
        }
      }
    }'
}

# Ends the tree under pid $1, the pid included: TERM, then KILL to what is left after three seconds.
end_tree() {
  local tree
  tree="$1 $(descendants "$1" | tr '\n' ' ')"
  # shellcheck disable=SC2086 # the pids are words
  kill -TERM $tree 2>/dev/null
  sleep 3
  # shellcheck disable=SC2086
  kill -KILL $tree 2>/dev/null
  say "run $2: its process tree ($(echo "$tree" | wc -w | tr -d ' ') processes) is ended"
}

# The account's editor, node, docker and git processes that started less than $1 seconds ago: what a run started and
# left reparented to launchd. The login session's own processes are older than the run.
run_processes() {
  ps -axo pid=,uid=,etime=,comm= | awk -v uid="$(id -u)" -v limit="$1" -v self="$$" '
    function seconds(text,   days, parts, count, total, item) {
      days = 0
      if (index(text, "-")) { split(text, parts, "-"); days = parts[1]; text = parts[2] }
      count = split(text, parts, ":")
      total = 0
      for (item = 1; item <= count; item++) total = total * 60 + parts[item]
      return days * 86400 + total
    }
    $2 == uid && $1 != self && seconds($3) < limit {
      path = $0
      sub(/^ *[0-9]+ +[0-9]+ +[0-9:-]+ +/, "", path)
      name = path
      sub(/.*\//, "", name)
      if (path ~ /VSCodium/ || name ~ /^(node|docker|docker-.*|git|git-.*|com\.docker\..*)$/) print $1
    }'
}

# The jobs the editor submitted to launchd, its updater's ShipIt among them, whose program lies in the account's clone:
# launchd starts such a job again after a kill until it exits cleanly, so each is booted out. The updates they would
# install go with them.
end_editor_jobs() {
  local label program
  for label in $(launchctl print "$DOMAIN" 2>/dev/null | grep -o -i -E '[a-z0-9.-]*(shipit|vscodium)[a-z0-9.-]*' | sort -u); do
    program=$(launchctl print "$DOMAIN/$label" 2>/dev/null | sed -n 's/^[[:space:]]*program = //p')
    case "$program" in
    "$CLONE"/*)
      launchctl bootout "$DOMAIN/$label" 2>/dev/null
      say "the job $label the editor submitted is booted out"
      ;;
    esac
  done
  rm -rf "$HOME"/Library/Caches/com.vscodium.*.ShipIt
}

# Ends what is left of run $1: its job's tree from the pid file (never a process that reused the pid), its LaunchAgent,
# the jobs its editor submitted, the processes it left reparented to launchd, its copy of this script, and with $2 = engine the engine, which only a
# holder of run.lock may delete.
stop_run() {
  local id=$1 folder=$RUNS/$1 job_pid job_start leftovers since
  if [ -f "$folder/job.pid" ]; then
    read -r job_pid job_start <"$folder/job.pid"
    if [ -n "$job_pid" ] && [ "$(started_at "$job_pid")" = "$job_start" ]; then end_tree "$job_pid" "$id"; fi
  fi
  if launchctl print "$DOMAIN/remote-target.$id" >/dev/null 2>&1; then
    launchctl bootout "$DOMAIN/remote-target.$id" 2>/dev/null
    say "run $id: its LaunchAgent remote-target.$id is booted out"
  fi
  end_editor_jobs
  if [ -f "$folder/started" ]; then
    since=$(($(date +%s) - $(cat "$folder/started") + 5))
    leftovers=$(run_processes "$since" | tr '\n' ' ')
    if [ -n "$leftovers" ]; then
      # shellcheck disable=SC2086
      kill -KILL $leftovers 2>/dev/null
      say "run $id: $(echo "$leftovers" | wc -w | tr -d ' ') processes it left behind are ended"
    fi
  fi
  if [ "${2:-}" = engine ] && colima status >/dev/null 2>&1; then
    colima delete -f >/dev/null 2>&1
    say "run $id: the engine it started is deleted"
  fi
  rm -f "$BASE/incoming/$id.sh"
}

# The lock's field $1, or nothing.
lock_field() { sed -n "s/^$1=//p" "$LOCK_FILE" 2>/dev/null; }

# Takes run.lock for this run (0), or says what holds it (1). A lock whose holder is gone is a crashed run's: that run's
# leftovers are ended first.
request_lock() {
  local attempt holder
  mkdir -p "$BASE"
  for attempt in 1 2; do
    if (
      set -o noclobber
      printf 'runId=%s\ncommit=%s\nstarted=%s\nholder=%s\nholderStart=%s\n' "$run_id" "$commit" \
        "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$$" "$(started_at $$)" >"$LOCK_FILE"
    ) 2>/dev/null; then
      return 0
    fi
    holder=$(lock_field holder)
    if [ -n "$holder" ] && [ "$(started_at "$holder")" = "$(lock_field holderStart)" ]; then
      say "refused: $target is busy with run $(lock_field runId) of $(lock_field commit), started $(lock_field started) (run.lock)"
      return 1
    fi
    say "run.lock names run $(lock_field runId) of $(lock_field commit), started $(lock_field started), whose holder is gone: its leftovers are ended (attempt $attempt)"
    [ -z "$(lock_field runId)" ] || stop_run "$(lock_field runId)" engine
    rm -f "$LOCK_FILE"
  done
  say "refused: run.lock could not be taken"
  return 1
}

remove_lock() { [ "$(lock_field runId)" != "$run_id" ] || rm -f "$LOCK_FILE"; }

# The commit in the account's clone, fetched from the public repository with no credentials; prints the problem.
update_clone() {
  if [ ! -d "$CLONE/.git" ]; then
    git init -q "$CLONE" && git -C "$CLONE" remote add origin https://github.com/remote-oss/remote.git
  fi
  # Under run.lock no other git command works in the clone, so a lock file here is a cancelled run's.
  rm -f "$CLONE"/.git/*.lock
  local output status
  output=$(GIT_TERMINAL_PROMPT=0 git -C "$CLONE" -c credential.helper= fetch -q --depth 1 origin "$commit" 2>&1)
  status=$?
  [ -z "$output" ] || echo "git: ${output//$'\n'/$'\n'git: }"
  if [ "$status" -ne 0 ]; then
    echo "the clone could not fetch $commit from the public repository"
    return
  fi
  git -C "$CLONE" checkout -q -f --detach "$commit" 2>&1 | sed 's/^/git: /'
  git -C "$CLONE" clean -q -ffdx -e node_modules 2>&1 | sed 's/^/git: /'
  local head
  head=$(git -C "$CLONE" rev-parse HEAD)
  [ "$head" = "$commit" ] || echo "the clone's HEAD is $head after the checkout, not $commit"
}

# The run's LaunchAgent: this script's job phase in the account's Aqua session, started at load, never again, and with
# its output in the run's console.
write_plist() {
  local argument arguments=''
  for argument in /bin/bash "$RUN_FOLDER/macos.sh" --phase job --run-id "$run_id" --commit "$commit" \
    --launches "$launches" --target "$target" --image-version-file "$image_version_file" \
    --engine-image-sums "$engine_image_sums" --minutes "$minutes"; do
    arguments="$arguments<string>$argument</string>"
  done
  cat >"$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>$arguments</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><false/>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$CONSOLE</string>
  <key>StandardErrorPath</key><string>$CONSOLE</string>
</dict>
</plist>
PLIST
}

# What differs between the loaded LaunchAgent and the run's definition, or nothing.
agent_differences() {
  local listing differences=''
  listing=$(launchctl print "$DOMAIN/$LABEL" 2>&1)
  grep -q "path = $PLIST\$" <<<"$listing" || differences="$differences path"
  grep -q 'type = LaunchAgent$' <<<"$listing" || differences="$differences type"
  grep -q 'program = /bin/bash$' <<<"$listing" || differences="$differences program"
  grep -q 'spawn type = interactive' <<<"$listing" || differences="$differences spawn-type"
  grep -q "$RUN_FOLDER/macos.sh\$" <<<"$listing" || differences="$differences arguments"
  if grep -q -E 'keepalive|start interval|watch paths|calendar' <<<"$listing"; then differences="$differences triggers"; fi
  echo "$differences"
}

# Streams the console from byte $1 to the run phase's output; prints the new offset.
send_console() {
  local size
  size=$(wc -c <"$CONSOLE" 2>/dev/null | tr -d ' ')
  size=${size:-0}
  if [ "$size" -gt "$1" ]; then tail -c +"$(($1 + 1))" "$CONSOLE" | head -c "$((size - $1))" >&3; fi
  echo "$size"
}

# Whether this run holds run.lock, so that its end may clean up.
holding=0
# The engine's disk image the target pins, once the job has checked it.
pinned=''

# The disk images in colima's and lima's caches.
engine_images() { find "$HOME/Library/Caches/colima" "$HOME/Library/Caches/lima" -type f -size +50M 2>/dev/null; }

# The disk image in colima's cache that the pin file names, checked against its sha256: prints its path, or prints the
# problem and fails.
pinned_engine_image() {
  local line
  if [ ! -f "$engine_image_sums" ]; then
    echo "there is no pin file $engine_image_sums"
    return 1
  fi
  line=$(grep -F "  $HOME/Library/Caches/colima/" "$engine_image_sums" | head -1)
  if [ -z "$line" ]; then
    echo "$engine_image_sums pins no disk image in colima's cache"
    return 1
  fi
  if ! shasum -a 256 -c <<<"$line" >/dev/null 2>&1; then
    echo "${line#*  } does not match its sha256 in $engine_image_sums"
    return 1
  fi
  echo "${line#*  }"
}

run_phase() {
  local tokens problem differences deadline offset gone_since status code label
  if ! [[ "$commit" =~ ^[0-9a-f]{40}$ && "$launches" =~ ^[A-Za-z0-9:,.+@!_/-]+$ && "$target" =~ ^[a-z0-9-]+$ &&
    "$minutes" =~ ^[1-9][0-9]*$ && "$image_version_file" =~ ^(/[A-Za-z0-9\ ._/-]*)?$ &&
    "$engine_image_sums" =~ ^(/[A-Za-z0-9\ ._/-]*)?$ ]]; then
    say 'refused: the run phase takes a full sha, the harness entries, a target name, whole minutes and absolute paths'
    return $REFUSED
  fi
  tokens=$(token_names)
  if [ -n "$tokens" ]; then
    say "refused: the target's environment has $tokens"
    return $REFUSED
  fi
  request_lock || return $BUSY
  holding=1
  for label in $(launchctl print "$DOMAIN" 2>/dev/null | grep -o -E 'remote-target\.[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}' | sort -u); do
    [ "$label" = "$LABEL" ] || stop_run "${label#remote-target.}" engine
  done
  find "$BASE/incoming" -name '*.sh' ! -name "$run_id.sh" -delete 2>/dev/null
  end_editor_jobs
  mkdir -p "$RUN_FOLDER"
  date +%s >"$STARTED_FILE"
  problem=$(update_clone)
  if [ -n "$(sed -n '/^git: /!p' <<<"$problem")" ]; then
    sed -n '/^git: /p' <<<"$problem"
    say "refused: $(sed -n '/^git: /!p' <<<"$problem")"
    return $REFUSED
  fi
  sed -n '/^git: /p' <<<"$problem"
  say "the clone is at $commit"
  cp "$0" "$RUN_FOLDER/macos.sh"
  : >"$CONSOLE"
  write_plist
  if ! plutil -lint -s "$PLIST"; then
    say 'refused: the LaunchAgent plist is not valid'
    return $REFUSED
  fi
  launchctl bootstrap "$DOMAIN" "$PLIST" 2>&1 | sed 's/^/launchctl: /'
  differences=$(agent_differences)
  if [ -n "$differences" ]; then
    say "refused: the loaded LaunchAgent differs from the run's definition:$differences"
    return $REFUSED
  fi
  say "the LaunchAgent $LABEL runs in the account's Aqua session, from the run folder's plist and with no stored credential"
  deadline=$(($(date +%s) + minutes * 60))
  offset=0
  gone_since=''
  while [ ! -f "$EXIT_FILE" ]; do
    offset=$(send_console "$offset")
    if [ "$(date +%s)" -gt "$deadline" ]; then
      stop_run "$run_id" engine
      send_console "$offset" >/dev/null
      say "the run passed its $minutes minutes: its process tree, LaunchAgent and engine are ended"
      return $TIMED_OUT
    fi
    if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -q 'state = running'; then
      gone_since=''
    else
      if [ -z "$gone_since" ]; then
        gone_since=$(date +%s)
      elif [ $(($(date +%s) - gone_since)) -gt 30 ]; then
        send_console "$offset" >/dev/null
        status=$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null | sed -n 's/^[[:space:]]*last exit code = //p')
        say "red: the job ended with no exit file; its last exit code is ${status:-none, since the LaunchAgent is gone}"
        return $NO_EXIT_FILE
      fi
    fi
    sleep 2
  done
  send_console "$offset" >/dev/null
  code=$(cat "$EXIT_FILE")
  say "the job's exit code is $code"
  return "$code"
}

# The text with the machine's names and IPv4 addresses masked.
public_text() {
  local text=$1 name
  for name in "$(hostname -s)" "$(scutil --get ComputerName 2>/dev/null)" "$(scutil --get LocalHostName 2>/dev/null)"; do
    [ -z "$name" ] || text=${text//"$name"/<computer name>}
  done
  sed -E 's/([0-9]{1,3}\.){3}[0-9]{1,3}/<address>/g' <<<"$text"
}

write_fidelity() {
  local display image='none' disk agent='not set' digest='none found' origin='unpinned (downloaded)'
  display=$(system_profiler SPDisplaysDataType 2>/dev/null | sed -n 's/^ *UI Looks like: //p;s/^ *Resolution: //p' | tr '\n' ' ')
  if [ -n "$image_version_file" ] && [ -f "$image_version_file" ]; then
    # the lines that name a machine or a clone stay out; the file's digest names the version
    image="sha256 $(shasum -a 256 "$image_version_file" | cut -c1-12); $(grep -v -E '^(image|clone):' "$image_version_file" |
      sed 's/^ *//' | tr '\n' ' ')"
  fi
  disk=${pinned:-$(engine_images | head -1)}
  [ -z "$disk" ] || digest="sha256 $(shasum -a 256 "$disk" | cut -d' ' -f1)"
  [ -z "$pinned" ] || origin="pinned by $engine_image_sums"
  [ -z "${SSH_AUTH_SOCK:-}" ] || agent='set'
  say "fidelity:"
  say "  target: $target"
  say "  image: $(public_text "$image")"
  say "  macos: $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m)"
  say "  console: owned by $(stat -f%Su /dev/console), the job's session manager $(launchctl managername)"
  say "  display: $display"
  say "  ssh agent: SSH_AUTH_SOCK is $agent in the job's session"
  say "  node: $(node --version) ($(command -v node)); git: $(git --version | sed 's/git version //'); pnpm: $(pnpm --version)"
  say "  colima: $(colima version 2>/dev/null | head -1 | sed 's/colima version //'); lima: $(limactl --version 2>/dev/null | sed 's/limactl version //'); qemu: $(qemu-system-x86_64 --version 2>/dev/null | head -1 | sed 's/.*version //')"
  say "  engine: $(docker version --format '{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}' 2>&1), client $(docker version --format '{{.Client.Version}}' 2>&1); context $(docker context show 2>&1)"
  say "  docker cli plugins: $(docker buildx version 2>&1 | head -1); $(docker compose version 2>&1 | head -1)"
  say "  engine disk image: $digest, $origin"
  say "  engine mounts: $(colima ssh -- sh -c "mount | grep -E ' on ($HOME|$RUN_BASE_MOUNT) ' | cut -d' ' -f3,5 | tr '\n' ' '" 2>/dev/null)(the hosted runner's colima uses vz)"
  say "  commit: $commit"
  say "  started: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
}

# Keeps the logs of every container the run starts in the run's containers folder: a reader follows each container's
# logs from its start event, since the harness removes its containers and their logs with them, and died.txt records
# each container's exit code. Runs in the background; its pid is the caller's $!.
watch_containers() {
  local folder=$RUN_FOLDER/containers action id name code
  mkdir -p "$folder"
  echo "$(date -u +%FT%TZ) watching the engine's container start and die events" >>"$folder/watch.log"
  docker events --filter type=container --filter event=start --filter event=die \
    --format '{{.Action}} {{.Actor.ID}} {{.Actor.Attributes.name}} {{.Actor.Attributes.exitCode}}' 2>&1 |
    while read -r action id name code; do
      case "$action" in
      start)
        echo "$(date -u +%FT%TZ) $name $id started" >>"$folder/watch.log"
        docker logs --follow --timestamps "$id" >"$folder/$name-${id:0:12}.log" 2>"$folder/$name-${id:0:12}.err.log" &
        ;;
      die) echo "$(date -u +%FT%TZ) $name $id exit $code" >>"$folder/died.txt" ;;
      *) echo "$(date -u +%FT%TZ) $action $id $name $code" >>"$folder/watch.log" ;;
      esac
    done
}

# Runs the acceptance launches, and returns the job's code for them: 0 when they passed, else $LAUNCHES_FAILED.
run_launches() {
  local code
  say "pnpm test:acceptance:vscodium --launches $launches"
  pnpm test:acceptance:vscodium --launches "$launches"
  code=$?
  say "the launches ended with exit code $code"
  [ "$code" = 0 ] || return $LAUNCHES_FAILED
}

job_body() {
  local tokens owner manager marker pnpm_version others
  tokens=$(token_names)
  if [ -n "$tokens" ]; then
    say "refused: the job's environment has $tokens"
    return $REFUSED
  fi
  owner=$(stat -f%Su /dev/console)
  manager=$(launchctl managername)
  if [ "$owner" != "$(id -un)" ] || [ "$manager" != Aqua ]; then
    say "refused: the job runs in a $manager session, and the console is $owner's, not this account's Aqua session"
    return $REFUSED
  fi
  if [ -n "$engine_image_sums" ]; then
    if ! pinned=$(pinned_engine_image); then
      say "refused: $pinned"
      pinned=''
      return $REFUSED
    fi
    say "the engine's disk image matches its pin in $engine_image_sums"
  fi
  say "the engine: colima's default profile, started afresh with the hosted job's mounts and resolvers"
  colima delete -f >>"$RUN_FOLDER/engine.log" 2>&1
  mkdir -p "$RUN_BASE_MOUNT"
  # the hosted job's resolvers too: the VM's host gateway may time out lookups (#5162)
  if ! colima start --cpu 3 --memory 8 --mount "$HOME:w" --mount "$RUN_BASE_MOUNT:w" --dns 1.1.1.1 --dns 8.8.8.8 \
    >>"$RUN_FOLDER/engine.log" 2>&1; then
    tail -20 "$RUN_FOLDER/engine.log"
    say 'failed: colima did not start'
    return $LAUNCHES_FAILED
  fi
  others=$(engine_images | grep -v -x -F "$pinned" | tr '\n' ' ')
  if [ -n "$pinned" ] && [ -n "$others" ]; then
    say "refused: colima took a disk image its pin in $engine_image_sums does not name: $others"
    return $REFUSED
  fi
  mkdir -p "$HOME/.docker"
  printf '{"cliPluginsExtraDirs": ["%s"]}\n' "$PLUGINS" >"$HOME/.docker/config.json"
  docker context use default >/dev/null
  marker=$RUN_BASE_MOUNT/.remote-target-$run_id
  echo "$run_id" >"$marker"
  if [ "$(colima ssh -- cat "$marker" 2>/dev/null)" != "$run_id" ]; then
    rm -f "$marker"
    say "refused: the engine does not see $RUN_BASE_MOUNT, the harness's run base: colima's mounts lack it"
    return $REFUSED
  fi
  rm -f "$marker"
  pnpm_version=$(sed -n 's/.*"packageManager": *"pnpm@\([0-9.]*\).*/\1/p' "$CLONE/package.json")
  npm install -g -s --prefix "$RUN_FOLDER/pnpm" "pnpm@$pnpm_version" || {
    say "failed: pnpm $pnpm_version could not be installed"
    return $LAUNCHES_FAILED
  }
  export PATH=$RUN_FOLDER/pnpm/bin:$PATH
  write_fidelity
  cd "$CLONE" || return $LAUNCHES_FAILED
  pnpm install --frozen-lockfile || {
    say 'failed: pnpm install failed'
    return $LAUNCHES_FAILED
  }
  export HARNESS_RUN_BASE=$RUN_BASE_MOUNT
  # the target's account serves these runs alone, so the run may empty its agent at its start and end
  export REMOTE_OSS_ACCEPTANCE_EMPTY_AGENT=1
  watch_containers &
  echo $! >"$RUN_FOLDER/watcher.pid"
  run_launches
}

job_phase() {
  local code
  echo "$$ $(started_at $$)" >"$PID_FILE"
  job_body
  code=$?
  if [ -f "$RUN_FOLDER/watcher.pid" ]; then
    # with no output, since bash reports the ended watcher on stderr when it reaps it
    end_tree "$(cat "$RUN_FOLDER/watcher.pid")" "$run_id" >/dev/null 2>&1
    wait "$(cat "$RUN_FOLDER/watcher.pid")" 2>/dev/null
  fi
  colima delete -f >>"$RUN_FOLDER/engine.log" 2>&1
  rm -rf "$RUN_FOLDER/pnpm"
  # A killed harness leaves its run folder, with the run's private keys in it: they never leave the target.
  find "$RUN_BASE_MOUNT" -type f -name 'id_*' ! -name '*.pub' -delete 2>/dev/null
  echo "$code" >"$EXIT_FILE.partial"
  mv -f "$EXIT_FILE.partial" "$EXIT_FILE"
}

case "$phase" in
run)
  exec 3>&1
  run_phase
  code=$?
  if [ "$holding" = 1 ]; then
    stop_run "$run_id" engine >/dev/null
    remove_lock
  fi
  # the copy of this script the command sent is removed at every end of the run, a refusal included
  rm -f "$BASE/incoming/$run_id.sh"
  exit "$code"
  ;;
job) job_phase ;;
cancel)
  # The run's own phase first, from the pid and start time its lock names, so that it creates no LaunchAgent after
  # this; then the job's tree, the LaunchAgent and the engine.
  if [ "$(lock_field runId)" = "$run_id" ] && [ "$(started_at "$(lock_field holder)")" = "$(lock_field holderStart)" ]; then
    end_tree "$(lock_field holder)" "$run_id"
  fi
  # the engine is this run's only while run.lock names it, or names no run
  if [ -z "$(lock_field runId)" ] || [ "$(lock_field runId)" = "$run_id" ]; then
    stop_run "$run_id" engine
  else
    stop_run "$run_id"
  fi
  remove_lock
  say "run $run_id is cancelled"
  ;;
*)
  echo "remote-target: --phase is run, job or cancel, not '$phase'" >&2
  exit 2
  ;;
esac
