import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** A public image, pinned by digest, that ships `git daemon`: the one the conformance runner serves its repositories from. */
const GIT_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** The Dockerfile of the broken repository: its build always fails. */
const BROKEN_DOCKERFILE = 'FROM alpine:3.20\\nRUN exit 1\\n';

/** The access hook: it counts the connections to `history-refused.git` and refuses every one after the second, which the host's access check and the shallow clone use. */
const ACCESS_HOOK = [
  '#!/bin/sh',
  '[ "$2" = /srv/history-refused.git ] || exit 0',
  'count=$(cat /tmp/count 2>/dev/null || echo 0)',
  'echo $((count + 1)) > /tmp/count',
  '[ $((count + 1)) -le 2 ]',
].join('\\n');

/** The image whose default remote user is `node`, which the owner repositories' dev containers run. */
const NODE_IMAGE = 'mcr.microsoft.com/devcontainers/javascript-node:22';

/**
 * Two repositories whose clone the dev container's user must own: `owner-node.git`, whose image's default remote user is
 * `node`, with a `postCreateCommand` that makes a file and a folder and a link to a root-owned file outside the folder,
 * and `owner-root.git`, whose `containerUser` is `node` and `remoteUser` `root`.
 */
const OWNER_REPOSITORIES = [
  'for name in owner-node owner-root; do git init -q -b main /tmp/$name; done',
  'cd /tmp/owner-node',
  'mkdir .devcontainer sub',
  `printf '{"image": "${NODE_IMAGE}", "postCreateCommand": "touch made-file && mkdir made-folder"}\\n' > .devcontainer/devcontainer.json`,
  'echo tracked > file.txt',
  'echo nested > sub/nested.txt',
  'ln -s /etc/hostname link-to-hostname',
  'git add -A',
  'git commit -q -m owner-node',
  'git clone -q --bare /tmp/owner-node /srv/owner-node.git',
  'cd /tmp/owner-root',
  'mkdir .devcontainer',
  `printf '{"image": "${NODE_IMAGE}", "containerUser": "node", "remoteUser": "root", "postCreateCommand": "touch made-by-root"}\\n' > .devcontainer/devcontainer.json`,
  'echo tracked > file.txt',
  'git add -A',
  'git commit -q -m owner-root',
  'git clone -q --bare /tmp/owner-root /srv/owner-root.git',
  'cd /tmp/work',
].join('; ');

/** A repository whose only configuration is a root `.devcontainer.json` named `c0704-root-config` (F-0704 AC-16). */
const ROOT_CONFIG_SCRIPT = [
  'rm -rf /tmp/root-config',
  'git init -q -b main /tmp/root-config',
  'cd /tmp/root-config',
  `printf '{"name": "c0704-root-config", "image": "${GIT_IMAGE}"}\\n' > .devcontainer.json`,
  'git add -A',
  'git commit -q -m root',
  'git clone -q --bare /tmp/root-config /srv/root-config.git',
  'cd /tmp/work',
].join('; ');

/** A repository with no dev container configuration (F-0704 AC-16, AC-31). */
const BARE_SCRIPT = [
  'rm -rf /tmp/no-config',
  'git init -q -b main /tmp/no-config',
  'cd /tmp/no-config',
  'echo readme > README',
  'git add -A',
  'git commit -q -m bare',
  'git clone -q --bare /tmp/no-config /srv/no-config.git',
  'cd /tmp/work',
].join('; ');

/** What the container runs: a repository whose dev container can't be built, served read-only over `git://`. */
const SERVE = [
  'set -e',
  `printf '${ACCESS_HOOK}\\n' > /tmp/hook`,
  'chmod +x /tmp/hook',
  'git init -q -b main /tmp/work',
  'cd /tmp/work',
  'mkdir .devcontainer',
  `printf '${BROKEN_DOCKERFILE}' > .devcontainer/Dockerfile`,
  `printf '{"build": {"dockerfile": "Dockerfile"}}\\n' > .devcontainer/devcontainer.json`,
  'git add -A',
  'git commit -q -m broken',
  'git clone -q --bare /tmp/work /srv/broken.git',
  'git clone -q --bare /tmp/work /srv/broken-two.git',
  `printf '{"image": "${GIT_IMAGE}"}\\n' > .devcontainer/devcontainer.json`,
  'git rm -q .devcontainer/Dockerfile',
  'git add -A',
  'git commit -q -m image',
  'git tag light',
  'git tag -a -m annotated annotated',
  'for number in 2 3 4; do echo $number > history; git add history; git commit -q -m "history $number"; done',
  OWNER_REPOSITORIES,
  ROOT_CONFIG_SCRIPT,
  BARE_SCRIPT,
  'git clone -q --bare /tmp/work /srv/history.git',
  'git clone -q --bare /tmp/work /srv/history-refused.git',
  'exec git daemon --base-path=/srv --export-all --reuseaddr --listen=0.0.0.0 --access-hook=/tmp/hook',
].join('; ');

