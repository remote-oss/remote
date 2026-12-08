/**
 * @fileoverview A Git-over-SSH repository server of the run (card #4665, for F-1003): OpenSSH's server and Git in a
 * container on the run's own engine, on the engine's default network. Dev containers and the bootstrap container of a
 * clone in a volume run on that network too, so they reach the server at its container's address. Its one account,
 * `git`, accepts only a key the fixture makes. A row that wants a clone or a fetch to get through runs it inside
 * `withClientKey`, which adds that key to the run's agent and removes it after, so the agent holds no key for every
 * other row. The image is built from the text below, in the run folder, so that a change of it reaches only the rows
 * that import this module.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {logged, ownEngineDocker} from './engine-fixture.ts';
import {
  knownHostsLineOf,
  repositoryPathOf,
  scpUrlOf,
  sshUrlOf,
} from './git-ssh-text.ts';
import {passphrase} from './key-windows.ts';
import {
  agentAdd,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from './harness.ts';

const execFileAsync = promisify(execFile);

/** The server's image; it also has the Git and OpenSSH clients a row's own container may use. */
export const GIT_SSH_IMAGE = 'remote-oss-acceptance-git-ssh-server:1';

/**
 * The image's Dockerfile: the harness host's Alpine, pinned by the same digest, with OpenSSH's server and Git. The
 * account `git` has git-shell as its shell. Alpine's adduser locks the account with `!`, which sshd takes as a refusal
 * of every method, keys too; `*` leaves it with no password and open to keys. The OpenSSH client is upgraded with the
 * server, as in `../ssh-engine`, because Alpine's index holds only the newest revision of each.
 */
const GIT_SSH_DOCKERFILE = [
  'FROM alpine:3.22@sha256:5291449c3df73caf6ed85e649dec1b9e818b39a5d8c871e97afc13e9cd5e8fa8',
  'RUN apk add --no-cache --upgrade openssh-client-default openssh-server git \\',
  '  && test -x /usr/bin/git-shell \\',
  '  && adduser -D -s /usr/bin/git-shell git \\',
  "  && sed -i 's/^git:!/git:*/' /etc/shadow \\",
  '  && install -d -m 755 -o git -g git /srv/git \\',
  "  && printf '%s\\n' 'HostKey /etc/ssh/ssh_host_ed25519_key' 'PasswordAuthentication no' \\",
  "       'KbdInteractiveAuthentication no' 'PubkeyAuthentication yes' 'AllowUsers git' \\",
  '       > /etc/ssh/sshd_config.d/git-ssh-server.conf',
  'COPY start-git-ssh-server /usr/local/bin/start-git-ssh-server',
  'ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-git-ssh-server"]',
  '',
].join('\n');

/**
 * The image's entry point: makes the container's ed25519 host key, installs the one key the `git` account accepts
 * (`GIT_CLIENT_KEY`), then runs sshd in the foreground, logging to the container's output.
 */
const GIT_SSH_START = [
  'set -eu',
  "ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key",
  'install -d -m 700 -o git -g git /home/git/.ssh',
  'printf \'%s\\n\' "$GIT_CLIENT_KEY" > /home/git/.ssh/authorized_keys',
  'chown git:git /home/git/.ssh/authorized_keys',
  'chmod 600 /home/git/.ssh/authorized_keys',
  'exec /usr/sbin/sshd -D -e',
  '',
].join('\n');

/** Writes the image's build folder in the run folder and builds it; a later build of the same text is Docker's cache. */
async function imageBuild(): Promise<string> {
  const context = path.join(variable('HARNESS_RUN_FOLDER'), 'git-ssh-image');
  mkdirSync(context, {recursive: true});
  writeFileSync(path.join(context, 'Dockerfile'), GIT_SSH_DOCKERFILE);
  writeFileSync(path.join(context, 'start-git-ssh-server'), GIT_SSH_START);
  return ownEngineDocker('build', '--quiet', '--tag', GIT_SSH_IMAGE, context);
}

/** The environment that points `ssh-add` at the run's agent. */
function agentEnvironment(): NodeJS.ProcessEnv {
  return {...process.env, SSH_AUTH_SOCK: variable('HARNESS_AGENT_SOCKET')};
}

/** Whether the run's agent holds no key: `ssh-add -l` exits 1 then, and 0 with a key. */
export async function agentHoldsNoKey(): Promise<boolean> {
  try {
    await execFileAsync('ssh-add', ['-l'], {env: agentEnvironment()});
    return false;
  } catch (error) {
    if ((error as {code?: unknown}).code === 1) {
      return true;
    }
    throw error;
  }
}

/**
 * Runs `body` with the server's client key in the run's agent, and removes the key after, whatever `body` does, so
 * that the agent holds no key for the next row.
 */
export async function withClientKey<Result>(
  server: GitSshServer,
  body: () => Promise<Result>,
): Promise<Result> {
  await agentAdd(server.clientKeyFile, {confirm: false});
  try {
    return await body();
  } finally {
    await execFileAsync('ssh-add', ['-d', server.clientKeyFile], {
      env: agentEnvironment(),
    });
  }
}

