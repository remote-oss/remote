/**
 * @fileoverview The identity of an acceptance run, the one start of the SSH host container the editor and server
 * suites share, and the clean-up that leaves a shared self-hosted runner as the run found it.
 *
 *     node tools/acceptance-run.ts --clean [--hostless]
 *
 * With `--hostless`, after a job whose run is hostless (#4465), it ends the run's editors and sweeps its WSL distros
 * only: that job's machine has no engine to ask.
 *
 * Every Docker object of a run carries the run's label, but for the node containers of its Kubernetes cluster, which
 * carry the cluster's name, itself named after the run; so the clean-up removes only what one run made: its containers,
 * forced, its cluster's nodes, its network and its image tag. What is already gone is not an error, and the shared
 * machine is never pruned. On a Windows client it also unregisters the WSL distros the run imported, which are named
 * after it.
 */

import {createHash, randomBytes, randomInt} from 'node:crypto';
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {stopRunHelpers} from './acceptance-helper-stop.ts';
import {sweepRunDistros} from './acceptance-wsl.ts';
import {base32Of} from './one-time-code.ts';
import {
  checked,
  checkedResult,
  type CommandRunner,
  runCommand,
} from './command-runner.ts';
import {HOST_BASE_VARIANTS, type HostBase} from './host-variants.ts';
import {isMainModule, messageOf} from './repository.ts';
import {runnerUbuntuMirror} from './ubuntu-mirror.ts';

/** The label every Docker object of an acceptance run carries; its value is the run's id. */
export const RUN_LABEL = 'remote-oss.acceptance.run';

/**
 * How old an editor or a network of a CI run is before the opening clean takes it for one a killed job left behind:
 * two hours.
 */
const STALE_RUN_SECONDS = 7200;

/** The image name of the SSH host; the run's tag keeps each run's build and container its own. */
export const HOST_IMAGE = 'remote-oss-acceptance-host';

/** The label every dev container of the containers launches carries, and the images built for them. */
export const DEVCONTAINER_LABEL = 'remote-oss.acceptance.devcontainer';

/** The image name of the dev containers' base image; the run's tag keeps each run's build its own. */
export const DEVCONTAINER_IMAGE = 'remote-oss-acceptance-devcontainer';

/**
 * The run's id: `GITHUB_RUN_ID-GITHUB_RUN_ATTEMPT-GITHUB_JOB` in CI, else `local-<process id>`. The job's id is
 * in the id because the acceptance jobs of one workflow run share the run and the attempt, and may run at the
 * same time on runners that share a Docker daemon.
 */
export function acceptanceRunId(
  environment: NodeJS.ProcessEnv,
  processId: number,
): string {
  const runId = environment.GITHUB_RUN_ID;
  const attempt = environment.GITHUB_RUN_ATTEMPT;
  const jobId = environment.GITHUB_JOB;
  if (
    runId !== undefined &&
    runId !== '' &&
    attempt !== undefined &&
    attempt !== '' &&
    jobId !== undefined &&
    jobId !== ''
  ) {
    return `${runId}-${attempt}-${jobId}`;
  }
  return `local-${String(processId)}`;
}

/**
 * The folder the run's own folder is made in: `HARNESS_RUN_BASE` when it is set, else the machine's temporary folder,
 * except on macOS, where the per-user one (`/var/folders/…/T`) is so long that the editor's main socket in the run's
 * user data folder passes the 104 bytes of a Unix socket path (`listen EINVAL`), so `/tmp` there. A Docker engine in a
 * VM that shares other folders than Docker Desktop's (colima shares the home folder and `/tmp/colima`, not `/tmp`)
 * needs the variable, or every bind mount from the run's folder is empty in the container. The clean-up looks in the
 * same folder.
 */
export function runFolderBase(
  platform: NodeJS.Platform = process.platform,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  const chosen = environment.HARNESS_RUN_BASE;
  if (chosen !== undefined && chosen !== '') {
    return chosen;
  }
  return platform === 'darwin' ? '/tmp' : tmpdir();
}

