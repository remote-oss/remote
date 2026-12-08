/**
 * @fileoverview What the rows of the Issue Reporter share: the core reporter's auxiliary window, found on the editor's
 * debugging port and read through it, the same way the extension-pack rows reach it, and the facts the command leaves
 * in its window, which the rows of card #2488 in the ssh-core and trust suites measure with.
 */

import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {SSH_EXTENSION} from './activation-support.ts';
import {changedKeys, extensionState} from './global-state.ts';
import {
  connectionLog,
  editorVersionOf,
  readUserSettings,
  startInWindow,
  variable,
  waitFor,
} from './harness.ts';
import {
  dispatchAt,
  evaluateAt,
  LONG_READ_MILLISECONDS,
} from './page-protocol.ts';
import type {DebugTarget} from './page-list.ts';
import {sampled} from './sampling.ts';
import {listedTargets, portIn} from './page-list.ts';
import {
  dialogOf,
  notificationCentre,
  notifications,
  pageOf,
  quickPickOf,
  statusBarText,
  type ShownDialog,
} from './renderer.ts';
import {openedUrls} from './web-ui-support.ts';

/** A select of the reporter's form, as the reporter's page reads it. */
interface ReporterSelect {
  id: string;
  value: string;
  selected: string | null;
  options: string[];
}

/** A field of the reporter's form, as the reporter's page reads it. */
interface ReporterField {
  id: string;
  type: string;
  placeholder: string | null;
  value: string;
  checked: boolean | null;
}

/** The reporter's own page as its form reads it. */
export interface ReporterForm {
  title: string;
  text: string;
  selects: ReporterSelect[];
  fields: ReporterField[];
  buttons: string[];
}

/** The targets the editor's debugging port lists now, read from the port file the launch's editor writes. */
export async function editorTargets(): Promise<DebugTarget[]> {
  const port = portIn(
    path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort'),
  );
  if (port === undefined) {
    return [];
  }
  return listedTargets(port);
}

/** The listed targets that are the core reporter's auxiliary window. */
export function reporterTargets(
  targets: readonly DebugTarget[],
): DebugTarget[] {
  return targets.filter(
    target => target.type === 'page' && target.title === 'Issue Reporter',
  );
}

/**
 * The first Issue Reporter target that is new since `sinceIds` — the target ids listed before the command — waiting
 * for it up to `milliseconds`, or undefined when none opens. A reporter that already existed does not answer, so a
 * reporter still open from earlier cannot stop a reader that waits for the command's own reporter.
 */
export async function reporterAppears(
  milliseconds: number,
  sinceIds: readonly string[] = [],
): Promise<DebugTarget | undefined> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const targets = await editorTargets().catch(() => []);
    const reporters = reporterTargets(targets).filter(
      target => !sinceIds.includes(target.id),
    );
    if (reporters.length > 0) {
      return reporters[0];
    }
    if (Date.now() > deadline) {
      return undefined;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
}

/** The reporter's own page as its form reads it: the selects, the fields and the whole visible text. */
const FORM_READ = `(() => {
  const selects = [...document.querySelectorAll('select')].map(select => ({
    id: select.id,
    value: select.value,
    selected: select.options[select.selectedIndex]?.text ?? null,
    options: [...select.options].map(option => option.text),
  }));
  const fields = [...document.querySelectorAll('input, textarea')].map(field => ({
    id: field.id,
    type: field.type,
    placeholder: field.placeholder || null,
    value: field.value,
    checked: field.type === 'checkbox' ? field.checked : null,
  }));
  const buttons = [...document.querySelectorAll('button')].map(button => button.textContent ?? '');
  return {
    title: document.title,
    text: document.body.innerText,
    selects,
    fields,
    buttons,
  };
})()`;

/** Reads the reporter's form at protocol address `address`, or undefined when there is no reporter. */
export async function reporterForm(
  address: string | undefined,
): Promise<ReporterForm | undefined> {
  if (address === undefined) {
    return undefined;
  }
  return evaluateAt<ReporterForm>(
    address,
    'the Issue Reporter window',
    FORM_READ,
    LONG_READ_MILLISECONDS,
  );
}

/** Closes the reporter at protocol address `address`, where the window's own close control does; the failure's text when closing failed. */
async function closeReporter(address: string): Promise<string | undefined> {
  try {
    await evaluateAt(
      address,
      'the Issue Reporter window',
      'window.close(); true',
    );
    return undefined;
  } catch (caught: unknown) {
    return String(caught);
  }
}

