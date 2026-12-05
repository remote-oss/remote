import {execFile} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** A public image, pinned by digest, that ships `git daemon`: the one the conformance runner serves its repositories from. */
const GIT_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** The files of a repository the run serves, by their paths in it. */
type RepositoryFiles = Readonly<Record<string, string>>;

/** The broken repository's files: its dev container build always fails. */
const BROKEN_FILES: RepositoryFiles = {
  '.devcontainer/Dockerfile': 'FROM alpine:3.20\nRUN exit 1\n',
  '.devcontainer/devcontainer.json':
    '{"build": {"dockerfile": "Dockerfile"}}\n',
};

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
function serveScript(
  repositories: ReadonlyArray<{name: string; files: RepositoryFiles}>,
): string {
  return [
    'set -e',
    ...repositories.flatMap(({name, files}) => [
      `git init -q -b main /tmp/${name}`,
      `cd /tmp/${name}`,
      ...Object.entries(files).flatMap(([file, text]) => [
        `mkdir -p "$(dirname ${file})"`,
        `printf '%s' ${Buffer.from(text).toString('base64')} | base64 -d > ${file}`,
      ]),
      'git add -A',
      `git commit -q -m ${name}`,
      `git clone -q --bare /tmp/${name} /srv/${name}.git`,
    ]),
    'exec git daemon --base-path=/srv --export-all --reuseaddr --listen=0.0.0.0',
  ].join('; ');
}

/** A repository whose clone succeeds and whose dev container build then fails, served from a container of the run. */
export interface BrokenRepository {
  /** The address the clone is typed with, which the bootstrap container reaches. */
  url: string;
  /** The same repository again under another name, for a second clone and its own volume. */
  otherUrl: string;
  /** Removes the serving container. */
  stop(): Promise<void>;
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
const PUBLISHED = process.platform === 'win32' || process.platform === 'darwin';

/**
 * Where the repositories of the container `name` are served from, as the host's `git` and a container both reach it:
 * the bridge address of the container, and on a Windows or macOS client, whose engine runs in a virtual machine, an
 * address of the client's side with the port the daemon is published on: the engine host's address on Windows, the
 * client's own on macOS.
 */
async function serverAddressOf(name: string): Promise<string> {
  if (PUBLISHED) {
    const {stdout} = await execFileAsync('docker', [
      'port',
      name,
      `${DAEMON_PORT}/tcp`,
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
 * Starts the container that serves `repositories` for `kind`, removing one an earlier run of this process left, and
 * returns the address both the host's `git` and a container reach them at, and its removal.
 */
async function startServing(
  kind: string,
  repositories: ReadonlyArray<{name: string; files: RepositoryFiles}>,
): Promise<{address: string; stop: () => Promise<void>}> {
  const name = containerName(kind);
  await execFileAsync('docker', ['rm', '-f', name]);
  await execFileAsync('docker', [
    'run',
    '--detach',
    '--name',
    name,
    '--read-only',
    ...(PUBLISHED ? ['--publish', DAEMON_PORT] : []),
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
    serveScript(repositories),
  ]);
  const lastRepository = String(repositories.at(-1)?.name);
  await waitForDaemon(name, lastRepository);
  const address = await serverAddressOf(name);
  try {
    await requireReach(`git://${address}/${lastRepository}.git`);
  } catch (failure) {
    await execFileAsync('docker', ['rm', '-f', name]);
    throw failure;
  }
  return {
    address,
    stop: async () => {
      await execFileAsync('docker', ['rm', '-f', name]);
    },
  };
}

/** Starts serving the broken repository, under two names, and returns it. */
export async function startBrokenRepository(): Promise<BrokenRepository> {
  const {address, stop} = await startServing('broken', [
    {name: 'broken', files: BROKEN_FILES},
    {name: 'broken-two', files: BROKEN_FILES},
  ]);
  return {
    url: `git://${address}/broken.git`,
    otherUrl: `git://${address}/broken-two.git`,
    stop,
  };
}

/** A repository served from a container of the run: the address the clone is typed with, and its removal. */
export interface ServedRepository {
  url: string;
  stop(): Promise<void>;
}

/** Starts serving the repository whose configuration asks for the account id update, `uid-true`, and returns it. */
export async function startUidUpdateRepository(): Promise<ServedRepository> {
  const {address, stop} = await startServing('uid-update', [
    {name: 'uid-true', files: UID_UPDATE_FILES},
  ]);
  return {url: `git://${address}/uid-true.git`, stop};
}
