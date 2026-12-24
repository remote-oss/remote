/**
 * @fileoverview The Node side of the multi-window launch: the helpers with which a test drives the windows of a plainly
 * started editor through the window agent, and observes them from the agent's events, the record and the host. It
 * also writes the script the launch's scripted adapters answer from, so a test may append entries, hold one
 * behind a signal, and read back what was held and what the host accepted.
 */

import {execFile, execFileSync} from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {
  pollingWithNudge,
  settingsNudgeOf,
  touchedFile,
} from '../../../tools/acceptance-settings-nudge.ts';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  cutNetwork,
  cutRoute as cutRouteOf,
  restoreNetwork,
  restoreRoute as restoreRouteOf,
  type RouteCut,
} from '../../../tools/acceptance-network.ts';
import {productFileOf} from '../../../tools/acceptance-cli-editor.ts';
import {askpassFileOf} from '../../../tools/acceptance-askpass.ts';
import {engineEnvironment} from '../../../tools/acceptance-engine.ts';
import {hostlessReadProblem} from '../../../tools/acceptance-hostless.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {oneTimeCode} from '../../../tools/one-time-code.ts';
import {filesHolding} from '../../../tools/secret-search.ts';
import {windowFileKey} from '../../../tools/window-file-key.ts';
import {processIdsOf} from '../../../tools/process-ids.ts';
import {readStateDatabase, runWithinWait} from './state-database.ts';
import {
  descendantRootOf,
  type ProcessStat,
  processStatOf,
  processTreeOf,
  psTableOf,
  processTreeOfTable,
  refusedTargets,
  treeOf,
} from '../../../tools/process-tree.ts';
import {
  killCommandOf,
  processIsGone,
  type RecordedProcessState,
  recordedStateOf,
  processTableCommand,
} from './process-control.ts';
import {
  appendScriptTo,
  scriptTextOf,
  signalFile,
  type AppendedEntry,
} from '../../../tools/script-file.ts';
import {commandEventLines} from './agent-events.ts';
import {
  holdingText,
  stoppedBeforeAnswer,
  unfinishedCommands,
  windowFolderOf,
} from './agent-standing.ts';
import {explainedFailure, section} from './connect-failure.ts';
import {editorFolderOf, harnessFolderOf} from './editor-folder.ts';
import {emptyProbe} from './empty-probe.ts';
import {
  type CloseAttempt,
  closeUntilGone,
  type DebugTarget,
  listedPages,
  listedTargets,
  logTail,
  leftoverNote,
  newPageAmong,
  pagesDescription,
  portIn,
  REMEMBERED_PAGES,
  waitUntilPageLeft,
} from './page-list.ts';
import {
  logLinesSince,
  silentStateOf,
  type WindowPartRead,
} from './agent-silence.ts';
import {
  listedWindows,
  nameHoldsName,
  type ListedWindow,
  windowsOf,
} from './display.ts';
import {readsSetting} from './user-settings.ts';
import {staleFailure} from './stale-windows.ts';
import {clientSockets, socketsReadout} from './client-sockets.ts';
import {clientProcesses, idsHoldingInOrder} from './host-processes.ts';
import {
  commandArgumentsOf,
  runsProgram,
  type HostProcess,
} from './process-table.ts';
import {progressStepOf, type WaitProgress} from './wait-progress.ts';
import {posixPath} from './platform-forms.ts';

const execFileAsync = promisify(execFile);

/** How long a wait for a window lasts, in milliseconds. */
const WAIT_MILLISECONDS = 60_000;

/** What a window's agent reports: an event with the time it happened, and the command it concerns. */
export interface AgentEvent {
  event:
    | 'activated'
    | 'deactivated'
    | 'accepted'
    | 'done'
    | 'failed'
    | 'state'
    | 'setting'
    | 'launch'
    | 'debugStarted'
    | 'forwarded'
    | 'commands'
    | 'extension'
    | 'terminalBuffer'
    | 'recentlyOpened'
    | 'taskEnded'
    | 'terminalNames'
    | 'untitledDocuments'
    | 'tunnels'
    | 'execSpawned'
    | 'environment'
    | 'called'
    | 'editorText'
    | 'clipboardText'
    | 'remoteHelp'
    | 'linkOpened'
    | 'terminalOpened'
    | 'activeTerminalChanged';
  time: number;
  id?: string;
  /** The agent's own log folder in the window's extension host, as `activated` reports it. */
  logFolder?: string;
  /** The name of the terminal a `terminalOpened` or `activeTerminalChanged` event concerns; null when none is active. */
  terminal?: string | null;
  message?: string;
  remoteName?: string | null;
  remoteAuthority?: string | null;
  folders?: string[];
  /** Whether the editor started the debug session a `debugStarted` event reports. */
  started?: boolean;
  /** The `launch` configurations each workspace folder holds, by name, as a `launch` event reports them. */
  launchConfigurations?: Array<{folder: string; names: Array<string | null>}>;
  /** The window's workspace file, `untitled:` for an unsaved one, or null for a folder window, as `state` reports it. */
  workspaceFile?: string | null;
  /** Whether the window's workspace is trusted, as `state` reports it. */
  trusted?: boolean;
  /** Whether the remote-ssh extension has activated in the window, as `state` reports it. */
  remoteSshActive?: boolean;
  /** The setting a `setting` event reports, its value, and its default in the window. */
  settingId?: string;
  value?: unknown;
  defaultValue?: unknown;
  /** Whether the user's settings hold a value for the setting, as `setting` reports it: a key holding `null` reads as no value, as an absent one does. */
  inUserScope?: boolean;
  /** The value the user's settings hold for the setting, as `setting` reports it (not merged with the default, as `value` is for an object): null for none. */
  userValue?: unknown;
  /** The whole `inspect` of the setting, as `setting` reports it: the value of every scope the window knows. */
  inspected?: unknown;
  /** Where a forwarded port is reachable on this machine, as the editor gave it. */
  localAddress?: string | {host: string; port: number};
  remotePort?: number;
  /** The prefix a `commands` event was asked for, and the registered command ids that start with it, sorted. */
  prefix?: string;
  commandIds?: string[];
  /** The extension an `extension` event was asked about, whether the window's editor has it, and whether it is active there. */
  extensionId?: string;
  present?: boolean;
  extensionActive?: boolean;
  /** The version of the editor an `extension` event came from. */
  editorVersion?: string;
  /** The output channel a `state` event saw shown in the window, or null. */
  visibleOutputChannel?: string | null;
  /** The names of the window's terminals, hidden ones included, as a `state` event saw them. */
  terminals?: string[];
  /** The file of the window's active text editor, or null, as a `state` event saw it. */
  activeEditor?: string | null;
  /** The active tab when it holds a text file: its URI and whether it is a preview; null for any other tab, as a `state` event saw it. */
  activeTab?: {uri: string; preview: boolean} | null;
  /** The uris of the window's documents with unsaved changes, untitled ones included, as a `state` event saw them. */
  dirtyDocuments?: string[];
  /** The whole buffer of the window's active terminal, scrollback included, as a `terminalBuffer` event copied it. */
  text?: string | null;
  /** The name of the window's active terminal, or null for none, as a `terminalBuffer` event saw it. */
  active?: string | null;
  /** The editor command or read of a `terminalBuffer` event that did not finish in 10 s, when one did not; its `text` is then null. */
  stuck?: string;
  /** The folders and workspaces of the editor's Open Recent list, as a `recentlyOpened` event read them. */
  recent?: RecentEntry[];
  /** The exit code a `taskEnded` event reports, or null when the process gave none. */
  exitCode?: number | null;
  /** The names of the window's terminals, in order, as a `terminalNames` event listed them. */
  names?: string[];
  /** The names of those terminals that are shown to the user, in order: a terminal made hidden counts once it is shown. */
  shown?: string[];
  /** The window's untitled documents, as an `untitledDocuments` event read them. */
  documents?: UntitledDocument[];
  /** The window's forwarded ports, as a `tunnels` event listed them: environment tunnels are not among them. */
  tunnels?: ForwardedTunnel[];
  /** The extensions a window's `remoteHelp` event counts as accepted contributors of the Help menu: their ids, sorted. */
  contributors?: string[];
}

/** One untitled document of a window: its address, its language, its whole text and whether it has unsaved changes. */
export interface UntitledDocument {
  uri: string;
  language: string;
  text: string;
  dirty: boolean;
}

/** One folder or workspace of the Open Recent list: its address, and the label and remote authority stored with it. */
export interface RecentEntry {
  uri: string;
  label: string | null;
  remoteAuthority: string | null;
}

/** One forwarded port of a window: its port on the host, and where it is reachable on this machine. */
export interface ForwardedTunnel {
  remotePort: number;
  localAddress: string;
}

/** One line of the record the extensions append to. */
export interface RecordLine {
  /** A question's surface, or `progress`, `downloadProgress` or `progressEnd` for a display-only line. */
  surface: string;
  question: string;
  /** The answer given: `'held'` on the waiting line of a held entry, `'withdrawn'` when its question ended while it waited. */
  answer: string;
  matched: boolean;
  /** The waiting line of a held entry: the answer or withdrawal line that follows it counts for the cursor, not this one. */
  held?: boolean;
  /** The lines of a held entry that passes the cursor on: the waiting line counts for the cursor, and the answer or withdrawal line that follows it does not. */
  passCursor?: boolean;
  window: string;
  /** Whether a phase line of a `progress` surface carried the details link. */
  details?: boolean;
  /** The labels a failure dialog, a notice or the pre-connection dialog was shown with, in order. */
  buttons?: string[];
  /** The detail text a modal was shown with; only the lines of a `licenceModal` or a `preconnectDialog` surface have it. */
  detail?: string;
  /** The labels the pick was shown with, in order; only the lines of a `hostPick` or a `filePick` surface have it. */
  items?: string[];
  /** The label of the row that was focused when the pick opened; only the lines of a `platformPick` have it. */
  active?: string | undefined;
  /** The message a masked input was shown with; only the lines of a `maskedInput` surface that had one have it. */
  message?: string;
  /** The line of an answer the script's defaults gave: it never counts for the cursor. */
  default?: true;
  time: number;
}

/** Whether a record line is a question of the window, not a display-only line of its progress. */
export function isQuestion(line: RecordLine): boolean {
  return !['progress', 'downloadProgress', 'progressEnd'].includes(
    line.surface,
  );
}

/** A question the scripted adapters of the launch's windows answer from the script, in the order the windows ask them. */
export interface WindowScriptEntry {
  surface: 'hostPick' | 'filePick';
  match: string;
  answer: {label: string} | {typed: string} | 'dismiss';
  /** The window that answers; an entry without one is answered by every window. */
  window?: string;
}