/** Closes the reporter the row measured, when it opened one, printing the failure's text when closing failed. */
export async function closeReported(
  address: string | undefined,
): Promise<void> {
  if (address === undefined) {
    return;
  }
  const failure = await closeReporter(address);
  if (failure !== undefined) {
    console.log(`c2488 close the reporter: ${failure}`);
  }
}

/** The repository root, three levels up from this file's directory. */
const REPOSITORY_ROOT = path.join(import.meta.dirname, '..', '..', '..');

/** The manifest's name and version, as the extension's own log names them. */
function manifestOf(): {name: string; version: string} {
  return JSON.parse(
    readFileSync(
      path.join(REPOSITORY_ROOT, 'packages', 'remote-ssh', 'package.json'),
      'utf8',
    ),
  ) as {name: string; version: string};
}

/**
 * The activation header the extension's log holds once the command has activated it in a window where it was not
 * active yet: the level, the editor's own version, the extension's name and version, and the client.
 */
export async function activationHeaderOf(
  windowName: string,
): Promise<string[]> {
  return [
    'Log level: debug',
    `Editor version: ${await editorVersionOf(windowName)}`,
    `${manifestOf().name} ${manifestOf().version}`,
    `Client: ${process.platform} ${process.arch}`,
  ];
}

/**
 * The progress state of every notification toast of the window: the bar of each toast, read in the page as
 * `notificationProgress` in renderer.ts reads it. An empty list answers a window that shows no toast at all.
 */
const TOASTS_PROGRESS = `(() =>
  [...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(item => {
    const bar = item.parentElement?.querySelector('.monaco-progress-container') ?? null;
    const shown = bar !== null && bar.classList.contains('active') && !bar.classList.contains('done');
    return shown ? (bar.classList.contains('infinite') ? 'infinite' : 'discrete') : 'none';
  }))()`;

/** One reading of a window's progress surfaces while the command runs: when it was taken, the toast bars and the status-bar progress text. */
export interface ProgressSample {
  takenAt: number;
  bars: string[];
  statusProgress: string;
}

/** One reading the page recorded: what a {@link ProgressSample} holds, plus the texts of the toasts the window showed at that point. */
export interface ProgressRecordEntry extends ProgressSample {
  toasts: string[];
}

/**
 * Starts reading the progress surfaces of page `page` in window `name` every 100 ms: the bar of every toast, the
 * only place a notification progress shows, and the core status-bar progress text, the entry core adds only while
 * a window progress runs. Start it before the command and stop it when the command's window opens, so a
 * progress that runs and ends while the command works is still read.
 */
export function progressSampler(
  page: string,
  name: string,
): {stop(): Promise<ProgressSample[]>} {
  return sampled(async () => ({
    takenAt: Date.now(),
    bars: await evaluateAt<string[]>(page, name, TOASTS_PROGRESS),
    statusProgress: await statusBarText(name, 'status.progress'),
  }));
}

/** What the samples hold for the log: how many readings there were and the span from the first reading to the last, in milliseconds. */
export function sampleSpan(samples: readonly ProgressSample[]): string {
  const first = samples.at(0);
  const last = samples.at(-1);
  const span =
    first === undefined || last === undefined
      ? 0
      : last.takenAt - first.takenAt;
  return `${String(samples.length)} over ${String(span)} ms`;
}

/** The texts of the notification toasts of the page, as renderer.ts reads them, so the record and the late read compare alike. */
const TOAST_MESSAGES = `[...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].map(each => each.textContent ?? '')`;

/**
 * The page script that starts recording, once, every change of the window's progress surfaces — the status-bar
 * progress text, the texts of the toasts and the toast bars — each as it happens, with the time. A reading that
 * matches the last recording is not recorded again, so the record holds the changes and not every mutation of the
 * page. The toasts go in with the rest: a window that shows no toast at all answers with the toast texts empty in
 * every reading, which tells a window that shows no toasts from one whose toasts the reads miss.
 */
const PROGRESS_WATCH = `(() => {
  if (window.__progressLog === undefined) {
    const log = [];
    window.__progressLog = log;
    const read = () => ({
      statusProgress: (document.getElementById('status.progress')?.textContent ?? '').trim(),
      toasts: ${TOAST_MESSAGES},
      bars: ${TOASTS_PROGRESS},
    });
    const record = () => {
      const reading = read();
      const last = log[log.length - 1];
      const unchanged =
        last !== undefined &&
        last.statusProgress === reading.statusProgress &&
        JSON.stringify(last.toasts) === JSON.stringify(reading.toasts) &&
        JSON.stringify(last.bars) === JSON.stringify(reading.bars);
      if (!unchanged) {
        log.push({takenAt: Date.now(), toasts: reading.toasts, bars: reading.bars, statusProgress: reading.statusProgress});
      }
    };
    new MutationObserver(record).observe(document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    record();
  }
  return window.__progressLog.length;
})()`;

