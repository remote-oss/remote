import {execFile} from 'node:child_process';
import {networkInterfaces} from 'node:os';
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

/** The files of a repository the run serves, by their paths in it. */
export type RepositoryFiles = Readonly<Record<string, string>>;

/** A repository the run serves: its name on the daemon, its files, and the ones of them that have the executable bit. */
export interface RepositorySpec {
  name: string;
  files: RepositoryFiles;
  executable?: readonly string[];
}

/**
 * The files of a repository whose configuration asks for the account id update: a Node.js sample's image, whose remote
 * user is `node`, with `updateRemoteUserUID` true as its first member.
 */
const UID_UPDATE_FILES: RepositoryFiles = {
  '.devcontainer/devcontainer.json':
    '{\n  "updateRemoteUserUID": true,\n  "name": "Node.js",\n  "image": "mcr.microsoft.com/devcontainers/javascript-node:22"\n}\n',
};

/**
 * What the container runs: each repository of `repositories`, by its name on the daemon, committed with `files` and
 * served read-only over `git://`. Each file's text travels in base64, so no quoting of the shell meets it.
 */
function serveScript(repositories: readonly RepositorySpec[]): string {
  return [
    'set -e',
    ...repositories.flatMap(({name, files, executable = []}) => [
      `git init -q -b main /tmp/${name}`,
      `cd /tmp/${name}`,
      ...Object.entries(files).flatMap(([file, text]) => [
        `mkdir -p "$(dirname ${file})"`,
        `printf '%s' ${Buffer.from(text).toString('base64')} | base64 -d > ${file}`,
      ]),
      ...executable.map(file => `chmod +x ${file}`),
      'git add -A',
      `git commit -q --allow-empty -m ${name}`,
      `git clone -q --bare /tmp/${name} /srv/${name}.git`,
    ]),
    'exec git daemon --base-path=/srv --export-all --reuseaddr --listen=0.0.0.0',
  ].join('; ');
}

/** The container's name for the repositories of `kind`: one per process, so that parallel runs don't meet. */
function containerName(kind: string): string {
  return `vsc-acceptance-${kind}-repository-${String(process.pid)}`;
}

/** Waits until the daemon in `name` answers a `git ls-remote` of its repository `repository` on its own address. */
async function waitForDaemon(name: string, repository: string): Promise<void> {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      await execFileAsync('docker', [
        'exec',
        name,
        'git',
        'ls-remote',
        `git://127.0.0.1/${repository}.git`,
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

/** The first non-internal IPv4 address of this machine, which a macOS client and the containers of its engine both reach. */
function clientAddress(): string {
  return (
    Object.values(networkInterfaces())
      .flat()
      .find(each => each?.family === 'IPv4' && !each.internal)?.address ?? ''
  );
}

/** Whether the engine's bridge is out of the client's reach, so that the daemon is published on a port. */
export const PUBLISHED =
  process.platform === 'win32' || process.platform === 'darwin';

/**
 * Where the repositories of the container `name` are served from, as the host's `git` and a container both reach it:
 * the bridge address of the container, and on a Windows or macOS client, whose engine runs in a virtual machine, an
 * address of the client's side with the port the daemon is published on: the engine host's address on Windows, the
 * client's own on macOS.
 */
export async function serverAddressOf(
  name: string,
  containerPort = DAEMON_PORT,
): Promise<string> {
  if (PUBLISHED) {
    const {stdout} = await execFileAsync('docker', [
      'port',
      name,
      `${containerPort}/tcp`,
    ]);
    const port = stdout.trim().split('\n')[0]?.split(':').at(-1) ?? '';
    const address =
      process.platform === 'win32'
        ? await engineHostAddress()
        : clientAddress();
    return `${address}:${port}`;
  }
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{.NetworkSettings.Networks.bridge.IPAddress}}',
    name,
  ]);
  return stdout.trim();
}

/** The address on this machine's loopback that the daemon of the container `name` is published on. */
async function loopbackAddressOf(name: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'port',
    name,
    `${DAEMON_PORT}/tcp`,
  ]);
  return `127.0.0.1:${stdout.trim().split('\n')[0]?.split(':').at(-1) ?? ''}`;
}