/** The folder under tests/acceptance that each base of the SSH host builds from. */
const HOST_FOLDERS: Readonly<Record<HostBase, string>> = {
  alpine: 'host',
  'ubuntu-26.04': 'host-ubuntu',
  'ubuntu-18.04': 'host-ubuntu-18.04',
  'debian-12': 'host-debian-12',
};

/**
 * The `docker build` arguments that give another base's Dockerfile the Alpine host's folder as `alpine-host` (its
 * mute-shell) and the Ubuntu 26.04 host's as `apt-host` (the start-sshd of the apt-based hosts), so no script is copied.
 */
function hostBuildContexts(root: string, base: HostBase): string[] {
  return base === 'alpine'
    ? []
    : [
        '--build-context',
        `alpine-host=${hostFolderOf(root, 'alpine')}`,
        '--build-context',
        `apt-host=${hostFolderOf(root, 'ubuntu-26.04')}`,
      ];
}

/**
 * The `docker build` arguments that give an Ubuntu base's Dockerfile the runner's own official Ubuntu mirror as
 * UBUNTU_MIRROR (#3406), or none, which keeps the image's own sources.
 */
export function hostMirrorArguments(
  base: HostBase,
  mirror: string | undefined = runnerUbuntuMirror(),
): string[] {
  return base.startsWith('ubuntu-') && mirror !== undefined
    ? ['--build-arg', `UBUNTU_MIRROR=${mirror}`]
    : [];
}

/**
 * The `apt-fetch:` lines of a host image's build output (#3536): the official mirror its apt step took and the
 * attempts that failed before one passed. BuildKit's plain progress prints a step's line as `#<step> <seconds> <line>`.
 */
export function aptFetchLinesOf(buildOutput: string): string[] {
  return buildOutput.split('\n').flatMap(line => {
    const matched = /^#\d+ \d+(?:\.\d+)? (apt-fetch: .*)/u.exec(line);
    return matched?.[1] === undefined ? [] : [matched[1]];
  });
}

/** The folder under tests/acceptance that holds the Dockerfile of a base's host. */
function hostFolderOf(root: string, base: HostBase): string {
  return path.join(root, 'tests', 'acceptance', HOST_FOLDERS[base]);
}

/** The image tag of the run's host: `remote-oss-acceptance-host:<run id>`, and `-<base>` after it for another base. */
export function hostImageOf(runId: string, base: HostBase = 'alpine'): string {
  return base === 'alpine'
    ? `${HOST_IMAGE}:${runId}`
    : `${HOST_IMAGE}:${runId}-${base}`;
}

/** The image tag of the run's dev container image: `remote-oss-acceptance-devcontainer:<run id>`. */
export function devContainerImageOf(runId: string): string {
  return `${DEVCONTAINER_IMAGE}:${runId}`;
}

/**
 * Builds the run's dev container image from `tests/acceptance/devcontainer-image`, labelled with the run and as a dev
 * container's, and returns its tag.
 */
export function buildDevContainerImage(
  command: CommandRunner,
  root: string,
  runId: string,
): string {
  const imageTag = devContainerImageOf(runId);
  checked(command, 'docker', [
    'build',
    '--load',
    // the build's own output goes to stderr, so a failed step's error reaches the thrown message (2026-10-20: an
    // `apk add` that failed on one runner showed only "did not complete" under --quiet)
    '--progress=plain',
    '--label',
    `${RUN_LABEL}=${runId}`,
    '--label',
    `${DEVCONTAINER_LABEL}=1`,
    '--tag',
    imageTag,
    path.join(root, 'tests', 'acceptance', 'devcontainer-image'),
  ]);
  return imageTag;
}

/** The ids of a quiet Docker listing, one per line. */
function idsOf(quiet: string): string[] {
  return quiet
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '');
}

/** One Docker object of an `inspect` line: its id, its owner (the run it carries, or its cluster) and its creation time. */
interface LabelledObject {
  objectId: string;
  owner: string;
  createdSeconds: number;
}

