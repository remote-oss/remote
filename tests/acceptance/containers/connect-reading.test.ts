import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  containersLogStampedSince,
  devContainerFolder,
  devContainersOf,
  reloadingAction,
  reloadingCommand,
  reopenInContainer,
  startInWindow,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {cliReadsImageWithoutPull} from '../windows/platform-forms.ts';
import {
  answerFolderDialog,
  answerToast,
  connectSurface,
  editorTabs,
} from '../windows/renderer.ts';
import {
  connectingOf,
  sampled,
  sampling,
  resolveStartedAt,
  slowBuildFolder,
  windowLogFiles,
} from '../windows/sampling.ts';

/**
 * The image the pull row opens: a small public image, pinned by the digest of its index (Node 22 on Alpine 3.22, which
 * holds the libstdc++ the editor's server needs), in the form `repository@digest`: the CLI cannot parse a tag together
 * with a digest and then pulls during its read. It is Docker Hub's, read through Google's mirror of it, which hosted
 * runners are not limited on (an anonymous read of Docker Hub itself answers 429 from a shared runner address, and the CLI
 * then pulls during its read). The mirror gives the CLI the image's details without a pull, so the pull is the one inside
 * Starting container that F-0408 AC-15 describes; an image of the run's own registry is read by a pull during the
 * configuration read instead (`reading-2408-pull-registry`).
 */
const PULLED_REGISTRY = 'mirror.gcr.io';
const PULLED_REPOSITORY = 'library/node';
const PULLED_DIGEST =
  'sha256:cd7807368cf24826297cbad5dca1a44972ccfd770647db52a8c7589eb4599ac8';
const PULLED_IMAGE = `${PULLED_REGISTRY}/${PULLED_REPOSITORY}@${PULLED_DIGEST}`;

/** How long a read of the registry may take before the row gives up, in milliseconds. */
const REGISTRY_MILLISECONDS = 30_000;

/**
 * Reads the image's manifest from the registry the way the CLI does, anonymously, and gives the status it answered:
 * when it refuses, the CLI cannot read the details either and pulls during its read, so the row names that cause
 * instead of a misplaced pull. A registry that does not answer within `REGISTRY_MILLISECONDS`, or a network error,
 * fails the row naming the registry.
 */
async function registryManifestStatus(): Promise<number> {
  const address = `https://${PULLED_REGISTRY}/v2/${PULLED_REPOSITORY}/manifests/${PULLED_DIGEST}`;
  try {
    const answer = await fetch(address, {
      method: 'HEAD',
      headers: {
        Accept:
          'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
      },
      signal: AbortSignal.timeout(REGISTRY_MILLISECONDS),
    });
    return answer.status;
  } catch (caught) {
    throw new Error(
      `${PULLED_REGISTRY} could not be reached for ${address} (${String(caught)}; cause: ${String((caught as {cause?: unknown}).cause)}), so the row cannot tell whether the CLI reads ${PULLED_IMAGE}'s details without a pull`,
      {cause: caught},
    );
  }
}

const execFileAsync = promisify(execFile);

/** The container's id, state and start time, as `docker inspect` says them. */
async function stateOf(
  containerId: string,
): Promise<{id: string; status: string; startedAt: string}> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '-f',
    '{{.Id}}|{{.State.Status}}|{{.State.StartedAt}}',
    containerId,
  ]);
  const [fullId = '', status = '', startedAt = ''] = stdout.trim().split('|');
  return {id: fullId, status, startedAt};
}

/** The image pulls `docker events` recorded after `since`, as their actor ids. */
async function pullsSince(since: number): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'events',
    '--since',
    String(since),
    '--until',
    String(Math.floor(Date.now() / 1000) + 1),
    '--filter',
    'type=image',
    '--filter',
    'event=pull',
    '--format',
    '{{.Actor.ID}}',
  ]);
  return stdout;
}

const CONNECTING = 'Connecting to Dev Container (show log)';
const LOG_LINK = 'command:remote-containers.revealLogTerminal';
const DISCOVERY = 'Folder contains a Dev Container configuration file.';

/** The pause between two readings of the rows that time the progress. */
const FAST_SAMPLE_MILLISECONDS = 25;

