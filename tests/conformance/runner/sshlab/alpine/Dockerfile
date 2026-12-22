# sshtarget image `alpine`: musl, with what a VS Code Server needs there (libstdc++, libgcc, bash, curl, tar, procps),
# plus git and tc. Alpine's sshd is built without PAM, so no `otp`. Lab fixture code.
FROM alpine:3.20
RUN apk add --no-cache openssh-server openssh-sftp-server libstdc++ libgcc bash curl tar procps git iproute2-tc \
 && adduser -D -u 1000 -h /home/lab -s /bin/ash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