/**
 * Starts recording, in the page of window `name`, every change of its progress surfaces, so a progress that paints
 * and ends between two readings is still read. Gives how many readings the record holds so far: the mark to give
 * {@link progressRecord}. A page that reloads loses its record, so this is called once the page is the one the row
 * reads. Calling it again keeps the record.
 */
export async function watchProgress(
  page: string,
  name: string,
): Promise<number> {
  return evaluateAt<number>(page, name, PROGRESS_WATCH);
}

/** The progress readings window `name` recorded after `mark` of them, as {@link watchProgress} recorded. */
export async function progressRecord(
  page: string,
  name: string,
  mark: number,
): Promise<ProgressRecordEntry[]> {
  return evaluateAt<ProgressRecordEntry[]>(
    page,
    name,
    `(window.__progressLog ?? []).slice(${String(mark)})`,
  );
}

/**
 * The progress the samples hold: the distinct toast-bar states that were not `none`, sorted, and the distinct
 * status-bar progress texts, sorted and joined with newlines. Both empty when no sample showed any progress.
 */
export function progressOf(samples: readonly ProgressSample[]): {
  progress: string[];
  statusProgress: string;
} {
  const bars = new Set<string>();
  const statuses = new Set<string>();
  for (const sample of samples) {
    for (const barState of sample.bars) {
      if (barState !== 'none') {
        bars.add(barState);
      }
    }
    if (sample.statusProgress !== '') {
      statuses.add(sample.statusProgress);
    }
  }
  return {
    progress: [...bars].sort(),
    statusProgress: [...statuses].sort().join('\n'),
  };
}

/**
 * Waits for the run's connection log to go quiet: a connected window's connect flow writes its last lines a moment
 * after the window is ready, and a row that marks the log before they land reads one of them as a line its command
 * wrote. Answers once the log's length has held still for three seconds, or after fifteen, whichever comes first.
 */
export async function logSettles(): Promise<void> {
  const deadline = Date.now() + 15_000;
  let length = -1;
  let quietSince = Date.now();
  for (;;) {
    const count = connectionLog().length;
    if (count !== length) {
      length = count;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= 3_000) {
      return;
    }
    if (Date.now() > deadline) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

/**
 * The bytes of the SSH configuration files the run's extension reads: the run's own config, which every launch's
 * user settings name as `remote.SSH.configFile`, and the system's, each as it is or as absent.
 */
function sshConfigText(): string {
  const user = readFileSync(variable('HARNESS_SSH_CONFIG'), 'utf8');
  const systemFile = '/etc/ssh/ssh_config';
  const system = existsSync(systemFile) ? readFileSync(systemFile, 'utf8') : '';
  return JSON.stringify({user, system});
}

/**
 * The names and the digests of the files under the extension's own global-storage folder; an empty object when the
 * folder does not exist. A top-level listing of `globalStorage` misses a write inside the folder, so the folder is
 * read whole.
 */
function extensionStorageDigest(): Record<string, string> {
  const folder = path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    SSH_EXTENSION,
  );
  const digests: Record<string, string> = {};
  if (!existsSync(folder)) {
    return digests;
  }
  readFolder(folder, '', digests);
  return digests;
}

/** Reads every file under `current` into `digests`, each keyed by its path from the folder, walking directories into it. */
function readFolder(
  current: string,
  prefix: string,
  digests: Record<string, string>,
): void {
  for (const entry of readdirSync(current, {withFileTypes: true})) {
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      readFolder(full, `${prefix}${entry.name}/`, digests);
    } else if (entry.isFile()) {
      digests[`${prefix}${entry.name}`] = createHash('sha256')
        .update(readFileSync(full))
        .digest('hex');
    }
  }
}

/** What the command leaves in the window it ran in, each of the AC-5 and AC-12 clauses' reads. */
export interface ReportIssueFacts {
  reporter: boolean;
  toasts: string[];
  centre: string[];
  dialog: ShownDialog | undefined;
  pick: string[] | null;
  progress: string[];
  statusProgress: string;
  opened: string[];
  logLines: string[];
  storageAdded: string[];
  storageRemoved: string[];
  extensionStorageUnchanged: boolean;
  settingsUnchanged: boolean;
  configUnchanged: boolean;
  stateKeysChanged: string[];
  newTargets: string[];
  titleUnchanged: boolean;
}

