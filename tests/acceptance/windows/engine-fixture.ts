/**
 * @fileoverview What the rows of the engine the Dev Containers view uses share: a second Docker daemon of the run, the
 * launch's Docker configuration, the engine settings in the user settings file, and the view's two outcomes.
 */

import {type ChildProcess, execFile, spawn} from 'node:child_process';
import {userInfo} from 'node:os';
import * as network from 'node:net';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  DOWNLOADS_LOOPBACK_LINE,
  downloadHostArguments,
  downloadsNamePinCommand,
  undoneOnFailure,
} from '../../../tools/acceptance-downloads.ts';
import {pinnedSshServer} from '../../../tools/acceptance-ssh-client.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {REPOSITORY_ROOT} from '../../../tools/repository.ts';
import {SECOND_ENGINE_IMAGE} from '../../../tools/acceptance-second-engine.ts';
import {rowsWhen, VIEW} from './dev-containers-view.ts';
import {enginePublication} from './engine-publish.ts';
import {dockerExeOf} from './folder-wrapper.ts';
import {pulledWithRetries, retryablePull} from './image-pull.ts';
import {sharedBindOf} from './platform-forms.ts';
import {
  askingWrapperText,
  pathWithFirst,
  programOnPath,
  wrapperName,
  wrapperText,
} from './ssh-wrapper.ts';
import {
  environmentOf,
  inWindow,
  onContainerAs,
  openWindow,
  windowEvents,
  restoreUserSettings,
  runLabelArguments,
  runScopedName,
  userSettings,
  variable,
  waitFor,
} from './harness.ts';
import {rowDetails, welcomeText} from './renderer.ts';

const execFileAsync = promisify(execFile);

/** An endpoint nothing listens on: the discard port refuses connections. */
export const DEAD = 'tcp://127.0.0.1:9';

/** The words of the welcome content that the view shows when it reaches no engine. */
const NO_ENGINE_WORDS = 'installing Docker';

/** The Docker configuration folder of the launch, which holds the contexts the rows create. */
function dockerConfig(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'docker-config');
}

/** The variables with which the editor of a launch may start and which pick an engine. */
const ENGINE_VARIABLE_NAMES = [
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CERT_PATH',
  'DOCKER_TLS_VERIFY',
];

/** This process's environment without the variables that pick an engine, which a launch may have set for its editor. */
function cleanEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !ENGINE_VARIABLE_NAMES.includes(name),
    ),
  );
}

/** The output of `docker` run with `parameters`, in the launch's own Docker configuration and the extra variables. */
export async function dockerWith(
  environment: Readonly<Record<string, string>>,
  ...parameters: string[]
): Promise<string> {
  const {stdout} = await execFileAsync('docker', parameters, {
    env: {...cleanEnvironment(), DOCKER_CONFIG: dockerConfig(), ...environment},
  });
  return stdout.trim();
}

/**
 * The variable that points the `docker` CLI at the run's own engine: the `DOCKER_HOST` the run itself started with, which
 * is the engine stand-in on a Windows runner, where the CLI's default is Docker Desktop's pipe and nothing listens
 * there. None where the run has none: on Linux the default is the run's socket.
 */
function ownEngineEnvironment(): Record<string, string> {
  const host = process.env.HARNESS_ENGINE_HOST;
  return host === undefined || host === '' ? {} : {DOCKER_HOST: host};
}

/** The output of `docker` run with `parameters` on the run's own engine, whatever context or `DOCKER_HOST` the launch gave its editor. */
export function ownEngineDocker(...parameters: string[]): Promise<string> {
  return dockerWith(
    ownEngineEnvironment(),
    '--context',
    'default',
    ...parameters,
  );
}

/** How many times the second engine's image is pulled before its rows fail, and the wait between two tries. */
const ENGINE_PULL_ATTEMPTS = 3;
const ENGINE_PULL_PAUSE_MILLISECONDS = 10_000;

/** This process's pull of the second engine's image, made once. */
let enginePulled: Promise<number> | undefined;

/**
 * The second engine's image on this machine's own daemon: an image the daemon holds is used as it is, and otherwise it
 * is pulled by its digest, with three tries when the registry fails in passing, so that a registry's 5xx fails no row
 * (#2525). A pull that fails is forgotten, so the next row tries again (#2530).
 */
function engineImageHeld(): Promise<number> {
  enginePulled ??= (async () => {
    try {
      return await ownEngineDocker(
        'image',
        'inspect',
        SECOND_ENGINE_IMAGE,
      ).then(
        () => 0,
        () =>
          pulledWithRetries(
            async () => {
              await ownEngineDocker('pull', '--quiet', SECOND_ENGINE_IMAGE);
            },
            ENGINE_PULL_ATTEMPTS,
            () =>
              new Promise(resolve =>
                setTimeout(resolve, ENGINE_PULL_PAUSE_MILLISECONDS),
              ),
            retryablePull,
          ),
      );
    } catch (error) {
      enginePulled = undefined;
      throw error;
    }
  })();
  return enginePulled;
}

/** A second Docker daemon of the run, in a container of its own, and the one container only it holds. */
export interface SecondEngine {
  /** The `tcp://` address of the daemon on this machine. */
  address: string;
  /** The folder of the client certificates, for a daemon that requires TLS. */
  certificates: string | undefined;
  /** The repository of the image of the container only this daemon holds, as the view labels the container. */
  marker: string;
  /** The name of the container that runs the daemon. */
  container: string;
  stop(): Promise<void>;
}

