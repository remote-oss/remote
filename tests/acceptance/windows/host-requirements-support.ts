/**
 * @fileoverview What the rows of F-0206 on a Windows client share: the requirements dialog as the platform draws it,
 * the daemon line a daemon's own figures give, and the limits of a container.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {devContainersOf, inWindow, waitFor, windowState} from './harness.ts';
import {
  answerDialog,
  dialogOf,
  primaryButtonOf,
  type ShownDialog,
  waitForDialog,
} from './renderer.ts';
import {coreButtons} from './platform-forms.ts';

const execFileAsync = promisify(execFile);

/** The message of the dialog a requirement the daemon cannot meet raises. */
export const REQUIREMENTS_MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';

/** The buttons of that dialog in the order the platform draws them: Continue is primary, so Windows lists it first. */
export const REQUIREMENTS_BUTTONS = coreButtons(['Cancel', 'Continue']);

/** The figures of a daemon as `docker info` reports them. */
export interface DaemonFigures {
  cpus: number;
  memoryBytes: number;
}

/** A size in gibibytes with one decimal at most, and the `gb` suffix, as the dialog writes it. */
export function gigabytes(bytes: number): string {
  return `${String(Number((bytes / 1024 ** 3).toFixed(1)))}gb`;
}

/** The daemon part of the dialog for `figures`: its CPUs and RAM, and `, GPU` when its runtimes list an NVIDIA one. */
export function daemonLine(figures: DaemonFigures, nvidia: boolean): string {
  return `Docker daemon: CPUs ${String(figures.cpus)}, RAM ${gigabytes(figures.memoryBytes)}${nvidia ? ', GPU' : ''}`;
}

/** The figures a `docker info --format '{{.NCPU}} {{.MemTotal}}'` answer holds. */
export function figuresOf(answer: string): DaemonFigures {
  const [cpus = '', memory = ''] = answer.trim().split(' ');
  return {cpus: Number(cpus), memoryBytes: Number(memory)};
}

/** Whether the `{{json .Runtimes}}` answer of a daemon lists an NVIDIA runtime. */
export function listsNvidia(runtimes: string): boolean {
  return /nvidia/i.test(runtimes);
}

/** What the requirements dialog shows, its details split at the line of the configuration. */
export interface RequirementsReading {
  message: string;
  daemon: string;
  configuration: string;
  buttons: string[];
  primary: string | undefined;
}

/** Splits the details of the dialog: the daemon's line, then what `devcontainer.json` asks. */
function readingOf(
  dialog: ShownDialog,
  primary: string | undefined,
): RequirementsReading {
  const [daemon = '', configuration = ''] = dialog.details.split(
    'devcontainer.json: ',
  );
  return {
    message: dialog.message,
    daemon: daemon.trim(),
    configuration: configuration.trim(),
    buttons: [...dialog.buttons],
    primary,
  };
}

/**
 * Starts Reopen in Container in window `name` and gives the requirements dialog it raises, read; a trust dialog that
 * shows first is accepted, and the button that accepted it is in `trusted`. The command is still pending, for the row to settle with Continue or Cancel.
 */
export async function requirementsDialogOf(name: string): Promise<{
  reading: RequirementsReading;
  running: Promise<unknown>;
  trusted: string[];
}> {
  const running = inWindow(name, 'remote-containers.reopenInContainer');
  running.catch(() => undefined);
  const trusted: string[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const dialog = await waitForDialog(name, 300_000);
    if (dialog.message === REQUIREMENTS_MESSAGE) {
      return {
        reading: readingOf(dialog, await primaryButtonOf(name)),
        running,
        trusted,
      };
    }
    const trust = dialog.buttons.find(button => button.startsWith('Trust'));
    if (trust === undefined) {
      throw new Error(
        `a dialog that is neither the requirements nor a trust one: ${JSON.stringify(dialog)}`,
      );
    }
    await answerDialog(name, trust);
    trusted.push(trust);
    await waitFor(
      'the trust dialog to close',
      async () => (await dialogOf(name))?.message !== dialog.message,
      30_000,
    );
  }
  throw new Error('the requirements dialog did not come after the trust ones');
}

/** Waits until window `name` is on the dev container authority and the folder's container exists. */
export async function waitForContainer(
  name: string,
  folder: string,
): Promise<string> {
  await waitFor(
    `the container of ${folder}`,
    async () =>
      (await windowState(name)).remoteName === 'dev-container' &&
      (await devContainersOf(folder)).length === 1,
    600_000,
  );
  const [containerId = ''] = await devContainersOf(folder);
  return containerId;
}

/** What `docker inspect --format` prints for a container, through the Windows-side docker. */
export async function inspected(
  containerId: string,
  format: string,
): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    format,
    containerId,
  ]);
  return stdout.trim();
}

/** The limits a container's host configuration holds: NanoCpus, CpuQuota and Memory. */
export function limitsOf(containerId: string): Promise<string> {
  return inspected(
    containerId,
    '{{.HostConfig.NanoCpus}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}}',
  );
}

/**
 * Runs every cleanup step, even after one fails. After a body that failed a step's failure is only logged, so the
 * body's own error is the one the row reports; otherwise the first step that failed fails the row.
 */
export async function cleanedUp(
  bodyFailed: boolean,
  steps: ReadonlyArray<() => Promise<unknown>>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (caught) {
      failures.push(caught);
    }
  }
  if (!bodyFailed && failures.length > 0) {
    throw failures[0];
  }
  for (const failure of failures) {
    console.log(`the cleanup after the failure failed too: ${String(failure)}`);
  }
}
