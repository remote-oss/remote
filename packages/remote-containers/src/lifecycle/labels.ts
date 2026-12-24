/**
 * @fileoverview How a folder's dev container is found: the labels the CLI puts on the container it makes, the engine
 * query that lists the folder's containers, and the choice among them. All of it is pure; the values are never put
 * through a shell.
 */

const FOLDER_LABEL = 'devcontainer.local_folder';
const CONFIG_LABEL = 'devcontainer.config_file';
const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const LEGACY_FOLDER_LABEL = 'vsch.local.folder';
const LEGACY_QUALITY_LABEL = 'vsch.quality';
const LEGACY_REPOSITORY_LABEL = 'vsch.local.repository';
const VOLUME_LABEL = 'vsch.local.repository.volume';
const VOLUME_FOLDER_LABEL = 'vsch.local.repository.folder';

/** What discovery knows of one container. */
export interface ContainerFacts {
  id: string;
  /** The creation time as the engine writes it: RFC 3339 with up to nine fraction digits. */
  created: string;
  status: string;
  labels: Readonly<Record<string, string>>;
}

/** What to do with the folder's container. */
export type Decision =
  | {kind: 'create'}
  | {
      kind: 'use';
      containerId: string;
      status: 'running' | 'exited' | 'created';
      idLabels: string[];
    }
  | {kind: 'unusable'; containerId: string; status: string};

/** The local folder a container was made for, from the first of its folder labels that names one: the current, then the legacy. */
export function localFolderOf(
  labels: Readonly<Record<string, string>>,
): string | undefined {
  return labels[FOLDER_LABEL] ?? labels[LEGACY_FOLDER_LABEL];
}

/** Whether the container belongs to a Docker Compose project. */
export function isComposeContainer(
  labels: Readonly<Record<string, string>>,
): boolean {
  return labels[PROJECT_LABEL] !== undefined;
}

/** The configuration file a container was made from, when it carries the label that names one. */
export function configFileOf(
  labels: Readonly<Record<string, string>>,
): string | undefined {
  return labels[CONFIG_LABEL];
}

/**
 * The folder, or the repository, a container was made for, from the first of its folder labels the container carries: the
 * current one, then the legacy ones. None for a container made for no folder.
 */
export function devContainerFolderOf(
  labels: Readonly<Record<string, string>>,
): string | undefined {
  return localFolderOf(labels) ?? labels[LEGACY_REPOSITORY_LABEL];
}

/** Whether the labels make the container a dev container: it carries one of the folder labels. */
export function isDevContainer(
  labels: Readonly<Record<string, string>>,
): boolean {
  return devContainerFolderOf(labels) !== undefined;
}

/** The two labels that identify the container of a folder and a configuration file, in the order the CLI is given them. */
export function idLabels(folder: string, configFile: string): string[] {
  return [`${FOLDER_LABEL}=${folder}-x`, `${CONFIG_LABEL}=${configFile}`];
}

/** The labels of a container made before the `devcontainer.*` labels, in the order the CLI is given them. */
export function legacyIdLabels(folder: string): string[] {
  return [`${LEGACY_FOLDER_LABEL}=${folder}`, `${LEGACY_QUALITY_LABEL}=stable`];
}

/** The arguments of the engine query that lists the ids of every container made for a folder. */
export function discoveryArguments(folder: string): string[] {
  return [
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    '--filter',
    `label=${FOLDER_LABEL}=${folder}`,
  ];
}

/** The arguments of the engine query that lists the ids of the legacy containers of a folder. */
export function legacyDiscoveryArguments(folder: string): string[] {
  return [
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    '--filter',
    `label=${LEGACY_FOLDER_LABEL}=${folder}`,
    '--filter',
    `label=${LEGACY_QUALITY_LABEL}=stable`,
  ];
}

/** Whether a container carries the legacy pair for this folder. */
export function isLegacy(folder: string, container: ContainerFacts): boolean {
  return (
    container.labels[LEGACY_FOLDER_LABEL] === folder &&
    container.labels[LEGACY_QUALITY_LABEL] === 'stable'
  );
}

const CREATED_PATTERN = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/;

/**
 * A creation time that sorts as time: the engine trims trailing zeros of the fraction, so the fraction is padded to
 * nine digits.
 */
export function createdKey(created: string): string {
  const match = CREATED_PATTERN.exec(created);
  return match === null
    ? created
    : `${String(match[1])}.${(match[2] ?? '').padEnd(9, '0')}`;
}

/** Whether `candidate` was made after `other`: by creation time, and the greater id when the times are equal. */
function isNewer(candidate: ContainerFacts, other: ContainerFacts): boolean {
  const left = createdKey(candidate.created);
  const right = createdKey(other.created);
  return left === right ? candidate.id > other.id : left > right;
}

/** The newest container of a list, or none. */
function newestOf(
  containers: readonly ContainerFacts[],
): ContainerFacts | undefined {
  return containers.reduce<ContainerFacts | undefined>(
    (newest, container) =>
      newest === undefined || isNewer(container, newest) ? container : newest,
    undefined,
  );
}

/** What to do with the container chosen, or with none: use one that can be started, leave one that cannot, else create. */
function decisionAbout(
  chosen: ContainerFacts | undefined,
  useLabels: string[],
): Decision {
  if (chosen === undefined) {
    return {kind: 'create'};
  }
  if (
    chosen.status === 'running' ||
    chosen.status === 'exited' ||
    chosen.status === 'created'
  ) {
    return {
      kind: 'use',
      containerId: chosen.id,
      status: chosen.status,
      idLabels: useLabels,
    };
  }
  return {kind: 'unusable', containerId: chosen.id, status: chosen.status};
}