/** The environment of a `docker` that talks to `engine`. */
function clientOf(engine: {
  address: string;
  certificates?: string | undefined;
}): Record<string, string> {
  return {
    DOCKER_HOST: engine.address,
    ...(engine.certificates === undefined
      ? {}
      : {DOCKER_CERT_PATH: engine.certificates, DOCKER_TLS_VERIFY: '1'}),
  };
}

/** Resolves when `child` ends with status 0, and rejects naming `step` when it ends otherwise. */
function endedWell(child: ChildProcess, step: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`docker ${step} ended with ${String(code)}`));
      }
    });
  });
}

/**
 * Pipes `docker save` of `image` run in `reading` into the Docker command `loading` run in `writing`, which reads the
 * image on its standard input, with no shell between them: a `PATH` of the platform's own form stays out of any command
 * line.
 */
async function imageCopied(
  image: string,
  reading: NodeJS.ProcessEnv,
  writing: NodeJS.ProcessEnv,
  loading: readonly string[] = ['load'],
): Promise<void> {
  const save = spawn('docker', ['save', image], {
    env: reading,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const load = spawn('docker', [...loading], {
    env: writing,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  save.stdout.pipe(load.stdin);
  await Promise.all([endedWell(save, 'save'), endedWell(load, 'load')]);
}

/**
 * The environment to read the run's dev container image with: the image is in the run's own engine, so where the run
 * has a DOCKER_HOST that is the one to read it from, and where it has none the launch's own must not be.
 */
function runImageSource(): NodeJS.ProcessEnv {
  const source: NodeJS.ProcessEnv = {...process.env};
  delete source.DOCKER_CONTEXT;
  delete source.DOCKER_HOST;
  const ownHost = ownEngineEnvironment().DOCKER_HOST;
  if (ownHost !== undefined) {
    source.DOCKER_HOST = ownHost;
  }
  return source;
}

/**
 * Gives the daemon that `client` reaches a copy of the run's dev container image under the repository `marker`, and
 * runs the one container that only this daemon holds from it.
 */
async function holdMarker(
  client: Readonly<Record<string, string>>,
  marker: string,
): Promise<void> {
  const image = variable('HARNESS_DEVCONTAINER_IMAGE');
  await imageCopied(image, runImageSource(), {...process.env, ...client});
  await dockerWith(client, 'tag', image, `${marker}:only`);
  await dockerWith(
    client,
    'run',
    '-d',
    '--name',
    'only',
    `${marker}:only`,
    'sleep',
    '3600',
  );
}

/** The WSL distro's own address on a Windows runner, whose engine runs the second engines; none elsewhere. */
function distroAddress(): string | undefined {
  const address = process.env.HARNESS_ENGINE_DISTRO_ADDRESS;
  return address === undefined || address === '' ? undefined : address;
}

/** How many daemons this process has started, so that each one's names are its own. */
let started = 0;

/**
 * Starts a Docker daemon in a container of the run (the daemon of the `docker:dind` image, TLS or not), waits for it to
 * answer, and creates the container that only it holds from a copy of the run's dev container image under a repository
 * of its own. A `hostPort` fixes the port the daemon is published on. A `shared` folder is mounted into the daemon's container at the same path, so that a dev container the daemon
 * makes can bind a folder opened from there (the daemon's own /tmp is hidden by the image). On a Windows runner the
 * daemon is published on the WSL distro's own address and reached there: WSL2's localhost forwarding loses what a client
 * writes into an exec's stream, as it lost a `docker run`'s attached output.
 */
export async function secondEngine(
  options: {secured?: boolean; shared?: string; hostPort?: number} = {},
): Promise<SecondEngine> {
  const withTls = options.secured === true;
  const {shared} = options;
  started += 1;
  const kind = `${withTls ? 'tls' : 'plain'}${String(started)}`;
  const name = runScopedName(`c133-${kind}`);
  const marker = runScopedName(`c133${kind}only`);
  const port = withTls ? '2376' : '2375';
  const distro = distroAddress();
  const publication = enginePublication(distro, options.hostPort, port);
  await engineImageHeld();
  await ownEngineDocker(
    'run',
    '-d',
    '--rm',
    '--privileged',
    '--name',
    name,
    ...runLabelArguments(),
    '-e',
    `DOCKER_TLS_CERTDIR=${withTls ? '/certs' : ''}`,
    ...(withTls && distro !== undefined
      ? ['-e', `DOCKER_TLS_SAN=IP:${distro}`]
      : []),
    ...(shared === undefined ? [] : ['-v', sharedBindOf(shared)]),
    '-p',
    publication.publish,
    SECOND_ENGINE_IMAGE,
  );
  const hostPort =
    ((await ownEngineDocker('port', name, `${port}/tcp`)).split('\n')[0] ?? '')
      .split(':')
      .pop() ?? '';
  const certificates = withTls
    ? path.join(variable('HARNESS_RUN_FOLDER'), `${name}-certs`)
    : undefined;
  const engine = {
    address: `tcp://${publication.address}:${hostPort}`,
    certificates,
  };
  async function stop(): Promise<void> {
    await ownEngineDocker('rm', '-f', name).catch(() => undefined);
    if (certificates !== undefined) {
      rmSync(certificates, {recursive: true, force: true});
    }
  }
  try {
    await waitFor(
      `the daemon in ${name}`,
      async () => {
        try {
          if (certificates !== undefined) {
            mkdirSync(certificates, {recursive: true});
            await ownEngineDocker(
              'cp',
              `${name}:/certs/client/.`,
              certificates,
            );
          }
          await dockerWith(clientOf(engine), 'info');
          return true;
        } catch {
          return false;
        }
      },
      120_000,
    );
    await holdMarker(clientOf(engine), marker);
  } catch (error) {
    await stop();
    throw error;
  }
  return {...engine, marker, container: name, stop};
}

/** An SSH Docker host address nothing listens on: the discard port refuses connections. */
export const SSH_DEAD = 'ssh://engine@127.0.0.1:9';

/** The image of the SSH Docker host, built from `tests/acceptance/ssh-engine` on the pinned second engine image. */
const SSH_ENGINE_IMAGE = 'remote-oss-acceptance-ssh-engine:4';

/** The accounts of the SSH Docker host, each logging in one way (`tests/acceptance/ssh-engine/Dockerfile`). */
export type EngineAccount =
  | 'engine'
  | 'engine-pw'
  | 'engine-pw2'
  | 'engine-enc'
  | 'engine-refused'
  | 'engine-tries';

/** The run's key files each account's client offers, from the run's folder; none for the password accounts. */
const ACCOUNT_KEYS: Readonly<Record<EngineAccount, readonly string[]>> = {
  engine: ['id_ed25519'],
  'engine-pw': [],
  'engine-pw2': [],
  'engine-enc': ['id_passphrase'],
  'engine-refused': ['id_ed25519'],
  'engine-tries': [
    'id_ed25519',
    'id_second',
    'id_unauthorised',
    'id_noportfwd',
  ],
};

/** The folder of the run's SSH client for the engine: its `ssh_config`, its known hosts file and the wrapper's folder. */
function sshClientFolder(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'ssh-engine');
}

/** The folder that `containers-ssh-engine` puts first on its editor's `PATH`: an `ssh` that reads the run's own `ssh_config`. */
function sshWrapperFolder(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'ssh-engine-bin');
}

/** The folder that is the whole `PATH` of `containers-ssh-noclient`'s editor: `docker` and nothing else. */
export function dockerOnlyFolder(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'docker-only-bin');
}

/** The folder that is the whole `PATH` of `ssh-containers-engine`'s editor: the SSH client and nothing that is an engine. */
function sshOnlyFolder(): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), 'ssh-only-bin');
}

