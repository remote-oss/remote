/**
 * @fileoverview The bootstrap container a clone runs in: our own image on Alpine, whose definition is the package's
 * `resources/volume-bootstrap/Dockerfile`, the container that mounts the volume and the engine's socket, and the check
 * that the tools it needs are on its `PATH`. Every step is an engine call read by its exit status.
 */

import {createHash} from 'node:crypto';

/** The tag our built-in bootstrap image is built under. */
const BOOTSTRAP_TAG = 'vsc-volume-bootstrap:latest';

/**
 * The tag of the image every recovery container of one setup runs from: the extension's version and the
 * SHA-256 of the host temp root, one NUL byte and the Dockerfile's text, so the tag differs between temp roots and
 * between Dockerfiles, and the NUL keeps a root and a text from running into each other.
 */
export function recoveryImageTag(
  version: string,
  hostTempRoot: string,
  dockerfileText: string,
): string {
  const hash = createHash('sha256')
    .update(`${hostTempRoot}\0${dockerfileText}`, 'utf8')
    .digest('hex');
  return `vsc-${version}-${hash}`;
}

/** The tools the check looks for, in its fixed order. */
export const BOOTSTRAP_TOOLS = [
  'docker',
  'git',
  'node',
  'ssh',
  'git-lfs',
] as const;

/** A tool the check looks for. */
export type BootstrapTool = (typeof BOOTSTRAP_TOOLS)[number];

/** The bootstrap settings, read at every start. */
export interface BootstrapSettings {
  /** `dev.containers.bootstrapImage`; empty for the built-in image. */
  image: string;
  /** `dev.containers.bootstrapImagePull`. */
  pull: boolean;
  /** `dev.containers.dockerSocketPath`. */
  socketPath: string;
}

/** The socket the container binds when the setting gives none. */
const DEFAULT_SOCKET_PATH = '/var/run/docker.sock';

/** The settings as they are read: a value of the wrong type, or an empty one, counts as unset. */
export function bootstrapSettingsOf(read: {
  image: unknown;
  pull: unknown;
  socketPath: unknown;
}): BootstrapSettings {
  const image = typeof read.image === 'string' ? read.image.trim() : '';
  const socketPath =
    typeof read.socketPath === 'string' ? read.socketPath.trim() : '';
  return {
    image,
    pull: read.pull === true,
    socketPath: socketPath === '' ? DEFAULT_SOCKET_PATH : socketPath,
  };
}

/**
 * The engine calls that make the image ready: build ours, or pull a custom one when its setting asks. A recovery
 * container's build is also tagged `recoveryTag`, which is the image it runs.
 */
export function imageArgumentsOf(
  settings: BootstrapSettings,
  contextFolder: string,
  recoveryTag?: string,
): {image: string; calls: string[][]} {
  if (settings.image === '') {
    return {
      image: recoveryTag ?? BOOTSTRAP_TAG,
      calls: [
        [
          'build',
          '--tag',
          BOOTSTRAP_TAG,
          ...(recoveryTag === undefined ? [] : ['--tag', recoveryTag]),
          '--',
          contextFolder,
        ],
      ],
    };
  }
  return {
    image: settings.image,
    calls: settings.pull ? [['pull', '--', settings.image]] : [],
  };
}

/** One `key=value` field of a `--mount` value, CSV-quoted when the value holds a comma or a quote. */
export function mountFieldOf(key: string, value: string): string {
  const field = `${key}=${value}`;
  return /[,"]/.test(value) ? `"${field.replaceAll('"', '""')}"` : field;
}

/**
 * The engine's arguments that bind the socket at `socketPath`. A path with no colon is a `--volume` source, which the
 * engine creates as an empty directory when the path is missing; a path with a colon would be read as a mode, so it is
 * a `--mount` source, which the engine refuses when the path is missing.
 */
function socketArgumentsOf(socketPath: string): string[] {
  return socketPath.includes(':')
    ? [
        '--mount',
        `type=bind,${mountFieldOf('src', socketPath)},dst=/var/run/docker.sock`,
      ]
    : ['--volume', `${socketPath}:/var/run/docker.sock`];
}

/** The engine's arguments that start the bootstrap container: as root, the volume at `/workspaces`, the socket bound. */
export function bootstrapRunArguments(
  image: string,
  volume: string,
  socketPath: string,
): string[] {
  return [
    'run',
    '--detach',
    '--user',
    'root',
    '--mount',
    `type=volume,${mountFieldOf('src', volume)},dst=/workspaces`,
    ...socketArgumentsOf(socketPath),
    '--entrypoint',
    '/bin/sh',
    image,
    '-c',
    'trap "exit 0" TERM; while sleep 3600; do :; done',
  ];
}

/** The engine's arguments that look for `tool` on the container's `PATH`; its exit status answers. */
export function toolCheckArguments(
  container: string,
  tool: BootstrapTool,
): string[] {
  return [
    'exec',
    container,
    '/bin/sh',
    '-c',
    'command -v -- "$0" >/dev/null',
    tool,
  ];
}

/** How the tool check ended: every required tool found, or the string of the dialog for the first one missing. */
export type ToolCheckOutcome =
  {kind: 'ok'} | {kind: 'missing'; reason: 'S344' | 'S345'};

/** The outcome of the tools found: the Docker CLI's absence wins over Git's, and the other three are optional. */
export function toolCheckOutcomeOf(
  found: ReadonlySet<BootstrapTool>,
): ToolCheckOutcome {
  if (!found.has('docker')) {
    return {kind: 'missing', reason: 'S344'};
  }
  return found.has('git') ? {kind: 'ok'} : {kind: 'missing', reason: 'S345'};
}

/** The one log line of the check: each tool, in order, with whether it was found. */
export function toolCheckLineOf(found: ReadonlySet<BootstrapTool>): string {
  return `the bootstrap container's tools: ${BOOTSTRAP_TOOLS.map(tool => `${tool} ${found.has(tool) ? 'found' : 'missing'}`).join(', ')}`;
}

/** The engine's arguments that remove the bootstrap container, running or not. */
export function bootstrapRemoveArguments(container: string): string[] {
  return ['rm', '--force', '--', container];
}
