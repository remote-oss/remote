# sshtarget image `fedora`. Lab fixture code.
# `latest` rather than a release number: an end-of-life release's repositories move to the archive and dnf fails there.
# The `challenges` variant's PAM module (pam_lab_challenges.c), built here and copied in; no compiler in the image.
FROM fedora:latest AS pam
RUN dnf install -y gcc pam-devel
COPY pam_lab_challenges.c /src/
RUN gcc -shared -fPIC -O2 -Wall -Werror -o /src/pam_lab_challenges.so /src/pam_lab_challenges.c -lpam

FROM fedora:latest
# cracklib-dicts: pam_pwquality's dictionary, as on a Fedora host; without it `pwchange` fails at the new password
RUN dnf install -y openssh-server google-authenticator cracklib-dicts iproute-tc git-core curl tar procps-ng zsh fish tcsh ksh shadow-utils \
 && dnf clean all \
 && rm -f /etc/ssh/ssh_host_* \
 && sed -i 's/^session\s\+required\s\+pam_loginuid.so/session optional pam_loginuid.so/' /etc/pam.d/sshd \
 && useradd -m -u 1000 -s /bin/bash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY --from=pam /src/pam_lab_challenges.so /usr/local/lib/security/pam_lab_challenges.so
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