/** The format of an `inspect` line: the id, the value of the label `label` and the creation time, separated by spaces. */
function labelledFormatOf(label: string): string {
  return `{{.Id}} {{index .Config.Labels "${label}"}} {{.Created}}`;
}

/** The format of an `inspect` line that names the run an object carries. */
const LABELLED_FORMAT = labelledFormatOf(RUN_LABEL);

/** The label `kind` gives the node containers of a Kubernetes cluster: the cluster's name. */
export const CLUSTER_LABEL = 'io.x-k8s.kind.cluster';

/** How the names of the runs' Kubernetes clusters begin. */
const CLUSTER_PREFIX = 'remote-oss-';

/**
 * The name of the run's Kubernetes cluster: `remote-oss-` and the first 12 hexadecimal digits of the run id's sha256. A
 * cluster's name takes lower-case letters, digits and hyphens, and a run id may hold upper-case letters and underscores.
 */
export function clusterNameOf(runId: string): string {
  return `${CLUSTER_PREFIX}${createHash('sha256').update(runId).digest('hex').slice(0, 12)}`;
}

/** The objects of `inspect` lines in `LABELLED_FORMAT`. */
function labelledObjects(lines: string): LabelledObject[] {
  return lines
    .split('\n')
    .map(line => line.trim().split(' '))
    .filter(fields => fields.length === 3)
    .map(([objectId = '', owner = '', created = '']) => ({
      objectId,
      owner,
      createdSeconds: Date.parse(created) / 1000,
    }));
}

/**
 * Removes the containers of any other run, the dev container images and the node containers of another run's Kubernetes
 * cluster, each older than two hours: a container with another run's label, whatever else it carries, an image with the
 * dev container label and another run's label, and a node of a cluster named as the runs name theirs but not this run's,
 * each created more than two hours before `nowSeconds`. Age is the key, not another run's id alone, because two jobs
 * may share a runner's daemon and a younger object belongs to a run that may still be going.
 */
export function sweepStaleRunObjects(
  command: CommandRunner,
  runId: string,
  nowSeconds: number,
): void {
  /** Whether an object of another owner than `own` is older than two hours. */
  function staleBesides(own: string): (object: LabelledObject) => boolean {
    return object =>
      object.owner !== own &&
      nowSeconds - object.createdSeconds > STALE_RUN_SECONDS;
  }
  const isStale = staleBesides(runId);
  const containers = idsOf(
    checked(command, 'docker', [
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=${RUN_LABEL}`,
    ]),
  );
  if (containers.length > 0) {
    for (const stale of labelledObjects(
      checked(command, 'docker', [
        'inspect',
        '--type',
        'container',
        '--format',
        LABELLED_FORMAT,
        ...containers,
      ]),
    ).filter(isStale)) {
      checked(command, 'docker', [
        'rm',
        '--force',
        '--volumes',
        stale.objectId,
      ]);
    }
  }
  const images = idsOf(
    checked(command, 'docker', [
      'image',
      'ls',
      '--quiet',
      '--no-trunc',
      '--filter',
      `label=${DEVCONTAINER_LABEL}=1`,
    ]),
  );
  if (images.length > 0) {
    for (const stale of labelledObjects(
      checked(command, 'docker', [
        'image',
        'inspect',
        '--format',
        LABELLED_FORMAT,
        ...images,
      ]),
    ).filter(isStale)) {
      // An image another stale container still used is gone with it, or still in use by a live one: no error.
      command('docker', ['image', 'rm', '--force', stale.objectId]);
    }
  }
  const nodes = idsOf(
    checked(command, 'docker', [
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=${CLUSTER_LABEL}`,
    ]),
  );
  if (nodes.length > 0) {
    const isStaleNode = staleBesides(clusterNameOf(runId));
    for (const stale of labelledObjects(
      checked(command, 'docker', [
        'inspect',
        '--type',
        'container',
        '--format',
        labelledFormatOf(CLUSTER_LABEL),
        ...nodes,
      ]),
    ).filter(
      node => node.owner.startsWith(CLUSTER_PREFIX) && isStaleNode(node),
    )) {
      checked(command, 'docker', [
        'rm',
        '--force',
        '--volumes',
        stale.objectId,
      ]);
    }
  }
}

