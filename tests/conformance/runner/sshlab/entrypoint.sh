#!/bin/sh
# Entrypoint of every sshtarget image (kit/fixtures/sshlab; spec docs/sshtarget.md). Lab fixture code, POSIX sh so it
# also runs on busybox. It sets the target up from the variables `sshtarget up` passes (all LAB_* names, empty when
# unused), then runs only sshd (dropbear on the busybox image), logging at VERBOSE to $LOG for `sshtarget log`.
# `lab-entrypoint rekey` (through `sshtarget rekey`) makes new host keys and reloads sshd.
set -eu

H=/home/lab
LOG=/var/log/lab/sshd.log
PID=/run/lab-sshd.pid

die() { echo "lab-entrypoint: $*" >&2; exit 1; }

hostkeys() {
  if command -v sshd >/dev/null 2>&1; then
    rm -f /etc/ssh/ssh_host_*
    ssh-keygen -A >/dev/null
  else
    # dropbear -R makes missing host keys at the next connection, in the connection's own process, so removing the
    # files is enough when the listener started without keys (a new container always does)
    rm -f /etc/dropbear/dropbear_*_host_key
  fi
}

if [ "${1:-}" = rekey ]; then
  hostkeys
  if command -v sshd >/dev/null 2>&1; then kill -HUP "$(cat "$PID")"; fi   # sshd re-executes and reads the new keys
  exit 0
fi

mkdir -p /etc/lab /var/log/lab /etc/dropbear /run/sshd
# Host keys belong to one container: a new one (also one started from a committed `preinstalled` image) gets new keys
# and an empty log; a restarted one (a resumed run) keeps both.
if [ "$(cat /etc/lab/instance 2>/dev/null || true)" != "${LAB_INSTANCE:-}" ]; then
  hostkeys
  : > "$LOG"
  echo "${LAB_INSTANCE:-}" > /etc/lab/instance
fi

# The lab HOME (R-42): the lab's Git identity, no credential helper, nothing of a real user. Seeded at every start,
# because `smallhome` mounts an empty tmpfs over it.
mkdir -p "$H/.ssh"
if [ ! -f "$H/.gitconfig" ]; then
  printf '[user]\n\tname = Lab User\n\temail = lab-user@example.invalid\n[init]\n\tdefaultBranch = main\n' > "$H/.gitconfig"
fi
# every key line runs the R-42 session wrapper (a rebuilt environment in the lab HOME), as on the lab's own SSH host;
# LAB_KEY_OPTIONS (`nopf`, kit #421: no-port-forwarding) joins the line's options before it, comma-separated
opts="${LAB_KEY_OPTIONS:+${LAB_KEY_OPTIONS},}"
printf '%s\n' "${LAB_AUTHORIZED_KEYS:-}" | sed "/./s|^|${opts}command=\"/usr/local/bin/lab-ssh-session\" |" > "$H/.ssh/authorized_keys"
if [ "${LAB_NOISY:-}" = 1 ]; then   # `noisy`: login profiles that print a line
  for f in .profile .bashrc .zshrc .config/fish/config.fish .cshrc; do   # ksh reads .profile
    mkdir -p "$(dirname "$H/$f")"
    if ! grep -q lab-noisy "$H/$f" 2>/dev/null; then
      echo 'echo "lab-noisy: this profile prints a line at every start"  # lab-noisy' >> "$H/$f"
    fi
  done
fi
chown -R 1000:1000 "$H"
# `filled`: a root-owned filler takes the free space of the target's own HOME tmpfs (sized to hold a server once freed),
# leaving LAB_FILLER_FREE KiB: room for the install's first step (the CLI) but not for the extracted server, so the
# unpack fails for lack of space (F-2403 7.E2) until `sshtarget free` removes the filler mid-case (athena on #227 item 14
# and kit #232).
if [ "${LAB_FILLER:-}" = 1 ] && [ ! -f "$H/.lab-filler" ]; then
  avail=$(df -Pk "$H" | awk 'NR == 2 {print $4}')
  blocks=$(( (avail - ${LAB_FILLER_FREE:-0}) / 64 ))
  if [ "$blocks" -gt 0 ]; then
    dd if=/dev/zero of="$H/.lab-filler" bs=64k count="$blocks" 2>/dev/null || true
  else
    : > "$H/.lab-filler"
  fi
  chmod 600 "$H/.lab-filler"
fi
chmod 700 "$H/.ssh"
chmod 600 "$H/.ssh/authorized_keys"

# Password: the run's lab value, or none. "*" rather than a locked "!": OpenSSH without PAM refuses even key logins to
# a locked account.
if [ -n "${LAB_PASSWORD:-}" ]; then
  echo "lab:$LAB_PASSWORD" | chpasswd
else
  sed -i 's/^lab:[^:]*:/lab:*:/' /etc/shadow
fi

# Login shell: the image's own unless the run asks for zsh, fish, sh, csh, tcsh or ksh.
if [ ! -f /etc/lab/shell.orig ]; then grep '^lab:' /etc/passwd | cut -d: -f7 > /etc/lab/shell.orig; fi
shell=$(cat /etc/lab/shell.orig)
if [ -n "${LAB_SHELL:-}" ]; then shell=$(command -v "$LAB_SHELL") || die "this image has no $LAB_SHELL"; fi
sed -i "s#^\(lab:\([^:]*:\)\{5\}\).*#\1$shell#" /etc/passwd

