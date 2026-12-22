# sshtarget image `alpine-bare`: musl with sshd only (none of what a VS Code Server needs). Lab fixture code.
FROM alpine:3.20
RUN apk add --no-cache openssh-server openssh-sftp-server \
 && adduser -D -u 1000 -h /home/lab -s /bin/ash lab \
 && mkdir -p /etc/lab /var/log/lab
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
