import {execFile} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  containersLog,
  containersLogSince,
  reopenStarted,
  variable,
  withLogTail,
} from '../windows/harness.ts';
import {dialogOf, notificationCentre} from '../windows/renderer.ts';
import {buildFailedText} from './build-failure.ts';

/** The error of a build that ended in a dialog before its window connected. */
class BuildFailedError extends Error {}
import {
  brokerUrlOf,
  secondBuildText,
  corruptArchiveLines,
  corruptArchiveName,
  failingDownload,
  probeArchive,
  probeText,
} from '../windows/corrupt-archive.ts';
import {runTemplatesReady} from '../windows/run-templates.ts';

const execFileAsync = promisify(execFile);

/** How long a build with Features may take, in milliseconds. */
const BUILD_MILLISECONDS = 600_000;

/** How often a build's wait looks for the dialog of a failed build, in milliseconds. */
const DIALOG_LOOK_MILLISECONDS = 10_000;

/**
 * Waits for `window` to connect to its container, for up to `milliseconds`, and fails at once, with the dialog's text and
 * the build's last error lines, when the build ends in a dialog first: a failed build otherwise leaves the row waiting
 * out the whole connect timeout, its cause only in the log's tail (card #3267).
 */
async function connectedUnlessBuildFailed(
  window: string,
  milliseconds: number,
): Promise<void> {
  const mark = containersLog().length;
  const deadline = Date.now() + milliseconds;
  for (;;) {
    try {
      await connectedToContainer(
        window,
        Math.min(DIALOG_LOOK_MILLISECONDS, Math.max(deadline - Date.now(), 1)),
      );
      return;
    } catch (caught) {
      const dialog = await dialogOf(window).catch(() => undefined);
      if (dialog !== undefined) {
        throw new BuildFailedError(
          buildFailedText(window, dialog, containersLogSince(mark)),
          {cause: caught},
        );
      }
      if (Date.now() >= deadline) {
        throw new Error(
          withLogTail(
            `window ${window} did not connect to its container within ${String(milliseconds)} ms`,
            containersLogSince(mark),
          ),
          {cause: caught},
        );
      }
    }
  }
}

/** The id of one of the run's own Features, as the registry the CLI pulls from names it. */
export function runFeature(feature: string): string {
  return `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/features/${feature}:1`;
}

/** What a local Feature of a row holds: the options its metadata declares and the lines its script runs. */
export interface LocalFeature {
  /** The members of `devcontainer-feature.json` besides `id` and `version`. */
  metadata?: Readonly<Record<string, unknown>>;
  /** The body of `install.sh`, after the line that records the environment. */
  script?: string;
}

/**
 * Writes the Feature `name` under the folder's `.devcontainer`: a metadata file and a script that records its
 * environment in `/usr/local/share/remote-oss-run/<name>.env` before it runs `script`.
 */
export function writeLocalFeature(
  folder: string,
  name: string,
  feature: LocalFeature = {},
): void {
  const place = path.join(folder, '.devcontainer', name);
  mkdirSync(place, {recursive: true});
  writeFileSync(
    path.join(place, 'devcontainer-feature.json'),
    JSON.stringify({id: name, version: '1.0.0', name, ...feature.metadata}),
  );
  const script = path.join(place, 'install.sh');
  writeFileSync(
    script,
    `#!/bin/sh\nset -e\nmkdir -p /usr/local/share/remote-oss-run\nenv > /usr/local/share/remote-oss-run/${name}.env\n${feature.script ?? ''}\n`,
  );
  chmodSync(script, 0o755);
}

/** A built container: its window, its folder and its id. */
export interface Built {
  window: string;
  folder: string;
  containerId: string;
}

/**
 * Called inside a `describe`: closes the windows and removes the containers its `build` made after each row. `build`
 * writes the folder's configuration (and any local Feature through `prepare`), opens the folder in a window and runs
 * Reopen in Container; `reloaded` runs once the window has reloaded and before it connects.
 */