/** The time of a stamped log line, `<ISO time> [level] <message>`, in milliseconds. */
function stampOf(line: string): number {
  return Date.parse(line.slice(0, line.indexOf(' ')));
}

/**
 * How long the connect took from the line "Resolving Remote" to the line "containerReady", which both paths write once
 * the container is usable: the difference between them is the start the stopped path does, and only that, since the
 * steps after it (the server, the lifecycle commands) are the same for both and drown it. Infinity when a line is missing.
 */
function readyMilliseconds(stamped: readonly string[]): number {
  const begun = stamped.find(line => line.endsWith('] Resolving Remote'));
  const ready = stamped.find(line => line.endsWith('] containerReady'));
  return begun === undefined || ready === undefined
    ? Infinity
    : stampOf(ready) - stampOf(begun);
}

/** One reading of window `name` with the time it was taken. */
async function timedSurface(
  name: string,
): Promise<{takenAt: number; indicator: string; toasts: string[]}> {
  const surface = await connectSurface(name);
  return {takenAt: Date.now(), ...surface};
}

/** How long the connecting toast was on screen across `samples`, 0 when it never was. */
function shownMilliseconds(
  samples: Array<{takenAt: number; toasts: string[]}>,
): number {
  const shown = samples.filter(sample =>
    sample.toasts.some(toast => toast.startsWith('Connecting')),
  );
  return shown.length === 0
    ? 0
    : (shown.at(-1)?.takenAt ?? 0) -
        (shown[0]?.takenAt ?? 0) +
        FAST_SAMPLE_MILLISECONDS;
}

