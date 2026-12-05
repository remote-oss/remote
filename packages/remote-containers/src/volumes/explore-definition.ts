/**
 * @fileoverview The dev container Explore a Volume opens a volume in: a fixed definition of ours, shared by every
 * volume and kept where the user can edit it, from our pinned image or from the configured bootstrap image, and the
 * labels that make a second explore of the same volume find its container again.
 */

/** The version of the definition; a new version has its own folder, so an edit of an older one stays. */
const EXPLORE_DEFINITION_VERSION = '2';

/**
 * The base of the definition: the devcontainers base-alpine image at release v0.4.17 on Alpine 3.20, pinned by
 * digest, whatever the registry's tags say later. Its own label brings the git Feature and common-utils, which
 * installs the libraries the server's `node` needs.
 */
export const EXPLORE_BASE_IMAGE =
  'mcr.microsoft.com/devcontainers/base:0.210.5-alpine3.20@sha256:f1cb8e3d768ee56f9101c8782aac43305d48d4367555cb4c0ebb5a62830feae4';

/** The variable that carries the volume's name to the CLI for one run; the definition reads it and names no volume. */
export const EXPLORE_VOLUME_VARIABLE = 'REMOTE_OSS_INSPECT_VOLUME';

/** The variable that carries a configured `dev.containers.bootstrapImage` to the CLI for one run, for the custom definition. */
export const EXPLORE_IMAGE_VARIABLE = 'REMOTE_OSS_INSPECT_IMAGE';

/** The workspace mount of the definition: the volume at `/volume`. */
export const EXPLORE_WORKSPACE_MOUNT = `source=\${localEnv:${EXPLORE_VOLUME_VARIABLE}},target=/volume,type=volume`;

/**
 * The text of a definition from `image`: as root, with the volume at `/volume`, no Docker socket, and no extension
 * recommendations in the window.
 */
function definitionTextOf(image: string): string {
  return `${JSON.stringify(
    {
      name: 'Inspect Volume',
      image,
      remoteUser: 'root',
      workspaceMount: EXPLORE_WORKSPACE_MOUNT,
      workspaceFolder: '/volume',
      customizations: {
        vscode: {settings: {'extensions.ignoreRecommendations': true}},
      },
    },
    undefined,
    2,
  )}\n`;
}

/** The text of the default definition: the pinned base-alpine image. */
export function exploreDefinitionText(): string {
  return definitionTextOf(EXPLORE_BASE_IMAGE);
}

/** The text of the custom definition: the configured image, read from the variable of the run. */
export function customExploreDefinitionText(): string {
  return definitionTextOf(`\${localEnv:${EXPLORE_IMAGE_VARIABLE}}`);
}

/** A name Docker accepts for a volume: it starts with a letter or a digit and holds letters, digits, `_`, `.` and `-`. */
const VOLUME_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

/** Whether `name` can be a volume name, which keeps a comma or a variable out of the mount the definition builds. */
export function exploredVolumeNameValid(name: string): boolean {
  return VOLUME_NAME.test(name);
}

/** The labels a container carries to be found again for the volume `volumeName` and the definition `configFile`. */
export function exploreIdLabels(
  volumeName: string,
  configFile: string,
): string[] {
  return [
    `vsch.local.volume=${volumeName}`,
    `devcontainer.config_file=${configFile}`,
  ];
}

/** What the host gives the definition: the folder it lives in, written once. */
export interface ExploreDefinitionPorts {
  /** The extension's own storage for the user: a folder only this user can write, not a shared temporary one. */
  storageFolder: string;
  join(...parts: string[]): string;
  exists(file: string): Promise<boolean>;
  /** Writes `text` to `file`, making its folders. */
  write(file: string, text: string): Promise<void>;
}

/** Where the definition is and what the CLI is given of it. */
export interface ExploreDefinition {
  /** The folder the CLI is given as its workspace folder. */
  folder: string;
  /** The definition's `devcontainer.json`. */
  configFile: string;
  /** The text the file was written with; the CLI reads the file itself. */
  text: string;
}

/**
 * The definition under `<storage>/inspect-volume/<version>/`, or with a configured image (`image` not empty) the custom
 * one in its `custom` folder, written only when it is not there, so a user's edit of either stays.
 */
export async function ensureExploreDefinition(
  ports: ExploreDefinitionPorts,
  image: string,
): Promise<ExploreDefinition> {
  const versionFolder = ports.join(
    ports.storageFolder,
    'inspect-volume',
    EXPLORE_DEFINITION_VERSION,
  );
  const folder =
    image === '' ? versionFolder : ports.join(versionFolder, 'custom');
  const configFile = ports.join(folder, '.devcontainer', 'devcontainer.json');
  const text =
    image === '' ? exploreDefinitionText() : customExploreDefinitionText();
  if (!(await ports.exists(configFile))) {
    await ports.write(configFile, text);
  }
  return {folder, configFile, text};
}