/** The known hosts file the run's SSH client reads for the engine. */
function engineKnownHosts(): string {
  return path.join(sshClientFolder(), 'known_hosts');
}

/** The environment of a `docker` of this process that reaches an engine over SSH through the run's own client. */
export function sshClientEnvironment(): Record<string, string> {
  return {PATH: pathWithFirst(sshWrapperFolder(), process.env.PATH ?? '')};
}

/**
 * The `ssh` that a test of this process runs itself through the run's own client: the real program and the run's
 * `ssh_config`. A program started without a shell finds no `ssh.cmd` on Windows, so the wrapper is not the way.
 */
export function sshClientInvocation(): {program: string; leading: string[]} {
  return {
    program: realProgram('ssh'),
    leading: ['-F', path.join(sshClientFolder(), 'ssh_config')],
  };
}

/** Where `program` is on this process's `PATH`, outside the run's own folders, so that it is never the run's wrapper. */
function realProgram(
  program: string,
  searchPath: string = process.env.PATH ?? '',
): string {
  const found = programOnPath(
    program,
    searchPath,
    variable('HARNESS_RUN_FOLDER'),
  );
  if (found === undefined) {
    throw new Error(
      `no ${program} on the search path outside the run's folder`,
    );
  }
  return found;
}

/** The `ssh` wrapper's text: the real `ssh` with the run's own `ssh_config`. */
function sshWrapperText(): string {
  return wrapperText(
    realProgram('ssh'),
    path.join(sshClientFolder(), 'ssh_config'),
  );
}

/**
 * Puts an SSH stand-in in the wrapper's place until the returned function puts the wrapper back: it asks its askpass
 * with an empty question and, on `password`, runs the real `ssh` as the wrapper does; on any other answer it fails as
 * a refused password does, with status 255.
 */
export function sshStandIn(password: string): Promise<() => Promise<void>> {
  const wrapper = path.join(sshWrapperFolder(), wrapperName());
  writeFileSync(
    wrapper,
    askingWrapperText(
      realProgram('ssh'),
      path.join(sshClientFolder(), 'ssh_config'),
      password,
    ),
  );
  return Promise.resolve(() => {
    writeFileSync(wrapper, sshWrapperText());
    return Promise.resolve();
  });
}

/**
 * Writes the run's SSH client for the engine, once: an `ssh_config` that names each account's key and the run's known
 * hosts file, with no agent, so that the run never reads the account's real `~/.ssh` (OpenSSH takes it from the password
 * database, not `HOME`); and an `ssh` wrapper that runs the real one with that file.
 */
