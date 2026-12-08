# sshtarget image `nodl`: the `debian` image with no downloader (no curl, no wget, no busybox and so no busybox wget
# applet); tar is present. A server install that needs to download on the target has nothing to download with.
# Lab fixture code. Everything else is the `debian` image's.
FROM debian:bookworm-slim AS pam
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc libc6-dev libpam0g-dev
COPY pam_lab_challenges.c /src/
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /src/pam_lab_challenges.so /src/pam_lab_challenges.c -lpam

FROM debian:bookworm-slim
# The debian image's packages without curl (ca-certificates stays: it downloads nothing).
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server libpam-google-authenticator iproute2 tinyproxy git ca-certificates procps tar zsh fish csh tcsh ksh \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
 && useradd -m -u 1000 -s /bin/bash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY --from=pam /src/pam_lab_challenges.so /usr/local/lib/security/pam_lab_challenges.so
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
# The build fails unless the image is what its name says: no downloader on any path, tar present and working.
RUN for t in curl wget busybox; do \
      if command -v $t >/dev/null || ls /bin/$t /usr/bin/$t /sbin/$t /usr/sbin/$t /usr/local/bin/$t 2>/dev/null | grep -q .; then \
        echo "nodl: $t is present" >&2; exit 1; fi; \
    done \
 && tar --version >/dev/null && echo "nodl: no curl, no wget, no busybox; tar present"
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
