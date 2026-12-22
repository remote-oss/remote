# sshtarget image `oldglibc`: Ubuntu 18.04, glibc 2.27 (older than 2.28), for the architecture of the host that builds
# it (arm64 or amd64). Bionic is still served by ports.ubuntu.com during its ESM years. Lab fixture code.
FROM ubuntu:18.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      openssh-server iproute2 git curl ca-certificates procps tar \
 && rm -rf /var/lib/apt/lists/* \
 && rm -f /etc/ssh/ssh_host_* \
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
 && useradd -m -u 1000 -s /bin/bash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