function writeSshClient(): void {
  const folder = sshClientFolder();
  if (existsSync(path.join(folder, 'ssh_config'))) {
    return;
  }
  mkdirSync(folder, {recursive: true});
  const runFolder = variable('HARNESS_RUN_FOLDER');
  writeFileSync(engineKnownHosts(), '');
  writeFileSync(
    path.join(folder, 'ssh_config'),
    [
      'Host 127.0.0.1',
      `  UserKnownHostsFile ${engineKnownHosts()}`,
      '  StrictHostKeyChecking ask',
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      ...Object.entries(ACCOUNT_KEYS).flatMap(([account, keys]) =>
        keys.length === 0
          ? []
          : [
              `Match user ${account}`,
              ...keys.map(key => `  IdentityFile ${path.join(runFolder, key)}`),
            ],
      ),
      '',
    ].join('\n'),
  );
  mkdirSync(sshWrapperFolder(), {recursive: true});
  const wrapper = path.join(sshWrapperFolder(), wrapperName());
  writeFileSync(wrapper, sshWrapperText());
  chmodSync(wrapper, 0o755);
}

/**
 * Writes the folder that is the whole `PATH` of `containers-ssh-noclient`'s editor: the run's `docker` and nothing else,
 * found on the run's own `PATH` that the launch names as `HARNESS_RUN_PATH`, because the rows' process has the folder
 * itself, empty until now, as its `PATH`. On Windows it is a copy of the run's `docker.exe`, since Windows cannot start
 * an extensionless link; elsewhere a link.
 */
export function writeDockerOnlyFolder(): void {
  const runPath = process.env.HARNESS_RUN_PATH ?? '';
  if (runPath === '') {
    throw new Error('the launch names no run PATH');
  }
  mkdirSync(dockerOnlyFolder(), {recursive: true});
  if (process.platform === 'win32') {
    copyFileSync(
      dockerExeOf(runPath),
      path.join(dockerOnlyFolder(), 'docker.exe'),
    );
  } else {
    symlinkSync(
      realProgram('docker', runPath),
      path.join(dockerOnlyFolder(), 'docker'),
    );
  }
}

/**
 * Puts the PATH and the `DOCKER_HOST` the run started with back on this process: the launch gave the editor, and so
 * the rows' process, the `ssh-only-bin` folder alone and an empty `DOCKER_HOST`, and the rows' own calls (`sh`,
 * `docker`, which on a Windows runner needs the run's engine stand-in) need the run's.
 */
export function putRunEnvironmentBack(): void {
  const runPath = process.env.HARNESS_RUN_PATH ?? '';
  if (runPath === '') {
    throw new Error('the launch names no run PATH');
  }
  process.env.PATH = runPath;
  const engineHost = process.env.HARNESS_ENGINE_HOST ?? '';
  if (engineHost === '') {
    delete process.env.DOCKER_HOST;
  } else {
    process.env.DOCKER_HOST = engineHost;
  }
}

/** The programs of the SSH client that the editor of `ssh-containers-engine` finds on its `PATH`, and nothing else. */
const SSH_CLIENT_PROGRAMS = ['ssh', 'ssh-add', 'ssh-keygen', 'scp'];

/** Where the Windows image keeps its OpenSSH, which is where Remote - SSH looks for the `.exe` programs. */
const WINDOWS_OPENSSH = ['System32', 'OpenSSH'];

/** The `.exe` file of `program` in the Windows image's OpenSSH folder, or an empty text where the image has none. */
export function windowsProgram(program: string): string {
  const file = path.win32.join(
    // windows-form: the Windows image's system folder when SystemRoot is unset: the OpenSSH client lives there
    process.env.SystemRoot ?? 'C:\\Windows',
    ...WINDOWS_OPENSSH,
    `${program}.exe`,
  );
  return existsSync(file) ? file : '';
}

/**
 * Writes the folder that is the whole `PATH` of `ssh-containers-engine`'s editor: the run's SSH client programs, no
 * `docker`. On Windows the folder holds copies of the `.exe` files of the image's OpenSSH, because Remote - SSH looks
 * for `ssh.exe` and `scp.exe` there and Windows cannot start an extensionless link; elsewhere it holds links.
 */
export function writeSshOnlyFolder(): void {
  const folder = sshOnlyFolder();
  mkdirSync(folder, {recursive: true});
  for (const program of SSH_CLIENT_PROGRAMS) {
    if (process.platform === 'win32') {
      const found = windowsProgram(program);
      const target = path.join(folder, `${program}.exe`);
      if (found !== '' && !existsSync(target)) {
        copyFileSync(found, target);
      }
      continue;
    }
    const found =
      programOnPath(
        program,
        process.env.PATH ?? '',
        variable('HARNESS_RUN_FOLDER'),
      ) ?? '';
    if (found !== '' && !existsSync(path.join(folder, program))) {
      symlinkSync(found, path.join(folder, program));
    }
  }
}

/**
 * Links this machine's `program` into the SSH-only folder that is the editor's whole `PATH`, for a row whose editor must
 * have it, and returns what removes the link again. The editor looks a program up when it starts one, so the link holds
 * from now on. Linux and macOS only: the Windows folder holds copies.
 */