/** A Git-over-SSH repository server of the run, as a container on the run's engine reaches it. */
export interface GitSshServer {
  /** The repository's URL as a container on the run's engine reaches it: `ssh://git@<container address>:22/srv/git/<name>.git`. */
  urlFor(name: string): string;
  /** The same in scp form, `git@<address>:/srv/git/<name>.git`. */
  scpUrlFor(name: string): string;
  /** Makes a bare repository `<name>` with one commit on `main` holding `files`. */
  repository(
    name: string,
    files: Readonly<Record<string, string>>,
  ): Promise<void>;
  /** The `known_hosts` line of the server's host key, for the address above. */
  knownHostsLine: string;
  /** The private key file whose public half the server's `git` account accepts; `withClientKey` adds it to the run's agent. */
  clientKeyFile: string;
  stop(): Promise<void>;
}

/** The build of the server's image, made once per process. */
let imageBuilt: Promise<string> | undefined;

/** How many servers this process has started, which names the next one. */
let serversStarted = 0;

/**
 * Makes a work tree of the files copied to `$1`, commits them on `main`, and pushes the commit to a new bare repository
 * at `$2`, which the `git` account then owns. The copied files keep the client's owner, and Git as root refuses a work
 * tree another user owns, so root takes them first.
 */
const SEED_SCRIPT = [
  'set -eu',
  'chown -R root:root "$1"',
  'git init -q -b main "$1"',
  'git -C "$1" add -A',
  'git -C "$1" -c user.name=harness -c user.email=harness@localhost commit -q --allow-empty -m seed',
  'git init -q --bare -b main "$2"',
  'git -C "$1" push -q "$2" main',
  'chown -R git:git "$2"',
  'rm -rf "$1"',
].join('\n');

/** The IPv4 address of container `name` on the one network it was started on, the engine's default. */
async function addressOf(name: string): Promise<string> {
  const address = await ownEngineDocker(
    'inspect',
    '--format',
    '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
    name,
  );
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(address)) {
    throw new Error(
      `the Git server ${name} has no IPv4 address on the engine's default network: '${address}'`,
    );
  }
  return address;
}

/**
 * Starts a Git-over-SSH repository server of the run and waits until its sshd answers. The server makes its host key
 * at start; the fixture makes the client key in the run folder and gives the server its public half.
 */
export async function gitSshServer(
  options: {passphrase?: boolean} = {},
): Promise<GitSshServer> {
  imageBuilt ??= imageBuild();
  await logged('the Git server image build', () => imageBuilt);
  serversStarted += 1;
  const name = runScopedName(`git-ssh${String(serversStarted)}`);
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  const clientKeyFile = path.join(folder, 'id_git');
  await execFileAsync('ssh-keygen', [
    '-q',
    '-t',
    'ed25519',
    '-N',
    options.passphrase === true ? passphrase() : '',
    '-C',
    name,
    '-f',
    clientKeyFile,
  ]);
  const clientKey = readFileSync(`${clientKeyFile}.pub`, 'utf8').trim();
  await logged('the Git server start', () =>
    ownEngineDocker(
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      ...runLabelArguments(),
      '--env',
      `GIT_CLIENT_KEY=${clientKey}`,
      GIT_SSH_IMAGE,
    ),
  );
  async function stop(): Promise<void> {
    await ownEngineDocker('rm', '-f', name).catch(() => undefined);
  }
  try {
    const address = await addressOf(name);
    await logged(`sshd in ${name}`, () =>
      waitFor(
        `sshd in ${name}`,
        async () =>
          (await ownEngineDocker(
            'exec',
            name,
            'ssh-keyscan',
            '-q',
            '-t',
            'ed25519',
            '127.0.0.1',
          ).catch(() => '')) !== '',
        60_000,
      ),
    );
    const knownHostsLine = knownHostsLineOf(
      address,
      await ownEngineDocker(
        'exec',
        name,
        'cat',
        '/etc/ssh/ssh_host_ed25519_key.pub',
      ),
    );
    async function repository(
      repositoryName: string,
      files: Readonly<Record<string, string>>,
    ): Promise<void> {
      const bare = repositoryPathOf(repositoryName);
      const seed = path.join(folder, `seed-${repositoryName}`);
      mkdirSync(seed, {recursive: true});
      for (const [file, text] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(seed, file)), {recursive: true});
        writeFileSync(path.join(seed, file), text);
      }
      const work = `/tmp/seed-${repositoryName}`;
      await ownEngineDocker('cp', `${seed}${path.sep}.`, `${name}:${work}`);
      await ownEngineDocker(
        'exec',
        name,
        'sh',
        '-c',
        SEED_SCRIPT,
        'seed',
        work,
        bare,
      );
    }
    return {
      urlFor: repositoryName => sshUrlOf(address, repositoryName),
      scpUrlFor: repositoryName => scpUrlOf(address, repositoryName),
      repository,
      knownHostsLine,
      clientKeyFile,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