/**
 * Decides from labels alone. Legacy-labelled containers come first, then those labelled with both, then those
 * labelled with the folder only; within a tier the newest wins, whatever its status.
 */
export function decide(
  folder: string,
  configFile: string,
  containers: readonly ContainerFacts[],
): Decision {
  const legacy = containers.filter(
    container => isLegacy(folder, container) && container.status !== 'removing',
  );
  const candidates = containers.filter(
    container =>
      container.labels[FOLDER_LABEL] === folder &&
      (container.labels[CONFIG_LABEL] === configFile ||
        container.labels[CONFIG_LABEL] === undefined) &&
      container.status !== 'removing',
  );
  const exact = candidates.filter(
    container => container.labels[CONFIG_LABEL] === configFile,
  );
  const tier =
    legacy.length > 0 ? legacy : exact.length > 0 ? exact : candidates;
  const fromLegacy = tier === legacy;
  // A container with the folder label only is found by that label alone: the pair would not find it, and the CLI would
  // make a second container. The label alone could also match the folder's container of another configuration, and the
  // CLI might take that one, so with one of those about the pair stays.
  const otherConfiguration = containers.some(
    container =>
      container.labels[FOLDER_LABEL] === folder &&
      container.status !== 'removing' &&
      container.labels[CONFIG_LABEL] !== undefined &&
      container.labels[CONFIG_LABEL] !== configFile,
  );
  const fromFolderOnly = exact.length === 0 && !otherConfiguration;
  return decisionAbout(
    newestOf(tier),
    fromLegacy
      ? legacyIdLabels(folder)
      : fromFolderOnly
        ? [`${FOLDER_LABEL}=${folder}`]
        : idLabels(folder, configFile),
  );
}

/** What names the dev container of a clone in a volume: the repository (none for a volume that holds an applied template), the volume, the folder in it, the configuration. */
export interface VolumeIdentity {
  repositoryPath: string;
  volumeName: string;
  folder: string;
  /** The configuration file's path in the dev container's volume. */
  configFile: string;
}

/** The labels of a clone in a volume, the configuration named by `configValue`, in the order the CLI is given them. */
function volumeLabelsWith(
  identity: VolumeIdentity,
  configValue: string,
): string[] {
  return [
    ...(identity.repositoryPath === ''
      ? []
      : [`${LEGACY_REPOSITORY_LABEL}=${identity.repositoryPath}`]),
    `${VOLUME_LABEL}=${identity.volumeName}`,
    `${VOLUME_FOLDER_LABEL}=${identity.folder}`,
    `${CONFIG_LABEL}=${configValue}`,
  ];
}

/** The labels that find the dev container of a clone in a volume, the configuration named by its file URI `configUri`. */
export function volumeIdLabels(
  identity: VolumeIdentity,
  configUri: string,
): string[] {
  return volumeLabelsWith(identity, configUri);
}

/** The labels Dev Containers 0.1.0 gave the dev container of a clone in a volume, which name the configuration by its plain path. */
export function formerVolumeIdLabels(identity: VolumeIdentity): string[] {
  return volumeLabelsWith(identity, identity.configFile);
}

/** The arguments of the engine query that lists the ids of every container carrying all of `labels`. */
export function labelsDiscoveryArguments(labels: readonly string[]): string[] {
  return [
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    ...labels.flatMap(label => ['--filter', `label=${label}`]),
  ];
}

/** Whether `container` carries every one of `labels`. */
function carriesAll(
  container: ContainerFacts,
  labels: readonly string[],
): boolean {
  return (
    container.status !== 'removing' &&
    labels.every(label => {
      const equals = label.indexOf('=');
      return (
        container.labels[label.slice(0, equals)] === label.slice(equals + 1)
      );
    })
  );
}

/**
 * The choice among the containers that carry every one of `labels`: the newest, used with the same labels. When none
 * does, the newest that carries every one of `formerLabels` is used with those, so that it is found and not made again.
 */
export function decideByLabels(
  labels: readonly string[],
  containers: readonly ContainerFacts[],
  formerLabels: readonly string[] = [],
): Decision {
  const current = newestOf(
    containers.filter(container => carriesAll(container, labels)),
  );
  if (current !== undefined || formerLabels.length === 0) {
    return decisionAbout(current, [...labels]);
  }
  return decisionAbout(
    newestOf(
      containers.filter(container => carriesAll(container, formerLabels)),
    ),
    [...formerLabels],
  );
}

/** The arguments of the engine query that lists the ids of the containers of one service of a Compose project. */
export function composeDiscoveryArguments(
  project: string,
  service: string,
): string[] {
  return [
    'ps',
    '-a',
    '-q',
    '--no-trunc',
    '--filter',
    `label=${PROJECT_LABEL}=${project}`,
    '--filter',
    `label=${SERVICE_LABEL}=${service}`,
  ];
}

/**
 * Decides for the primary service of a Compose project from the containers found by the project and service labels,
 * whatever folder labels they carry: the newest one wins, whatever its status.
 */
export function decideCompose(
  folder: string,
  configFile: string,
  containers: readonly ContainerFacts[],
): Decision {
  return decisionAbout(
    newestOf(containers.filter(container => container.status !== 'removing')),
    idLabels(folder, configFile),
  );
}