export function localProgramLinked(program: string): () => void {
  const found =
    programOnPath(
      program,
      process.env.PATH ?? '',
      variable('HARNESS_RUN_FOLDER'),
    ) ?? '';
  if (found === '') {
    throw new Error(`this machine has no ${program} to give the editor`);
  }
  const link = path.join(sshOnlyFolder(), program);
  rmSync(link, {force: true});
  symlinkSync(found, link);
  return () => {
    rmSync(link, {force: true});
  };
}

/** What the editor of window `window` has of an engine: its `DOCKER_HOST` (an empty one is none, as the Docker CLI reads it) and the `docker` programs on its `PATH`. */
export async function editorEngine(
  window = 'local',
): Promise<{dockerHost: string | null; dockerPrograms: string[]}> {
  const searched = ((await environmentOf(window, 'PATH')) ?? '')
    .split(path.delimiter)
    .filter(entry => entry !== '');
  const dockerHost = await environmentOf(window, 'DOCKER_HOST');
  return {
    dockerHost: dockerHost === '' ? null : dockerHost,
    dockerPrograms: searched.filter(
      entry =>
        existsSync(path.join(entry, 'docker')) ||
        existsSync(path.join(entry, 'docker.exe')),
    ),
  };
}

/** An SSH Docker host of the run: a daemon in a container of its own, reached as `ssh://`, and the one container only it holds. */
export interface SshEngine {
  /** The `ssh://` address of the daemon for `account`. */
  address(account: EngineAccount): string;
  /** The repository of the image of the container only this daemon holds, as the view labels the container. */
  marker: string;
  /** The line of the run's known hosts file that makes the host's key known. */
  knownHostsLine: string;
  /** Makes the host's key known to the run's client, or unknown again. */
  trustHostKey(known: boolean): void;
  /** Whether the run's known hosts file holds the host's key, as after a "yes" to ssh's question. */
  hostKeyKnown(): boolean;
  /** The name of the container that runs the daemon and sshd. */
  container: string;
  stop(): Promise<void>;
}

/** Builds the SSH Docker host's image once per process; a later build of an unchanged folder is Docker's cache. */
let imageBuilt: Promise<string> | undefined;

/** Runs `step` and prints a line before and after it, so that a hook that hangs shows in the log which step it was in. */
export async function logged<Result>(
  name: string,
  step: () => Promise<Result> | Result,
): Promise<Result> {
  const started = Date.now();
  console.log(`acceptance: ${name}...`);
  const result = await step();
  console.log(`acceptance: ${name} took ${String(Date.now() - started)} ms`);
  return result;
}

/**
 * Starts an SSH Docker host of the run: the second engine's daemon with OpenSSH's server, in a privileged container of
 * the run, sshd published on 127.0.0.1. Its accounts are `ACCOUNT_KEYS`'s, `engine-pw` and `engine-pw2` with the
 * passwords given. It waits until `docker -H ssh://engine@…` answers through the run's client with the host's key
 * known, and creates the container only it holds. A `shared` folder is mounted at the same path, as for `secondEngine`,
 * and a `hostPort` fixes the port sshd is published on.
 */