/** A repository whose clone succeeds and whose dev container build then fails, served from a container of the run. */
export interface BrokenRepository {
  /** The address the clone is typed with, which the bootstrap container reaches. */
  url: string;
  /** The same repository again under another name, for a second clone and its own volume. */
  otherUrl: string;
  /** The repository whose image's default remote user is `node`: it holds a link to a root-owned file. */
  ownerNodeUrl: string;
  /** The repository whose `containerUser` is `node` and whose `remoteUser` is `root`. */
  ownerRootUrl: string;
  /** A repository whose only configuration is a root `.devcontainer.json` named `c0704-root-config`. */
  rootConfigUrl: string;
  /** A repository with no configuration. */
  noConfigUrl: string;
  /** A repository of five commits and two tags, whose dev container is a plain image. */
  historyUrl: string;
  /** The same five commits, whose server refuses every connection after the second: the clone is shallow, the deepening refused. */
  refusedUrl: string;
  /** The commit `main` of the served repository `name` (such as `history.git`) points to. */
  tipOf(name: string): Promise<string>;
  /** Forgets the connections the server counted, so that `refusedUrl` answers its first two again. */
  allowAgain(): Promise<void>;
  /** Removes the serving container. */
  stop(): Promise<void>;
}

/** The container's name: one per process, so that parallel runs don't meet. */
function containerName(): string {
  return `vsc-acceptance-broken-repository-${String(process.pid)}`;
}

/** Waits until the daemon in `name` answers a `git ls-remote` on its own address. */
async function waitForDaemon(name: string): Promise<void> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      await execFileAsync('docker', [
        'exec',
        name,
        'git',
        'ls-remote',
        'git://127.0.0.1/broken-two.git',
      ]);
      return;
    } catch (failure) {
      if (Date.now() > until) {
        throw failure;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

/** The port the daemon listens on in its container. */
const DAEMON_PORT = '9418';

/**
 * The address of the engine's own host as a container reaches it, which a Windows client reaches too: the engine is
 * in a WSL distro there, and the client has no route to the engine's bridge. The address is the first the host
 * network of the engine's host has.
 */
async function engineHostAddress(): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'run',
    '--rm',
    '--network',
    'host',
    '--entrypoint',
    'hostname',
    GIT_IMAGE,
    '-I',
  ]);
  return stdout.trim().split(' ')[0] ?? '';
}

/**
 * Where the repositories of the container `name` are served from, as the host's `git` and a container both reach it:
 * the bridge address of the container, and on a Windows client the engine host's address with the port the daemon is
 * published on.
 */
async function serverAddressOf(name: string): Promise<string> {
  if (process.platform === 'win32') {
    const {stdout} = await execFileAsync('docker', [
      'port',
      name,
      `${DAEMON_PORT}/tcp`,
    ]);
    const port = stdout.trim().split('\n')[0]?.split(':').at(-1) ?? '';
    return `${await engineHostAddress()}:${port}`;
  }
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{.NetworkSettings.Networks.bridge.IPAddress}}',
    name,
  ]);
  return stdout.trim();
}

/** Starts the serving container, removing one an earlier run of this process left, and returns the repository. */
export async function startBrokenRepository(): Promise<BrokenRepository> {
  const name = containerName();
  await execFileAsync('docker', ['rm', '-f', name]);
  await execFileAsync('docker', [
    'run',
    '--detach',
    '--name',
    name,
    '--read-only',
    ...(process.platform === 'win32' ? ['--publish', DAEMON_PORT] : []),
    '--tmpfs',
    '/tmp:exec',
    '--tmpfs',
    '/srv',
    '--env',
    'GIT_AUTHOR_NAME=fixture',
    '--env',
    'GIT_AUTHOR_EMAIL=fixture@example.invalid',
    '--env',
    'GIT_COMMITTER_NAME=fixture',
    '--env',
    'GIT_COMMITTER_EMAIL=fixture@example.invalid',
    '--env',
    'GIT_CONFIG_GLOBAL=/dev/null',
    '--env',
    'HOME=/tmp',
    '--entrypoint',
    'sh',
    GIT_IMAGE,
    '-c',
    SERVE,
  ]);
  await waitForDaemon(name);
  const address = await serverAddressOf(name);
  return {
    url: `git://${address}/broken.git`,
    otherUrl: `git://${address}/broken-two.git`,
    ownerNodeUrl: `git://${address}/owner-node.git`,
    ownerRootUrl: `git://${address}/owner-root.git`,
    historyUrl: `git://${address}/history.git`,
    rootConfigUrl: `git://${address}/root-config.git`,
    noConfigUrl: `git://${address}/no-config.git`,
    refusedUrl: `git://${address}/history-refused.git`,
    tipOf: async repositoryName => {
      const {stdout} = await execFileAsync('docker', [
        'exec',
        name,
        'git',
        `--git-dir=/srv/${repositoryName}`,
        'rev-parse',
        'main',
      ]);
      return stdout.trim();
    },
    allowAgain: async () => {
      await execFileAsync('docker', ['exec', name, 'rm', '-f', '/tmp/count']);
    },
    stop: async () => {
      await execFileAsync('docker', ['rm', '-f', name]);
    },
  };
}