/** The name of the run's own Docker network: `remote-oss-acceptance-<run id>`. */
export function runNetworkOf(runId: string): string {
  return `remote-oss-acceptance-${runId}`;
}

/**
 * The format of a network's `inspect` line: its creation time as a JSON string, and how many containers it holds.
 * `docker network inspect` formats a network as plain JSON, where the creation time is text with no `Unix` of its
 * own, and its plain form depends on the rest of the template; `json` gives one RFC 3339 string either way.
 */
export const NETWORK_AGE_FORMAT = '{{json .Created}} {{len .Containers}}';

/** A creation time that `{{json .Created}}` printed, in seconds; undefined when it isn't one. */
export function createdSecondsOf(field: string): number | undefined {
  try {
    const created = JSON.parse(field) as unknown;
    const milliseconds =
      typeof created === 'string' ? Date.parse(created) : Number.NaN;
    return Number.isNaN(milliseconds) ? undefined : milliseconds / 1000;
  } catch {
    return undefined;
  }
}

/**
 * Removes the networks that a killed or cancelled run left: each with the run label of any run, older than two hours
 * before `nowMilliseconds` and with no container (Docker's default address pool runs out after about 30 networks). A
 * younger network, or one with a container, is another job's. One that cannot be read is skipped, and one that
 * another job removed first is no error.
 */
function sweepStaleNetworks(
  command: CommandRunner,
  nowMilliseconds: number,
): void {
  const nowSeconds = nowMilliseconds / 1000;
  for (const networkId of idsOf(
    checked(command, 'docker', [
      'network',
      'ls',
      '--quiet',
      '--filter',
      `label=${RUN_LABEL}`,
    ]),
  )) {
    const inspected = command('docker', [
      'network',
      'inspect',
      '--format',
      NETWORK_AGE_FORMAT,
      networkId,
    ]);
    const fields = /^(\S+) (\d+)$/.exec(inspected.stdout.trim());
    const created =
      fields === null ? undefined : createdSecondsOf(fields[1] ?? '');
    if (inspected.status !== 0 || fields === null || created === undefined) {
      continue;
    }
    if (nowSeconds - created > STALE_RUN_SECONDS && Number(fields[2]) === 0) {
      command('docker', ['network', 'rm', networkId]);
    }
  }
}

/**
 * Connects the host container to the run's own network as well as Docker's default one, and returns its address
 * there: the address the `routed` alias reaches without Docker's published port. The networks that a killed run left
 * are swept first. A run with two host containers shares one network.
 */
export function connectRunNetwork(
  command: CommandRunner,
  runId: string,
  container: string,
  now: () => number = Date.now,
): string {
  sweepStaleNetworks(command, now());
  const name = runNetworkOf(runId);
  if (command('docker', ['network', 'inspect', name]).status !== 0) {
    checked(command, 'docker', [
      'network',
      'create',
      '--label',
      `${RUN_LABEL}=${runId}`,
      name,
    ]);
  }
  checked(command, 'docker', ['network', 'connect', name, container]);
  const address = checked(command, 'docker', [
    'inspect',
    '--format',
    `{{(index .NetworkSettings.Networks "${name}").IPAddress}}`,
    container,
  ]).trim();
  if (address === '') {
    throw new Error(`the host ${container} has no address on ${name}`);
  }
  return address;
}

/** The characters of the run's password for the user `harness-pw`, and its length. */
const PASSWORD_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const PASSWORD_LENGTH = 24;

/** A password of 24 letters and digits; `pick` gives a whole number below its argument (`randomInt` by default). */
export function newPassword(
  pick: (limit: number) => number = limit => randomInt(limit),
): string {
  return Array.from(
    {length: PASSWORD_LENGTH},
    () => PASSWORD_ALPHABET[pick(PASSWORD_ALPHABET.length)],
  ).join('');
}

