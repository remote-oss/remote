import {readFileSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  isOpen,
  reopenInContainer,
  windowNames,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  chainIn,
  describedIn,
  editorMainIdsIn,
  helperIdsIn,
  hostProcessTableCommand,
  lineOf,
  parseProcessTable,
  pgrepFoundNone,
  type HostProcess,
} from '../windows/process-table.ts';
import {
  engineMillisecondsOf,
  isLifecycleAction,
  type TimedEvent,
  timedEventsOf,
} from './stop-order.ts';

const execFileAsync = promisify(execFile);

/** What `docker inspect` says of a container's state: its status and the exit code of its last run. */
export interface ContainerState {
  status: string;
  exitCode: number;
}

/** The state of container `containerId`; `gone` when the engine has no such container. */
export async function stateOf(
  containerId: string,
): Promise<ContainerState | 'gone'> {
  try {
    const {stdout} = await execFileAsync('docker', [
      'inspect',
      '--format',
      '{{.State.Status}} {{.State.ExitCode}}',
      containerId,
    ]);
    const [status = '', code = '0'] = stdout.trim().split(' ');
    return {status, exitCode: Number(code)};
  } catch {
    return 'gone';
  }
}

/** A window opened on a folder of the run and reopened in its container, with the container's id. */
export interface ConnectedWindow {
  window: string;
  folder: string;
  containerId: string;
}

/** Opens a window on a new folder with `configuration`, reopens it in its container and gives the three. */
export async function connectedWindow(
  name: string,
  configuration: Readonly<Record<string, unknown>> = {},
): Promise<ConnectedWindow> {
  const folder = devContainerFolder(name, {name: 'Shutdown', ...configuration});
  const window = await openFolderWindow(folder);
  await reopenInContainer(window);
  const [containerId = ''] = await devContainersOf(folder);
  return {window, folder, containerId};
}

/** What became of a container over the seconds after its window was closed. */
export interface Outcome {
  /** The state read at each second, `seconds` apart from the close: status and exit code, or `gone`. */
  states: Array<ContainerState | 'gone'>;
  /** The seconds after the close at which the container was first not running; undefined when it never stopped. */
  stoppedAfter: number | undefined;
}

/**
 * Closes `connected`'s window and reads its container's state once a second for `seconds` seconds, from the close;
 * it gives the states and when the container stopped.
 */
export async function closedAndWatched(
  connected: ConnectedWindow,
  seconds: number,
): Promise<Outcome> {
  await closeWindow(connected.window);
  return watched(connected.containerId, seconds, Date.now());
}

/** Reads the state of `containerId` once a second for `seconds` seconds counted from `from`. */
export async function watched(
  containerId: string,
  seconds: number,
  from: number,
): Promise<Outcome> {
  const states: Array<ContainerState | 'gone'> = [];
  let stoppedAfter: number | undefined;
  for (let second = 0; second <= seconds; second += 1) {
    const wait = from + second * 1000 - Date.now();
    if (wait > 0) {
      await new Promise(resolve => setTimeout(resolve, wait));
    }
    const state = await stateOf(containerId);
    states.push(state);
    if (
      stoppedAfter === undefined &&
      (state === 'gone' || state.status !== 'running')
    ) {
      stoppedAfter = second;
    }
  }
  return {states, stoppedAfter};
}

/** Removes the containers the folder's configuration made, and the one `extra` names. */
export async function removeContainersOf(
  folder: string,
  extra: readonly string[] = [],
): Promise<void> {
  const found = await devContainersOf(folder);
  const doomed = [
    ...found,
    ...extra.filter(
      named =>
        !found.some(
          shown => named.startsWith(shown) || shown.startsWith(named),
        ),
    ),
  ];
  if (doomed.length > 0) {
    await execFileAsync('docker', ['rm', '--force', ...doomed]);
  }
}

/** The seconds after a close in which a container that the close stops is read to have stopped, with a margin of 3 s. */
const STOP_WINDOW = {from: 10, until: 15} as const;

/**
 * The seconds after a close in which a Compose container that the close kills is read to have stopped: 11 to 17 after
 * the close itself, and the reading starts up to two seconds after it, once the window is gone.
 */
export const COMPOSE_STOP_WINDOW = {from: 9, until: 17} as const;

/** Whether every state read was running. */
export function stayedRunning(outcome: Outcome): boolean {
  return outcome.states.every(
    state => state !== 'gone' && state.status === 'running',
  );
}

/** Whether the container was exited with code `exitCode` and stopped within `window` of the close. */
export function stoppedWithin(
  outcome: Outcome,
  exitCode: number,
  window: {from: number; until: number} = STOP_WINDOW,
): boolean {
  const last = outcome.states.at(-1);
  return (
    outcome.stoppedAfter !== undefined &&
    outcome.stoppedAfter >= window.from &&
    outcome.stoppedAfter <= window.until &&
    last !== undefined &&
    last !== 'gone' &&
    last.status === 'exited' &&
    last.exitCode === exitCode
  );
}

/** The engine's clock now, in milliseconds, as Docker's `SystemTime` gives it. */
export async function engineNow(): Promise<number> {
  const {stdout} = await execFileAsync('docker', [
    'system',
    'info',
    '--format',
    '{{.SystemTime}}',
  ]);
  return engineMillisecondsOf(stdout);
}

/**
 * The events Docker gives container `containerId` from about `sinceMilliseconds` until now, both in the engine's clock,
 * each with its time in that clock. Docker takes the start in whole seconds, so up to a second before it is included.
 */
