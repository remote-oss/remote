/**
 * @fileoverview F-2005's rows (card #2488): each row runs "Remote-SSH: Report Issue..." in its window kind and compares
 * one value of its criterion's clauses against what the window shows. The Issue Reporter is core's auxiliary window,
 * which the harness reaches through the editor's debugging port, the same way the extension-pack rows reach it.
 * AC-6 expands the reporter's system-information row optimistically, to the spec: if the expansion shows another
 * shape, the row's prints say so and the row fails.
 */

import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {
  connectionLog,
  editorVersionOf,
  readUserSettings,
  restoreUserSettings,
  startInWindow,
  userSettings,
  variable,
  windowNames,
} from '../windows/harness.ts';
import {
  SSH_EXTENSION,
  sshActivations,
  windowWithLog,
} from '../windows/activation-support.ts';
import {closeAllButLocal, openConnected} from '../windows/maintenance.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {changedKeys, extensionState} from '../windows/global-state.ts';
import {evaluateAt, LONG_READ_MILLISECONDS} from '../windows/page-protocol.ts';
import {paletteItems} from '../windows/palette.ts';
import {
  dialogOf,
  notificationCentre,
  notifications,
  pageOf,
  pageText,
  quickPickOf,
} from '../windows/renderer.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {
  closeReported,
  editorTargets,
  reporterAppears,
  reporterForm,
  reporterTargets,
} from '../windows/issue-reporter.ts';

/** The repository root, three levels up from this file's directory. */
const REPOSITORY_ROOT = path.join(import.meta.dirname, '..', '..', '..');

/** The host alias the rows connect to, as the run's ssh_config names it. */
const HOST_ALIAS = 'harness';

/**
 * The text of the reporter's form when this command opened it: core's default, with the extension's own
 * preselection and nothing else. The criterion's source label, "A VS Code extension" (AC-3), is core's for the
 * reference's product; the run's product is VSCodium, and its label is "A VSCodium extension".
 */
const OWN_FORM_TEXT =
  'Before you report an issue here please review the guidance we provide. Please complete the form in English.\n' +
  'This is a \n' +
  'Bug Report\n' +
  'Feature Request\n' +
  'Performance Issue (freeze, slow, crash)\n' +
  'For * \n' +
  'Select source\n' +
  'VSCodium\n' +
  'A VSCodium extension\n' +
  "Don't know\n" +
  'Extension * \n' +
  'Select extension\n' +
  'Acceptance window agent\n' +
  'Remote - SSH\n' +
  'Remote - SSH: Editing Configuration Files\n' +
  'Title * \n' +
  'Steps to Reproduce *\n' +
  'Share the steps needed to reliably reproduce the problem. Please include actual and expected results. We support GitHub-flavored Markdown. You will be able to edit your issue and add screenshots when we preview it on GitHub.\n' +
  ' Include my system information (show)\n' +
  ' Include A/B experiment info (show)\n' +
  'Preview on GitHub';

/** The core reporter's own text, before this command preselected anything. */
const CORE_FORM_TEXT =
  'Before you report an issue here please review the guidance we provide. Please complete the form in English.\n' +
  'This is a \n' +
  'Bug Report\n' +
  'Feature Request\n' +
  'Performance Issue (freeze, slow, crash)\n' +
  'For * \n' +
  'Select source\n' +
  'VSCodium\n' +
  'A VSCodium extension\n' +
  "Don't know\n" +
  'Title * \n' +
  'Steps to Reproduce *\n' +
  'Share the steps needed to reliably reproduce the problem. Please include actual and expected results. We support GitHub-flavored Markdown. You will be able to edit your issue and add screenshots when we preview it on GitHub.\n' +
  ' Include my system information (show)\n' +
  ' Include my enabled extensions (show)\n' +
  ' Include A/B experiment info (show)\n' +
  'Preview on GitHub';

/** The lines the wizard's reporter tab shows in the window, per the spec's step one. */
const WIZARD_LINES = [
  'Report Issue',
  'Step 1 of 3',
  'Attachments',
  'Skip',
  'Add attachments for better context',
];

/** The rows of the reporter's system-information table, label then value. */
type SystemRows = Array<[string, string]>;

/** One line of the row's measurement to the job's log. */
function print(text: string): void {
  console.log(`c2488 ${text}`);
}

/**
 * Clicks the control that expands the reporter's system-information row: the element inside the label whose own text
 * is `show`, not the label itself, whose click goes to the label's checkbox instead and leaves the section collapsed.
 */