/** What a started host container is: its id, its mapped SSH port, and the key and password files of the run. */
export interface HostContainer {
  container: string;
  port: number;
  keyFile: string;
  /** The file holding the bare password of the user `harness-pw`, mode 600. */
  passwordFile: string;
  /** The file holding the one-time-code secret of the user `harness-2fa`, in base32, mode 600. */
  totpFile: string;
  /** The `apt-fetch:` lines of its image's build: none for the Alpine base, a cached step or a quiet first attempt. */
  aptFetchLines: string[];
}

/** The host port Docker maps to the container's port 22, from `docker port` output such as `127.0.0.1:49153`. */
export function mappedPort(dockerPortOutput: string): number {
  const match = /:(\d+)\s*$/m.exec(dockerPortOutput);
  if (match?.[1] === undefined) {
    throw new Error(`no mapped port in '${dockerPortOutput.trim()}'`);
  }
  return Number(match[1]);
}

/**
 * The range of ports the host's own outgoing connections take their local port from: above every port a row names on the
 * host (the ports a ports case holds are 45000 to 45004, and its largest range ends at 46010), so that no client socket of the
 * host can hold a port a server or a holder is about to bind (#2563, #2683). The kernel's default, 32768 to 60999, has
 * all of them inside it.
 */
export const HOST_EPHEMERAL_RANGE = '47000 60999';

/**
 * The host's small filesystem, `docker run --tmpfs`'s form: 150 MB, mounted so that programs run from it, which holds
 * the server's archive (about 90 MB) and not what it unpacks to (about 270 MB), for the rows of an install that has too
 * little free space.
 */
export const SMALL_FILESYSTEM = '/mnt/small:rw,exec,size=150m,mode=1777';

/** The file where Linux keeps the range of the ports it gives to outgoing connections. */
const EPHEMERAL_RANGE_FILE = '/proc/sys/net/ipv4/ip_local_port_range';

/**
 * Whether `dockerArguments` put the container on the host's own network. The host's range is a setting of the
 * container's network namespace: on the host's network it would be the runner's own, so no host container uses it.
 */
export function usesHostNetworking(
  dockerArguments: readonly string[],
): boolean {
  return dockerArguments.some(
    (argument, index) =>
      /^--(?:network|net)=host$/u.test(argument) ||
      (/^--(?:network|net)$/u.test(argument) &&
        dockerArguments[index + 1] === 'host'),
  );
}

/**
 * Builds the run's image of `base`, makes the run's key and password in `runFolder`, and runs the labelled container:
 * the one start of the host both acceptance harnesses share. The password reaches the container in an env file, never
 * in a command line. `extraArguments` go to `docker run` before the image, such as the `--env` of a host variant. A
 * second start in the same run folder, a host of another base, keeps the run's key and password.
 */
