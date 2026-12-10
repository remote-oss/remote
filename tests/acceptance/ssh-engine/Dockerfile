# The SSH Docker host of the engine rows: the pinned dind image of the second engine (its digest is passed as
# ENGINE_IMAGE from tools/acceptance-second-engine.ts, so it is pinned in one place) with OpenSSH's server, so that a
# client reaches its own daemon as ssh://. Six accounts in the docker group each log in one way:
# - engine: the run's key (ENGINE_KEY at start);
# - engine-pw and engine-pw2: a password only (ENGINE_PASSWORD and ENGINE_PASSWORD_2 at start), keys refused;
# - engine-enc: only the run's passphrase key (ENGINE_ENC_KEY at start);
# - engine-refused: no key accepted and no password method;
# - engine-tries: no key accepted, and two tries at most (MaxAuthTries 2).
# The server keeps no penalties per source address (PerSourcePenalties no): every login here comes from the one gateway
# address, and the logins that end before they authenticate, a declined question's among them, would otherwise make it
# close the connections that follow, before ssh asks anything.
# libstdc++ is what a musl server's node needs to start here, and curl and GNU wget are the download tools the server install
# looks for, and TCP forwarding is on (Alpine's sshd refuses it) because the window reaches its server through it: a
# Remote - SSH window opens on this host as on tests/acceptance/host (card #4327).
# The client's docker CLI runs `docker system dial-stdio` here, so docker is linked where sshd's PATH finds it.
# The image's own OpenSSH client is upgraded with the server: Alpine's index holds only the newest revision of a
# package, and a server of a newer revision than the client the image ships can't be installed beside it.
ARG ENGINE_IMAGE
FROM ${ENGINE_IMAGE}

RUN apk add --no-cache --upgrade openssh-client-default openssh-server shadow libstdc++ curl wget \
  && ln -s /usr/local/bin/docker /usr/bin/docker \
  && (getent group docker >/dev/null || addgroup -S docker) \
  && for account in engine engine-pw engine-pw2 engine-enc engine-refused engine-tries; do \
       adduser -D -s /bin/sh "$account" && addgroup "$account" docker && sed -i "s/^$account:!/$account:*/" /etc/shadow; \
     done \
  && install -d -m 755 /etc/ssh/keys \
  && printf '%s\n' \
       'PasswordAuthentication no' \
       'KbdInteractiveAuthentication no' \
       'PubkeyAuthentication yes' \
       'AllowTcpForwarding yes' \
       'PerSourcePenalties no' \
       'AuthorizedKeysFile /etc/ssh/keys/%u' \
       'Match User engine-pw,engine-pw2' \
       '  PasswordAuthentication yes' \
       '  PubkeyAuthentication no' \
       'Match User engine-tries' \
       '  MaxAuthTries 2' \
       > /etc/ssh/sshd_config.d/engine.conf

COPY start-ssh-engine /usr/local/bin/start-ssh-engine
ENTRYPOINT ["/usr/local/bin/start-ssh-engine"]
