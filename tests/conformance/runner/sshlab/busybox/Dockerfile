# sshtarget image `busybox`: busybox userland, no bash, dropbear as sshd (OpenSSH would need a full userland around it).
# dropbear and the shared libraries it links come from Alpine's package, copied into the busybox image. Lab fixture code.
FROM alpine:3.20 AS dropbear
RUN apk add --no-cache dropbear openssh-sftp-server \
 && mkdir /staging \
 && tar -hcf - /usr/sbin/dropbear /lib/libc.musl-* \
      /usr/lib/ssh/sftp-server \
      $(ldd /usr/sbin/dropbear /usr/lib/ssh/sftp-server | awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^\//) print $i }' | sort -u) \
    | tar -xf - -C /staging

FROM busybox:musl
COPY --from=dropbear /staging/ /
RUN mkdir -p /home /etc/lab /var/log/lab \
 && touch /etc/shadow && chmod 600 /etc/shadow \
 && adduser -D -u 1000 -h /home/lab -s /bin/sh lab \
 && echo /bin/sh > /etc/shells
COPY entrypoint.sh /usr/local/sbin/lab-entrypoint
COPY lab-ssh-session /usr/local/bin/lab-ssh-session
RUN chmod 0755 /usr/local/sbin/lab-entrypoint
ENTRYPOINT ["/usr/local/sbin/lab-entrypoint"]