const SYSTEM_TOGGLE = `(() => {
  const label = [...document.querySelectorAll('label')].find(
    each => (each.textContent ?? '').includes('system information'),
  );
  if (label === undefined) {
    return 'no system information label';
  }
  const show = [...label.querySelectorAll('*')].find(element => {
    const text = (element.textContent ?? '').trim();
    return text === 'show' || text === 'hide';
  });
  if (show === undefined) {
    return 'no show control';
  }
  show.click();
  return 'clicked the ' + show.tagName.toLowerCase();
})()`;

/** The system-information label's control after the click: `hide` when the section is expanded, `show` when it is not. */
const SYSTEM_CONTROL = `(() => {
  const label = [...document.querySelectorAll('label')].find(
    each => (each.textContent ?? '').includes('system information'),
  );
  if (label === undefined) {
    return 'no system information label';
  }
  const control = [...label.querySelectorAll('*')].find(element => {
    const text = (element.textContent ?? '').trim();
    return text === 'show' || text === 'hide';
  });
  return control === undefined
    ? 'no control'
    : (control.textContent ?? '').trim();
})()`;

/**
 * The reporter's shown system-information table as its rows read it, label then value, or the text that is there.
 * Only a shown table counts: a collapsed section keeps its table in the document, hidden, and reading it would pass
 * a row whose expansion never happened.
 */
const SYSTEM_TABLE = `(() => {
  const tables = [...document.querySelectorAll('table')].filter(table => table.checkVisibility());
  if (tables.length === 0) return 'no shown table';
  const lines = tables.flatMap(table => [...table.querySelectorAll('tr')].map(tr => [...tr.children].map(cell => (cell.textContent ?? '').trim())));
  if (lines.length === 0) return 'no table rows';
  return JSON.stringify(lines.map(each => [each[0] ?? '', each.slice(1).join(' ')]));
})()`;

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

/** The names in `folder`, sorted, or the text of the failure when the folder cannot be read. */
function listingOf(folder: string): string[] | string {
  try {
    return readdirSync(folder).sort();
  } catch (caught) {
    return String(caught);
  }
}

/** The text of the run's browser-urls file, or that it is absent. */
function browserUrlsText(): string {
  const file = path.join(variable('HARNESS_RUN_FOLDER'), 'browser-urls');
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return 'absent';
  }
}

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
async function activationHeaderOf(windowName: string): Promise<string[]> {
  return [
    'Log level: debug',
    `Editor version: ${await editorVersionOf(windowName)}`,
    `${manifestOf().name} ${manifestOf().version}`,
    `Client: ${process.platform} ${process.arch}`,
  ];
}

/** Whether the command palette of window `name` lists the command, typing "Remote-SSH: Report". */
async function paletteLists(name: string): Promise<boolean> {
  const items = await paletteItems(name, 'Remote-SSH: Report');
  print(`c2488-palette ${JSON.stringify(name)} lists ${JSON.stringify(items)}`);
  return items.includes('Remote-SSH: Report Issue...');
}