export function startHostContainer(
  command: CommandRunner,
  root: string,
  runId: string,
  runFolder: string,
  extraArguments: readonly string[] = [],
  base: HostBase = 'alpine',
): HostContainer {
  if (usesHostNetworking(extraArguments)) {
    throw new Error(
      `the host container's arguments ask for the host's network, where its ephemeral port range would be the runner's own: ${extraArguments.join(' ')}`,
    );
  }
  const build = checkedResult(command, 'docker', [
    'build',
    '--load',
    '--progress=plain', // as the dev container image's build: a failed step's error reaches the thrown message
    '--tag',
    hostImageOf(runId, base),
    ...hostBuildContexts(root, base),
    ...hostMirrorArguments(base),
    hostFolderOf(root, base),
  ]);
  const keyFile = path.join(runFolder, 'id_ed25519');
  if (!existsSync(keyFile)) {
    checked(command, 'ssh-keygen', [
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-C',
      'acceptance',
      '-f',
      keyFile,
    ]);
  }
  const publicKey = readFileSync(`${keyFile}.pub`, 'utf8').trim();
  const passwordFile = path.join(runFolder, 'password');
  const password = existsSync(passwordFile)
    ? readFileSync(passwordFile, 'utf8')
    : newPassword();
  const totpFile = path.join(runFolder, 'totp-secret');
  // 20 random bytes, the length RFC 4226 recommends for a one-time-code secret: 32 characters of base32.
  const totpSecret = existsSync(totpFile)
    ? readFileSync(totpFile, 'utf8')
    : base32Of(randomBytes(20));
  const environmentFile = path.join(runFolder, 'host.env');
  writeFileSync(passwordFile, password, {mode: 0o600});
  writeFileSync(totpFile, totpSecret, {mode: 0o600});
  writeFileSync(
    environmentFile,
    `HOST_PASSWORD=${password}\nHOST_TOTP_SECRET=${totpSecret}\n`,
    {mode: 0o600},
  );
  const container = checked(command, 'docker', [
    'run',
    '--detach',
    '--rm',
    '--label',
    `${RUN_LABEL}=${runId}`,
    '--env',
    `AUTHORIZED_KEY=${publicKey}`,
    '--env-file',
    environmentFile,
    '--cap-add',
    'NET_ADMIN',
    '--sysctl',
    `net.ipv4.ip_local_port_range=${HOST_EPHEMERAL_RANGE}`,
    // A small filesystem, where a row of an install puts the data folder to leave too little free space for the unpack.
    '--tmpfs',
    SMALL_FILESYSTEM,
    '--publish',
    '127.0.0.1::22',
    ...extraArguments,
    hostImageOf(runId, base),
  ]).trim();
  const rangeInside = checked(command, 'docker', [
    'exec',
    container,
    'cat',
    EPHEMERAL_RANGE_FILE,
  ])
    .trim()
    .split(/\s+/u)
    .join(' ');
  if (rangeInside !== HOST_EPHEMERAL_RANGE) {
    throw new Error(
      `the host container's ephemeral port range is "${rangeInside}", not "${HOST_EPHEMERAL_RANGE}": the setting did not take, and a client socket of the host can hold a port a ports case needs`,
    );
  }
  const port = mappedPort(
    checked(command, 'docker', ['port', container, '22']),
  );
  return {
    container,
    port,
    keyFile,
    passwordFile,
    totpFile,
    aptFetchLines: aptFetchLinesOf(build.stderr),
  };
}

/**
 * Ends an editor still on one of the run's user-data folders, and one an earlier CI run left: the part of cleanRun that
 * needs no engine, all a hostless run's clean-up does (#4465).
 */
export function endRunEditors(command: CommandRunner, runId: string): void {
  // An editor that a killed job left holds one of the run's user-data folders, `user-data` or a plain launch's
  // `user-data-<label>`, under the folder named by the run's id; none running is no error.
  command('pkill', ['-f', '--', `acceptance-${runId}-[A-Za-z0-9]+/user-data`]);
  // So does one that a runner left from an earlier CI run, whose id this run does not know: CI ids are numeric, local
  // ones are not, and only an editor older than any job's time limit is taken to be left over, not another job's.
  command('pkill', [
    '-O',
    String(STALE_RUN_SECONDS),
    '-f',
    '--',
    'acceptance-[0-9]+-[0-9]+-[A-Za-z0-9_-]+-[A-Za-z0-9]+/user-data',
  ]);
}

/**
 * Removes the run's containers (by the run's label, forced), the node containers of its Kubernetes cluster (by kind's
 * label), its networks and its named volumes (a Compose fixture labels each of its services, networks and volumes), ends
 * an editor still on one of the run's user-data folders, and removes its image tags and its dev containers' images;
 * what is already gone is not an error. A container, a network or a volume that still carries the run's label afterwards
 * makes it throw, naming the ids, so a failed removal fails the run instead of keeping the run's state on the shared
 * machine.
 */
