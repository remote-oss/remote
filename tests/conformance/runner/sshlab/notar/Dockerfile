# sshtarget image `notar`: the `debian` image with tar removed; curl is present. A server install that needs tar on the
# target has no tar to unpack with. Lab fixture code. Everything else is the `debian` image's.
FROM debian:bookworm-slim AS pam
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc libc6-dev libpam0g-dev
COPY pam_lab_challenges.c /src/
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /src/pam_lab_challenges.so /src/pam_lab_challenges.c -lpam

FROM debian:bookworm-slim
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server libpam-google-authenticator iproute2 tinyproxy git curl ca-certificates procps tar zsh fish csh tcsh ksh \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
 && useradd -m -u 1000 -s /bin/bash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY --from=pam /src/pam_lab_challenges.so /usr/local/lib/security/pam_lab_challenges.so
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
# Last, after every package step: tar is Essential and dpkg depends on it, so it goes with both forced. No package is
# installed after this (dpkg would need tar back). The build fails unless tar is gone from every path and curl runs.
RUN dpkg --purge --force-remove-essential --force-depends tar \
 && for p in /bin/tar /usr/bin/tar /usr/local/bin/tar /bin/busybox /usr/bin/busybox; do \
      if [ -e $p ]; then echo "notar: $p is present" >&2; exit 1; fi; done \
 && if command -v tar >/dev/null; then echo "notar: tar is on PATH" >&2; exit 1; fi \
 && curl --version >/dev/null && echo "notar: no tar; curl present"
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