/** The longest the client's own `git` gets to list the served repository, which a reachable address answers at once. */
const REACH_SECONDS = 10;

/**
 * Fails, naming the address, the port and the platform, unless the client's own `git` lists the repository at `url`: a
 * served address the client cannot reach is a fault of the harness, which the product's access check (F-0701) would
 * otherwise report as its own refusal.
 */
async function requireReach(url: string): Promise<void> {
  try {
    await execFileAsync('git', ['ls-remote', url], {
      timeout: REACH_SECONDS * 1000,
    });
  } catch (failure) {
    throw new Error(
      `the harness's repository at ${url} (address and port) is not reachable from the ${process.platform} client's git within ${String(REACH_SECONDS)} s: ${String(failure)}`,
      {cause: failure},
    );
  }
}

/**
 * Starts the container that runs `script` for `kind`, removing one an earlier run of this process left, waits until its
 * daemon and this client both list the repository `checked`, and returns the container, the address both the host's
 * `git` and a container reach its repositories at, and its removal.
 */
async function startServing(
  kind: string,
  script: string,
  checked: string,
  loopbackOnly = false,
): Promise<{name: string; address: string; stop: () => Promise<void>}> {
  const name = containerName(kind);
  await execFileAsync('docker', ['rm', '-f', name]);
  await execFileAsync('docker', [
    'run',
    '--detach',
    '--name',
    name,
    '--read-only',
    ...(loopbackOnly
      ? ['--publish', `127.0.0.1::${DAEMON_PORT}`]
      : PUBLISHED
        ? ['--publish', DAEMON_PORT]
        : []),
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
    script,
  ]);
  await waitForDaemon(name, checked);
  const address = loopbackOnly
    ? await loopbackAddressOf(name)
    : await serverAddressOf(name);
  try {
    await requireReach(`git://${address}/${checked}.git`);
  } catch (failure) {
    await execFileAsync('docker', ['rm', '-f', name]);
    throw failure;
  }
  return {
    name,
    address,
    stop: async () => {
      await execFileAsync('docker', ['rm', '-f', name]);
    },
  };
}

/**
 * Starts serving the broken repository, under two names, with the history and owner repositories beside it, and
 * returns them.
 */
export async function startBrokenRepository(): Promise<BrokenRepository> {
  // The access hook counts the connections to `history-refused.git`, so the checks list `broken-two.git` instead.
  const {name, address, stop} = await startServing(
    'broken',
    SERVE,
    'broken-two',
  );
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
    stop,
  };
}

/** A repository served from a container of the run: the address the clone is typed with, and its removal. */
export interface ServedRepository {
  url: string;
  stop(): Promise<void>;
}

/**
 * Starts serving the repository `repository` with `files`, from a container of its own for `kind`, and returns it. With
 * `loopbackOnly`, only this machine reaches it: its port is published on this machine's loopback alone.
 */
export async function startServedRepository(
  kind: string,
  repository: string,
  files: RepositoryFiles,
  options: {loopbackOnly?: boolean} = {},
): Promise<ServedRepository> {
  const {address, stop} = await startServing(
    kind,
    serveScript([{name: repository, files}]),
    repository,
    options.loopbackOnly,
  );
  return {url: `git://${address}/${repository}.git`, stop};
}

/** Several repositories served from one container of the run: the address each is cloned from, and the removal. */
export interface ServedRepositories {
  urlOf(name: string): string;
  stop(): Promise<void>;
}

/** Starts serving `repositories` from one container of its own for `kind`, and returns them. */
export async function startServedRepositories(
  kind: string,
  repositories: readonly RepositorySpec[],
): Promise<ServedRepositories> {
  const {address, stop} = await startServing(
    kind,
    serveScript(repositories),
    repositories[0]?.name ?? '',
  );
  return {urlOf: name => `git://${address}/${name}.git`, stop};
}

/** Starts serving the repository whose configuration asks for the account id update, `uid-true`, and returns it. */
export function startUidUpdateRepository(): Promise<ServedRepository> {
  return startServedRepository('uid-update', 'uid-true', UID_UPDATE_FILES);
}
