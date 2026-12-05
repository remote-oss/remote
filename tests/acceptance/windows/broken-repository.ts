import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** A public image, pinned by digest, that ships `git daemon`: the one the conformance runner serves its repositories from. */
const GIT_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** The Dockerfile of the broken repository: its build always fails. */
const BROKEN_DOCKERFILE = 'FROM alpine:3.20\\nRUN exit 1\\n';

/** A repository with five commits, a lightweight tag and an annotated one, and a dev container on a plain image (F-0704 AC-15). */
const HISTORY_SCRIPT = [
  'rm -rf /tmp/history',
  'git init -q -b main /tmp/history',
  'cd /tmp/history',
  'mkdir .devcontainer',
  `printf '{"name": "c0704-history", "image": "${GIT_IMAGE}"}\\n' > .devcontainer/devcontainer.json`,
  'git add -A',
  'git commit -q -m one',
  'for step in two three four five; do echo $step > $step.txt; git add -A; git commit -q -m $step; done',
  'git tag light HEAD~3',
  'git tag -a annotated -m annotated HEAD~1',
  'git clone -q --bare /tmp/history /srv/history.git',
  'cd /tmp/work',
].join('; ');

/** A repository whose only configuration is a root `.devcontainer.json` (F-0704 AC-16). */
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
  'git init -q -b main /tmp/work',
  'cd /tmp/work',
  'mkdir .devcontainer',
  `printf '${BROKEN_DOCKERFILE}' > .devcontainer/Dockerfile`,
  `printf '{"build": {"dockerfile": "Dockerfile"}}\\n' > .devcontainer/devcontainer.json`,
  'git add -A',
  'git commit -q -m broken',
  'git clone -q --bare /tmp/work /srv/broken.git',
  'git clone -q --bare /tmp/work /srv/broken-two.git',
  HISTORY_SCRIPT,
  ROOT_CONFIG_SCRIPT,
  BARE_SCRIPT,
  'exec git daemon --base-path=/srv --export-all --reuseaddr --listen=0.0.0.0',
].join('; ');

/** A repository whose clone succeeds and whose dev container build then fails, served from a container of the run. */
export interface BrokenRepository {
  /** The address the clone is typed with, which the bootstrap container reaches. */
  url: string;
  /** The same repository again under another name, for a second clone and its own volume. */
  otherUrl: string;
  /** A repository of five commits and two tags whose configuration builds at once, and its commit count. */
  historyUrl: string;
  /** A repository whose only configuration is a root `.devcontainer.json` named `c0704-root-config`. */
  rootConfigUrl: string;
  /** A repository with no configuration. */
  noConfigUrl: string;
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
    '/tmp',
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
    historyUrl: `git://${address}/history.git`,
    rootConfigUrl: `git://${address}/root-config.git`,
    noConfigUrl: `git://${address}/no-config.git`,
    stop: async () => {
      await execFileAsync('docker', ['rm', '-f', name]);
    },
  };
}