export async function timedEventsSince(
  containerId: string,
  sinceMilliseconds: number,
): Promise<TimedEvent[]> {
  const until = await engineNow();
  const {stdout} = await execFileAsync('docker', [
    'events',
    '--since',
    String(Math.floor(sinceMilliseconds / 1000)),
    '--until',
    String(Math.ceil(until / 1000) + 1),
    '--filter',
    `container=${containerId}`,
    '--format',
    '{{.TimeNano}} {{.Action}}',
  ]);
  return timedEventsOf(stdout);
}

/** The actions Docker's events name for container `containerId` from `sinceMilliseconds` (epoch) until now. */
export async function eventsSince(
  containerId: string,
  sinceMilliseconds: number,
): Promise<string[]> {
  return (await timedEventsSince(containerId, sinceMilliseconds)).map(
    each => each.action,
  );
}

/** The events that end or start a container: the kill, the stop, the die and the start. */
export function lifecycleEvents(actions: readonly string[]): string[] {
  return actions.filter(isLifecycleAction);
}

/** Whether the rows run on Windows, which reads the processes from its table: it has neither `pgrep` nor `/proc`. */
const ON_WINDOWS = process.platform === 'win32';

/** The host's process table with the command lines, read on Windows; a read that fails throws, naming the command. */
async function processTable(): Promise<HostProcess[]> {
  const command = hostProcessTableCommand();
  const {stdout} = await execFileAsync(
    command.program,
    command.programArguments,
    {maxBuffer: 64 * 1024 * 1024},
  ).catch((caught: unknown) => {
    throw new Error(`\`${lineOf(command)}\` failed: ${String(caught)}`, {
      cause: caught,
    });
  });
  return parseProcessTable(stdout, command);
}

/** The ids `pgrep` prints for `pgrepArguments`: none when it says no process matched, a thrown error when it fails. */
async function pgrepIds(pgrepArguments: string[]): Promise<string[]> {
  try {
    const {stdout} = await execFileAsync('pgrep', pgrepArguments);
    return stdout.split('\n').filter(line => line !== '');
  } catch (caught) {
    if (pgrepFoundNone(caught)) {
      return [];
    }
    throw new Error(
      `\`pgrep ${pgrepArguments.join(' ')}\` failed: ${String(caught)}`,
      {cause: caught},
    );
  }
}

/** The process ids of the run's user's shutdown helpers: none once the last window's check has run. */
export async function helperProcesses(): Promise<string[]> {
  return ON_WINDOWS
    ? helperIdsIn(await processTable())
    : pgrepIds(['-f', 'shutdown-helper[.]js']);
}

/**
 * What the helpers `processIds` are, read from the host's processes, and how many more seconds they stay, up to
 * `milliseconds`: said when a row finds one that should be gone.
 */
export async function helperDetails(
  processIds: readonly string[],
  milliseconds: number,
): Promise<string> {
  const listing = ON_WINDOWS
    ? describedIn(await processTable(), processIds)
    : await execFileAsync('ps', [
        '-o',
        'pid,ppid,etimes,args',
        '-p',
        processIds.join(','),
      ]).then(
        ({stdout}) => stdout.trim(),
        (caught: unknown) => String(caught),
      );
  const from = Date.now();
  let remaining = await helperProcesses();
  while (remaining.length > 0 && Date.now() - from < milliseconds) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    remaining = await helperProcesses();
  }
  const stayed = Math.round((Date.now() - from) / 1000);
  return `${listing}; ${remaining.length === 0 ? `gone after ${String(stayed)} s more` : `still there ${String(stayed)} s more`}`;
}

/**
 * The command line of `processId`, read from `/proc`; none for a process that ended since it was listed, and any other
 * failure of the read thrown with the path.
 */
function commandLineOf(processId: string): string | undefined {
  const file = `/proc/${processId}/cmdline`;
  try {
    return readFileSync(file, 'utf8');
  } catch (caught) {
    if ((caught as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new Error(`could not read ${file}`, {cause: caught});
  }
}

/** The parent process id of `processId`, read from `/proc`; 0 for none. */
function parentOf(processId: string): string {
  try {
    const stat = readFileSync(`/proc/${processId}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? '0';
  } catch {
    return '0';
  }
}

/**
 * The process ids from `processId` up through its parents to the first process, `processId` first, and on Windows
 * the ids the walk stopped at because the host has used them again for another process.
 */
export async function chainOf(
  processId: string,
): Promise<{chain: string[]; reused: string[]}> {
  if (ON_WINDOWS) {
    return chainIn(await processTable(), processId);
  }
  const chain: string[] = [];
  let current = processId;
  while (current !== '0' && current !== '1' && !chain.includes(current)) {
    chain.push(current);
    current = parentOf(current);
  }
  return {chain, reused: []};
}

/** The id of the launch's editor's main process: the one on its user data folder that is no helper of the editor. */
export async function editorMainProcess(userData: string): Promise<string[]> {
  if (ON_WINDOWS) {
    return editorMainIdsIn(await processTable(), userData);
  }
  const processIds = await pgrepIds([
    '-f',
    '--',
    `--user-data-dir=${userData}`,
  ]);
  return processIds.filter(processId => {
    const command = commandLineOf(processId);
    return command !== undefined && !command.includes('--type=');
  });
}

/** Closes every open window but `local`, which earlier rows may have left, so that the rows after them read their own. */
export async function closeOtherWindows(): Promise<void> {
  for (const name of windowNames()) {
    if (name !== 'local' && isOpen(name)) {
      await closeWindow(name).catch(() => undefined);
    }
  }
}