export function cleanRun(command: CommandRunner, runId: string): void {
  const filter = `label=${RUN_LABEL}=${runId}`;
  // The images of the run's dev containers, noted before the containers go; the run's own tag is removed below.
  const devContainerImages = idsOf(
    checked(command, 'docker', [
      'ps',
      '--all',
      '--filter',
      filter,
      '--filter',
      `label=${DEVCONTAINER_LABEL}=1`,
      '--format',
      '{{.Image}}',
    ]),
  );
  for (const containerId of idsOf(
    checked(command, 'docker', ['ps', '--all', '--quiet', '--filter', filter]),
  )) {
    checked(command, 'docker', ['rm', '--force', '--volumes', containerId]);
  }
  // The node containers of the run's Kubernetes cluster, which kind labels with the cluster's name, not the run's.
  for (const node of idsOf(
    checked(command, 'docker', [
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=${CLUSTER_LABEL}=${clusterNameOf(runId)}`,
    ]),
  )) {
    checked(command, 'docker', ['rm', '--force', '--volumes', node]);
  }
  for (const networkId of idsOf(
    checked(command, 'docker', [
      'network',
      'ls',
      '--quiet',
      '--filter',
      filter,
    ]),
  )) {
    checked(command, 'docker', ['network', 'rm', networkId]);
  }
  for (const volume of runVolumes(command, filter)) {
    checked(command, 'docker', ['volume', 'rm', '--force', volume]);
  }
  endRunEditors(command, runId);
  // The images may already be gone: their removal's status is ignored.
  for (const base of HOST_BASE_VARIANTS) {
    command('docker', ['image', 'rm', '--force', hostImageOf(runId, base)]);
  }
  for (const image of new Set([
    ...devContainerImages,
    devContainerImageOf(runId),
  ])) {
    command('docker', ['image', 'rm', '--force', image]);
  }
  const remaining = idsOf(
    checked(command, 'docker', ['ps', '--all', '--quiet', '--filter', filter]),
  );
  const remainingNetworks = idsOf(
    checked(command, 'docker', [
      'network',
      'ls',
      '--quiet',
      '--filter',
      filter,
    ]),
  );
  const remainingVolumes = runVolumes(command, filter);
  const left = [
    ...(remaining.length > 0
      ? [`containers after the clean-up: ${remaining.join(', ')}`]
      : []),
    ...(remainingNetworks.length > 0
      ? [`networks after the clean-up: ${remainingNetworks.join(', ')}`]
      : []),
    ...(remainingVolumes.length > 0
      ? [`volumes after the clean-up: ${remainingVolumes.join(', ')}`]
      : []),
  ];
  if (left.length > 0) {
    throw new Error(`the run ${runId} still owns ${left.join(' and ')}`);
  }
}

/** The names of the named volumes that carry the run's label (`filter`). */
function runVolumes(command: CommandRunner, filter: string): string[] {
  return idsOf(
    checked(command, 'docker', ['volume', 'ls', '--quiet', '--filter', filter]),
  );
}

/** The first Podman release the `containers-podman` launch runs on. */
const PODMAN_MAJOR = 5;

/** Throws unless the `podman` on the machine is release 5 or later, naming what `podman version` printed. */
export function requirePodman(command: CommandRunner): void {
  const result = command('podman', [
    'version',
    '--format',
    '{{.Client.Version}}',
  ]);
  const printed = (result.status === 0 ? result.stdout : result.stderr).trim();
  const major = result.status === 0 ? Number.parseInt(printed, 10) : Number.NaN;
  if (Number.isNaN(major) || major < PODMAN_MAJOR) {
    throw new Error(
      `the containers-podman launch needs Podman ${String(PODMAN_MAJOR)} or later: ${printed}`,
    );
  }
}

/**
 * Copies the run's dev container image from Docker's storage into Podman's (`docker save` into a file of the run's
 * folder, then `podman load`), and returns the name Podman lists it under: Podman prefixes a bare name with
 * `docker.io/library/`.
 */
export function loadImageIntoPodman(
  command: CommandRunner,
  runId: string,
  runFolder: string,
): string {
  const image = devContainerImageOf(runId);
  const archive = path.join(runFolder, 'engine-image.tar');
  checked(command, 'docker', ['save', '--output', archive, image]);
  try {
    checked(command, 'podman', ['load', '--input', archive]);
  } finally {
    rmSync(archive, {force: true});
  }
  const listed = idsOf(
    checked(command, 'podman', [
      'image',
      'ls',
      '--format',
      '{{.Repository}}:{{.Tag}}',
    ]),
  ).find(reference => reference === image || reference.endsWith(`/${image}`));
  if (listed === undefined) {
    throw new Error(`podman lists no image ${image} after loading it`);
  }
  return listed;
}

/**
 * `cleanRun`'s twin for the Podman a `containers-podman` run drove: removes the run's containers (by the run's label,
 * forced), the images of those containers and the run's loaded image, and the `vscode` volume when it was created at
 * or after `volumeSince` (in seconds), so one that was there before the run stays. A container that still carries the
 * run's label afterwards makes it throw, as `cleanRun` does.
 */
export function cleanPodmanRun(
  command: CommandRunner,
  runId: string,
  volumeSince: number,
): void {
  const filter = `label=${RUN_LABEL}=${runId}`;
  const images = idsOf(
    checked(command, 'podman', [
      'ps',
      '--all',
      '--filter',
      filter,
      '--format',
      '{{.Image}}',
    ]),
  );
  for (const containerId of idsOf(
    checked(command, 'podman', ['ps', '--all', '--quiet', '--filter', filter]),
  )) {
    checked(command, 'podman', ['rm', '--force', containerId]);
  }
  const loaded = idsOf(
    checked(command, 'podman', [
      'image',
      'ls',
      '--format',
      '{{.Repository}}:{{.Tag}}',
    ]),
  ).filter(reference => reference.endsWith(devContainerImageOf(runId)));
  // The images may already be gone: their removal's status is ignored.
  for (const image of new Set([...images, ...loaded])) {
    command('podman', ['image', 'rm', '--force', image]);
  }
  const created = command('podman', [
    'volume',
    'inspect',
    'vscode',
    '--format',
    '{{.CreatedAt}}',
  ]);
  if (
    created.status === 0 &&
    Date.parse(created.stdout.trim()) / 1000 >= volumeSince
  ) {
    command('podman', ['volume', 'rm', 'vscode']);
  }
  const remaining = idsOf(
    checked(command, 'podman', ['ps', '--all', '--quiet', '--filter', filter]),
  );
  if (remaining.length > 0) {
    throw new Error(
      `the run ${runId} still owns podman containers after the clean-up: ${remaining.join(', ')}`,
    );
  }
}

/**
 * The clean-up `--clean` makes after a job's run `runId`. A hostless job's (`--hostless`) ends the run's editors and
 * calls no engine, since its machine has none (#4465). Any other job's removes the run's Docker objects and, when the
 * machine has a working Podman, what a `containers-podman` run left in it; its `vscode` volume stays.
 */
export function cleanJob(
  command: CommandRunner,
  runId: string,
  hostless: boolean,
): void {
  if (hostless) {
    endRunEditors(command, runId);
    return;
  }
  cleanRun(command, runId);
  if (command('podman', ['ps', '--quiet']).status === 0) {
    cleanPodmanRun(command, runId, Number.POSITIVE_INFINITY);
  }
}

if (isMainModule(import.meta.url)) {
  const runId = acceptanceRunId(process.env, process.pid);
  try {
    // A helper that left a killed run's editor still runs: it is stopped before the editors and containers go.
    stopRunHelpers(runFolderBase(), runId);
    cleanJob(runCommand, runId, process.argv.slice(2).includes('--hostless'));
  } catch (error) {
    console.error(`acceptance: ${messageOf(error)}`);
    process.exitCode = 1;
  }
  // The WSL distros a killed `wsl` run imported hold none of its Docker objects, so they go even when those did not.
  try {
    sweepRunDistros(
      runCommand,
      process.platform,
      runId,
      console.log.bind(console),
    );
  } catch (error) {
    console.error(`acceptance: ${messageOf(error)}`);
    process.exitCode = 1;
  }
}