export function featureBuilds(): {
  build: (
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    prepare?: (folder: string) => void,
    reloaded?: () => void,
  ) => Promise<Built>;
  buildAgainOnCorruptArchive: (
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    prepare?: (folder: string) => void,
  ) => Promise<Built & {mark: number}>;
  closeNow: (window: string) => Promise<void>;
  reopen: (built: Built, removeContainer: boolean) => Promise<Built>;
} {
  const opened: string[] = [];
  const folders: string[] = [];
  // Behind the window of a build that ended in a dialog there is a build that has ended and an agent that takes no
  // command, so a close would only time out (120 s): the window is left to the end of the run, as a corrupt archive's is.
  const abandoned = new Set<string>();
  afterEach(async () => {
    for (const window of opened.splice(0)) {
      if (!abandoned.has(window)) {
        await closeWindow(window);
      }
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });
  async function build(
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    prepare?: (folder: string) => void,
    reloaded?: () => void,
  ): Promise<Built> {
    await runTemplatesReady();
    const folder = devContainerFolder(name, configuration);
    folders.push(folder);
    prepare?.(folder);
    const window = await openFolderWindow(folder);
    opened.push(window);
    await reopenStarted(window);
    reloaded?.();
    try {
      await connectedUnlessBuildFailed(window, BUILD_MILLISECONDS);
    } catch (caught) {
      if (caught instanceof BuildFailedError) {
        abandoned.add(window);
      }
      throw caught;
    }
    const [containerId = ''] = await devContainersOf(folder);
    return {window, folder, containerId};
  }
  return {
    build,
    buildAgainOnCorruptArchive: async (name, configuration, prepare) => {
      const firstMark = containersLog().length;
      try {
        return {
          ...(await build(name, configuration, prepare)),
          mark: firstMark,
        };
      } catch (first) {
        const reasons = corruptArchiveLines(containersLogSince(firstMark));
        if (reasons.length === 0) {
          throw first;
        }
        // Behind the window of the failed build there is a build that has ended and an agent that takes no command, so
        // a close would only time out: the window is left to the end of the run, and its containers are removed now.
        const abandonedWindow = opened.pop();
        const abandoned = folders.pop();
        if (abandoned !== undefined) {
          await removeContainers(abandoned);
        }
        console.log(
          `${name}: the first build's download came back corrupt, so it is built once more (its window ${String(abandonedWindow)} stays open to the end of the run): ${reasons.join(' | ')}`,
        );
        const secondMark = containersLog().length;
        try {
          return {
            ...(await build(`${name}-again`, configuration, prepare)),
            mark: secondMark,
          };
        } catch (second) {
          const again = corruptArchiveLines(containersLogSince(secondMark));
          const download = failingDownload(containersLogSince(firstMark));
          const broker =
            download === undefined ? undefined : brokerUrlOf(download);
          const fromHere =
            broker === undefined
              ? ''
              : ` Probe of the broker address: ${probeText(await probeArchive(broker))}.`;
          throw new Error(
            `${secondBuildText({
              firstName: corruptArchiveName(containersLogSince(firstMark)),
              featureRow: name,
              first: reasons,
              second: again,
              secondMessage:
                second instanceof Error ? second.message : String(second),
            })}${fromHere}`,
            {cause: second},
          );
        }
      }
    },
    closeNow: async window => {
      opened.splice(opened.indexOf(window), 1);
      await closeWindow(window);
    },
    reopen: async (built, removeContainer) => {
      opened.splice(opened.indexOf(built.window), 1);
      await closeWindow(built.window);
      if (removeContainer) {
        await removeContainers(built.folder);
      }
      const window = await openFolderWindow(built.folder);
      opened.push(window);
      await reopenInContainer(window, BUILD_MILLISECONDS);
      const [containerId = ''] = await devContainersOf(built.folder);
      return {window, folder: built.folder, containerId};
    },
  };
}

/** The text of `file` in container `containerId`. */
export async function textInContainer(
  containerId: string,
  file: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'cat',
    file,
  ]);
  return stdout;
}

/** The environment a Feature recorded in the container, by variable. */
export async function environmentOf(
  containerId: string,
  feature: string,
): Promise<Record<string, string>> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'cat',
    `/usr/local/share/remote-oss-run/${feature}.env`,
  ]);
  return Object.fromEntries(
    stdout
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}

/** The entries of the `devcontainer.metadata` label of the container, in order. */
export async function metadataOf(
  containerId: string,
): Promise<Array<Record<string, unknown>>> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{ index .Config.Labels "devcontainer.metadata" }}',
    containerId,
  ]);
  return JSON.parse(stdout) as Array<Record<string, unknown>>;
}

/** The lockfile next to the configuration, or nothing when there is none. */
export function lockfileOf(
  folder: string,
  name = path.join('.devcontainer', 'devcontainer-lock.json'),
): {features: Record<string, Record<string, unknown>>} | undefined {
  const file = path.join(folder, name);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as {
        features: Record<string, Record<string, unknown>>;
      })
    : undefined;
}

/** `docker inspect` of the container (or image) with a Go template, as text. */
export async function inspected(
  subject: string,
  template: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    template,
    subject,
  ]);
  return stdout.trim();
}

/** The tags of the images named `<prefix>-<hash>…` the build of a folder made, sorted. */
export async function imagesOf(prefix: string): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'image',
    'ls',
    '--format',
    '{{.Repository}}',
    '--filter',
    `reference=${prefix}-*`,
  ]);
  return [...new Set(stdout.split('\n').filter(line => line !== ''))].sort();
}

/** The file inside the container, as text. */
export async function readIn(
  containerId: string,
  file: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'cat',
    file,
  ]);
  return stdout;
}

/** Removes the images named `<prefix>-*`, which earlier runs of the same row left. */
export async function forgetImages(prefix: string): Promise<void> {
  const {stdout} = await execFileAsync('docker', [
    'image',
    'ls',
    '--quiet',
    '--filter',
    `reference=${prefix}-*`,
  ]);
  const imageIds = [...new Set(stdout.split('\n').filter(line => line !== ''))];
  if (imageIds.length > 0) {
    await execFileAsync('docker', ['image', 'rm', '--force', ...imageIds]);
  }
}

/** Whether the Feature `feature` wrote its environment file in the container, that is, whether it was installed. */
export async function wasInstalled(
  containerId: string,
  feature: string,
): Promise<boolean> {
  return execFileAsync('docker', [
    'exec',
    containerId,
    'test',
    '-e',
    `/usr/local/share/remote-oss-run/${feature}.env`,
  ]).then(
    () => true,
    () => false,
  );
}

/** How long the editor's own progress of starting the extension host may stay in the Notification Center, in milliseconds. */
const ACTIVATION_MILLISECONDS = 30_000;

/**
 * The Notification Center of `window` once the editor's `Activating Extensions...` progress has left it, which follows
 * the reload of a connect: it waits for exactly that text to go and never drops it, so another entry, or that one still
 * there after the wait, is what the row reads.
 */
export async function centreWithoutActivation(
  window: string,
): Promise<string[]> {
  const deadline = Date.now() + ACTIVATION_MILLISECONDS;
  let centre = await notificationCentre(window);
  while (centre.includes('Activating Extensions...') && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1_000));
    centre = await notificationCentre(window);
  }
  return centre;
}