# `otp`: PAM keyboard-interactive, the lab password (pam_unix) and then the TOTP code; the distribution's account and
# session lines are kept. The secret file is root's, read through the module's user=root.
if [ -f /etc/pam.d/sshd ] && [ ! -f /etc/lab/pam-sshd.orig ]; then cp /etc/pam.d/sshd /etc/lab/pam-sshd.orig; fi
# `pwchange`: the lab password expires now, so PAM (the distribution's own stack, through keyboard-interactive) asks
# for a new one at login. chpasswd above set today's date; this runs after it.
if [ -n "${LAB_PWCHANGE:-}" ]; then chage -d 0 lab; fi
if [ -n "${LAB_CHALLENGES:-}" ]; then
  # `challenges`: the case's texts and the run's answers, as data in a root-only file the module reads (never a command
  # line); the distribution's account and session lines are kept
  [ -f /etc/lab/pam-sshd.orig ] || die "this image has no PAM for sshd (challenges needs it)"
  [ -f /usr/local/lib/security/pam_lab_challenges.so ] || die "this image has no pam_lab_challenges (rebuild it)"
  umask 077; printf '%s' "$LAB_CHALLENGES" > /etc/lab/challenges; umask 022
  { echo 'auth required /usr/local/lib/security/pam_lab_challenges.so'
    grep -vE '^[[:space:]]*-?auth[[:space:]]|^@include[[:space:]]+common-auth' /etc/lab/pam-sshd.orig || true
  } > /etc/pam.d/sshd
elif [ -n "${LAB_OTP_SECRET:-}" ]; then
  [ -f /etc/lab/pam-sshd.orig ] || die "this image has no PAM for sshd (otp needs it)"
  printf '%s\n" TOTP_AUTH\n' "$LAB_OTP_SECRET" > /etc/lab/otp
  chmod 400 /etc/lab/otp
  { echo 'auth required pam_unix.so'
    echo 'auth required pam_google_authenticator.so secret=/etc/lab/otp user=root'
    grep -vE '^[[:space:]]*-?auth[[:space:]]|^@include[[:space:]]+common-auth' /etc/lab/pam-sshd.orig || true
  } > /etc/pam.d/sshd
else
  if [ -f /etc/lab/pam-sshd.orig ]; then cp /etc/lab/pam-sshd.orig /etc/pam.d/sshd; fi
fi
if [ -z "${LAB_OTP_SECRET:-}" ]; then rm -f /etc/lab/otp; fi
if [ -z "${LAB_CHALLENGES:-}" ]; then rm -f /etc/lab/challenges; fi
unset LAB_CHALLENGES   # from here on the answers live in the root-only file only (athena on #222)

# `cert`: the run's user CA
if [ -n "${LAB_USER_CA:-}" ]; then printf '%s\n' "$LAB_USER_CA" > /etc/lab/user_ca.pub; else rm -f /etc/lab/user_ca.pub; fi

port=${LAB_SSH_PORT:-22}
# `slow`: netem on the target's own interface; `unreachable` (LAB_NETEM=drop-ssh): an ingress DROP of TCP to the
# sshd port, so ARP still answers and a client's connect times out silently (no reject, no "no route") (the
# container has NET_ADMIN for it)
if [ -n "${LAB_NETEM:-}" ]; then
  command -v tc >/dev/null 2>&1 || die "this image has no tc"
  # shellcheck disable=SC2086  # netem's arguments, split on purpose
  if [ "$LAB_NETEM" = drop-ssh ]; then
    tc qdisc replace dev eth0 ingress
    tc filter add dev eth0 parent ffff: protocol ip u32 match ip protocol 6 0xff match ip dport "$port" 0xffff action drop
  else
    tc qdisc replace dev eth0 root netem $LAB_NETEM
  fi
fi

case "${LAB_ROLE:-sshd}" in
  idle)   # `refused`: a host that runs, with nothing on port 22
    exec tail -f /dev/null ;;
  proxy)  # `proxy`: an HTTP proxy for the inner network, the offline target's only way out (debian image only)
    printf 'Port 8888\nListen 0.0.0.0\nTimeout 600\nAllow %s\nLogLevel Warning\nUser nobody\nGroup nogroup\n' \
      "${LAB_PROXY_ALLOW:-}" > /etc/lab/tinyproxy.conf
    exec tinyproxy -d -c /etc/lab/tinyproxy.conf ;;
esac

rm -f "$PID"
if command -v sshd >/dev/null 2>&1; then
  ssh-keygen -A >/dev/null
  # sshd keeps the first value it reads for an option, so the run's variant lines come first, the lab defaults after
  { printf '%s\n' "${LAB_SSHD_OPTIONS:-}"
    cat <<EOF
Port $port
LogLevel VERBOSE
PidFile $PID
PermitRootLogin no
AuthorizedKeysFile .ssh/authorized_keys
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PrintMotd no
Subsystem sftp internal-sftp
EOF
    if [ -f /etc/pam.d/sshd ]; then echo 'UsePAM yes'; fi
    echo "ForceCommand /usr/local/bin/lab-ssh-session"   # R-42: every login method (key, password, OTP, certificate)
} > /etc/lab/sshd_config
  exec "$(command -v sshd)" -D -f /etc/lab/sshd_config -E "$LOG"
fi

# busybox: dropbear in the foreground (-F), logging to stderr (-E, into $LOG; dropbear has no VERBOSE level), host keys
# made on demand (-R), no root login (-w), no password logins (-s) unless the run set a password
set -- -F -E -R -w -p "$port" -P "$PID" -c /usr/local/bin/lab-ssh-session   # -c: every login method runs the R-42 wrapper
if [ -z "${LAB_PASSWORD:-}" ]; then set -- "$@" -s; fi
exec dropbear "$@" >> "$LOG" 2>&1