/** A harness variable of the run; throws when the tests run outside the harness. */
export function variable(name: string): string {
  // A host variable in a hostless run names the run's launches, never reads empty (#4465).
  const hostless = hostlessReadProblem(name, process.env);
  if (hostless !== undefined) {
    throw new Error(hostless);
  }
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set; run the tests with pnpm test:acceptance:vscodium`,
    );
  }
  return value;
}

/** The path of `parts` below the extension's global storage in the launch's user data. */
export function containersStorage(...parts: string[]): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    ...parts,
  );
}

/** The key and value of every item of the state databases of the launch's profile and workspaces that the extension owns. */
export function ownedState(): Record<string, string> {
  const user = path.join(variable('HARNESS_USER_DATA'), 'User');
  const workspaces = path.join(user, 'workspaceStorage');
  const files = [
    path.join(user, 'globalStorage', 'state.vscdb'),
    ...(existsSync(workspaces)
      ? readdirSync(workspaces).map(folder =>
          path.join(workspaces, folder, 'state.vscdb'),
        )
      : []),
  ].filter(file => existsSync(file));
  const items: Record<string, string> = {};
  for (const file of files) {
    readStateDatabase(file, database => {
      for (const entry of database
        .prepare('SELECT key, value FROM ItemTable')
        .all() as Array<{key: string; value: string}>) {
        if (/remote-containers|remote-oss\.remote-containers/.test(entry.key)) {
          items[`${path.basename(path.dirname(file))}/${entry.key}`] =
            entry.value;
        }
      }
    });
  }
  return items;
}

/** The engine CLI the launch's extension uses: `HARNESS_ENGINE`, or `docker`. */
export function engineCli(): string {
  const engine = process.env.HARNESS_ENGINE;
  return engine === undefined || engine === '' ? 'docker' : engine;
}

/**
 * The lines of JSON-lines text that a newline has ended. A writer appends each line with its newline, and a read can
 * meet a line it is still writing: that last part is left for the next read.
 */
export function completeLines<Line>(text: string): Line[] {
  return text
    .slice(0, text.lastIndexOf('\n') + 1)
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as Line);
}

/** The lines of a JSON-lines file that a newline has ended; a file not written yet is empty. */
function linesOf<Line>(file: string): Line[] {
  return existsSync(file)
    ? completeLines<Line>(readFileSync(file, 'utf8'))
    : [];
}

/** The launch's agent folder: the one the launch's variable points its pid files to. */
function agentFolder(): string {
  return path.dirname(variable('REMOTE_OSS_ACCEPTANCE_WINDOWS'));
}

/** A file of a window's agent in the launch's folder: its `events` or its `commands`. */
function agentFile(name: string, kind: 'events' | 'commands'): string {
  return path.join(agentFolder(), `${windowFileKey(name)}.${kind}.jsonl`);
}

/** The names of the windows whose agent has reported anything, in no particular order. */
export function windowNames(): string[] {
  const folder = agentFolder();
  return (existsSync(folder) ? readdirSync(folder) : [])
    .filter(file => file.endsWith('.events.jsonl'))
    .map(file => {
      const key = file.slice(0, -'.events.jsonl'.length);
      const named = path.join(folder, `${key}.name`);
      return existsSync(named) ? readFileSync(named, 'utf8') : key;
    });
}

/** The names of the windows that are open now: those whose agent has activated more often than it has deactivated. */
export function openWindowNames(): string[] {
  return windowNames().filter(isOpen);
}

/** The events the agent of window `name` has reported, in order. */
export function windowEvents(name: string): AgentEvent[] {
  return linesOf<AgentEvent>(agentFile(name, 'events'));
}

/** The lines for what window `name`'s agent reported about the commands sent to it from `since` (a time in milliseconds) on: at most a dozen progress events, each with its command's name. */
export function commandEventsSince(name: string, since: number): string[] {
  return commandEventLines(
    windowEvents(name),
    linesOf<{id: string; command?: string}>(agentFile(name, 'commands')),
    since,
    12,
  );
}

/**
 * Writes the launch's script with `entries` and the client's defaults (scriptTextOf), which the extensions read when
 * they activate: a window that opens after the write answers its questions from it. A window that activated before the
 * write keeps the entries it read, so an entry names the window it prepares for.
 */
export function scriptEntries(entries: readonly WindowScriptEntry[]): void {
  writeFileSync(
    variable('REMOTE_OSS_ACCEPTANCE_SCRIPT'),
    scriptTextOf(entries),
  );
}

/** The lines of the record, optionally of one surface and one window. */
export function recordLines(surface?: string, window?: string): RecordLine[] {
  return linesOf<RecordLine>(variable('REMOTE_OSS_ACCEPTANCE_RECORD')).filter(
    line =>
      (surface === undefined || line.surface === surface) &&
      (window === undefined || line.window === window),
  );
}

/** The lines of the log file named by `variableName` as written, with their time stamps; none before the first is written. */
function stampedLogLinesOf(variableName: string): string[] {
  const file = variable(variableName);
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line !== '');
}

/** A log line's time stamp: the date and time with the level in brackets, or the time alone in brackets. */
const STAMP = /^(?:\d{4}-\d\d-\d\d[^[]*\[\w+\]|\[[\d:.]+\]) /u;

/** `line` without its time stamp; a line with none, the continuation of a message of several lines, whole. */
export function withoutStamp(line: string): string {
  return line.replace(STAMP, '');
}

/** The lines of the log file named by `variableName`, without their time stamps; none before the first is written. */
function logLinesOf(variableName: string): string[] {
  return stampedLogLinesOf(variableName).map(withoutStamp);
}

/** The folder the launch's editor keeps its state in, its logs included: one session folder per start of the editor, with `main.log` below it. */
export function editorLogsFolder(): string {
  return variable('HARNESS_EDITOR_LOGS');
}

/** A line of the log's settings listing, `remote.SSH.<name> = <value>`: its words are the settings', which no row about anything else may match. */
const SETTING_LINE =
  /^remote\.SSH\.(?!path = |permitPtyAllocation = )[\w.]+ = /u;

/**
 * The lines of the log the launch's extensions write, without their time stamps, or with them when `withTimes` is set,
 * for a failure to show the order and the gaps of a race; none before the first is written. The settings listing of each
 * resolve is left out unless `withSettings` is set, so that a row's filter cannot match a setting's name or value.
 */
export function connectionLog({
  withTimes = false,
  withSettings = false,
}: {withTimes?: boolean; withSettings?: boolean} = {}): string[] {
  const kept = stampedLogLinesOf('REMOTE_OSS_ACCEPTANCE_LOG').filter(
    line => withSettings || !SETTING_LINE.test(withoutStamp(line)),
  );
  return withTimes ? kept : kept.map(withoutStamp);
}

/** One push that Remote Explorer's inbox received from Remote - SSH, as the explorer records it. */
export interface CompanionCall {
  /** When the explorer received it, in milliseconds since the epoch. */
  time: number;
  commandId: string;
  /** The envelope as the inbox read it. */
  envelope: Record<string, unknown>;
}

/**
 * Sets how the calls to the stand-in companion end, by command id: each value is `{answer}`, `{reject}`, `{never}` or
 * `{showErrorThenReject}`, as the stand-in reads them. It reads the file at each call, so no restart is needed; a call the
 * modes do not name gets the answer of an empty companion. Only the `explorer-stand-in` launch has the stand-in.
 */
export function setStandInModes(
  modes: Readonly<Record<string, unknown>>,
): void {
  writeFileSync(
    variable('REMOTE_OSS_ACCEPTANCE_STAND_IN_MODE'),
    JSON.stringify(modes),
  );
}

/**
 * The pushes the explorer's inbox received in this launch, in order, of the command `commandId` when given; none before
 * the first. Only the launches with the explorer record them.
 */
export function companionCalls(commandId?: string): CompanionCall[] {
  const file = variable('REMOTE_OSS_ACCEPTANCE_COMPANION_RECORD');
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as CompanionCall)
    .filter(call => commandId === undefined || call.commandId === commandId);
}

/** The lines of the Dev Containers log, without their time stamps; none before the first is written. */
export function containersLog(): string[] {
  return logLinesOf('REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG');
}

/**
 * What the WSL extension wrote to its terminal in this launch, as written, escapes and `\r\n` included; empty before
 * the first write. The file is the launch's, not a window's: a row takes its length before the step it reads.
 */
export function wslTerminalText(): string {
  const file = variable('REMOTE_OSS_ACCEPTANCE_WSL_TERMINAL');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/**
 * What Add a Distro did outside the editor in this launch, a line each: `create NAME` for a terminal it made, `show`,
 * `send TEXT` for the install line it would have typed (nothing is typed or installed) and `open LINK` for the link it
 * would have opened (nothing opens). The file is the launch's: a row takes its length before the step it reads.
 */
export function wslInstallText(): string {
  const file = variable('REMOTE_OSS_ACCEPTANCE_WSL_INSTALL');
  return existsSync(file) ? readFileSync(file, 'utf8') : '';
}

/** The lines of the Dev Containers log after the first `mark` of them, `mark` being a count taken earlier. */
export function containersLogSince(mark: number): string[] {
  return containersLog().slice(mark);
}

/** The lines of the Dev Containers log after the first `mark` of them, with their stamps: the time, the level in brackets and the message. */
export function containersLogStampedSince(mark: number): string[] {
  return stampedLogLinesOf('REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG').slice(mark);
}

/** The waiting lines of the record, optionally of one window: a held entry's line while it waits for its signal. */
export function heldLines(window?: string): RecordLine[] {
  return recordLines(undefined, window).filter(line => line.held === true);
}

/** The most a command run in a container may print: a listing of a host user's home after a long run passes Node's default 1 MiB. */
const CONTAINER_OUTPUT_BYTES = 64 * 1024 * 1024;

/** The output of a command run in `container` as `user`. */
export async function onContainerAs(
  container: string,
  user: string,
  ...command: string[]
): Promise<string> {
  const {stdout} = await execFileAsync(
    'docker',
    ['exec', '--user', user, container, ...command],
    {maxBuffer: CONTAINER_OUTPUT_BYTES},
  );
  return stdout;
}

/** The output of `command` run in the SSH host's container as `user`. */
export function onHostAs(user: string, ...command: string[]): Promise<string> {
  return onContainerAs(variable('HARNESS_CONTAINER'), user, ...command);
}

/** The output of a command run in the host container as the user harness. */
export function onHost(...command: string[]): Promise<string> {
  return onHostAs('harness', ...command);
}

/**
 * The host's public keys, of `keyType` when one is named, as this machine's known-hosts file names them:
 * `[127.0.0.1]:<published port> <type> <key>`. They are scanned inside the host container, whose `ssh-keyscan` speaks
 * every key exchange its sshd offers, where a client's own may not (athena's ruling on #5197, Q7).
 */
export async function hostKeyLines(keyType?: string): Promise<string[]> {
  const scanned = await onHost(
    'ssh-keyscan',
    ...(keyType === undefined ? [] : ['-t', keyType]),
    '-p',
    '22',
    '127.0.0.1',
  );
  return scanned
    .split('\n')
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(
      line =>
        `[127.0.0.1]:${String(hostPort())} ${line.split(' ').slice(1).join(' ')}`,
    );
}

/** The one-time code of the Ubuntu 26.04 host's user `harness-2fa` at `moment` (now by default), from the run's secret. */
export function totpCode(moment = Date.now()): string {
  return oneTimeCode(
    readFileSync(variable('HARNESS_TOTP_FILE'), 'utf8'),
    moment,
  );
}

/** A place a secret search looks in: a client folder or file, a host folder (searched as root), or the host's log. */
export type SecretPlace =
  | {client: string; accepted?: (file: string) => boolean}
  | {
      host: string;
      excluded?: readonly string[];
      excludedFolders?: readonly string[];
    }
  | {hostLog: true};

/** One file a secret search found a value in: the place, and the file under it. Never the value. */
export interface SecretHit {
  place: string;
  file: string;
}

/**
 * The files of `places` that hold any of `values`. A client place is read in Node, following no link; a host folder is
 * searched as root with `grep -rlF` (no hit is grep's status 1; another failure throws with grep's error), skipping
 * devices and pipes, the file names `excluded` and the folders named `excludedFolders`; the host's log is both
 * streams of `docker logs`.
 */
export function secretHits(
  values: readonly string[],
  places: readonly SecretPlace[],
): SecretHit[] {
  return places.flatMap(place => {
    if ('client' in place) {
      return filesHolding(values, place.client, place.accepted).map(file => ({
        place: place.client,
        file,
      }));
    }
    if ('host' in place) {
      const searched = runCommand('docker', [
        'exec',
        '--user',
        'root',
        variable('HARNESS_CONTAINER'),
        'grep',
        '-rlF',
        '-D',
        'skip',
        ...(place.excluded ?? []).map(name => `--exclude=${name}`),
        ...(place.excludedFolders ?? []).map(name => `--exclude-dir=${name}`),
        ...values.flatMap(value => ['-e', value]),
        '--',
        place.host,
      ]);
      if (searched.status === 1) {
        return [];
      }
      if (searched.status !== 0) {
        throw new Error(
          `the search of ${place.host} failed: ${searched.stderr.trim()}`,
        );
      }
      return searched.stdout
        .split('\n')
        .filter(file => file !== '')
        .map(file => ({place: place.host, file}));
    }
    const logged = runCommand('docker', [
      'logs',
      variable('HARNESS_CONTAINER'),
    ]);
    return values.some(value =>
      `${logged.stdout}\n${logged.stderr}`.includes(value),
    )
      ? [{place: 'the host container', file: 'docker logs'}]
      : [];
  });
}

/** The bare password of the host's user `harness-pw`, from the run's file. */
export function hostPassword(): string {
  return readFileSync(variable('HARNESS_PASSWORD_FILE'), 'utf8');
}

/**
 * Creates the run's signal file `<signals>/<name>`: a held entry that names it answers from then on. The name is
 * letters, digits and hyphens, never the reserved one.
 */
export function signal(name: string): void {
  signalFile(variable('REMOTE_OSS_ACCEPTANCE_SIGNALS'), name);
}

/**
 * Adds `entries` to the launch's script, atomically: the adapters read it at every question, so they count from the
 * next question on.
 */
export function appendScript(entries: readonly AppendedEntry[]): void {
  appendScriptTo(variable('REMOTE_OSS_ACCEPTANCE_SCRIPT'), entries);
}

/**
 * The number of the container's log lines that contain `line`: sshd runs with `-e`, so its log is the container's
 * stderr, and both streams are read.
 */
async function acceptedLogins(line: string): Promise<number> {
  const {stdout, stderr} = await execFileAsync(
    'docker',
    ['logs', variable('HARNESS_CONTAINER')],
    {encoding: 'utf8'},
  );
  return `${stdout}\n${stderr}`.split('\n').filter(each => each.includes(line))
    .length;
}

/** The number of key logins the host's sshd counted for the user harness. */
export function logins(): Promise<number> {
  return acceptedLogins('Accepted publickey for harness');
}

/** The number of logins the host's sshd counted for the password account. */
export function acceptedPasswords(): Promise<number> {
  return acceptedLogins('Accepted password for harness-pw');
}

/** The lower-case hex of the JSON of a target, the form of an authority's payload that F-2501 BR-1 defines. */
export function hexOf(target: Readonly<Record<string, unknown>>): string {
  return Buffer.from(JSON.stringify(target)).toString('hex');
}

/** The port the host container publishes for its sshd, as the run's `Host harness` block names it. */
export function hostPort(): number {
  const text = readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8');
  const match = /^Host harness\n(?:.*\n)*?\s+Port (\d+)$/m.exec(text);
  if (match?.[1] === undefined) {
    throw new Error('the ssh_config of the run has no port for Host harness');
  }
  return Number(match[1]);
}

/** The lines of the run's `Host harness` block in its ssh_config, for a row whose own config file must reach the host. */
export function harnessBlock(): string[] {
  const text = readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8');
  const match = /^Host harness\n(?:[ ]+\S[^\n]*\n)*/m.exec(text);
  if (match === null) {
    throw new Error('the ssh_config of the run has no Host harness block');
  }
  return match[0].split('\n').slice(0, -1);
}

/** The lines of the host container's log since `since` (an RFC 3339 time), from both of its streams. */
export async function sshdLog(since: string): Promise<string[]> {
  const {stdout, stderr} = await execFileAsync(
    'docker',
    ['logs', '--since', since, variable('HARNESS_CONTAINER')],
    {encoding: 'utf8'},
  );
  return `${stdout}\n${stderr}`.split('\n').filter(line => line !== '');
}

/** The lines of the host's sshd since `since`, each with its time, that say a login of the user harness was accepted or ended. */
export async function hostLoginLines(since: string): Promise<string[]> {
  const {stdout, stderr} = await execFileAsync(
    'docker',
    ['logs', '--timestamps', '--since', since, variable('HARNESS_CONTAINER')],
    {encoding: 'utf8'},
  );
  return `${stdout}\n${stderr}`
    .split('\n')
    .filter(
      line =>
        line.includes('Accepted publickey for harness') ||
        line.includes('Disconnected from user harness'),
    );
}

/** The number of logins by key the host's sshd counted for the user harness since `since`. */
export async function acceptedKeyLogins(since: string): Promise<number> {
  return (await sshdLog(since)).filter(line =>
    line.includes('Accepted publickey for harness'),
  ).length;
}

/**
 * The established TCP connections of this machine whose peer is the host container's published address, each with
 * the name and the process id of the program that holds it, from the client's sockets on every platform (athena's
 * ruling on #5197, Q5); a connection whose process the platform does not name is left out.
 */
export function hostConnections(): Promise<
  Array<{program: string; processId: number}>
> {
  return Promise.resolve(
    clientSockets().flatMap(socket =>
      socket.state === 'established' &&
      socket.peerAddress === '127.0.0.1' &&
      socket.peerPort === hostPort() &&
      socket.processId !== undefined
        ? [{program: socket.program, processId: socket.processId}]
        : [],
    ),
  );
}

/**
 * Ends every `ssh` of this machine that holds a connection to the host container, as a lost connection ends it: the
 * local connection server's in the shared mode, each window's own in the terminal mode, so the windows reconnect by
 * themselves on every client. It gives how many it ended.
 */
export async function endHostSsh(): Promise<number> {
  const ended = new Set(
    (await hostConnections())
      .filter(connection => connection.program === 'ssh')
      .map(connection => connection.processId),
  );
  for (const processId of ended) {
    process.kill(processId);
  }
  return ended.size;
}

/** Cuts the host container's network, as a lost network is cut; a row that cuts restores it in a `finally`. */
export function cutHostNetwork(): void {
  cutNetwork(runCommand, variable('HARNESS_CONTAINER'));
}

/** Brings the host container's network back. */
export function restoreHostNetwork(): void {
  restoreNetwork(runCommand, variable('HARNESS_CONTAINER'));
}

/** Cuts the route to the host's own address (the `routed` alias); the published port keeps working. */
export function cutRoute(kind: RouteCut): void {
  cutRouteOf(
    runCommand,
    variable('HARNESS_CONTAINER'),
    variable('HARNESS_ROUTED_ADDRESS'),
    kind,
  );
}

/** Brings the route back; harmless when nothing was cut. */
export function restoreRoute(): void {
  restoreRouteOf(
    runCommand,
    variable('HARNESS_CONTAINER'),
    variable('HARNESS_ROUTED_ADDRESS'),
  );
}

/** The uris of window `name`'s documents with unsaved changes, as it reports them now. */
export async function dirtyDocumentsOf(name: string): Promise<string[]> {
  await inWindow(name, 'acceptance.agent.state');
  return (
    windowEvents(name)
      .filter(each => each.event === 'state')
      .at(-1)?.dirtyDocuments ?? []
  );
}

/** The names of window `name`'s terminals, as it reports them now. */
export async function terminalsOf(name: string): Promise<string[] | undefined> {
  await inWindow(name, 'acceptance.agent.state');
  return windowEvents(name)
    .filter(each => each.event === 'state')
    .at(-1)?.terminals;
}

/** Polls until `ready` holds, for up to a minute; it fails naming what it waited for. */
async function waitUntil(
  description: string | (() => string),
  ready: () => boolean,
  milliseconds = WAIT_MILLISECONDS,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!ready()) {
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${typeof description === 'string' ? description : description()}`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

/** The number of events of one kind window `name` has reported. */
function countOf(name: string, event: AgentEvent['event']): number {
  return windowEvents(name).filter(each => each.event === event).length;
}

/**
 * Writes a command for window `name` as one append, and returns its id. A `concurrent` command doesn't wait for the
 * commands before it, and the ones after it don't wait for it.
 */
function send(
  name: string,
  command: string,
  parameters: unknown[],
  concurrent = false,
): string {
  const commandId = `${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
  mkdirSync(path.dirname(agentFile(name, 'commands')), {recursive: true});
  appendFileSync(
    agentFile(name, 'commands'),
    `${JSON.stringify({id: commandId, command, parameters, ...(concurrent ? {concurrent: true} : {})})}\n`,
  );
  return commandId;
}

/**
 * Has window `name` start a command while others may still run, and resolves once the window has accepted it, not
 * when it ends: two of them are in flight at once, as two quick invocations by the user are.
 */
export async function startInWindow(
  name: string,
  command: string,
  ...parameters: unknown[]
): Promise<void> {
  await waitUntil(`window ${name} to activate its agent`, () =>
    windowEvents(name).some(each => each.event === 'activated'),
  );
  const commandId = send(name, command, parameters, true);
  await waitUntil(`window ${name} to accept ${command}`, () =>
    windowEvents(name).some(
      each => each.id === commandId && each.event === 'accepted',
    ),
  );
}

/** A command the window's agent took and then could not answer, because its extension host ended first. */
export class AgentStoppedError extends Error {}

/** Has window `name` run a command; resolves on `done` and fails, naming the window and the command, on `failed`. */
export async function inWindow(
  name: string,
  command: string,
  ...parameters: unknown[]
): Promise<void> {
  // The agent skips the commands written before it activated, so a command waits for the window's agent.
  await waitUntil(`window ${name} to activate its agent`, () =>
    windowEvents(name).some(each => each.event === 'activated'),
  );
  const commandId = send(name, command, parameters);
  function concerning(): AgentEvent[] {
    return windowEvents(name).filter(each => each.id === commandId);
  }
  try {
    await waitUntil(
      () =>
        `window ${name} to finish ${command} (${holdingText(
          () =>
            unfinishedCommands(
              windowEvents(name),
              linesOf<{id: string; command?: string}>(
                agentFile(name, 'commands'),
              ),
              Date.now(),
            ),
          () => windowEvents(name).slice(-5),
        )})`,
      () =>
        concerning().some(each => each.event !== 'accepted') ||
        stoppedBeforeAnswer(windowEvents(name), commandId),
    );
  } catch (caught) {
    // A window whose agent finished and then accepted nothing shows its state at the timeout (#3734), so a
    // window that closed, crashed or reloaded is told apart from an agent that stopped polling.
    if (
      caught instanceof Error &&
      !concerning().some(each => each.event === 'accepted') &&
      windowEvents(name).at(-1)?.event === 'done'
    ) {
      throw new Error(`${caught.message}; ${await silentWindowState(name)}`, {
        cause: caught,
      });
    }
    throw caught;
  }
  if (stoppedBeforeAnswer(windowEvents(name), commandId)) {
    throw new AgentStoppedError(
      `window ${name}'s agent stopped before it finished ${command}`,
    );
  }
  const failed = concerning().find(each => each.event === 'failed');
  if (failed !== undefined) {
    throw new Error(
      `window ${name} failed ${command}: ${failed.message ?? 'no message'}`,
    );
  }
}