describe('F-0408 the reading step, the pull and the entry points (card coverage-68)', function () {
  this.timeout(900_000);

  it('F-0408 AC-8 (c68-reading-step): the local window’s log records Reading configuration and the time it took before the window reloads', async () => {
    const folder = devContainerFolder('c68-reading', {name: 'Reading Step'});
    const mark = containersLog().length;
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const lines = containersLogSince(mark);
      const starts = lines.indexOf('Reading configuration');
      const ends = lines.findIndex(line =>
        /^Reading configuration: \d+ ms$/.test(line),
      );
      const resolving = lines.indexOf('Resolving Remote');
      deepStrictEqual(
        [starts >= 0, ends > starts, resolving > ends],
        [true, true, true],
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-14 (reading-2300-same-hardware): reopening a folder whose container runs reuses it without starting it, its id and state unchanged, with no Starting lines, S087 briefly if at all, and a connect faster than starting the same container from stopped', async () => {
    const folder = devContainerFolder('c68-running', {
      name: 'Running Reuse',
      shutdownAction: 'none',
    });
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      const containerId = (await devContainersOf(folder))[0] ?? '';
      const firstState = await stateOf(containerId);
      await closeWindow(name);
      const mark = containersLog().length;
      const again = await openFolderWindow(folder);
      const sampler = sampled(
        () => timedSurface(again),
        FAST_SAMPLE_MILLISECONDS,
      );
      await reopenInContainer(again);
      const samples = await sampler.stop();
      const onScreen = shownMilliseconds(samples);
      const lines = containersLogSince(mark);
      const readyRunning = readyMilliseconds(containersLogStampedSince(mark));
      const connectMilliseconds = Number(
        lines
          .map(line => /^Resolving Remote: (\d+) ms$/.exec(line)?.[1])
          .find(each => each !== undefined) ?? Infinity,
      );
      const secondState = await stateOf(containerId);
      await closeWindow(again);
      await execFileAsync('docker', ['stop', containerId]);
      const stoppedMark = containersLog().length;
      const stopped = await openFolderWindow(folder);
      const stoppedSampler = sampled(
        () => timedSurface(stopped),
        FAST_SAMPLE_MILLISECONDS,
      );
      await reopenInContainer(stopped);
      const stoppedOnScreen = shownMilliseconds(await stoppedSampler.stop());
      const stoppedLines = containersLogSince(stoppedMark);
      const readyStopped = readyMilliseconds(
        containersLogStampedSince(stoppedMark),
      );
      const stoppedMilliseconds = Number(
        stoppedLines
          .map(line => /^Resolving Remote: (\d+) ms$/.exec(line)?.[1])
          .find(each => each !== undefined) ?? Infinity,
      );
      await closeWindow(stopped);
      console.log(
        `F-0408 AC-14: running connect ${String(connectMilliseconds)} ms, stopped connect ${String(stoppedMilliseconds)} ms, ready after ${String(readyRunning)} ms running and ${String(readyStopped)} ms stopped, S087 on screen ${String(onScreen)} ms running and ${String(stoppedOnScreen)} ms stopped`,
      );
      deepStrictEqual(
        {
          already: lines.some(line => line.endsWith('was already running')),
          steps: lines.filter(
            line =>
              line === 'Starting container' ||
              line === 'Starting VS Code Server',
          ),
          startedFromStopped: stoppedLines.includes('Starting container'),
          state: secondState,
          brief: onScreen <= stoppedOnScreen,
          fastest: readyRunning < readyStopped,
        },
        {
          already: true,
          steps: [],
          startedFromStopped: true,
          state: firstState,
          brief: true,
          fastest: true,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-9 (c116-pause): after the window reloads, about half a second passes with no notification and Opening Remote... in the status bar before S087 appears, and the reloaded window writes a new log file', async () => {
    const folder = slowBuildFolder('c116-pause', 'Pause Row');
    const name = await openFolderWindow(folder);
    const logFilesBefore = windowLogFiles();
    const sampler = sampled(() => timedSurface(name), FAST_SAMPLE_MILLISECONDS);
    try {
      await reopenInContainer(name);
      const samples = await sampler.stop();
      const newLogFiles = windowLogFiles().filter(
        file => !logFilesBefore.includes(file),
      );
      const resolvedAt = resolveStartedAt(newLogFiles);
      const firstToast = samples.find(sample =>
        sample.toasts.some(toast => toast.startsWith('Connecting')),
      );
      const before = samples.filter(
        sample =>
          sample.takenAt >= resolvedAt &&
          sample.takenAt < (firstToast?.takenAt ?? Infinity),
      );
      const toastsBefore = before.flatMap(sample => sample.toasts);
      deepStrictEqual(
        {
          newLogFile: newLogFiles.length > 0,
          firstToast: firstToast !== undefined,
          noToastBefore: toastsBefore,
          pauseAtLeast400:
            firstToast !== undefined && firstToast.takenAt - resolvedAt >= 400,
          quietSamplesAllOpening: before.every(sample =>
            sample.indicator.includes('Opening Remote'),
          ),
          indicatorSeen: samples.some(sample =>
            sample.indicator.includes('Opening Remote'),
          ),
        },
        {
          newLogFile: true,
          firstToast: true,
          noToastBefore: [],
          pauseAtLeast400: true,
          quietSamplesAllOpening: true,
          indicatorSeen: true,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0408 AC-15 (c68-pull): an image that is not local is pulled before the container starts — inside the Starting container step on Linux, during the configuration read off it — and no notification, suffix, title or editor names the pull', async () => {
    await execFileAsync('docker', [
      'image',
      'rm',
      '--force',
      PULLED_IMAGE,
    ]).catch(() => undefined);
    const registryStatus = await registryManifestStatus();
    if (registryStatus !== 200) {
      throw new Error(
        `${PULLED_REGISTRY} answered ${String(registryStatus)} to the anonymous read of ${PULLED_IMAGE}'s manifest, so the CLI cannot read its details and pulls during the read, before Starting container`,
      );
    }
    const folder = devContainerFolder('c68-pull', {
      name: 'Remote Image',
      image: PULLED_IMAGE,
    });
    const mark = containersLog().length;
    const since = Math.floor(Date.now() / 1000);
    const name = await openFolderWindow(folder);
    const sampler = sampled(async () => [
      (await connectSurface(name)).indicator,
      ...(await connectSurface(name)).toasts,
      ...(await editorTabs(name)).map(editor => editor.label),
    ]);
    try {
      await reopenInContainer(name);
      const surfaces = (await sampler.stop()).flat();
      const lines = containersLogSince(mark);
      console.log(
        `acceptance: c68-pull: ${lines.find(line => /^Reading configuration: \d+ ms$/.test(line)) ?? 'no read time in the log'}`,
      );
      const step = lines.indexOf('Starting container');
      const started = lines.indexOf('Container started');
      const pull = lines.findIndex(line => line.includes('Pulling from'));
      const downloaded = lines.findIndex(line =>
        line.startsWith('Status: Downloaded newer image'),
      );
      const readsWithoutPull = cliReadsImageWithoutPull();
      deepStrictEqual(
        readsWithoutPull
          ? {
              inside: [step, pull, downloaded, started].every(
                (position, index, all) =>
                  position >= 0 &&
                  (index === 0 || position > (all[index - 1] ?? 0)),
              ),
              named: surfaces.filter(
                text => /pull/i.test(text) || text.includes('c68-pull'),
              ),
            }
          : {
              pulled: (await pullsSince(since)).trim() !== '',
              outside: pull < 0 && downloaded < 0,
              stepped: step >= 0 && started > step,
              named: surfaces.filter(
                text => /pull/i.test(text) || text.includes('c68-pull'),
              ),
            },
        readsWithoutPull
          ? {inside: true, named: []}
          : {pulled: true, outside: true, stepped: true, named: []},
        `the positions of Starting container, the pull, the download and Container started are ${[step, pull, downloaded, started].join(', ')} in:\n${lines.join('\n')}`,
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
      await execFileAsync('docker', [
        'image',
        'rm',
        '--force',
        PULLED_IMAGE,
      ]).catch(() => undefined);
    }
  });

  it('F-0408 AC-21 (c68-entry-points-part): Open Folder in Container, Rebuild Container, Rebuild Container Without Cache and the F-0402 notification’s button each show the same S087 as a plain Reopen, with no editor open before the connect', async () => {
    const seen: Record<string, unknown> = {};
    const first = devContainerFolder('c68-entry-a', {name: 'Entry A'});
    const second = devContainerFolder('c68-entry-b', {name: 'Entry B'});
    /** What the connect that `start` begins showed: its S087 toasts, and every editor tab it saw. */
    async function shown(
      name: string,
      start: () => Promise<void>,
    ): Promise<unknown> {
      const sampler = sampling(name);
      const tabs = sampled(async () =>
        (await editorTabs(name)).map(editor => editor.label),
      );
      await start();
      await connectedToContainer(name);
      const toasts = connectingOf(await sampler.stop());
      const editors = (await tabs.stop()).flat();
      return {
        links: [
          ...new Set(
            toasts.map(toast => JSON.stringify([toast.links, toast.buttons])),
          ),
        ],
        shown: toasts.length > 0,
        editors,
      };
    }
    /** The notification’s button, on a folder with a slow build so that S087 outlasts its half second. */
    async function viaNotification(): Promise<unknown> {
      const folder = slowBuildFolder('c68-entry-n', 'Entry N');
      const opened = await openFolderWindow(folder);
      try {
        const outcome = await shown(opened, () =>
          reloadingAction(opened, 'the notification’s button', () =>
            answerToast(opened, DISCOVERY, 'Reopen in Container'),
          ),
        );
        await closeWindow(opened);
        return outcome;
      } finally {
        await removeContainers(folder);
      }
    }
    seen.notification = await viaNotification();
    const window = await openFolderWindow(first);
    try {
      await reopenInContainer(window);
      seen.rebuild = await shown(window, () =>
        reloadingCommand(window, 'remote-containers.rebuildContainer'),
      );
      seen.rebuildNoCache = await shown(window, () =>
        reloadingCommand(window, 'remote-containers.rebuildContainerNoCache'),
      );
      await closeWindow(window);
      const home = await openFolderWindow(second);
      seen.openFolder = await shown(path.basename(first), async () => {
        await startInWindow(home, 'remote-containers.openFolder');
        await answerFolderDialog(home, first);
      });
      await closeWindow(path.basename(first));
    } finally {
      await removeContainers(first);
      await removeContainers(second);
    }
    const same = {
      links: [JSON.stringify([[{text: CONNECTING, href: LOG_LINK}], []])],
      shown: true,
      editors: [],
    };
    deepStrictEqual(seen, {
      notification: same,
      rebuild: same,
      rebuildNoCache: same,
      openFolder: same,
    });
  });
});