/**
 * What the command leaves in window `name`, run once in it: the AC-5 reads (the notices, the progress sampled from
 * before the command until its window opens, the URL and the log since before the command) and the AC-12
 * footprint (the state keys, the settings, the SSH configuration, the extension's own storage folder, the targets
 * and the window's title), each compared before and after, and the reporter's form as it opened. The rows of the ssh-core and the trust suites measure with it under their own label;
 * the reporter is left open, with its address, for the row to read further or to close.
 */
export async function reportIssueFacts(
  name: string,
  label: string,
): Promise<{
  facts: ReportIssueFacts;
  form: ReporterForm | undefined;
  address: string | undefined;
}> {
  const main = await pageOf(name);
  const titleBefore = await evaluateAt<string>(main, name, 'document.title');
  const storage = path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
  );
  const storageBefore = readdirSync(storage)
    .filter(entry => entry !== 'state.vscdb-journal')
    .sort();
  const storageDigestBefore = extensionStorageDigest();
  const settingsBefore = readUserSettings();
  const configBefore = sshConfigText();
  const stateBefore = await extensionState();
  const targetsBefore = (await editorTargets()).map(target => target.id).sort();
  await logSettles();
  const logMark = connectionLog().length;
  await dispatchAt(main, name, [{method: 'Page.bringToFront', params: {}}]);
  await waitFor(
    `the page of ${name} to be visible`,
    async () =>
      (await evaluateAt<string>(main, name, 'document.visibilityState')) ===
      'visible',
    10_000,
  );
  // The record runs from before the command and the sampler beside it: the page records every change of the
  // progress surfaces as it happens, so a progress that paints and ends between two readings is still read.
  const mark = await watchProgress(main, name);
  const sampler = progressSampler(main, name);
  await startInWindow(name, 'opensshremotes.reportIssue');
  const reporter = await reporterAppears(20_000, targetsBefore);
  const samples = await sampler.stop();
  const recorded = await progressRecord(main, name, mark);
  const {progress, statusProgress} = progressOf(recorded);
  const address = reporter?.webSocketDebuggerUrl;
  const form = await reporterForm(address);
  const storageAfter = readdirSync(storage)
    .filter(entry => entry !== 'state.vscdb-journal')
    .sort();
  const storageDigestAfter = extensionStorageDigest();
  const settingsAfter = readUserSettings();
  const configAfter = sshConfigText();
  // A state write reaches the database a moment after the extension asks for it: a few hundred milliseconds once
  // the profile is warm, longer during the profile's first writes. The after read gives the command's write
  // three seconds to commit before it reads the database, so a write the command made is not missed.
  await new Promise(resolve => setTimeout(resolve, 3000));
  const stateAfter = await extensionState();
  const fresh = (await editorTargets())
    .filter(target => !targetsBefore.includes(target.id))
    .map(target => target.title)
    .sort();
  const titleAfter = await evaluateAt<string>(main, name, 'document.title');
  const since = connectionLog().slice(logMark);
  const toasts = await notifications(name);
  const centre = await notificationCentre(name);
  const dialog = await dialogOf(name);
  const pick = (await quickPickOf(name))?.items ?? null;
  const opened = openedUrls();
  console.log(
    `c2488 ${label} ${JSON.stringify(name)} the reporter ${String(reporter !== undefined)} the toasts ${JSON.stringify(toasts)} the progress ${JSON.stringify(progress)} the status progress ${JSON.stringify(statusProgress)} the progress samples ${sampleSpan(samples)} the progress record ${JSON.stringify(recorded)} the opened ${JSON.stringify(opened)} the log since the command ${JSON.stringify(since)}`,
  );
  return {
    facts: {
      reporter: reporter !== undefined,
      toasts,
      centre,
      dialog,
      pick,
      progress,
      statusProgress,
      opened,
      logLines: since,
      storageAdded: storageAfter.filter(
        entry => !storageBefore.includes(entry),
      ),
      storageRemoved: storageBefore.filter(
        entry => !storageAfter.includes(entry),
      ),
      extensionStorageUnchanged:
        JSON.stringify(storageDigestAfter) ===
        JSON.stringify(storageDigestBefore),
      settingsUnchanged: settingsAfter === settingsBefore,
      configUnchanged: configAfter === configBefore,
      stateKeysChanged: changedKeys(stateBefore, stateAfter),
      newTargets: fresh,
      titleUnchanged: titleBefore === titleAfter,
    },
    form,
    address,
  };
}