/** The exit code of the process task window `name` ran, or null when the process gave none. */
export async function runProcessTask(
  name: string,
  command: string,
  programArguments: string[],
): Promise<number | null> {
  return (
    (
      await reported(
        name,
        'taskEnded',
        'acceptance.agent.runProcessTask',
        command,
        programArguments,
      )
    )?.exitCode ?? null
  );
}

/** The exit code of the shell task running `commandLine` that window `name` ran, or null when the process gave none. */
export async function runShellTask(
  name: string,
  commandLine: string,
): Promise<number | null> {
  return (
    (
      await reported(
        name,
        'taskEnded',
        'acceptance.agent.runShellTask',
        commandLine,
      )
    )?.exitCode ?? null
  );
}

/** The `terminalNames` event of window `name`, which lists its terminals. */
function terminalLists(name: string): Promise<AgentEvent | undefined> {
  return readOnlyReport(
    name,
    'terminalNames',
    'acceptance.agent.terminalNames',
  );
}

/** The names of window `name`'s terminals, in order, as a `terminalNames` event listed them. */
export async function terminalNames(name: string): Promise<string[]> {
  return (await terminalLists(name))?.names ?? [];
}

/**
 * The names of the terminals of window `name` that are shown to the user, in order: the list of terminal tabs, without
 * a terminal the extension made hidden, as its login terminal in the terminal mode is until it is shown.
 */
export async function shownTerminalNames(name: string): Promise<string[]> {
  return (await terminalLists(name))?.shown ?? [];
}

/** The untitled documents of window `name`, in the order the editor lists them, as an `untitledDocuments` event read them. */
export async function untitledDocuments(
  name: string,
): Promise<UntitledDocument[]> {
  return (
    (
      await readOnlyReport(
        name,
        'untitledDocuments',
        'acceptance.agent.untitledDocuments',
      )
    )?.documents ?? []
  );
}

/**
 * Polls window `name`'s terminals for a name containing `wanted`, for up to 10 s: a new terminal's name can settle after
 * it opens, and gives whether one holds it.
 */
export async function terminalNamed(
  name: string,
  wanted: string,
): Promise<boolean> {
  const deadline = Date.now() + 10_000;
  let named = (await terminalNames(name)).some(each => each.includes(wanted));
  while (!named && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    named = (await terminalNames(name)).some(each => each.includes(wanted));
  }
  return named;
}

/**
 * Opens window `folder` (a folder of the home of `user`, harness by default, made first as that user in `container`, the
 * SSH host's by default) on `alias`, from the local window.
 */
export async function openWindow(
  alias: string,
  folder: string,
  user = 'harness',
  container = variable('HARNESS_CONTAINER'),
): Promise<void> {
  const home = `/home/${user}/${folder}`;
  await onContainerAs(container, user, 'mkdir', '-p', home);
  // A window may log in as another account than the folder's owner (the password aliases), and writes its probe here:
  // the folder must be writable by any account whatever umask `docker exec` runs with.
  await onContainerAs(container, user, 'chmod', '0777', home);
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    `vscode-remote://ssh-remote+${alias}${home}`,
  );
  await waitUntil(`window ${folder} to activate its agent`, () =>
    windowEvents(folder).some(each => each.event === 'activated'),
  );
}

/** The names of the empty windows that have an events file, in the order of their numbers. */
export function emptyWindows(): string[] {
  const folder = agentFolder();
  const files = existsSync(folder) ? readdirSync(folder) : [];
  const numbers: number[] = [];
  for (const file of files) {
    const match = /^empty-(\d+)\.events\.jsonl$/.exec(file);
    if (match !== null) {
      const digits = match[1];
      if (digits !== undefined) {
        numbers.push(Number(digits));
      }
    }
  }
  return numbers
    .sort((first, second) => first - second)
    .map(number => `empty-${String(number)}`);
}

/**
 * The names of the empty windows that are open now. A closed window gives its name back and the next empty window takes
 * the lowest free one, so the names that ever had an events file do not tell the windows that are there.
 */
export function openEmptyWindows(): string[] {
  return emptyWindows().filter(isOpen);
}

/**
 * The name the next empty window will claim: `empty-1` when none is claimed yet, and one more than the highest
 * claimed when some are. A test that must script a window before it exists writes its entries for this name.
 */
export function nextEmptyName(): string {
  const folder = path.join(agentFolder(), 'claims');
  const files = existsSync(folder) ? readdirSync(folder) : [];
  let highest = 0;
  for (const file of files) {
    const match = /^empty-(\d+)$/.exec(file);
    if (match !== null) {
      const digits = match[1];
      if (digits !== undefined && Number(digits) > highest) {
        highest = Number(digits);
      }
    }
  }
  return `empty-${String(highest + 1)}`;
}

/**
 * Runs `action` and resolves with the one empty window it opens, once that window's agent has activated. Fails when
 * the action opens no empty window within the bound, and names the windows when it opens more than one.
 */
export async function nextEmptyWindow(
  action: () => void | Promise<void>,
): Promise<string> {
  const before = new Set(openEmptyWindows());
  await action();
  function fresh(): string[] {
    return openEmptyWindows().filter(name => !before.has(name));
  }
  let opened: string | undefined;
  await waitUntil(
    () =>
      `exactly one new empty window (new names: ${JSON.stringify(fresh())})`,
    () => {
      const names = fresh();
      if (names.length > 1) {
        throw new Error(
          `the action opened more than one empty window: ${names.join(', ')}`,
        );
      }
      const name = names.length === 1 ? names[0] : undefined;
      if (
        name !== undefined &&
        windowEvents(name).some(each => each.event === 'activated')
      ) {
        opened = name;
        return true;
      }
      return false;
    },
  );
  if (opened === undefined) {
    throw new Error('the action opened no empty window');
  }
  return opened;
}

/**
 * The order in which the window's name reached its adapters, for the run's record: the milliseconds between the
 * writing of the window's pid file and the window's first record line, negative when the file was already there, so
 * a negative number means the adapters' wait did not fire.
 */
export function windowNameOrder(name: string): string {
  const pids = variable('REMOTE_OSS_ACCEPTANCE_WINDOWS');
  let written: number | undefined;
  for (const file of readdirSync(pids)) {
    const read = readFileSync(path.join(pids, file), 'utf8');
    if (read === name) {
      const mtime = statSync(path.join(pids, file)).mtimeMs;
      written = written === undefined ? mtime : Math.max(written, mtime);
    }
  }
  const first = recordLines(undefined, name)[0];
  if (written === undefined || first === undefined) {
    return `the pid file or the first record line of window ${name} is missing`;
  }
  const delta = written - first.time;
  return delta < 0
    ? `the pid file is ${String(Math.round(-delta))} ms before the window's first record line`
    : `the pid file is ${String(Math.round(delta))} ms after the window's first record line; the adapters waited`;
}

/**
 * Reloads window `name` and resolves on its next `activated`, waiting up to `milliseconds` for it. The reload command's
 * own `failed` is ignored: the extension host may end before it can answer.
 */
