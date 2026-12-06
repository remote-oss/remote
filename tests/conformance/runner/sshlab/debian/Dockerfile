# sshtarget image `debian` (the default system; also `amd64` when built on an x86_64 host). Lab fixture code.
# Also the image of bastions (jump, jump2, proxycmd) and of the `proxy` container (tinyproxy).
# The `challenges` variant's PAM module (pam_lab_challenges.c), built here and copied in; no compiler in the image.
FROM debian:bookworm-slim AS pam
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc libc6-dev libpam0g-dev
COPY pam_lab_challenges.c /src/
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /src/pam_lab_challenges.so /src/pam_lab_challenges.c -lpam

FROM debian:bookworm-slim
# Host keys made by the package are removed: each container makes its own. pam_loginuid cannot work in a container, so
# it is optional (as "required" it would end every session). de_DE.UTF-8 is generated for the `locale-de` variant
# (kit #328), so its German login shells set their locale without a warning.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server libpam-google-authenticator iproute2 tinyproxy git curl ca-certificates procps tar zsh fish csh tcsh ksh \
      locales \
 && sed -i 's/^# *\(de_DE\.UTF-8 UTF-8\)$/\1/' /etc/locale.gen && locale-gen \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
 && useradd -m -u 1000 -s /bin/bash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY --from=pam /src/pam_lab_challenges.so /usr/local/lib/security/pam_lab_challenges.so
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