export async function sshEngine(
  options: {
    password?: string;
    password2?: string;
    shared?: string;
    hostPort?: number;
    /** Whether the run's own client reaches the daemon as `ssh://`, and the marker container is made there; not on a client that has no `ssh` of the run's (Windows). */
    overSsh?: boolean;
  } = {},
): Promise<SshEngine> {
  await logged('the SSH client of the run', writeSshClient);
  await logged('the engine image', engineImageHeld);
  imageBuilt ??= ownEngineDocker(
    'build',
    '--quiet',
    '--build-arg',
    `ENGINE_IMAGE=${SECOND_ENGINE_IMAGE}`,
    '--tag',
    SSH_ENGINE_IMAGE,
    path.join(import.meta.dirname, '..', 'ssh-engine'),
  );
  await logged('the SSH engine image build', () => imageBuilt);
  started += 1;
  const name = runScopedName(`c205-ssh${String(started)}`);
  const marker = runScopedName(`c205ssh${String(started)}only`);
  const runFolder = variable('HARNESS_RUN_FOLDER');
  /** The public part of the run's key `file`. */
  function keyOf(file: string): string {
    return readFileSync(path.join(runFolder, `${file}.pub`), 'utf8').trim();
  }
  await logged('the SSH engine container start', () =>
    ownEngineDocker(
      'run',
      '-d',
      '--rm',
      '--privileged',
      '--name',
      name,
      ...runLabelArguments(),
      // The download host's names, as the harness host has them: the CLI-source editor's archive and server templates name it.
      ...downloadHostArguments(),
      '-e',
      'DOCKER_TLS_CERTDIR=',
      '-e',
      `ENGINE_KEY=${keyOf('id_ed25519')}`,
      '-e',
      `ENGINE_ENC_KEY=${keyOf('id_passphrase')}`,
      '-e',
      `ENGINE_PASSWORD=${options.password ?? 'engine-password'}`,
      '-e',
      `ENGINE_PASSWORD_2=${options.password2 ?? 'engine-password-2'}`,
      ...(options.shared === undefined
        ? []
        : ['-v', sharedBindOf(options.shared)]),
      '-p',
      `127.0.0.1:${options.hostPort === undefined ? '' : String(options.hostPort)}:22`,
      SSH_ENGINE_IMAGE,
    ),
  );
  async function stop(): Promise<void> {
    await ownEngineDocker('rm', '-f', name).catch(() => undefined);
  }
  try {
    const port =
      ((await ownEngineDocker('port', name, '22/tcp')).split('\n')[0] ?? '')
        .split(':')
        .pop() ?? '';
    /** The `ssh://` address of the daemon for `account`. */
    function address(account: EngineAccount): string {
      return `ssh://${account}@127.0.0.1:${port}`;
    }
    let knownHostsLine = '';
    await logged(`sshd in ${name}`, () =>
      waitFor(
        `sshd in ${name}`,
        async () => {
          const key = await ownEngineDocker(
            'exec',
            name,
            'cat',
            '/etc/ssh/ssh_host_ed25519_key.pub',
          ).catch(() => '');
          knownHostsLine = `[127.0.0.1]:${port} ${key.split(' ').slice(0, 2).join(' ')}`;
          return key !== '';
        },
        60_000,
      ),
    );
    /** Makes the host's key known to the run's client, or unknown again. */
    function trustHostKey(known: boolean): void {
      const others = readFileSync(engineKnownHosts(), 'utf8')
        .split('\n')
        .filter(line => line !== '' && line !== knownHostsLine);
      writeFileSync(
        engineKnownHosts(),
        [...others, ...(known ? [knownHostsLine] : []), ''].join('\n'),
      );
    }
    /** Whether the run's known hosts file holds the host's key. */
    function hostKeyKnown(): boolean {
      return readFileSync(engineKnownHosts(), 'utf8')
        .split('\n')
        .some(line => line.startsWith(`[127.0.0.1]:${port} `));
    }
    trustHostKey(true);
    if (options.overSsh ?? true) {
      const client = {
        ...sshClientEnvironment(),
        DOCKER_HOST: address('engine'),
      };
      await logged(`the daemon in ${name} over SSH`, () =>
        waitFor(
          `the daemon in ${name} over SSH`,
          async () => {
            try {
              await dockerWith(client, 'info');
              return true;
            } catch {
              return false;
            }
          },
          120_000,
        ),
      );
      await logged('the marker container', () => holdMarker(client, marker));
    } else {
      await logged(`the daemon in ${name}`, () =>
        waitFor(
          `the daemon in ${name}`,
          () =>
            ownEngineDocker('exec', name, 'docker', 'info').then(
              () => true,
              () => false,
            ),
          120_000,
        ),
      );
    }
    return {
      address,
      marker,
      knownHostsLine,
      trustHostKey,
      hostKeyKnown,
      container: name,
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Asks the view of the local window to refresh. */
export async function refresh(window = 'local'): Promise<void> {
  await inWindow(window, 'workbench.view.remote');
  await inWindow(window, 'remote-containers.explorerTargetsRefresh').catch(
    () => undefined,
  );
}

/** How long one refresh of the view is given to show its rows before the view is refreshed again. */
const REFRESH_READ_MILLISECONDS = 3000;

/**
 * Whether the view of window `window`, refreshed, lists a container whose row is labelled with `marker` within 20 s. The
 * view is refreshed again every few seconds: a change of a settings file is used at the next refresh after the editor
 * has taken it, and a refresh sent right after the file was written can come before that, so a single refresh could
 * leave the view on the old settings for the whole wait (#3441).
 */
export async function lists(
  marker: string,
  window = 'local',
): Promise<boolean> {
  try {
    await waitFor(
      `the view of window ${window} to list ${marker}`,
      async () => {
        await refresh(window);
        try {
          await rowsWhen(
            window,
            rows => rows.some(each => each.label.startsWith(marker)),
            REFRESH_READ_MILLISECONDS,
          );
          return true;
        } catch {
          return false;
        }
      },
      20_000,
    );
    return true;
  } catch {
    return false;
  }
}

/** Whether the view of window `window`, refreshed, shows the welcome content of an unreachable engine. */
export async function showsNoEngine(window = 'local'): Promise<boolean> {
  try {
    await waitFor(
      'the welcome content of an unreachable engine',
      async () => {
        await refresh(window);
        return ((await welcomeText(window, VIEW)) ?? '').includes(
          NO_ENGINE_WORDS,
        );
      },
      20_000,
    );
    return true;
  } catch {
    return false;
  }
}

/** The engine settings the rows write, all removed. */
const ENGINE_SETTINGS = [
  'containers.environment',
  'docker.environment',
  'docker.host',
  'docker.certPath',
  'docker.tlsVerify',
];

/** Gives the user settings the bytes `saved` holds, with the engine settings removed and `change` over them. */
export async function engineSettingsAre(
  saved: string | undefined,
  change: Readonly<Record<string, unknown>>,
): Promise<void> {
  const kept = Object.entries(
    JSON.parse(saved ?? '{}') as Record<string, unknown>,
  ).filter(([key]) => !ENGINE_SETTINGS.includes(key));
  restoreUserSettings(JSON.stringify(Object.fromEntries(kept), null, 2));
  await userSettings(change);
}

/** A `tcp://` address on this machine that passes every connection on to the local Docker socket. */
export interface SocketProxy {
  address: string;
  close(): Promise<void>;
}

/** Listens on a free port of 127.0.0.1 and relays each connection to the local Docker socket. */
export async function socketProxy(): Promise<SocketProxy> {
  const socket = (
    process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock'
  ).replace(/^unix:\/\//, '');
  const connections = new Set<network.Socket>();
  const server = network.createServer({allowHalfOpen: true}, client => {
    const engine = network.connect({path: socket, allowHalfOpen: true});
    for (const each of [client, engine]) {
      connections.add(each);
      each.on('close', () => connections.delete(each));
      each.on('error', () => each.destroy());
    }
    client.pipe(engine).pipe(client);
  });
  await new Promise<void>(resolve =>
    server.listen(0, '127.0.0.1', () => {
      resolve();
    }),
  );
  const {port} = server.address() as network.AddressInfo;
  return {
    address: `tcp://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>(resolve => {
        for (const each of connections) {
          each.destroy();
        }
        server.close(() => {
          resolve();
        });
      }),
  };
}

/**
 * The labels of the rows the view of the local window shows after a refresh, or none when it shows the welcome content
 * of an unreachable engine. A row listing waits a moment, so that the rows of one engine are all there.
 */
export async function viewLabels(): Promise<string[] | undefined> {
  await refresh();
  let labels: string[] | undefined;
  await waitFor(
    'the rows or the welcome content of the view',
    async () => {
      const rows = (await rowDetails('local', VIEW).catch(() => [])) ?? [];
      if (rows.length > 0) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        labels = ((await rowDetails('local', VIEW)) ?? []).map(
          each => each.label,
        );
        return true;
      }
      return ((await welcomeText('local', VIEW)) ?? '').includes(
        NO_ENGINE_WORDS,
      );
    },
    30_000,
  );
  return labels;
}

/** A host of a Remote - SSH window that is also the engine: the SSH Docker host, named in the run's ssh_config. */
export interface SshEngineHost {
  engine: SshEngine;
  /** The `Host` name of the run's ssh_config that reaches the host as its docker account. */
  alias: string;
  /** Opens window `folder`, a folder of the account's home on the host, from the local window. */
  open(folder: string): Promise<void>;
  /** The output of `command` run on the host as its docker account. */
  inHost(...command: string[]): Promise<string>;
  /** Loads the run's dev container image into the host's own daemon, so that a container of it starts there without a pull. */
  holdsDevContainerImage(): Promise<void>;
  /** Puts the run's ssh_config back and removes the host. */
  stop(): Promise<void>;
}

/** The `Host` name `sshEngineHost` gives the SSH Docker host in the run's ssh_config. */
const ENGINE_HOST_ALIAS = 'engine-host';

/**
 * Starts the SSH Docker host and adds a `Host` block for it to the run's ssh_config, the file the editor's Remote - SSH
 * reads: its address, the run's key for the `engine` account and its own known hosts file. A window opened on the alias
 * has the host's own engine, the one the account runs `docker` on, and its folders are on the host's own file system.
 */
export async function sshEngineHost(): Promise<SshEngineHost> {
  const engine = await sshEngine({overSsh: false});
  const config = variable('HARNESS_SSH_CONFIG');
  const original = readFileSync(config, 'utf8');
  const folder = variable('HARNESS_RUN_FOLDER').replaceAll('\\', '/');
  writeFileSync(
    config,
    `${original}${original.endsWith('\n') ? '' : '\n'}${[
      `Host ${ENGINE_HOST_ALIAS}`,
      '  HostName 127.0.0.1',
      `  Port ${new URL(engine.address('engine')).port}`,
      '  User engine',
      `  IdentityFile ${folder}/id_ed25519`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      '  StrictHostKeyChecking accept-new',
      '  BatchMode yes',
      '  ConnectTimeout 10',
      `  UserKnownHostsFile ${folder}/known_hosts_engine_host`,
      '',
    ].join('\n')}`,
  );
  return {
    engine,
    alias: ENGINE_HOST_ALIAS,
    open: window =>
      openWindow(ENGINE_HOST_ALIAS, window, 'engine', engine.container),
    inHost: (...command) =>
      onContainerAs(engine.container, 'engine', ...command),
    holdsDevContainerImage: () =>
      imageCopied(
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        runImageSource(),
        runImageSource(),
        ['exec', '-i', engine.container, 'docker', 'load'],
      ),
    stop: async () => {
      writeFileSync(config, original);
      await engine.stop();
    },
  };
}

/** A host of a Remote - SSH window that is the machine of the run itself: a pinned sshd, run as the run's user. */
export interface RunnerSshHost {
  /** The `Host` name of the run's ssh_config that reaches the runner. */
  alias: string;
  /** The folder of window `name` on the runner. */
  folderOf(name: string): string;
  /** Opens window `name`, on `folderOf(name)`, from the local window. */
  open(name: string): Promise<void>;
  /** The output of `command` run on the runner. */
  inHost(...command: string[]): Promise<string>;
  /** The last lines of the sshd's own log. */
  sshdLog(): string[];
  /** Stops the sshd and puts the run's ssh_config back. */
  stop(): Promise<void>;
}

/** The `Host` name `runnerSshHost` gives the runner in the run's ssh_config. */
const RUNNER_HOST_ALIAS = 'runner-host';

/** A port nothing listens on at the moment: the system's own choice on the loopback. */
function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = network.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const {port} = probe.address() as network.AddressInfo;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

/** Whether something accepts a connection on the loopback at `port`. */
function listensOn(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const probe = network.connect(port, '127.0.0.1');
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', () => {
      resolve(false);
    });
  });
}

/**
 * Makes the download host's name resolve on the runner, which is the client and the host at once: the CLI-source editor's
 * template names the host as `downloads`, a name only the engine's containers get through `--add-host`. Writes a line to
 * the run's output for the change and for its undoing, and gives the function that puts the hosts file back.
 */
async function pinDownloadsName(): Promise<() => Promise<void>> {
  async function change(pinned: boolean): Promise<void> {
    await execFileAsync('sudo', [
      '-n',
      'sh',
      '-c',
      downloadsNamePinCommand(pinned),
    ]);
    console.log(
      pinned
        ? `the runner's /etc/hosts gained "${DOWNLOADS_LOOPBACK_LINE}": the CLI template's name for the download host`
        : `the runner's /etc/hosts lost "${DOWNLOADS_LOOPBACK_LINE}"`,
    );
  }
  await change(true);
  return () => change(false);
}

/**
 * Starts the pinned OpenSSH server as the run's user on the loopback, authorising the run's key for that user, and adds
 * a `Host` block for it to the run's ssh_config. A window opened on the alias is a Remote - SSH window whose host is the
 * runner: its folders are the runner's, and the Docker its commands reach is the runner's own.
 */
export async function runnerSshHost(): Promise<RunnerSshHost> {
  const unpinDownloads = await pinDownloadsName();
  return undoneOnFailure(unpinDownloads, () =>
    startRunnerSshHost(unpinDownloads),
  );
}

/** The sshd and the `Host` block of `runnerSshHost`, started once the download host's name is pinned. */
async function startRunnerSshHost(
  unpinDownloads: () => Promise<void>,
): Promise<RunnerSshHost> {
  const runFolder = variable('HARNESS_RUN_FOLDER');
  const folder = path.join(runFolder, 'runner-sshd');
  mkdirSync(folder, {recursive: true});
  const sshd = pinnedSshServer(runCommand, REPOSITORY_ROOT);
  const hostKey = path.join(folder, 'host_ed25519');
  await execFileAsync(path.join(path.dirname(sshd), 'ssh-keygen'), [
    '-q',
    '-t',
    'ed25519',
    '-N',
    '',
    '-f',
    hostKey,
  ]);
  const authorizedKeys = path.join(folder, 'authorized_keys');
  copyFileSync(path.join(runFolder, 'id_ed25519.pub'), authorizedKeys);
  const port = await freeLoopbackPort();
  const sshdConfig = path.join(folder, 'sshd_config');
  writeFileSync(
    sshdConfig,
    [
      `Port ${String(port)}`,
      'ListenAddress 127.0.0.1',
      `HostKey ${hostKey}`,
      `PidFile ${folder}/sshd.pid`,
      `AuthorizedKeysFile ${authorizedKeys}`,
      'StrictModes no',
      'PasswordAuthentication no',
      'PubkeyAuthentication yes',
      '',
    ].join('\n'),
  );
  const server = spawn(
    sshd,
    ['-D', '-f', sshdConfig, '-E', path.join(folder, 'sshd.log')],
    {stdio: 'ignore'},
  );
  const config = variable('HARNESS_SSH_CONFIG');
  const original = readFileSync(config, 'utf8');
  const forwardSlashes = runFolder.replaceAll('\\', '/');
  async function stop(): Promise<void> {
    writeFileSync(config, original);
    server.kill();
    await unpinDownloads();
  }
  try {
    await waitFor(
      'the runner’s sshd to accept connections',
      () => listensOn(port),
      30_000,
    );
  } catch (error) {
    await stop();
    throw error;
  }
  writeFileSync(
    config,
    `${original}${original.endsWith('\n') ? '' : '\n'}${[
      `Host ${RUNNER_HOST_ALIAS}`,
      '  HostName 127.0.0.1',
      `  Port ${String(port)}`,
      `  User ${userInfo().username}`,
      `  IdentityFile ${forwardSlashes}/id_ed25519`,
      '  IdentitiesOnly yes',
      '  IdentityAgent none',
      '  StrictHostKeyChecking accept-new',
      '  BatchMode yes',
      '  ConnectTimeout 10',
      `  UserKnownHostsFile ${forwardSlashes}/known_hosts_runner_host`,
      '',
    ].join('\n')}`,
  );
  function folderOf(name: string): string {
    return path.posix.join(forwardSlashes, 'runner-host-folders', name);
  }
  return {
    alias: RUNNER_HOST_ALIAS,
    folderOf,
    open: async name => {
      mkdirSync(folderOf(name), {recursive: true});
      await inWindow(
        'local',
        'acceptance.agent.openWindow',
        `vscode-remote://ssh-remote+${RUNNER_HOST_ALIAS}${folderOf(name)}`,
      );
      await waitFor(
        `window ${name} to activate its agent`,
        () => windowEvents(name).some(each => each.event === 'activated'),
        120_000,
      );
    },
    inHost: async (...command) => {
      const [program, ...programArguments] = command;
      if (program === undefined) {
        throw new Error('a command to run on the runner');
      }
      const {stdout} = await execFileAsync(program, programArguments);
      return stdout;
    },
    sshdLog: () =>
      readFileSync(path.join(folder, 'sshd.log'), 'utf8')
        .split('\n')
        .slice(-30),
    stop,
  };
}