export async function reloadWindow(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<void> {
  const before = countOf(name, 'activated');
  send(name, 'workbench.action.reloadWindow', []);
  await waitUntil(
    `window ${name} to activate again`,
    () => countOf(name, 'activated') > before,
    milliseconds,
  );
}

/**
 * Runs Reopen in Container in window `name` and resolves on the window's next `activated`, which comes with the
 * reload, before the connect is done. The command isn't awaited: the reload ends the extension host before it can
 * answer, as with `reloadWindow`. A row whose window never reaches its folder (a dialog instead) waits from here.
 */
export async function reopenStarted(name: string): Promise<void> {
  await reloadingCommand(name, 'remote-containers.reopenInContainer');
}

/**
 * Does `action` in window `name`, something that reloads the window, and resolves on the window's next `activated`,
 * waiting up to `milliseconds` for it. The window can be read from then on, and not while it reloads.
 */
export async function reloadingAction(
  name: string,
  what: string,
  action: () => Promise<void>,
  milliseconds = WAIT_MILLISECONDS,
): Promise<void> {
  const before = countOf(name, 'activated');
  await action();
  await waitUntil(
    `window ${name} to activate again after ${what}`,
    () => countOf(name, 'activated') > before,
    milliseconds,
  );
}

/**
 * Runs `command` in window `name`, a command that reloads the window, and resolves on the window's next `activated`.
 * The command isn't awaited: the reload ends the extension host before it can answer.
 */
export async function reloadingCommand(
  name: string,
  command: string,
  ...parameters: unknown[]
): Promise<void> {
  await reloadingAction(name, command, () => {
    send(name, command, parameters);
    return Promise.resolve();
  });
}

/**
 * Asks the harness to restart the launch's editor with `environment` added to its own (a `null` removes a variable) and
 * waits for its answer: the name of the launch's own window, which the restarted editor opens first, and when the old
 * editor had stopped and the new one was started (epoch milliseconds). `options.reopen` names folder URIs the restarted
 * editor opens beside its own window, each in a window of its own. It needs no window of the old editor, so a row can
 * ask after the editor was killed. Only a plain launch can: its harness answers, and a launch of the runner fails here.
 */
async function relaunchEditorWith(
  environment: Readonly<Record<string, string | null>>,
  reason: string,
  options: {reopen?: readonly string[]},
): Promise<{own: string; stoppedAt: number; startedAt: number}> {
  const folder = process.env.REMOTE_OSS_ACCEPTANCE_RELAUNCH;
  if (folder === undefined || folder === '') {
    throw new Error('relaunch is for plain launches');
  }
  const requestId = `${String(Date.now())}-${String(process.pid)}`;
  const answerFile = path.join(folder, 'response.json');
  mkdirSync(folder, {recursive: true});
  rmSync(answerFile, {force: true});
  writeFileSync(
    path.join(folder, 'request.json'),
    JSON.stringify({id: requestId, environment, reopen: options.reopen}),
  );
  const answered = {own: '', stoppedAt: 0, startedAt: 0};
  await waitFor(
    `the harness to relaunch the editor for ${reason}`,
    () => {
      if (!existsSync(answerFile)) {
        return false;
      }
      const answer = JSON.parse(readFileSync(answerFile, 'utf8')) as {
        id: string;
        succeeded: boolean;
        own: string;
        stoppedAt: number;
        startedAt: number;
        message?: string;
      };
      if (answer.id !== requestId) {
        return false;
      }
      if (!answer.succeeded) {
        throw new Error(answer.message ?? 'the relaunch failed');
      }
      answered.own = answer.own;
      answered.stoppedAt = answer.stoppedAt;
      answered.startedAt = answer.startedAt;
      return true;
    },
    300_000,
  );
  return answered;
}

/**
 * Asks the harness to restart the launch's editor with `environment` added to its own (a `null` removes a variable) and
 * waits for its answer: the name of the launch's own window, which the restarted editor opens first. It needs no window of
 * the old editor, so a row can ask after the editor was killed. Only a plain launch can: its harness answers, and a
 * launch of the runner fails here.
 */
export async function relaunchEditor(
  environment: Readonly<Record<string, string | null>>,
  reason: string,
): Promise<string> {
  return (await relaunchEditorWith(environment, reason, {})).own;
}

/**
 * Restarts the launch's editor with `environment` added to its own (a `null` removes a variable), writes
 * `globalState`'s entries into the extension's entry of the profile's global state between the stop and the start, and
 * reopens window `name` on what it showed, a folder or a workspace file, remote or not: the editor opens the launch's
 * own window, and this opens the target from it. `history` seeds the SSH companion's folder history through the
 * product's own store, the whole history, between the stop and the start. Resolves once window `name` has activated
 * its agent again, with the name of the launch's own window in the restarted editor. Only a plain launch can: its
 * harness answers, and a launch of the runner fails here.
 */
export async function relaunch(
  name: string,
  options: {
    environment: Readonly<Record<string, string | null>>;
    /** The entries to write into the extension's entry of the profile's global state, between the stop and the start. */
    globalState?: {
      extension: string;
      entries: Readonly<Record<string, unknown>>;
    };
    /** The hosts to seed into the SSH companion's folder history between the stop and the start, in order, each with its entries most recent first. */
    history?: ReadonlyArray<{
      hostKey: string;
      entries: ReadonlyArray<{path: string; kind: 'folder' | 'workspace'}>;
    }>;
  },
): Promise<string> {
  const folder = process.env.REMOTE_OSS_ACCEPTANCE_RELAUNCH;
  if (folder === undefined || folder === '') {
    throw new Error('relaunch is for plain launches');
  }
  const state = await windowState(name);
  const target = state.workspaceFile ?? state.folders[0];
  const before = countOf(name, 'activated');
  const requestId = `${String(Date.now())}-${String(process.pid)}`;
  const answerFile = path.join(folder, 'response.json');
  mkdirSync(folder, {recursive: true});
  rmSync(answerFile, {force: true});
  writeFileSync(
    path.join(folder, 'request.json'),
    JSON.stringify({
      id: requestId,
      environment: options.environment,
      ...(options.globalState === undefined
        ? {}
        : {globalState: options.globalState}),
      ...(options.history === undefined ? {} : {history: options.history}),
    }),
  );
  let own = '';
  await waitFor(
    `the harness to relaunch the editor for window ${name}`,
    () => {
      if (!existsSync(answerFile)) {
        return false;
      }
      const answer = JSON.parse(readFileSync(answerFile, 'utf8')) as {
        id: string;
        succeeded: boolean;
        own: string;
        message?: string;
      };
      if (answer.id !== requestId) {
        return false;
      }
      if (!answer.succeeded) {
        throw new Error(answer.message ?? 'the relaunch failed');
      }
      own = answer.own;
      return true;
    },
    300_000,
  );
  if (own !== name && target !== undefined) {
    await inWindow(own, 'acceptance.agent.openWindow', target);
  }
  await waitFor(
    `window ${name} to activate its agent again`,
    () => countOf(name, 'activated') > before,
    120_000,
  );
  return own;
}

/**
 * Runs the command in window `name`, Reopen in Container unless `command` says another, and resolves once the window
 * is connected to its container: the window reads its workspace folder through the container's file system, which it
 * can't before the connect is done. The reload gets the same bound as the connect, since the checks before it read the
 * configuration, and off Linux that read pulls an image that is not local.
 */
export async function reopenInContainer(
  name: string,
  milliseconds = 300_000,
  command = 'remote-containers.reopenInContainer',
): Promise<void> {
  await reloadingAction(
    name,
    command,
    () => {
      send(name, command, []);
      return Promise.resolve();
    },
    milliseconds,
  );
  await connectedToContainer(name, milliseconds);
}

/** How many lines of the Dev Containers log a connect that times out carries. */
const CONNECT_LOG_LINES = 40;

/** The line a Feature's install script ends with when it fails, as the build's output carries it. */
const FEATURE_FAILED = /ERROR: Feature ".*" \(.*\) failed to install!/;

/** How many lines before a Feature's failure line are kept with it. */
const FEATURE_FAILURE_CONTEXT = 3;

/**
 * `message`, then a line break and the last {@link CONNECT_LOG_LINES} of `lines`; the message alone when there are none.
 * A failed Feature install goes before that tail, with the lines that said why, when the tail does not hold all of
 * them: the failure is older than the tail, or within its first lines so that the lines before it are not in it. The
 * build's output is followed by more lines than the tail holds, and the failure is what a red needs.
 */
export function withLogTail(message: string, lines: readonly string[]): string {
  const tail = lines.slice(-CONNECT_LOG_LINES);
  const tailStart = Math.max(lines.length - CONNECT_LOG_LINES, 0);
  const failed = lines.findLastIndex(line => FEATURE_FAILED.test(line));
  const contextStart = Math.max(failed - FEATURE_FAILURE_CONTEXT, 0);
  const feature =
    failed < 0 || contextStart >= tailStart
      ? []
      : lines.slice(contextStart, failed + 1);
  if (tail.length === 0) {
    return message;
  }
  return feature.length === 0
    ? `${message}\n${tail.join('\n')}`
    : `${message}\nthe Feature that failed to install:\n${feature.join('\n')}\nthe last ${String(CONNECT_LOG_LINES)} lines:\n${tail.join('\n')}`;
}

/** What the remote indicator reads while a window resolves its remote: core's text for the state before the connection is made. */
export const RESOLVING_INDICATOR = 'Opening Remote...';

/** How long each read of a window's connection may take once the wait has failed: a window that does not answer must not hold up the failure's message. */
const CONNECTION_READ_MILLISECONDS = 5_000;

/**
 * What window `name` shows of its connection to its container, for the message of a wait that failed: whether its
 * workspace folder reads through the container's file system (`read`, or the error), its remote name and its indicator
 * (empty while not drawn), each read bounded by {@link CONNECTION_READ_MILLISECONDS}.
 */
async function containerConnectionOf(
  name: string,
): Promise<Record<'folder' | 'remoteName' | 'indicator', string>> {
  async function bounded(read: Promise<unknown>): Promise<string> {
    return String(await answeredWithin(read, CONNECTION_READ_MILLISECONDS));
  }
  return {
    folder: await bounded(
      inWindow(name, 'acceptance.agent.statFolder').then(() => 'read'),
    ),
    remoteName: await bounded(
      windowState(name).then(state => state.remoteName),
    ),
    // The renderer module imports this one, so it is loaded when it is needed.
    indicator: await bounded(
      import('./renderer.ts').then(({statusBarText}) =>
        statusBarText(name, 'status.host'),
      ),
    ),
  };
}

/**
 * Whether window `name` holds its connection to its container now: it reads its workspace folder through the container's
 * file system, and its remote indicator has left the resolving state, which it does after the folder is readable.
 */
export async function containerConnectionHeld(name: string): Promise<boolean> {
  try {
    await inWindow(name, 'acceptance.agent.statFolder');
    if ((await windowState(name)).remoteName !== 'dev-container') {
      return false;
    }
    // The renderer module imports this one, so it is loaded when it is needed.
    const {statusBarText} = await import('./renderer.ts');
    // An item that is not drawn yet reads as an empty text, which is no connection either.
    const indicator = await statusBarText(name, 'status.host');
    return indicator !== '' && indicator !== RESOLVING_INDICATOR;
  } catch {
    return false;
  }
}

/**
 * Resolves once window `name` is connected to its container: it reads its workspace folder through the container's file
 * system, and its remote indicator has left the resolving state, which it does after the folder is readable. When the
 * wait times out, its error also carries the last lines of the Dev Containers log written since the wait
 * began, so that a hang shows the step it stopped at.
 */
export async function connectedToContainer(
  name: string,
  milliseconds = 300_000,
): Promise<void> {
  const leftover = staleFailure(name, isOpen);
  if (leftover !== undefined) {
    throw new Error(leftover);
  }
  const mark = containersLog().length;
  let progress: WaitProgress = {
    length: mark,
    reportedAt: Date.now(),
    startedAt: Date.now(),
  };
  try {
    await waitFor(
      `window ${name} to connect to its container`,
      async () => {
        const held = await containerConnectionHeld(name);
        if (!held) {
          const step = progressStepOf(
            name,
            containersLog(),
            progress,
            Date.now(),
          );
          progress = step.progress;
          if (step.line !== undefined) {
            process.stderr.write(step.line);
          }
        }
        return held;
      },
      milliseconds,
    );
  } catch (caught) {
    const reading = await containerConnectionOf(name);
    const {dialogOf} = await import('./renderer.ts');
    const dialog = await dialogOf(name).catch(() => undefined);
    const message = caught instanceof Error ? caught.message : String(caught);
    throw new Error(
      withLogTail(
        `${message}; the window then reads ${JSON.stringify(reading)} and ${dialog === undefined ? 'shows no dialog' : `shows the dialog ${JSON.stringify(dialog)}`}; the windows open now: ${JSON.stringify(openWindowNames().sort())}`,
        containersLogSince(mark),
      ),
      {cause: caught},
    );
  }
}

/** `base` scoped to this run, so that a container name never clashes with another run's or a leftover's. */
export function runScopedName(base: string): string {
  return `${base}-${variable('HARNESS_RUN_ID')}`;
}

/** The `docker run` arguments that label a dev container of the run, so that the run's clean-up removes it. */
export function runLabelArguments(): string[] {
  return [
    '--label',
    `remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    '--label',
    'remote-oss.acceptance.devcontainer=1',
  ];
}

/**
 * Writes the folder `<run>/<name>` with a dev container configuration on the run's image, labelled so the run's
 * clean-up removes its container, and returns the folder's path. `configuration` is merged over the defaults.
 */
export function devContainerFolder(
  name: string,
  configuration: Readonly<Record<string, unknown>> = {},
): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
  writeFileSync(
    path.join(folder, '.devcontainer', 'devcontainer.json'),
    JSON.stringify({
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      ...configuration,
    }),
  );
  return folder;
}

/**
 * Starts a listener on `port` in container `containerId`, which echoes what it is sent, waits until the container
 * lists the port, and gives the function that ends it.
 */
export async function listenIn(
  containerId: string,
  port: number,
): Promise<() => Promise<void>> {
  await execFileAsync('docker', [
    'exec',
    '-d',
    containerId,
    'nc',
    '-lk',
    '-p',
    String(port),
    '-e',
    'cat',
  ]);
  await waitFor(
    `the container to listen on ${String(port)}`,
    async () =>
      (
        await execFileAsync('docker', ['exec', containerId, 'netstat', '-ltn'])
      ).stdout.includes(`:${String(port)} `),
    10_000,
  );
  return async () => {
    // The bracket keeps pkill's pattern from matching its own shell's command line.
    await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      `pkill -f '[n]c -lk -p ${String(port)} ' || true`,
    ]);
  };
}

/**
 * The ids of the run's containers made for `folder`, by the label the dev container CLI gives them, asked of the run's
 * engine even in a launch that dropped `DOCKER_HOST` (#4476).
 */
export async function devContainersOf(folder: string): Promise<string[]> {
  const {stdout} = await execFileAsync(
    'docker',
    [
      'ps',
      '--all',
      '--quiet',
      '--filter',
      `label=devcontainer.local_folder=${editorFolderOf(folder)}`,
      '--filter',
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    ],
    {env: engineEnvironment(process.env)},
  );
  return stdout.split('\n').filter(line => line !== '');
}

/** `ubuntu:18.04`, whose glibc 2.27 is below the server's 2.28, pinned by digest as the Alpine base is. */
export const OLD_GLIBC_IMAGE =
  'ubuntu:18.04@sha256:152dc042452c496007f07ca9127571cb9c29697f42acbfad72324b2bb2e43c98';

/** `ubuntu:26.04`, whose coreutils are uutils, pinned by its index digest as the Alpine base is (`docker buildx imagetools inspect ubuntu:26.04`, Docker Hub, 2026-10-31); `tests/acceptance/host-ubuntu/Dockerfile` pins the same digest, so a bump moves both. */
export const UBUNTU_IMAGE =
  'ubuntu:26.04@sha256:6a06111c3b0a8600feadb270aec771dc239bf407b25625f93f44ab00e11f4d3c';

/** `debian:bookworm-slim`, whose glibc 2.36 is above the server's 2.28, pinned by digest as the Alpine base is. */
export const GLIBC_IMAGE =
  'debian:bookworm-slim@sha256:7c7b2c966bc9ee8cedfeef67e0e279108992c77681fa595db4a9d65c06ccc587';

/** The facts of the launch's editor that the server's names, paths and licence come from. */
export interface EditorProduct {
  applicationName: string;
  commit: string;
  dataFolderName: string;
  nameLong: string;
  quality: string;
  serverApplicationName: string;
  serverDataFolderName: string;
  serverLicenseUrl: string;
  /** The editor's version, as its `product.json` has it. */
  version: string;
}

/** The facts of the launch's editor, read from its product.json. */
export function editorProduct(): EditorProduct {
  return JSON.parse(
    readFileSync(productFileOf(variable('HARNESS_EDITOR_EXECUTABLE')), 'utf8'),
  ) as EditorProduct;
}

/** The names of the engine's volumes, sorted. */
export async function dockerVolumes(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', ['volume', 'ls', '--quiet']);
  return stdout
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The ids of the engine's images, sorted. */
export async function dockerImages(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'image',
    'ls',
    '--all',
    '--quiet',
  ]);
  return [...new Set(stdout.split('\n').filter(line => line !== ''))].sort();
}

/** The ids of the engine's containers, running or not, sorted. */
export async function dockerContainers(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', ['ps', '--all', '--quiet']);
  return stdout
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/**
 * The window's process id: the one its live pid file is named by (the file's text is the window's name).
 * A window that is reopened leaves the pid file of the process that ran in it before, so a file of a
 * process that has ended is not the window's process.
 */
function windowProcessId(name: string): number {
  const pids = variable('REMOTE_OSS_ACCEPTANCE_WINDOWS');
  for (const file of readdirSync(pids)) {
    if (readFileSync(path.join(pids, file), 'utf8') !== name) {
      continue;
    }
    const processId = Number(file);
    if (
      Number.isInteger(processId) &&
      processId > 0 &&
      !processIsGone(processId)
    ) {
      return processId;
    }
  }
  throw new Error(`window ${name} has no live pid file`);
}

/**
 * The process table the kills read before they kill: on Linux the /proc tree, on macOS the `ps` table of the
 * same shape, and on Windows the two-column table of its own command.
 */
function processTable(): Map<number, ProcessStat> {
  if (process.platform === 'darwin') {
    const result = runCommand('ps', ['-A', '-o', 'pid=,ppid=,pgid=']);
    if (result.status !== 0) {
      throw new Error(
        `ps failed (${String(result.status)}): ${result.stderr.trim()}`,
      );
    }
    return psTableOf(result.stdout);
  }
  if (process.platform === 'win32') {
    const command = processTableCommand();
    return processTreeOfTable(
      execFileSync(command.program, command.programArguments, {
        encoding: 'utf8',
      }),
    );
  }
  return processTreeOf('/proc');
}

/** The process and process group of the harness itself, which no kill may reach (tooling-67). */
function harnessProcess(): {processId: number; group: number} {
  const processId = process.pid;
  if (process.platform === 'win32') {
    return {processId, group: 0};
  }
  if (process.platform === 'darwin') {
    const stat = processTable().get(processId);
    if (stat === undefined) {
      throw new Error('the harness is missing from its own process table');
    }
    return {processId, group: stat.group};
  }
  return {
    processId: process.pid,
    group: processStatOf(process.pid, readFileSync('/proc/self/stat', 'utf8'))
      .group,
  };
}

/**
 * Kills window `name`'s processes at once (SIGKILL): its process group, its main process, or its whole
 * tree. The main process is the editor process the run started: the run is this test's own parent, so the
 * parent-field walk up from the window stops at the process it started. The tree is that process's whole
 * tree, read from the process table before any of it is killed. A target that is the harness's own group,
 * process or an ancestor of it is refused without killing anything (tooling-67). Afterwards it waits, at
 * most 5 s, until
 * none of the killed processes is left.
 */
export async function killWindow(
  name: string,
  reach: 'processGroup' | 'mainProcess' | 'tree',
): Promise<void> {
  const processId = windowProcessId(name);
  const table = processTable();
  const own = harnessProcess();
  function refuse(
    target:
      | {kind: 'group'; group: number}
      | {kind: 'processes'; processIds: readonly number[]},
  ): void {
    const refused = refusedTargets(table, own, target);
    if (refused.length > 0) {
      throw new Error(`killWindow(${name}) refused: ${refused.join('; ')}`);
    }
  }
  let killed: number[];
  if (reach === 'processGroup') {
    if (process.platform === 'win32') {
      throw new Error(
        `killWindow(${name}): Windows has no process groups to kill`,
      );
    }
    const stat = table.get(processId);
    if (stat === undefined) {
      throw new Error(
        `window ${name}'s process ${String(processId)} ended before its table was read`,
      );
    }
    refuse({kind: 'group', group: stat.group});
    process.kill(-stat.group, 'SIGKILL');
    killed = [processId];
  } else {
    const main = descendantRootOf(table, processId, process.ppid);
    const victims = reach === 'mainProcess' ? [main] : treeOf(table, main);
    refuse({kind: 'processes', processIds: victims});
    if (process.platform === 'win32') {
      try {
        const command = killCommandOf(main, reach === 'tree');
        execFileSync(command.program, command.programArguments, {
          stdio: 'ignore',
        });
      } catch {
        // The processes ended between the read and the kill; nothing is left of them to kill.
      }
    } else {
      for (const victim of victims) {
        try {
          process.kill(victim, 'SIGKILL');
        } catch {
          // The process ended between the read and the kill; nothing is left of it to kill.
        }
      }
    }
    killed = victims;
  }
  const deadline = Date.now() + 5_000;
  for (;;) {
    const remaining = killed.filter(victim => !processIsGone(victim));
    if (remaining.length === 0) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `the killed processes of window ${name} were still there after 5 s: ${remaining.join(', ')}`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** How long a closed window's page may stay in the editor's list after the window deactivated. */
const PAGE_LEFT_MILLISECONDS = 30_000;

/** The pages the editor lists now; none when the launch has no debugging port to read or it cannot be read. */
async function pagesListedNow(): Promise<DebugTarget[] | undefined> {
  try {
    return await listedPages(variable('HARNESS_USER_DATA'));
  } catch {
    return undefined;
  }
}

/** The pages the editor lists now, for a caller that opens a window and remembers what it added; none when the list cannot be read. */
export function listedPagesNow(): Promise<DebugTarget[] | undefined> {
  return pagesListedNow();
}

/** How long a window's page is waited for in the editor's list after its agent activated. */
const NEW_PAGE_MILLISECONDS = 5000;

/**
 * Remembers as window `name`'s page the one page that the editor lists now and `before` did not, so that a close of the
 * window waits for that page to leave the list, as for a window whose page a row asked for: a window whose page nothing
 * remembered was closed when its agent deactivated, and the next open of the same folder met the window that was still
 * closing and focused it (#2471). Nothing is remembered when the list cannot be read or no single page is new within
 * the wait.
 */
export async function rememberNewPage(
  name: string,
  before: readonly DebugTarget[] | undefined,
): Promise<void> {
  if (before === undefined) {
    return;
  }
  const deadline = Date.now() + NEW_PAGE_MILLISECONDS;
  do {
    const listed = await pagesListedNow();
    const added =
      listed === undefined ? undefined : newPageAmong(before, listed);
    if (added !== undefined) {
      REMEMBERED_PAGES.set(name, added.id);
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < deadline);
}

/** The ids of the pages that the last `leftoverPagesNote` told, so that a page that stays is told once and not at every teardown. */
let toldLeftoverPages = '';

/**
 * What the editor lists that no open window remembers, told when it differs from what was told last: the pages that a
 * window left behind after its close or its row's failure stay in the list for the rest of the launch, and every later
 * row has more pages to tell apart (#2936). Nothing when none is listed, when the list cannot be read, or when these were
 * told already.
 */
export async function leftoverPagesNote(): Promise<string | undefined> {
  const listed = await pagesListedNow();
  if (listed === undefined) {
    return undefined;
  }
  const next = leftoverNote(
    listed,
    REMEMBERED_PAGES,
    isOpen,
    toldLeftoverPages,
  );
  toldLeftoverPages = next.told;
  return next.note;
}

/** How many times a close is sent while the window stays listed and open: the close, and one more. */
const CLOSE_ATTEMPTS = 2;

/** How long the close that is sent once more waits for the window to end. */
const SECOND_CLOSE_MILLISECONDS = 30_000;

/**
 * One close of window `name`: the command, the wait for its agent's `deactivated` or its extension host's end, and the
 * wait for the page it was last found by to leave the editor's list. A window whose extension host still runs after the
 * wait fails, naming it.
 */
async function closeOnce(
  name: string,
  milliseconds: number,
): Promise<CloseAttempt> {
  const before = countOf(name, 'deactivated');
  const extensionHost = liveProcessIdOf(name);
  // The page the window was last found by: it must leave the list, whatever other windows do meanwhile.
  const ownPage = REMEMBERED_PAGES.get(name);
  const listedBefore =
    ownPage === undefined ? undefined : await pagesListedNow();
  const commandId = send(name, 'workbench.action.closeWindow', []);
  try {
    await waitUntil(
      () =>
        `window ${name} to deactivate${extensionHost === undefined ? '' : `: its extension host ${String(extensionHost)} is still running`}`,
      () =>
        countOf(name, 'deactivated') > before ||
        (extensionHost !== undefined && processIsGone(extensionHost)) ||
        (extensionHost === undefined && recordedProcessState(name) === 'ended'),
      milliseconds,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${closeStateOf(name, commandId)}`,
      {cause: caught},
    );
  } finally {
    withdrawUnaccepted(name, commandId);
  }
  if (
    ownPage === undefined ||
    listedBefore?.some(page => page.id === ownPage) !== true
  ) {
    return {state: 'left'};
  }
  const waited = await waitUntilPageLeft(
    name,
    ownPage,
    pagesListedNow,
    PAGE_LEFT_MILLISECONDS,
    pause => new Promise(resolve => setTimeout(resolve, pause)),
  );
  // A page that lingers is told by name, with the pages the editor listed at the close and after the wait and who
  // remembers each, and the close goes on: it is not something a close, or the hook that runs it, can end, and a launch
  // must not fail for it. The lists say whether the window's page stayed or the id was another window's (card #2909).
  if (waited.state === 'stayed') {
    process.stderr.write(
      `closing window ${name}: ${waited.note}; the pages at the close: ${pagesDescription(listedBefore, REMEMBERED_PAGES, isOpen)}; after the wait: ${pagesDescription(waited.listed, REMEMBERED_PAGES, isOpen)}\n`,
    );
  }
  return waited;
}

/**
 * Closes window `name` and resolves once it's gone: its agent reports `deactivated`, or the extension host it recorded
 * has exited, and the page it was last found by has left the editor's list, so that the next row does not find it beside
 * its own. Some closes never get the event (8 of 576 in a full containers launch, 2026-11-01): the extension host ends
 * before its agent writes it. A close that met the window's own reload (a window that reopens as the local folder
 * deactivates and comes back on the same page) leaves the window open, and the deactivation withdraws the close: while the
 * page stays and the window is open again, the close is sent once more. A page that still stays is told on stderr and the
 * close ends; a window whose extension host still runs after the wait fails, naming it.
 */
export async function closeWindow(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<void> {
  let first = true;
  const closed = await closeUntilGone(
    async () => {
      if (first) {
        first = false;
        return closeOnce(name, milliseconds);
      }
      process.stderr.write(
        `closing window ${name}: its page stayed listed and the window is open again, so the close is sent once more\n`,
      );
      // The second close is the one that repairs a window the first left open: its own failure is told and does not fail
      // a hook that could not have done more.
      return closeOnce(
        name,
        Math.min(milliseconds, SECOND_CLOSE_MILLISECONDS),
      ).catch((caught: unknown): CloseAttempt => ({
        state: 'stayed',
        note: `the close sent once more did not end the window: ${caught instanceof Error ? caught.message : String(caught)}`,
        listed: [],
      }));
    },
    () => isOpen(name),
    CLOSE_ATTEMPTS,
  );
  if (closed.tried > 1 && closed.last.state === 'left') {
    process.stderr.write(
      `closing window ${name}: the page left after the close was sent ${String(closed.tried)} times\n`,
    );
  }
}

/**
 * What a window that did not close shows of itself, for the failure to name (#2482): whether its agent accepted the
 * close, the commands it accepted that have not ended, the last of its events, and each process that recorded itself
 * as the window's with its state and parent. A host that outlives the close may be a stale one of an earlier start of
 * the window, or the current one that never got the command; these tell the two apart.
 */
function closeStateOf(name: string, commandId: string): string {
  try {
    const now = Date.now();
    const events = windowEvents(name);
    const commands = linesOf<{id: string; command?: string}>(
      agentFile(name, 'commands'),
    );
    function nameOf(commandIdentifier: string | undefined): string {
      return (
        commands.find(each => each.id === commandIdentifier)?.command ??
        'a command'
      );
    }
    const running = unfinishedCommands(events, commands, now);
    const last = events
      .slice(-5)
      .map(
        each =>
          `${each.event}${each.id === undefined ? '' : ` ${nameOf(each.id)}`} ${String(Math.round((now - each.time) / 1000))} s ago`,
      );
    const pids = variable('REMOTE_OSS_ACCEPTANCE_WINDOWS');
    const processes = readdirSync(pids)
      .filter(file => readFileSync(path.join(pids, file), 'utf8') === name)
      .map(file => {
        const status = (() => {
          try {
            return readFileSync(`/proc/${file}/status`, 'utf8');
          } catch {
            return '';
          }
        })();
        const state = /^State:\s*(.*)$/mu.exec(status)?.[1];
        const parent = /^PPid:\s*(\d+)$/mu.exec(status)?.[1];
        if (state !== undefined) {
          return `${file} ${state} parent ${parent ?? 'unknown'}`;
        }
        // Without a /proc state (Windows, macOS) a process that has not ended is told as running, not as gone.
        return processIsGone(Number(file)) ? `${file} gone` : `${file} running`;
      });
    return `the close was ${events.some(each => each.id === commandId && each.event === 'accepted') ? 'accepted' : 'not accepted'} by the window's agent; running commands: ${JSON.stringify(running)}; its last events: ${JSON.stringify(last)}; its recorded processes: ${JSON.stringify(processes)}`;
  } catch (caught) {
    return `the window's state could not be read: ${String(caught)}`;
  }
}

/** How long the read of the editor's list takes in the state of a silent window: a diagnostic on a path that already lost its own bound. */
const SILENT_LIST_MILLISECONDS = 5000;

/** The processes a window recorded in its pid files, each live or gone, in ascending order, or none when it recorded no process. */
function recordedProcessesOf(
  name: string,
): Array<{processId: number; live: boolean}> | undefined {
  const pids = variable('REMOTE_OSS_ACCEPTANCE_WINDOWS');
  let files: string[];
  try {
    files = readdirSync(pids);
  } catch {
    // The folder exists from the first activation on: a window that never activated its agent recorded no process.
    return undefined;
  }
  const recorded: Array<{processId: number; live: boolean}> = [];
  for (const file of files) {
    if (
      !/^\d+$/.test(file) ||
      readFileSync(path.join(pids, file), 'utf8') !== name
    ) {
      continue;
    }
    recorded.push({
      processId: Number(file),
      live: !processIsGone(Number(file)),
    });
  }
  if (recorded.length === 0) {
    return undefined;
  }
  return recorded.sort((first, second) => first.processId - second.processId);
}

/** The state of the processes window `name` recorded, so that a window whose recorded hosts have all ended counts as closed. */
function recordedProcessState(name: string): RecordedProcessState {
  return recordedStateOf(recordedProcessesOf(name));
}

/** The newest main-process log below the launch's state folder: one session folder per start of the editor. */
function mainProcessLogFile(): string | undefined {
  const state = editorLogsFolder();
  let apps: string[];
  try {
    apps = readdirSync(state);
  } catch {
    return undefined;
  }
  let newest: string | undefined;
  let newestChanged = -1;
  for (const appName of apps) {
    const appFolder = path.join(state, appName);
    let sessions: string[];
    try {
      sessions = readdirSync(appFolder);
    } catch {
      continue;
    }
    for (const session of sessions) {
      const file = path.join(appFolder, session, 'main.log');
      if (!existsSync(file)) {
        continue;
      }
      const changed = statSync(file).mtimeMs;
      if (changed > newestChanged) {
        newestChanged = changed;
        newest = file;
      }
    }
  }
  return newest;
}

/** The extension host's log of the folder window `name`'s last `activated` reported, or none when it never activated its agent. */
function extensionHostLogFile(name: string): string | undefined {
  const logFolder = windowEvents(name)
    .filter(each => each.event === 'activated')
    .at(-1)?.logFolder;
  return logFolder === undefined
    ? undefined
    : path.join(path.dirname(logFolder), 'exthost.log');
}

/** The tail of the log at `file` since `since`, redacted and bounded; none when the file cannot be read. */
function logTailSince(
  file: string | undefined,
  since: number,
  lines?: number,
): string | undefined {
  if (file === undefined) {
    return undefined;
  }
  try {
    return logTail(
      logLinesSince(readFileSync(file, 'utf8'), since).join('\n'),
      lines,
    );
  } catch {
    return undefined;
  }
}

/**
 * What window `name` shows of itself once its agent accepted nothing after its last event, at the timeout of a read
 * the window did not answer (#3734): its page and title or the list's silence, whether its extension host still runs,
 * and the last lines of its main-process and extension-host logs since its last event. A window that closed, crashed
 * or reloaded reads apart from an agent that stopped polling. Nothing here throws: a part that cannot be read is told
 * in its place.
 */
export async function silentWindowState(name: string): Promise<string> {
  const events = windowEvents(name);
  const last = events.at(-1);
  const since = last === undefined ? 0 : last.time;
  const port = portIn(
    path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort'),
  );
  let listed: DebugTarget[] | undefined;
  if (port !== undefined) {
    try {
      listed = (await listedTargets(port, SILENT_LIST_MILLISECONDS)).filter(
        target => target.type === 'page',
      );
    } catch {
      listed = undefined;
    }
  }
  let window: WindowPartRead;
  if (listed !== undefined) {
    const rememberedId = REMEMBERED_PAGES.get(name);
    const page = listed.find(target => target.id === rememberedId);
    window = {
      source: 'page',
      title: page === undefined ? undefined : page.title,
      rememberedGone: rememberedId !== undefined && page === undefined,
      pages:
        rememberedId === undefined && page === undefined
          ? listed.length
          : undefined,
      others: undefined,
    };
  } else {
    let display: ListedWindow[] | undefined;
    try {
      display = listedWindows();
    } catch {
      display = undefined;
    }
    if (display === undefined) {
      window = {
        source: 'none',
        title: undefined,
        rememberedGone: false,
        pages: undefined,
        others: undefined,
      };
    } else {
      const own = display.find(each => nameHoldsName(each.name, name));
      window = {
        source: 'display',
        title: own === undefined ? undefined : own.name,
        rememberedGone: false,
        pages: undefined,
        others: own === undefined ? windowsOf(display) : undefined,
      };
    }
  }
  return silentStateOf({
    name,
    last,
    window,
    processes: recordedProcessesOf(name),
    mainLog: logTailSince(mainProcessLogFile(), since),
    exthostLog: logTailSince(extensionHostLogFile(name), since),
    now: Date.now(),
  });
}

/** How `closeContained` ended: the first close worked, a dismissed dialog and a second close did, or the host was ended. */
export type ContainedClose = 'closed' | 'dismissed' | 'killed';

/**
 * Closes window `name` so that one that will not close cannot fail the rows after it. A close that times out is tried
 * again after `dismiss` (Escape on a dialog the window shows); a second timeout ends the window's extension host, which
 * is recorded as its deactivation, and a line on stderr names the window and why. Nothing here throws for a window that
 * stays open; a window that is not open is left alone.
 */
export async function closeContained(
  name: string,
  dismiss: (window: string) => Promise<void>,
  milliseconds = WAIT_MILLISECONDS,
): Promise<ContainedClose> {
  try {
    await closeWindow(name, milliseconds);
    return 'closed';
  } catch (first) {
    process.stderr.write(
      `closing window ${name} failed (${String(first)}); dismissing its dialog and closing it again\n`,
    );
  }
  await dismiss(name).catch(() => undefined);
  try {
    await closeWindow(name, milliseconds);
    return 'dismissed';
  } catch (second) {
    process.stderr.write(
      `closing window ${name} failed again (${String(second)}); ending its extension host\n`,
    );
  }
  const host = liveProcessIdOf(name);
  if (host !== undefined) {
    // The same refusal as killWindow's: a host that is the harness itself or an ancestor of it is never killed.
    const refused = refusedTargets(processTable(), harnessProcess(), {
      kind: 'processes',
      processIds: [host],
    });
    if (refused.length > 0) {
      throw new Error(`closeContained(${name}) refused: ${refused.join('; ')}`);
    }
    try {
      process.kill(host, 'SIGKILL');
    } catch {
      // The host ended between the look and the signal, which is what is wanted.
    }
    await waitUntil(
      () => `the extension host ${String(host)} of window ${name} to end`,
      () => processIsGone(host),
      WAIT_MILLISECONDS,
    ).catch(() => undefined);
  }
  if (isOpen(name)) {
    appendFileSync(
      agentFile(name, 'events'),
      `${JSON.stringify({event: 'deactivated', time: Date.now()})}\n`,
    );
  }
  return 'killed';
}

/**
 * Takes back the command `commandId` of window `name` when no start of the window accepted it: the window it was meant
 * for has gone, and a window that later starts under the same name must not run it.
 */
function withdrawUnaccepted(name: string, commandId: string): void {
  if (
    !windowEvents(name).some(
      each => each.id === commandId && each.event === 'accepted',
    )
  ) {
    appendFileSync(
      agentFile(name, 'commands'),
      `${JSON.stringify({id: commandId, withdrawn: true})}\n`,
    );
  }
}

/** Moves window `name`'s focus to its editor group, away from an open quick input, as a click elsewhere in the window does. */
export async function moveFocusAway(name: string): Promise<void> {
  await inWindow(name, 'workbench.action.focusActiveEditorGroup');
}

/** The process id of window `name`'s live extension host, or undefined when it has none. */
function liveProcessIdOf(name: string): number | undefined {
  try {
    return windowProcessId(name);
  } catch {
    return undefined;
  }
}

/** Has window `name` run the agent's `command`, which reports one `event`, and gives that report. */
async function reported(
  name: string,
  event: AgentEvent['event'],
  command: string,
  ...parameters: unknown[]
): Promise<AgentEvent | undefined> {
  const before = countOf(name, event);
  await inWindow(name, command, ...parameters);
  await waitUntil(
    `window ${name} to report its ${event}`,
    () => countOf(name, event) > before,
  );
  return windowEvents(name)
    .filter(each => each.event === event)
    .at(-1);
}

/** As `reported`, for a command that only reports: asked again when the window's extension host ended under the ask. */
async function readOnlyReport(
  name: string,
  event: AgentEvent['event'],
  command: string,
  ...parameters: unknown[]
): Promise<AgentEvent | undefined> {
  const deadline = Date.now() + WAIT_MILLISECONDS;
  for (;;) {
    try {
      return await reported(name, event, command, ...parameters);
    } catch (caught) {
      if (!(caught instanceof AgentStoppedError) || Date.now() > deadline) {
        throw caught;
      }
    }
  }
}

/**
 * Has window `name` open the link `text`, as a link a user clicks does, `{scheme}` standing for the editor's own scheme,
 * and gives the link's whole text once it is handed to the editor, without waiting for the editor's own confirmation.
 */
export async function openLink(name: string, text: string): Promise<string> {
  const before = countOf(name, 'linkOpened');
  await startInWindow(name, 'acceptance.agent.openLink', text);
  await waitUntil(
    `window ${name} to open its link`,
    () => countOf(name, 'linkOpened') > before,
  );
  return String(
    windowEvents(name)
      .filter(each => each.event === 'linkOpened')
      .at(-1)?.value,
  );
}

/**
 * Runs the editor's own executable with `words` and the launch's user-data folder, so that the arguments reach the
 * running instance as the `code` of a user's shell would hand them over (`--remote`, `-r`, `-n`, `--goto`,
 * `--folder-uri`). Gives the exit status and what the command printed.
 */
export async function editorCommandLine(
  ...words: string[]
): Promise<{status: number | null; output: string}> {
  const environment = {...process.env};
  delete environment.ELECTRON_RUN_AS_NODE;
  try {
    const {stdout, stderr} = await execFileAsync(
      variable('HARNESS_EDITOR_EXECUTABLE'),
      [`--user-data-dir=${variable('HARNESS_USER_DATA')}`, ...words],
      {env: environment, timeout: 60_000},
    );
    return {status: 0, output: `${stdout}${stderr}`};
  } catch (caught) {
    const failed = caught as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      status: typeof failed.code === 'number' ? failed.code : null,
      output: `${failed.stdout ?? ''}${failed.stderr ?? ''}`,
    };
  }
}

/** What a process spawned through the exec server of window `name`'s authority printed, and its exit code. */
export async function execSpawnedIn(
  name: string,
  command: string,
  argumentList: string[],
  environment: Record<string, string>,
): Promise<{text: string; exitCode: number | null}> {
  const event = await reported(
    name,
    'execSpawned',
    'acceptance.agent.execSpawn',
    command,
    argumentList,
    environment,
  );
  return {text: event?.text ?? '', exitCode: event?.exitCode ?? null};
}

/** The value of the environment variable `variableName` in the extension host of window `name`, or null when it has none. */
export async function environmentOf(
  name: string,
  variableName: string,
): Promise<string | null> {
  const value = (
    await readOnlyReport(
      name,
      'environment',
      'acceptance.agent.environment',
      variableName,
    )
  )?.value;
  return typeof value === 'string' ? value : null;
}

/** What a command run by `callCommand` gave: its value, or the message it rejected with. */
export interface CallResult {
  value: unknown;
  rejection: string | undefined;
}

/** Has window `name` run `commandId` with `parameters` and gives its value, or the message of its rejection. */
export async function callCommand(
  name: string,
  commandId: string,
  ...parameters: unknown[]
): Promise<CallResult> {
  const event = await reported(
    name,
    'called',
    'acceptance.agent.call',
    commandId,
    ...parameters,
  );
  return {value: event?.value ?? null, rejection: event?.message};
}

/** Has window `name` report its state once, and gives that report. */
function reportedState(name: string): Promise<AgentEvent | undefined> {
  return readOnlyReport(name, 'state', 'acceptance.agent.state');
}

/** The commands window `name` has registered whose ids start with `prefix`, sorted. */
export async function commandsOf(
  name: string,
  prefix: string,
): Promise<string[]> {
  return (
    (
      await readOnlyReport(
        name,
        'commands',
        'acceptance.agent.commands',
        prefix,
      )
    )?.commandIds ?? []
  );
}

/** Whether window `name`'s editor has the extension `extensionId`, enabled or not. */
export async function extensionPresent(
  name: string,
  extensionId: string,
): Promise<boolean> {
  return (await extensionReport(name, extensionId))?.present === true;
}

/** Whether the extension `extensionId` has activated in window `name`'s local extension host. */
export async function extensionActive(
  name: string,
  extensionId: string,
): Promise<boolean> {
  return (await extensionReport(name, extensionId))?.extensionActive === true;
}

/** The version of the editor of window `name`, as its agent reports it with its answer about an extension. */
export async function editorVersionOf(name: string): Promise<string> {
  return (
    (await extensionReport(name, 'remote-oss.remote-ssh'))?.editorVersion ?? ''
  );
}

/**
 * The ids the editor of window `name` accepts as contributors of the Help and feedback section: the extensions it
 * holds that both contribute `remoteHelp` and enable the proposal that hands it to core, sorted.
 */
export async function remoteHelpContributors(name: string): Promise<string[]> {
  return (
    (await readOnlyReport(name, 'remoteHelp', 'acceptance.agent.remoteHelp'))
      ?.contributors ?? []
  );
}

/** What window `name` reports of the extension `extensionId`: whether its editor has it, and whether it is active. */
function extensionReport(
  name: string,
  extensionId: string,
): Promise<AgentEvent | undefined> {
  return readOnlyReport(
    name,
    'extension',
    'acceptance.agent.extensionPresent',
    extensionId,
  );
}

/**
 * What window `name` reports of itself: the remote it is on, the authority it is on and its folders. An SSH window's
 * authority is written by remote-ssh when it resolves, which may lag the window's agent, so an SSH window's state is
 * re-asked until the authority is there. Any other window reports once: no other extension writes an authority, so a
 * dev container window's is always null.
 */
export async function windowState(name: string): Promise<{
  remoteName: string | null;
  remoteAuthority: string | null;
  folders: string[];
  workspaceFile: string | null;
  remoteSshActive: boolean;
  activeTab: {uri: string; preview: boolean} | null;
}> {
  const deadline = Date.now() + WAIT_MILLISECONDS;
  for (;;) {
    const last = await reportedState(name);
    const state = {
      remoteName: last?.remoteName ?? null,
      remoteAuthority: last?.remoteAuthority ?? null,
      folders: last?.folders ?? [],
      workspaceFile: last?.workspaceFile ?? null,
      remoteSshActive: last?.remoteSshActive ?? false,
      activeTab: last?.activeTab ?? null,
    };
    if (
      state.remoteName !== 'ssh-remote' ||
      state.remoteAuthority !== null ||
      Date.now() > deadline
    ) {
      return state;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

/** Whether window `name`'s Remote - SSH extension is active, as its `state` reports it now. */
export async function remoteSshActive(name: string): Promise<boolean> {
  return (await reportedState(name))?.remoteSshActive ?? false;
}

/**
 * A window's state without `remoteSshActive`, which changes when the extension activates; for rows that compare what
 * a window shows of itself before and after something that may activate it.
 */
export function withoutActivity(state: {
  remoteName: string | null;
  remoteAuthority: string | null;
  folders: string[];
}): {
  remoteName: string | null;
  remoteAuthority: string | null;
  folders: string[];
} {
  return {
    remoteName: state.remoteName,
    remoteAuthority: state.remoteAuthority,
    folders: state.folders,
  };
}

/** The file of window `name`'s active text editor as it reports now, in the form the harness writes a path, or `null` when it has none. */
export async function activeEditorOf(name: string): Promise<string | null> {
  const file = (await reportedState(name))?.activeEditor;
  return file === undefined || file === null ? null : harnessFolderOf(file);
}

/**
 * The path on the host of the file of window `name`'s active text editor as it reports now, or `null` when it has none.
 * The window reports the file's fsPath, which is written with the client's separator, so a remote file reads
 * `\home\harness\…` on a Windows client; its `/` form is the host's path on every client.
 */
export async function activeHostFileOf(name: string): Promise<string | null> {
  const file = (await reportedState(name))?.activeEditor;
  return file === undefined || file === null ? null : posixPath(file);
}

/** Whether window `name`'s workspace is trusted, as it reports now; it does not wait for the window's connect. */
export async function isTrusted(name: string): Promise<boolean | undefined> {
  return (await reportedState(name))?.trusted;
}

/** Polls until window `name` reports the trust `wanted`, for up to 10 s, and gives what the window last reported. */
export async function trustSettled(
  name: string,
  wanted: boolean,
): Promise<boolean | undefined> {
  const deadline = Date.now() + 10_000;
  let trusted = await isTrusted(name);
  while (trusted !== wanted && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    trusted = await isTrusted(name);
  }
  return trusted;
}

/** The output of `program` run with the run's agent, or its exit status when it fails. */
async function withAgent(
  program: string,
  programArguments: readonly string[],
): Promise<{status: number; stdout: string}> {
  try {
    const {stdout} = await execFileAsync(program, [...programArguments], {
      env: {
        ...process.env,
        SSH_AUTH_SOCK: variable('HARNESS_AGENT_SOCKET'),
        SSH_ASKPASS: askpassFileOf(variable('HARNESS_RUN_FOLDER')),
        SSH_ASKPASS_REQUIRE: 'force',
        DISPLAY: '',
      },
    });
    return {status: 0, stdout};
  } catch (caught) {
    const failure = caught as {code?: unknown; stdout?: unknown};
    return {
      status: typeof failure.code === 'number' ? failure.code : -1,
      stdout: typeof failure.stdout === 'string' ? failure.stdout : '',
    };
  }
}

/** The SHA256 fingerprint of a key file, as `ssh-keygen -l` and `ssh-add -l` print it. */
export async function fingerprintOf(file: string): Promise<string> {
  const {stdout} = await execFileAsync('ssh-keygen', ['-l', '-f', file]);
  return stdout.split(' ')[1] ?? '';
}

/** Makes a new ed25519 key pair without a passphrase at `file` and `file.pub`. */
export async function newKeyPair(file: string): Promise<void> {
  await execFileAsync('ssh-keygen', [
    '-q',
    '-t',
    'ed25519',
    '-N',
    '',
    '-f',
    file,
  ]);
}

/** The fingerprints of the keys the run's agent holds; none when it holds none. */
export async function agentKeys(): Promise<string[]> {
  const listed = await withAgent('ssh-add', ['-l']);
  return listed.status === 0
    ? listed.stdout
        .split('\n')
        .filter(line => line !== '')
        .map(line => line.split(' ')[1] ?? '')
    : [];
}

/**
 * Adds a key file to the run's agent, with the confirm constraint when asked; a passphrase key's passphrase comes from
 * `HARNESS_PASSPHRASE_FILE` through the run's askpass script. Fails naming the file when ssh-add does.
 */
export async function agentAdd(
  file: string,
  options: {confirm: boolean},
): Promise<void> {
  const added = await withAgent('ssh-add', [
    ...(options.confirm ? ['-c'] : []),
    file,
  ]);
  if (added.status !== 0) {
    throw new Error(
      `ssh-add ${file} failed with status ${String(added.status)}`,
    );
  }
}

/** Removes every key from the run's agent. */
export async function agentClear(): Promise<void> {
  await withAgent('ssh-add', ['-D']);
}

/**
 * The process ids of the connection helpers of this run's extensions folder: by `pgrep -f`, and on Windows, which has
 * none, from the client's process list (athena's ruling on #5197, Q5).
 */
export async function connectionHelpers(): Promise<number[]> {
  if (process.platform === 'win32') {
    return idsHoldingInOrder(
      clientProcesses(),
      [`${variable('HARNESS_RUN_FOLDER')}/extensions/`, 'connection-helper'],
      process.pid,
    );
  }
  try {
    const {stdout} = await execFileAsync('pgrep', [
      '-f',
      `${variable('HARNESS_RUN_FOLDER')}/extensions/.*connection-helper`,
    ]);
    return processIdsOf(stdout);
  } catch {
    return [];
  }
}

/** The ids of the `ssh` processes whose parent is `helperId`: by `pgrep`, and on Windows from the client's process list. */
export async function sshChildren(helperId: number): Promise<number[]> {
  if (process.platform === 'win32') {
    return sshProcessesOf(helperId).map(each => Number(each.processId));
  }
  try {
    const {stdout} = await execFileAsync('pgrep', [
      '-P',
      String(helperId),
      '-x',
      'ssh',
    ]);
    return processIdsOf(stdout);
  } catch {
    return [];
  }
}

/** The `ssh` processes of the client's process list whose parent is `helperId`. */
function sshProcessesOf(helperId: number): HostProcess[] {
  return clientProcesses().filter(
    each =>
      each.parentId === String(helperId) &&
      runsProgram(commandArgumentsOf(each.commandLine)[0] ?? '', 'ssh'),
  );
}

/**
 * The argv of each `ssh` process whose parent is one of the run's connection helpers, as lists of strings, read from
 * `/proc/<pid>/cmdline`, and on Windows split from the command lines of the client's process list. Call it while a
 * connect runs and repeat it, since each process is as brief as its connect: a caller that notes the distinct lists it
 * sees over the connect sees what `ssh` was started with. The argv holds no secret, by the register rule.
 */
export async function sshArguments(): Promise<string[][]> {
  if (process.platform === 'win32') {
    const helpers = await connectionHelpers();
    return helpers.flatMap(helperId =>
      sshProcessesOf(helperId).map(each =>
        commandArgumentsOf(each.commandLine),
      ),
    );
  }
  const commands: string[][] = [];
  for (const helperId of await connectionHelpers()) {
    for (const processId of await sshChildren(helperId)) {
      let bytes: string;
      try {
        bytes = readFileSync(`/proc/${String(processId)}/cmdline`, 'utf8');
      } catch {
        // The process ended between the listing and the read.
        continue;
      }
      const argv = bytes.split('\0').filter(part => part !== '');
      if (argv[0] === 'ssh') {
        commands.push(argv);
      }
    }
  }
  return commands;
}

/** Polls `check` every 100 ms until it holds; it fails naming `description` after `milliseconds`. */
export async function waitFor(
  description: string,
  check: () => boolean | Promise<boolean>,
  milliseconds: number,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    let notYet = '';
    try {
      if (await runWithinWait(check)) {
        return;
      }
    } catch (caught) {
      // A check that throws an error carrying `notYet` says it cannot tell yet (a read that found a writer in the middle of
      // its write): that is the check not holding, not the wait ending.
      if ((caught as {notYet?: unknown} | null)?.notYet !== true) {
        throw caught;
      }
      notYet = (caught as Error).message;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for ${description}${notYet === '' ? '' : ` (the last check could not tell: ${notYet})`}`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** Has window `name` run Kill Local Connection Server For Host..., whose host pick is already in the script. */
export function kill(name: string): Promise<void> {
  return inWindow(name, 'opensshremotes.cleanLocalServer');
}

/** The launch's user settings file, the one the editor reads. */
export function userSettingsFile(): string {
  return path.join(variable('HARNESS_USER_DATA'), 'User/settings.json');
}

/** The bytes of the launch's user settings file, or nothing when it has none. */
export function readUserSettings(): string | undefined {
  const file = userSettingsFile();
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/** What the launch's user settings hold under `key`, or nothing when they hold none, for a row that changes the setting to put it back. */
export function launchSetting(key: string): unknown {
  const text = readUserSettings();
  return text === undefined
    ? undefined
    : (JSON.parse(text) as Record<string, unknown>)[key];
}

/** The user settings keys a row has written or restored over, which a settle waits on the window to read as the file holds them now. */
const touchedKeys = new Set<string>();

/** The last key `userSettings` wrote, which a read-back that finds its window stopped names, so a window that keeps stopping after a write shows. */
let lastSettingWritten: string | undefined;

/** When `userSettings` last wrote, in milliseconds: the logs a stopped window's read-back prints start there. */
let lastSettingWrittenAt = 0;

/** Puts the launch's user settings file back to the bytes `readUserSettings` gave, or removes it when it had none. */
export function restoreUserSettings(bytes: string | undefined): void {
  const before = readUserSettings();
  if (before !== undefined) {
    for (const key of Object.keys(JSON.parse(before) as object)) {
      touchedKeys.add(key);
    }
  }
  if (bytes === undefined) {
    rmSync(userSettingsFile(), {force: true});
  } else {
    writeFileSync(userSettingsFile(), bytes);
  }
}

/** How a write of {@link userSettings} is confirmed: `window` (the default) waits until the local window reads each key as written; `file` is for a key shown to be unreadable there, and its comment says why: it shows only that a value is there, so it is for adding or removing a key, never for changing one that is already set. */
export interface UserSettingsOptions {
  readBack?: 'window' | 'file';
}

/**
 * The window whose agent answers for the user's settings, which every window reads from the same file: `local` while
 * it is open, and otherwise the first open window with no remote (the launch's reloaded local window has another name,
 * and the old one's agent no longer answers), or any open window.
 */
function settingsWindow(): string {
  if (isOpen('local')) {
    return 'local';
  }
  const open = windowNames().filter(isOpen);
  const withoutRemote = open.find(
    name =>
      windowEvents(name)
        .filter(each => each.event === 'state')
        .at(-1)?.remoteAuthority === null,
  );
  return withoutRemote ?? open[0] ?? 'local';
}

/** A value as text with the keys of its objects in order, so that two values compare as their JSON does whatever order they were written in. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    return `{${Object.entries(value)
      .sort(([first], [second]) => (first < second ? -1 : 1))
      .map(([key, each]) => `${JSON.stringify(key)}:${canonicalJson(each)}`)
      .join(',')}}`;
  }
  return value === undefined ? 'undefined' : JSON.stringify(value);
}

/** Resolves once window `name` is no longer open, or as soon as `over` says the wait is no longer needed; checked every 100 ms. */
async function untilStopped(name: string, over: () => boolean): Promise<void> {
  while (!over() && isOpen(name)) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/** How many lines of each log a stopped window's read-back prints. */
const STOPPED_WINDOW_LOG_LINES = 80;

/**
 * The tails of the extension host's log and the editor's main-process log since `since`, redacted and bounded as every
 * log tail in a failure is, for a read-back that found its window stopped: the logs say why an extension host ended.
 * A log that is not there or cannot be read is told as such.
 */
export function stoppedWindowLogs(
  extensionHostLog: string | undefined,
  mainLog: string | undefined,
  since: number,
): string {
  function tail(file: string | undefined): string {
    return (
      logTailSince(file, since, STOPPED_WINDOW_LOG_LINES) ?? 'not readable'
    );
  }
  return `extension host log since the write: ${tail(extensionHostLog)}; main log since the write: ${tail(mainLog)}`;
}

/** What `readUnlessStopped` needs: the window asked, the setting read, the last one written, and the window's own ways. */
interface ReadUnlessStopped {
  window: string;
  key: string;
  /** The last setting a row wrote, or none. */
  lastWritten: string | undefined;
  /** One ask of the window for the user's value of the setting. */
  readOnce(): Promise<unknown>;
  /** Resolves once the window is no longer open, or as soon as `over` says the wait is no longer needed. */
  stopped(over: () => boolean): Promise<void>;
  /** The logs the stopped window's cause is read from, as one text, to print after the line. */
  logs(): string;
  /** Where the line that says a window stopped goes. */
  report(line: string): void;
}

/**
 * The user's value of a setting as the window answers it, or none when the window stopped before it answered: its
 * extension host can end under the ask, which then is never taken, and the next check asks the window that is open
 * then. Saying so keeps a deactivation that recurs from hiding behind a row that passes.
 */
export async function readUnlessStopped(
  request: ReadUnlessStopped,
): Promise<{found: unknown} | undefined> {
  let answered = false;
  const reading = request.readOnce().then(
    found => ({found}),
    (caught: unknown) => {
      if (caught instanceof AgentStoppedError) {
        return undefined;
      }
      throw caught;
    },
  );
  let outcome: {found: unknown} | undefined;
  try {
    outcome = await Promise.race([
      reading,
      request.stopped(() => answered).then(() => undefined),
    ]);
  } finally {
    // Whatever ended the wait, the poll of the window's state ends with it.
    answered = true;
  }
  if (outcome === undefined) {
    let logs: string;
    try {
      logs = request.logs();
    } catch (failed) {
      logs = `logs not gathered: ${String(failed)}`;
    }
    request.report(
      `window ${request.window} stopped before it answered the read of ${request.key}; the last setting written before it: ${request.lastWritten ?? 'none'}; asking the window that is open next; ${logs}\n`,
    );
    reading.catch(() => undefined);
  }
  return outcome;
}

/**
 * Waits, up to 30 s, until the local window reads the user setting `key` as written. With `window` (the default) that
 * is its own value (as none for `undefined`), in canonical JSON; with `file`, for a key shown to be unreadable that way,
 * only that the user's settings hold a value for it (or none for `undefined`) as the window reads them. The failure
 * names the key, the value written and, for `window`, the value read.
 */
async function readBackOfSetting(
  key: string,
  value: unknown,
  readBack: 'window' | 'file',
): Promise<void> {
  let read: unknown;
  const nudge = settingsNudgeOf(
    {
      platform: process.platform,
      now: Date.now,
      touch: () => {
        touchedFile(userSettingsFile(), {
          exists: existsSync,
          setTimes: utimesSync,
          now: () => new Date(),
        });
      },
      report: line => process.stderr.write(line),
    },
    key,
  );
  try {
    await waitFor(
      `the local window to read ${key} as ${canonicalJson(value)}${readBack === 'file' ? ' (in the user settings)' : ''}`,
      pollingWithNudge(async () => {
        if (value === undefined || readBack === 'file') {
          return (
            (await userScopeHolds(settingsWindow(), key)) ===
            (value !== undefined)
          );
        }
        // The user's own value, not `get`'s: for an object setting with defaults the merged value never equals what was written.
        const asked = settingsWindow();
        if (!isOpen(asked)) {
          return false;
        }
        const outcome = await readUnlessStopped({
          window: asked,
          key,
          lastWritten: lastSettingWritten,
          readOnce: () => userValueOnce(asked, key),
          logs: () =>
            stoppedWindowLogs(
              extensionHostLogFile(asked),
              mainProcessLogFile(),
              lastSettingWrittenAt,
            ),
          stopped: over => untilStopped(asked, over),
          report: line => process.stderr.write(line),
        });
        if (outcome === undefined) {
          return false;
        }
        read = outcome.found;
        return canonicalJson(read) === canonicalJson(value);
      }, nudge),
      30_000,
    );
  } catch (caught) {
    const facts =
      readBack === 'window'
        ? `; facts: ${await readBackFacts(key, value).catch((failed: unknown) => `not gathered: ${String(failed)}`)}`
        : '';
    throw new Error(
      `${caught instanceof Error ? caught.message : 'the wait failed'}; the value written: ${canonicalJson(value)}${readBack === 'file' ? '' : `; the value read: ${canonicalJson(read)}`}${facts}`,
      {cause: caught},
    );
  }
}

/** What `read` gives within `milliseconds`, or a text saying it gave nothing: a window that does not answer must not hold up the facts of a failure. */
async function answeredWithin(
  read: Promise<unknown>,
  milliseconds: number,
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<string>(resolve => {
    timer = setTimeout(() => {
      resolve(`no answer in ${String(milliseconds)} ms`);
    }, milliseconds);
  });
  try {
    return await Promise.race([
      read.catch((failed: unknown) => `failed: ${String(failed)}`),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What tells the readings of a timed-out read-back apart: the window that answered, what each open window reads as the
 * user's value of `key` (a window other than the answering one that reads `value` means the choice of window), the
 * settings file's own text, and whether the answering window reads `value` once the file is rewritten with the same
 * bytes, and when (a window that then reads it had missed the file's change). The facts are gathered after the 30 s,
 * bounded, so the failure comes at most about 40 s later.
 */
async function readBackFacts(key: string, value: unknown): Promise<string> {
  const file = userSettingsFile();
  const text = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
  const answering = settingsWindow();
  const windows: Record<string, unknown> = {};
  for (const name of windowNames().filter(isOpen)) {
    const state = windowEvents(name)
      .filter(each => each.event === 'state')
      .at(-1);
    windows[name] = {
      remoteAuthority: state?.remoteAuthority ?? null,
      userValue: await answeredWithin(userValueIn(name, key), 5000),
    };
  }
  let rewriteReadAfterMilliseconds: number | string = 'not within 10 s';
  if (text !== undefined) {
    writeFileSync(file, text);
    const began = Date.now();
    try {
      await waitFor(
        `${answering} to read ${key} after the file was rewritten`,
        async () =>
          canonicalJson(await userValueIn(answering, key)) ===
          canonicalJson(value),
        10_000,
      );
      rewriteReadAfterMilliseconds = Date.now() - began;
    } catch {
      // The text above says it did not read it.
    }
  }
  return JSON.stringify({
    answering,
    windows,
    file: text,
    rewriteReadAfterMilliseconds,
  });
}

/**
 * Waits, up to 30 s a key, until the local window reads as its user value, for each key a row has written or restored
 * over, what the file holds now (none for a key it lacks): the wait that follows a `restoreUserSettings`, whose rewrite
 * the editor picks up later than the next command may run.
 */
async function settledOnFile(): Promise<void> {
  const file = userSettingsFile();
  const held = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
    : {};
  for (const key of touchedKeys) {
    await readBackOfSetting(key, held[key], 'window');
  }
}

/**
 * Rewrites the launch's user settings with `change` applied to them, and waits until the local window reads each changed
 * key back as written (30 s a key, 100 ms apart), instead of a sleep the editor may outlast on a loaded machine. A call
 * made before the local window's agent has activated waits for it first, as a command to the window does. An empty
 * `change` waits until the window reads the file as it is now, which is what a row that restored the settings needs.
 */
export async function userSettings(
  change: Readonly<Record<string, unknown>>,
  options: UserSettingsOptions = {},
): Promise<void> {
  const file = userSettingsFile();
  const current = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)
    : {};
  if (options.readBack === 'file') {
    for (const [key, value] of Object.entries(change)) {
      // Presence says nothing of a change from one value to another: the old one already holds.
      if (
        value !== undefined &&
        key in current &&
        canonicalJson(current[key]) !== canonicalJson(value)
      ) {
        throw new Error(
          `userSettings with readBack 'file' cannot show that ${key} changed from ${canonicalJson(current[key])} to ${canonicalJson(value)}: it shows only that a value is there, so use the default read-back`,
        );
      }
    }
  }
  writeFileSync(file, JSON.stringify({...current, ...change}, null, 2));
  for (const key of Object.keys(change)) {
    touchedKeys.add(key);
    lastSettingWritten = key;
    lastSettingWrittenAt = Date.now();
  }
  await waitUntil('window local to activate its agent', () =>
    windowEvents('local').some(each => each.event === 'activated'),
  );
  if (Object.keys(change).length === 0) {
    await settledOnFile();
    return;
  }
  for (const [key, value] of Object.entries(change)) {
    await readBackOfSetting(key, value, options.readBack ?? 'window');
  }
}

/** What window `name` found of its terminals when asked for the active one's buffer. */
export interface TerminalFacts {
  /** The buffer of the active terminal; empty for none, and null when a step did not finish. */
  text: string | null;
  /** The names of the window's terminals. */
  terminals: string[];
  /** The name of the active terminal, or null for none. */
  active: string | null;
  /** The step that did not finish in 10 s, when one did not. */
  stuck: string | undefined;
}

/**
 * The names of window `name`'s terminals and the active one's, and the active one's whole buffer, scrollback included:
 * the agent focuses the terminal, selects all of it and copies it, and reports the clipboard's text. A window with no
 * active terminal answers at once with no text, and a step that does not finish in 10 s is named.
 */
export async function terminalFacts(name: string): Promise<TerminalFacts> {
  const event = await readOnlyReport(
    name,
    'terminalBuffer',
    'acceptance.agent.terminalBuffer',
  );
  return {
    text: event?.text ?? null,
    terminals: event?.terminals ?? [],
    active: event?.active ?? null,
    stuck: event?.stuck,
  };
}

/** The whole buffer of window `name`'s active terminal, scrollback included; empty when it has none. */
export async function terminalBuffer(name: string): Promise<string> {
  return (await terminalFacts(name)).text ?? '';
}

/** The folders and workspaces of the editor's Open Recent list, as window `name` reads them from the main process. */
export async function recentlyOpenedIn(name: string): Promise<RecentEntry[]> {
  return (
    (
      await readOnlyReport(
        name,
        'recentlyOpened',
        'acceptance.agent.recentlyOpened',
      )
    )?.recent ?? []
  );
}

/** The value window `name` reads for the setting `settingId`, or null when it reads none. */
export async function settingIn(
  name: string,
  settingId: string,
): Promise<unknown> {
  return (
    await readOnlyReport(name, 'setting', 'acceptance.agent.setting', settingId)
  )?.value;
}

/**
 * Has window `name` start the launch configuration `configurationName` of its workspace folder number `folderIndex`, as
 * the Run and Debug view does when the user picks it by name, and gives whether the editor started the session. The
 * start is not asked again: a second session would be another start.
 */
export async function startDebuggingIn(
  name: string,
  folderIndex: number,
  configurationName: string,
): Promise<boolean> {
  return (
    (
      await reported(
        name,
        'debugStarted',
        'acceptance.agent.startDebugging',
        folderIndex,
        configurationName,
      )
    )?.started === true
  );
}

/** The names of the `launch` configurations each workspace folder of window `name` holds, as the window's configuration has them now. */
export async function launchConfigurationsIn(
  name: string,
): Promise<Array<{folder: string; names: Array<string | null>}>> {
  return (
    (
      await readOnlyReport(
        name,
        'launch',
        'acceptance.agent.launchConfigurations',
      )
    )?.launchConfigurations ?? []
  );
}

/** The whole `inspect` of the setting `settingId` in window `name`: the value of every scope the window knows, null when it reports none. */
export async function inspectedIn(
  name: string,
  settingId: string,
): Promise<unknown> {
  return (
    (
      await readOnlyReport(
        name,
        'setting',
        'acceptance.agent.setting',
        settingId,
      )
    )?.inspected ?? null
  );
}

/** Whether the user's settings, as window `name` reads them, hold a value for the setting `settingId`; a key holding `null` reads as none, so the settings file is what tells it from a removed key. */
export async function userScopeHolds(
  name: string,
  settingId: string,
): Promise<boolean> {
  return (
    (
      await readOnlyReport(
        name,
        'setting',
        'acceptance.agent.setting',
        settingId,
      )
    )?.inUserScope === true
  );
}

/** As `userValueIn`, for one ask: a window that stopped under it fails the ask, for the caller to ask another. */
async function userValueOnce(
  name: string,
  settingId: string,
): Promise<unknown> {
  return (
    (await reported(name, 'setting', 'acceptance.agent.setting', settingId))
      ?.userValue ?? null
  );
}

/** The value the user's settings hold for the setting `settingId`, as window `name` reads it: the user's own, not merged with the setting's default; null for none. */
async function userValueIn(name: string, settingId: string): Promise<unknown> {
  return (
    (
      await readOnlyReport(
        name,
        'setting',
        'acceptance.agent.setting',
        settingId,
      )
    )?.userValue ?? null
  );
}

/**
 * Sets the user setting from the local window, or removes it for `undefined`: the editor's command of the write, with
 * no wait for a window's read.
 */
export async function writeSetting(
  settingId: string,
  value: unknown,
): Promise<void> {
  if (value === undefined) {
    await inWindow('local', 'acceptance.agent.removeSetting', settingId);
  } else {
    await inWindow('local', 'acceptance.agent.updateSetting', settingId, value);
  }
}

/**
 * Whether window `name` reads the user setting `settingId` as the write of `value` left it, by the `readsSetting` form
 * of what `settingIn` reports and what the user scope holds.
 */
async function windowReadsSetting(
  name: string,
  settingId: string,
  value: unknown,
): Promise<boolean> {
  return readsSetting(
    await settingIn(name, settingId),
    await userScopeHolds(name, settingId),
    value,
  );
}

/**
 * Sets the user setting from the local window, or removes it for `undefined`, and waits until `window` reads the
 * result: `undefined` would reach the agent as `null`, which the editor writes as a key with `null`, not as no key.
 */
export async function writeUserSetting(
  settingId: string,
  value: unknown,
  window: string,
  milliseconds: number,
): Promise<void> {
  try {
    await writeSetting(settingId, value);
    await waitFor(
      `${window} to read ${settingId} ${
        value === undefined ? 'removed' : `as ${JSON.stringify(value)}`
      }`,
      async () => windowReadsSetting(window, settingId, value),
      milliseconds,
    );
  } catch (caught) {
    // What the window reads and what the file holds when the wait ends tell a late read from a write that did not land.
    const read = JSON.stringify(
      await settingIn(window, settingId).catch(() => 'unreadable'),
    );
    const inUserScope = await userScopeHolds(window, settingId).catch(
      () => 'unreadable',
    );
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; ${window} reads ${read}, in the user scope: ${String(inUserScope)}; the user settings file holds ${JSON.stringify(readUserSettings())}`,
      {cause: caught},
    );
  }
}

/** The default window `name` has for the setting `settingId`, the one its Settings editor shows, or null for none. */
export async function settingDefaultIn(
  name: string,
  settingId: string,
): Promise<unknown> {
  return (
    await readOnlyReport(name, 'setting', 'acceptance.agent.setting', settingId)
  )?.defaultValue;
}

/** The ports window `name` forwards, as the editor lists them; a forward of the SSH configuration is not among them. */
export async function tunnelsOf(name: string): Promise<ForwardedTunnel[]> {
  return (
    (await readOnlyReport(name, 'tunnels', 'acceptance.agent.tunnels'))
      ?.tunnels ?? []
  );
}

/** The surfaces of the record that are messages to the user. */
const MESSAGE_SURFACES = ['notice', 'failureDialog', 'pick', 'maskedInput'];

/** The `Host` names of the run's ssh_config with no `*`, `?` or `!`, in file order. */
export function hostAliases(): string[] {
  return readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8')
    .split('\n')
    .filter(line => /^\s*Host\s/i.test(line))
    .flatMap(line => line.trim().split(/\s+/).slice(1))
    .filter(word => !/[*?!]/.test(word));
}

/** Whether window `name` is open: its agent activated more often than it deactivated. */
export function isOpen(name: string): boolean {
  const events = windowEvents(name).map(each => each.event);
  return (
    events.filter(event => event === 'activated').length >
    events.filter(event => event === 'deactivated').length
  );
}

/** The messages the record gained since `mark` lines: the lines of the surfaces that speak to the user. */
export function messagesSince(mark: number): string[] {
  return recordLines()
    .slice(mark)
    .filter(line => MESSAGE_SURFACES.includes(line.surface))
    .map(line => `${line.window}: ${line.surface}: ${line.question}`);
}

/**
 * Whether window `name`, opened in the home of `user` (harness by default), is connected: it is on the remote and a
 * file it writes reaches the host.
 */
export async function connected(
  name: string,
  user = 'harness',
): Promise<boolean> {
  try {
    const state = await windowState(name);
    await inWindow(name, 'acceptance.agent.writeFile', 'probe.txt', name);
    return (
      state.remoteName === 'ssh-remote' &&
      (await onHostAs(user, 'cat', `/home/${user}/${name}/probe.txt`)) === name
    );
  } catch {
    return false;
  }
}

/** Waits until window `name`, opened in the home of `user` (harness by default), is connected, for up to `milliseconds`. */
export async function connectedWithin(
  name: string,
  milliseconds: number,
  user = 'harness',
): Promise<void> {
  try {
    await waitFor(
      `${name} to be connected`,
      () => connected(name, user),
      milliseconds,
    );
  } catch (caught) {
    throw await explainedFailure(caught, () => connectDiagnosis(name));
  }
}

/** What the host and this machine hold, and what window `name` recorded of its own connect, for a failure to carry. */
export async function connectDiagnosis(name: string): Promise<string> {
  return `${await connectState()}\n${ownConnectOf(name)}`;
}

/**
 * Waits until window `name`, which has no folder, is connected through authority `alias`, for up to `milliseconds`: it
 * writes a file through its remote file system, at a full URI, and the file reaches the host of `user`. A window with a
 * folder is {@link connectedWithin}'s: the agent has nowhere to write a relative file in a window without one.
 */
export async function connectedEmpty(
  name: string,
  alias: string,
  milliseconds: number,
  user = 'harness',
): Promise<void> {
  const probe = emptyProbe(name, alias, user);
  const token = `${name}-${String(Date.now())}`;
  await onHostAs(user, 'mkdir', '-p', probe.folder);
  try {
    await waitFor(
      `${name} to be connected`,
      async () => {
        try {
          await inWindow(name, 'acceptance.agent.writeFile', probe.uri, token);
          return (await onHostAs(user, 'cat', probe.file)) === token;
        } catch {
          return false;
        }
      },
      milliseconds,
    );
  } catch (caught) {
    throw await explainedFailure(
      caught,
      async () => `${await connectState()}\n${ownConnectOf(name)}`,
    );
  }
}

/** The newest Remote - SSH log below the extension host folder `folder`: a reload of the window starts a new one. */
function newestSshLog(folder: string): string[] {
  const logs = readdirSync(folder, {recursive: true, encoding: 'utf8'})
    .filter(file => file.endsWith('-Remote - SSH.log'))
    .map(file => path.join(folder, file))
    .sort((left, right) => statSync(left).mtimeMs - statSync(right).mtimeMs);
  const newest = logs.at(-1);
  return newest === undefined
    ? []
    : readFileSync(newest, 'utf8')
        .split('\n')
        .filter(line => line !== '');
}

/** When window `name`'s agent activated and deactivated: an extension host that started again shows as a second activation. */
export function agentLife(name: string): Array<{event: string; time: number}> {
  return windowEvents(name)
    .filter(each => each.event === 'activated' || each.event === 'deactivated')
    .map(each => ({event: each.event, time: each.time}));
}

/** The lines of window `name`'s own renderer log, in the window's folder of the editor's logs, which its agent's log folder names. */
export function rendererLines(name: string): string[] {
  const logFolder = windowEvents(name)
    .filter(each => each.event === 'activated')
    .at(-1)?.logFolder;
  const folder =
    logFolder === undefined ? undefined : windowFolderOf(logFolder);
  if (folder === undefined) {
    throw new Error(
      `the agent of ${name} gave no window folder of the editor's logs: ${String(logFolder)}`,
    );
  }
  return readFileSync(path.join(folder, 'renderer.log'), 'utf8').split('\n');
}

/**
 * What window `name` left of its own connect, which the launch's connection log mixes with the other windows' lines:
 * the questions and the progress it recorded, with their times, and the last lines of its own Remote - SSH log.
 */
function ownConnectOf(name: string): string {
  const recorded = section(`what ${name} recorded`, () =>
    recordLines(undefined, name)
      .slice(-20)
      .map(
        line =>
          `[${new Date(line.time).toISOString().slice(11, 23)}] ${line.surface}: ${line.question} (${line.answer})`,
      )
      .join('\n'),
  );
  const sshLog = section(`the last lines of ${name}'s Remote - SSH log`, () => {
    const logFolder = windowEvents(name)
      .filter(each => each.event === 'activated')
      .at(-1)?.logFolder;
    return logFolder === undefined
      ? '(no log folder: the window did not activate its agent)'
      : newestSshLog(path.dirname(logFolder)).slice(-40).join('\n');
  });
  return `${recorded}\n${sshLog}`;
}

/** What the host and this machine hold when a window did not connect: the host's listeners and server processes, the last lines of its sshd's log, this machine's listeners, and the last lines of the launch's connection log with the time of each. */
async function connectState(): Promise<string> {
  function read(
    what: Promise<{stdout: string; stderr: string}>,
  ): Promise<string> {
    return what.then(
      done => `${done.stdout}${done.stderr}`.trim(),
      (caught: unknown) => `(unreadable: ${String(caught)})`,
    );
  }
  const [listening, sshdLog, here] = await Promise.all([
    read(
      execFileAsync('docker', [
        'exec',
        variable('HARNESS_CONTAINER'),
        'sh',
        '-c',
        'netstat -ltn 2>&1; ps -o pid,user,args 2>&1 | grep -E "server|sshd" | grep -v grep',
      ]),
    ),
    read(
      execFileAsync('docker', [
        'logs',
        '--tail',
        '30',
        variable('HARNESS_CONTAINER'),
      ]),
    ),
    Promise.resolve(socketsReadout(socket => socket.state === 'listen')),
  ]);
  const connect = connectionLog({withTimes: true}).slice(-40).join('\n');
  return `the host's listeners and processes:\n${listening}\nthe last lines of the host's sshd log:\n${sshdLog}\nthis machine's listeners:\n${here}\nthe last lines of the launch's connection log:\n${connect}`;
}

/** Waits until no connection helper of the run runs, for up to `milliseconds`. */
export function noHelperWithin(milliseconds: number): Promise<void> {
  return waitFor(
    'no connection helper to run',
    async () => (await connectionHelpers()).length === 0,
    milliseconds,
  );
}

/** Whether the process `processId` runs. */
export function runs(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until none of `processIds` runs, for up to `milliseconds`. */
export function goneWithin(
  processIds: readonly number[],
  milliseconds: number,
): Promise<void> {
  return waitFor(
    `${processIds.join(', ')} to end`,
    () => processIds.every(processId => !runs(processId)),
    milliseconds,
  );
}

/** Waits until a connection helper other than those in `known` runs, for up to `milliseconds`. */
export function newHelperWithin(
  known: readonly number[],
  milliseconds: number,
): Promise<void> {
  return waitFor(
    'a new connection helper',
    async () =>
      (await connectionHelpers()).some(processId => !known.includes(processId)),
    milliseconds,
  );
}

/** One scripted answer of the host pick of window `window`. */
export function hostAnswer(
  window: string,
  answer: 'dismiss' | {label: string} | {typed: string},
) {
  return {
    surface: 'hostPick',
    match: 'Select configured SSH host',
    answer,
    window,
  } as const;
}

/** The exit status of the client's `ssh` with the run's ssh_config and `parameters`. */
async function sshStatus(parameters: readonly string[]): Promise<number> {
  try {
    await execFileAsync('ssh', [
      '-F',
      variable('HARNESS_SSH_CONFIG'),
      ...parameters,
    ]);
    return 0;
  } catch (caught) {
    return (caught as {code?: number}).code ?? 1;
  }
}

/**
 * Whether the ControlMaster of `alias` runs and answers `-O check`. The control command is given `ControlMaster=no`:
 * OpenSSH's mux client ignores `-O` for the `yes` and `ask` modes and logs in afresh.
 */
export async function masterCheck(alias: string): Promise<boolean> {
  return (
    (await sshStatus(['-o', 'ControlMaster=no', '-O', 'check', alias])) === 0
  );
}

/** Ends the ControlMaster of `alias`, if one runs. */
export async function masterExit(alias: string): Promise<void> {
  await sshStatus(['-o', 'ControlMaster=no', '-O', 'exit', alias]);
}

/** Whether a login to `alias` with no question succeeds, which it does only through a master that runs. */
export async function batchLogin(alias: string): Promise<boolean> {
  return (await sshStatus(['-o', 'BatchMode=yes', alias, 'true'])) === 0;
}

/** The text on the clipboard of the machine, as the agent of window `name` reads it. */
export async function clipboardTextOf(name: string): Promise<string> {
  return (
    (
      await readOnlyReport(
        name,
        'clipboardText',
        'acceptance.agent.clipboardText',
      )
    )?.message ?? ''
  );
}

/** The text of the active text editor of window `name`, or null when it has none. */
export async function activeEditorTextOf(name: string): Promise<string | null> {
  return (
    (
      await readOnlyReport(
        name,
        'editorText',
        'acceptance.agent.activeEditorText',
      )
    )?.message ?? null
  );
}