/** The folder `name` of the launch's run, made. */
function folderOf(name: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/**
 * What the command leaves in window `name`, run once in it: the AC-5 reads (the notices, the progress, the URL and
 * the log since before the command) and the AC-12 footprint (the state keys, the settings, the SSH configuration,
 * the extension's own storage folder, the targets and the window's title), each compared before and after.
 */
async function kindFacts(name: string) {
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
  print(
    `c2488-diag before ${JSON.stringify(name)} the user data ${variable('HARNESS_USER_DATA')} the run folder ${variable('HARNESS_RUN_FOLDER')} the storage folder ${JSON.stringify(listingOf(path.join(variable('HARNESS_USER_DATA'), 'User', 'globalStorage')))} the browser urls ${JSON.stringify(browserUrlsText())}`,
  );
  const settingsBefore = readUserSettings();
  const configBefore = sshConfigText();
  const stateBefore = await extensionState();
  const targetsBefore = (await editorTargets()).map(target => target.id).sort();
  const logMark = connectionLog().length;
  const reporter = await (async () => {
    await startInWindow(name, 'opensshremotes.reportIssue');
    return reporterAppears(20_000);
  })();
  const storageAfter = readdirSync(storage)
    .filter(entry => entry !== 'state.vscdb-journal')
    .sort();
  const storageDigestAfter = extensionStorageDigest();
  print(
    `c2488-diag after ${JSON.stringify(name)} the storage folder ${JSON.stringify(listingOf(path.join(variable('HARNESS_USER_DATA'), 'User', 'globalStorage')))} the extension folder ${JSON.stringify(listingOf(path.join(variable('HARNESS_USER_DATA'), 'User', 'globalStorage', SSH_EXTENSION)))} the browser urls ${JSON.stringify(browserUrlsText())}`,
  );
  const settingsAfter = readUserSettings();
  const configAfter = sshConfigText();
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
  const progress = await evaluateAt<string[]>(main, name, TOASTS_PROGRESS);
  const opened = openedUrls();
  print(
    `c2488-kinds ${JSON.stringify(name)} the reporter ${String(reporter !== undefined)} the toasts ${JSON.stringify(toasts)} the progress ${JSON.stringify(progress)} the opened ${JSON.stringify(opened)} the log since the command ${JSON.stringify(since)}`,
  );
  await closeReported(reporter?.webSocketDebuggerUrl);
  return {
    reporter: reporter !== undefined,
    toasts,
    centre,
    dialog,
    pick,
    progress,
    opened,
    logLines: since,
    storageAdded: storageAfter.filter(entry => !storageBefore.includes(entry)),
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
  };
}

describe('the Issue Reporter the Report Issue... command opens (card #2488)', function () {
  this.timeout(300_000);

  afterEach(async () => {
    await closeAllButLocal();
  });

  it('F-2005 AC-1 (c2488-palette): "Remote-SSH: Report" lists the command in the palette of a fresh empty window, a local folder window and a connected SSH window', async () => {
    const empty = await emptyLocalWindow();
    const folder = await openFolderWindow(folderOf('c2488-palette-folder'));
    await openConnected('c2488-palette');
    deepStrictEqual(
      {
        empty: await paletteLists(empty),
        folder: await paletteLists(folder),
        connected: await paletteLists('c2488-palette'),
      },
      {empty: true, folder: true, connected: true},
    );
  });

  it('F-2005 AC-2, AC-3, AC-4, AC-5, AC-6, AC-8 (c2488-classic): the classic reporter a connected SSH window opens, its form, its system-information table and a repeat of the command', async () => {
    installBrowser();
    await openConnected('c2488-classic');
    const main = await pageOf('c2488-classic');
    const titleBefore = await evaluateAt<string>(
      main,
      'c2488-classic',
      'document.title',
    );
    await evaluateAt(main, 'c2488-classic', 'window.c2488Marker = 1; true');
    const logMark = connectionLog().length;
    let address: string | undefined;
    try {
      const sent = Date.now();
      await startInWindow('c2488-classic', 'opensshremotes.reportIssue');
      const reporter = await reporterAppears(10_000);
      const opening = Date.now() - sent;
      print(`c2488-classic windowNames ${JSON.stringify(windowNames())}`);
      print(`c2488-classic the opening took ${String(opening)} ms`);
      address = reporter?.webSocketDebuggerUrl;
      const titleAfter = await evaluateAt<string>(
        main,
        'c2488-classic',
        'document.title',
      );
      const marker = await evaluateAt<number | undefined>(
        main,
        'c2488-classic',
        'window.c2488Marker',
      );
      const form = await reporterForm(address);
      print(`c2488-classic the reporter form ${JSON.stringify(form)}`);
      const toasts = await notifications('c2488-classic');
      const centre = await notificationCentre('c2488-classic');
      const dialog = await dialogOf('c2488-classic');
      const pick = (await quickPickOf('c2488-classic'))?.items ?? null;
      const progress = await evaluateAt<string[]>(
        main,
        'c2488-classic',
        TOASTS_PROGRESS,
      );
      print(
        `c2488-classic the toasts ${JSON.stringify(toasts)} the centre ${JSON.stringify(centre)} the dialog ${JSON.stringify(dialog)} the quick pick ${JSON.stringify(pick)} the progress ${JSON.stringify(progress)}`,
      );
      const since = connectionLog().slice(logMark);
      print(`c2488-classic the log since the command ${JSON.stringify(since)}`);
      const toggled =
        address === undefined
          ? 'no reporter target'
          : await evaluateAt<string>(
              address,
              'the Issue Reporter window',
              SYSTEM_TOGGLE,
              LONG_READ_MILLISECONDS,
            );
      print(`c2488-classic the system information show ${toggled}`);
      await new Promise(resolve => setTimeout(resolve, 1500));
      const control =
        address === undefined
          ? 'no reporter target'
          : await evaluateAt<string>(
              address,
              'the Issue Reporter window',
              SYSTEM_CONTROL,
              LONG_READ_MILLISECONDS,
            );
      print(
        `c2488-classic the system information control after the click ${control}`,
      );
      const table =
        address === undefined
          ? 'no reporter target'
          : await evaluateAt<string>(
              address,
              'the Issue Reporter window',
              SYSTEM_TABLE,
              LONG_READ_MILLISECONDS,
            );
      print(`c2488-classic the system information table ${table}`);
      const rows =
        table === 'no shown table' || table === 'no table rows'
          ? undefined
          : (JSON.parse(table) as SystemRows);
      const remote = rows?.find(each => each[0] === 'Remote');
      const remoteValue = remote?.[1] ?? '';
      print(`c2488-classic the Remote row ${JSON.stringify(remote)}`);
      const expanded = await reporterForm(address);
      print(
        `c2488-classic the form after the expansion ${JSON.stringify({text: expanded?.text.slice(0, 1200)})}`,
      );
      const before = reporterTargets(await editorTargets()).length;
      await startInWindow('c2488-classic', 'opensshremotes.reportIssue');
      await new Promise(resolve => setTimeout(resolve, 8000));
      const after = reporterTargets(await editorTargets());
      const repeated = await reporterForm(after[0]?.webSocketDebuggerUrl);
      const opened = openedUrls();
      print(
        `c2488-classic the reporters ${JSON.stringify([before, after.length])} the form after the repeat ${JSON.stringify({text: repeated?.text.slice(0, 1200)})} the opened ${JSON.stringify(opened)}`,
      );
      const source = form?.selects.find(select => select.id === 'issue-source');
      const issueType = form?.selects.find(
        select => select.id === 'issue-type',
      );
      const extension = form?.selects.find(
        select => select.id === 'extension-selector',
      );
      const title = form?.fields.find(field => field.id === 'issue-title');
      const description = form?.fields.find(
        field => field.id === 'description',
      );
      const systemInfo = expanded?.fields.find(
        field => field.id === 'includeSystemInfo',
      );
      deepStrictEqual(
        {
          reporter: reporter !== undefined,
          openingWithinTenSeconds: opening <= 10_000,
          titleUnchanged: titleBefore === titleAfter,
          marker,
          formTitle: form?.title,
          formText: form?.text,
          issueType: {selected: issueType?.selected},
          source: {value: source?.value, selected: source?.selected},
          extension: {value: extension?.value, selected: extension?.selected},
          title: {value: title?.value, placeholder: title?.placeholder},
          description: {
            value: description?.value,
            placeholder: description?.placeholder,
          },
          toasts,
          centre,
          dialog,
          pick,
          progress,
          connectionLog: since,
          systemControl: control,
          includeSystemInfoChecked: systemInfo?.checked,
          remoteMatchesHost: remoteValue.startsWith(`SSH: ${HOST_ALIAS}`),
          repeat: [before, after.length],
          repeatUnchanged: repeated?.text === expanded?.text,
          opened,
        },
        {
          reporter: true,
          openingWithinTenSeconds: true,
          titleUnchanged: true,
          marker: 1,
          formTitle: 'Issue Reporter',
          formText: OWN_FORM_TEXT,
          issueType: {selected: 'Bug Report'},
          source: {value: 'extension', selected: 'A VSCodium extension'},
          extension: {
            value: 'remote-oss.remote-ssh',
            selected: 'Remote - SSH',
          },
          title: {value: '', placeholder: 'Please enter a title.'},
          description: {value: '', placeholder: 'Please enter details.'},
          toasts: [],
          centre: [],
          dialog: undefined,
          pick: null,
          progress: [],
          connectionLog: [],
          systemControl: 'hide',
          includeSystemInfoChecked: true,
          remoteMatchesHost: true,
          repeat: [1, 1],
          repeatUnchanged: true,
          opened: [],
        },
      );
    } finally {
      await closeReported(address);
    }
  });

  it("F-2005 AC-9 (c2488-helpfirst): the reporter core's own Report Issue... opened first, then this command, and the source the open reporter keeps", async () => {
    await openConnected('c2488-helpfirst');
    let address: string | undefined;
    try {
      await startInWindow(
        'c2488-helpfirst',
        'workbench.action.openIssueReporter',
      );
      const first = await reporterAppears(20_000);
      address = first?.webSocketDebuggerUrl;
      const coreForm = await reporterForm(address);
      print(
        `c2488-helpfirst the core reporter form ${JSON.stringify(coreForm)}`,
      );
      await startInWindow('c2488-helpfirst', 'opensshremotes.reportIssue');
      await new Promise(resolve => setTimeout(resolve, 8000));
      const after = reporterTargets(await editorTargets());
      const kept = await reporterForm(after[0]?.webSocketDebuggerUrl);
      const source = kept?.selects.find(select => select.id === 'issue-source');
      const extension = kept?.selects.find(
        select => select.id === 'extension-selector',
      );
      print(
        `c2488-helpfirst the reporters after this command ${String(after.length)} the form ${JSON.stringify({text: kept?.text.slice(0, 1200)})}`,
      );
      deepStrictEqual(
        {
          coreOpened: first !== undefined,
          coreText: coreForm?.text,
          reportersAfter: after.length,
          sourceKept: source?.selected,
          extensionKept: extension?.selected,
        },
        {
          coreOpened: true,
          coreText: CORE_FORM_TEXT,
          reportersAfter: 1,
          sourceKept: 'Select source',
          extensionKept: 'Select extension',
        },
      );
    } finally {
      await closeReported(address);
    }
  });

  it("F-2005 AC-10 (c2488-wizard): with the core wizard enabled, the command's reporter in the window's own editor tab, not an auxiliary window", async () => {
    const saved = readUserSettings();
    await userSettings({issueReporter: {wizard: {enabled: true}}});
    try {
      await openConnected('c2488-wizard');
      await startInWindow('c2488-wizard', 'opensshremotes.reportIssue');
      await new Promise(resolve => setTimeout(resolve, 15_000));
      const targets = (await editorTargets()).map(target => target.title);
      const text = await pageText('c2488-wizard');
      print(
        `c2488-wizard the targets ${JSON.stringify(targets)} the window text ${JSON.stringify(text.slice(0, 2000))}`,
      );
      deepStrictEqual(
        {
          auxiliary: reporterTargets(await editorTargets()).length,
          missing: WIZARD_LINES.filter(line => !text.includes(line)),
        },
        {auxiliary: 0, missing: []},
      );
    } finally {
      restoreUserSettings(saved);
    }
  });

  it('F-2005 AC-7 (c2488-activate): the command in a fresh empty window, the activation it causes, the reporter it opens and the activation header the log holds', async () => {
    const {name, logFile} = await windowWithLog(emptyLocalWindow);
    const before = sshActivations(logFile);
    const logMark = connectionLog().length;
    const header = await activationHeaderOf(name);
    let address: string | undefined;
    try {
      await startInWindow(name, 'opensshremotes.reportIssue');
      const reporter = await reporterAppears(20_000);
      address = reporter?.webSocketDebuggerUrl;
      const after = sshActivations(logFile);
      const since = connectionLog().slice(logMark);
      const form = await reporterForm(address);
      const issueType = form?.selects.find(
        select => select.id === 'issue-type',
      );
      const source = form?.selects.find(select => select.id === 'issue-source');
      const extension = form?.selects.find(
        select => select.id === 'extension-selector',
      );
      print(
        `c2488-activate the activations ${JSON.stringify([before, after])} the log since the command ${JSON.stringify(since)} the reporter form ${JSON.stringify(form)}`,
      );
      deepStrictEqual(
        {
          activationsBefore: before,
          reporter: reporter !== undefined,
          activationsAfter: after,
          connectionLog: since,
          formTitle: form?.title,
          formText: form?.text,
          issueType: issueType?.selected,
          source: source?.selected,
          extension: extension?.selected,
        },
        {
          activationsBefore: [],
          reporter: true,
          activationsAfter: ['onCommand:opensshremotes.reportIssue'],
          connectionLog: header,
          formTitle: 'Issue Reporter',
          formText: OWN_FORM_TEXT,
          issueType: 'Bug Report',
          source: 'A VSCodium extension',
          extension: 'Remote - SSH',
        },
      );
    } finally {
      await closeReported(address);
    }
  });

  it('F-2005 AC-5, AC-12 (c2488-kinds): the command in a fresh empty window and in a local folder window, its notices, its URL and its log, and its footprint', async () => {
    installBrowser();
    const empty = await emptyLocalWindow();
    const folder = await openFolderWindow(folderOf('c2488-kinds-folder'));
    const header = await activationHeaderOf(empty);
    deepStrictEqual(
      {
        empty: await kindFacts(empty),
        folder: await kindFacts(folder),
      },
      {
        empty: {
          reporter: true,
          toasts: [],
          centre: [],
          dialog: undefined,
          pick: null,
          progress: [],
          opened: [],
          logLines: header,
          storageAdded: [],
          storageRemoved: [],
          extensionStorageUnchanged: true,
          settingsUnchanged: true,
          configUnchanged: true,
          stateKeysChanged: [],
          newTargets: ['Issue Reporter'],
          titleUnchanged: true,
        },
        folder: {
          reporter: true,
          toasts: [],
          centre: [],
          dialog: undefined,
          pick: null,
          progress: [],
          opened: [],
          logLines: header,
          storageAdded: [],
          storageRemoved: [],
          extensionStorageUnchanged: true,
          settingsUnchanged: true,
          configUnchanged: true,
          stateKeysChanged: [],
          newTargets: ['Issue Reporter'],
          titleUnchanged: true,
        },
      },
    );
  });

  it('F-2005 AC-12 (c2488-execute): the command run by executeCommand in a connected SSH window, its state, storage and settings footprint', async () => {
    await openConnected('c2488-execute');
    const main = await pageOf('c2488-execute');
    const titleBefore = await evaluateAt<string>(
      main,
      'c2488-execute',
      'document.title',
    );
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
    const targetsBefore = (await editorTargets())
      .map(target => target.id)
      .sort();
    const logMark = connectionLog().length;
    let address: string | undefined;
    try {
      await startInWindow('c2488-execute', 'opensshremotes.reportIssue');
      const reporter = await reporterAppears(20_000);
      address = reporter?.webSocketDebuggerUrl;
      const storageAfter = readdirSync(storage)
        .filter(entry => entry !== 'state.vscdb-journal')
        .sort();
      const storageDigestAfter = extensionStorageDigest();
      const settingsAfter = readUserSettings();
      const configAfter = sshConfigText();
      const stateAfter = await extensionState();
      const fresh = (await editorTargets())
        .filter(target => !targetsBefore.includes(target.id))
        .map(target => target.title)
        .sort();
      const titleAfter = await evaluateAt<string>(
        main,
        'c2488-execute',
        'document.title',
      );
      const since = connectionLog().slice(logMark);
      print(
        `c2488-execute the reporter ${String(reporter !== undefined)} the storage diff ${JSON.stringify({added: storageAfter.filter(entry => !storageBefore.includes(entry)), removed: storageBefore.filter(entry => !storageAfter.includes(entry))})} the extension storage unchanged ${String(JSON.stringify(storageDigestAfter) === JSON.stringify(storageDigestBefore))} the config unchanged ${String(configAfter === configBefore)} the new targets ${JSON.stringify(fresh)} the changed state keys ${JSON.stringify(changedKeys(stateBefore, stateAfter))} the log since the command ${JSON.stringify(since)}`,
      );
      deepStrictEqual(
        {
          reporter: reporter !== undefined,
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
          connectionLog: since,
        },
        {
          reporter: true,
          storageAdded: [],
          storageRemoved: [],
          extensionStorageUnchanged: true,
          settingsUnchanged: true,
          configUnchanged: true,
          stateKeysChanged: [],
          newTargets: ['Issue Reporter'],
          titleUnchanged: true,
          connectionLog: [],
        },
      );
    } finally {
      await closeReported(address);
    }
  });

  it("F-2005 AC-11, AC-12 (c2488-manifest): the manifest's bugs.url and repository.url name the reimplementation's own tracker, and the command surface the keybinding and executeCommand paths share", () => {
    const manifest = JSON.parse(
      readFileSync(
        path.join(REPOSITORY_ROOT, 'packages', 'remote-ssh', 'package.json'),
        'utf8',
      ),
    ) as {
      bugs: {url: string};
      repository: {url: string};
      commands?: Array<{command: string}>;
      keybindings?: unknown;
    };
    print(
      `c2488-manifest the manifest ${JSON.stringify({bugs: manifest.bugs, repository: manifest.repository, keybindings: manifest.keybindings})}`,
    );
    deepStrictEqual(
      {
        bugs: manifest.bugs.url,
        repository: manifest.repository.url,
        keybindings: manifest.keybindings,
        declared: manifest.commands?.some(
          command => command.command === 'opensshremotes.reportIssue',
        ),
      },
      {
        bugs: 'https://github.com/remote-oss/remote/issues',
        repository: 'https://github.com/remote-oss/remote.git',
        keybindings: undefined,
        declared: true,
      },
    );
  });
});
