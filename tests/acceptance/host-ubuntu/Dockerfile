# The second SSH host of the acceptance tests: Ubuntu 26.04, whose coreutils are uutils, so the rows that read a host's
# tools meet a userland that is neither GNU nor BusyBox. OpenSSH's server, key login only, and two users: harness, whose
# login shell is POSIX sh (dash, Ubuntu's /bin/sh) unless HOST_SHELL names another (the shells of the shell variants,
# bash, zsh, fish, tcsh, csh and mksh, are installed), and harness-mute, whose login shell is the Alpine host's
# mute-shell (it answers only a command given with -c), taken from that image's folder (the build context
# alpine-host). harness-bash logs in by key with bash as its login shell, which sshd starts as a login shell that reads
# ~/.bash_profile or ~/.profile on a connect with no command, unlike the Alpine host's bash: the window rows about what
# a startup file does to the connect run on it. Its home starts empty, as the Alpine account's does, without the
# skeleton's .profile, .bashrc and .bash_logout, so that a row reads only the startup files it writes. The Alpine host's
# other accounts are its own. GNU wget and curl are installed so that
# start-sshd can leave the host with the one download tool a run asks for (HOST_FETCH). iptables lets a test drop the
# packets of port 22 and bring them back (the container runs with NET_ADMIN), xauth lets sshd forward X11, procps gives
# the process tools, and netcat-openbsd the nc the rows talk to a port with. busybox (not as /bin/sh) gives the stand-in
# server a listener that runs a program per connection, which OpenBSD's nc has no option for. libstdc++6 is what the
# glibc server's node needs, installed by name so that it never depends on another package pulling it in. Three more
# users log in by keyboard-interactive through PAM, Ubuntu's sshd being built with it: harness-2fa answers a password,
# then a one-time code of the run's secret (libpam-google-authenticator, after pam_unix in sshd's auth stack), and
# harness-expired a password that start-sshd marks expired, so the login asks for a new one (F-2306 AC-27). A third,
# harness-odd, is first asked "Favourite colour? " with its answer shown, a question the extension doesn't recognise:
# the same module asks it with a prompt of its own and a fixed secret, its result ignored; then the password. Left
# unanswered, the login ends at sshd's LoginGraceTime, 120 s, a global setting (F-2308 AC-12). harness-notmp logs in
# by key and may not create anything in /tmp: start-sshd gives it an ACL entry there without write (acl gives setfacl),
# which a row removes with `setfacl -x u:harness-notmp /tmp` and puts back. This host's OpenSSH (10.2) keeps a
# forwarded agent's socket under ~/.ssh/agent, so the agent still reaches the account (F-2311 AC-23, AC-26).
# The build makes pam_loginuid optional in sshd's PAM stack: Docker drops CAP_AUDIT_CONTROL, so a process
# that already carries a login uid — as a lab room's processes do — cannot set its own, and the required
# module would end every session; optional is the usual setting for sshd in a container, as the
# conformance sshlab images do.
# ubuntu:26.04, pinned by the digest of its multi-platform index so that every run builds the same host.
FROM ubuntu:26.04@sha256:6a06111c3b0a8600feadb270aec771dc239bf407b25625f93f44ab00e11f4d3c

# The apt step goes through apt-fetch.sh (#3406): bounded attempts, and an Ubuntu mirror given as UBUNTU_MIRROR, which
# the harness sets to the runner's own when the runner's apt sources name an official Ubuntu mirror (in CI,
# azure.archive.ubuntu.com) and leaves empty elsewhere, so a local build keeps archive.ubuntu.com and
# security.ubuntu.com. Any official mirror is safe: apt checks each Release file's signature against Ubuntu's archive
# keys whichever mirror serves it, and nothing here relaxes that check.
ARG UBUNTU_MIRROR=
COPY apt-fetch.sh /usr/local/sbin/apt-fetch
RUN apt-fetch \
    openssh-server openssh-client xauth iptables procps netcat-openbsd wget curl ca-certificates busybox libstdc++6 \
    bash zsh fish tcsh csh mksh libpam-google-authenticator acl \
  && rm -rf /var/lib/apt/lists/* \
  && ssh-keygen -A \
  && useradd -m -s /bin/sh harness \
  && usermod -p '*' harness \
  && printf '%s\n' \
    'PasswordAuthentication no' \
    'KbdInteractiveAuthentication no' \
    'PubkeyAuthentication yes' \
    'PermitRootLogin no' \
    'AllowTcpForwarding yes' \
    'AllowAgentForwarding yes' \
    'X11Forwarding yes' \
    'Match User harness-2fa,harness-expired,harness-odd' \
    '  KbdInteractiveAuthentication yes' \
    '  PasswordAuthentication no' \
    '  PubkeyAuthentication no' \
    > /etc/ssh/sshd_config.d/harness.conf \
  && printf '%s\n' \
    'auth [success=1 default=ignore] pam_succeed_if.so quiet user != harness-odd' \
    'auth [default=ignore] pam_google_authenticator.so secret=/etc/ssh/harness-odd.question user=root echo_verification_code [authtok_prompt=Favourite colour? ]' \
    'auth required pam_unix.so' \
    'auth required pam_google_authenticator.so nullok' \
    > /etc/pam.d/harness-auth \
  && sed -i 's/^@include common-auth$/@include harness-auth/' /etc/pam.d/sshd \
  && grep -qx '@include harness-auth' /etc/pam.d/sshd \
  && sed -i 's/^session\s\+required\s\+pam_loginuid\.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
  && grep -qx 'session optional pam_loginuid.so' /etc/pam.d/sshd \
  && printf '%s\n' 'JBSWY3DPEHPK3PXP' '" TOTP_AUTH' > /etc/ssh/harness-odd.question \
  && chmod 400 /etc/ssh/harness-odd.question \
  && useradd -m -s /bin/sh harness-2fa \
  && useradd -m -s /bin/sh harness-expired \
  && useradd -m -s /bin/sh harness-odd \
  && useradd -m -s /bin/sh harness-notmp \
  && usermod -p '*' harness-notmp \
  && useradd -m -s /bin/bash harness-bash \
  && find /home/harness-bash -mindepth 1 -delete \
  && usermod -p '*' harness-bash

COPY --from=alpine-host mute-shell /usr/local/bin/mute-shell
RUN chmod 755 /usr/local/bin/mute-shell \
  && echo /usr/local/bin/mute-shell >> /etc/shells \
  && useradd -m -s /usr/local/bin/mute-shell harness-mute \
  && usermod -p '*' harness-mute

COPY start-sshd /usr/local/bin/start-sshd

EXPOSE 22
ENTRYPOINT ["/usr/local/bin/start-sshd"]
