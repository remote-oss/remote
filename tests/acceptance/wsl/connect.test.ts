import {deepStrictEqual} from 'node:assert';
import {
  editorProduct,
  extensionActive,
  inWindow,
  reloadWindow,
  RESOLVING_INDICATOR,
  terminalFacts,
  trustSettled,
  waitFor,
  windowEvents,
  windowState,
  wslTerminalText,
} from '../windows/harness.ts';
import {activationsOf, windowWithLog} from '../windows/activation-support.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {changedKeys, extensionStateOf} from '../windows/global-state.ts';
import {
  dialogOf,
  dialogTextAt,
  pageAddresses,
  pageText,
  statusBarText,
  toastFacts,
  toastFactsAt,
  toastsSeenAt,
  watchToastsAt,
} from '../windows/renderer.ts';
import {setWorkspaceTrust} from '../windows/trust-setting.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {pickedInto} from './picker-support.ts';
import {
  closedQuietly,
  distros,
  indicatorFor,
  inDistro,
  running,
  runningNames,
  terminate,
} from './wsl-windows-support.ts';

/** How long a connect may take: a fresh one downloads and installs the server in the distro. */
const CONNECT_MILLISECONDS = 300_000;

/** The folder of the server of the editor’s commit in a distro of the run. */
function serverFolderOf(): string {
  const {serverDataFolderName, commit} = editorProduct();
  return `/home/${distros().user}/${serverDataFolderName}/bin/${commit}`;
}

/** A folder `label` in the home of `distro`'s user, made fresh. */
function folderIn(distro: string, label: string): string {
  const folder = `/home/${distros().user}/${label}`;
  inDistro(distro, 'mkdir', '-p', folder);
  return folder;
}

/**
 * The WSL log of window `name`, as WSL: Show Log replays it into the terminal: the lines it adds to the launch's copy of the
 * terminal, since the log reaches the copy only once its terminal is shown.
 */
async function wslLogOf(name: string): Promise<string[]> {
  const mark = wslTerminalText().length;
  await inWindow(name, 'remote-wsl.showLog').catch(() => undefined);
  await waitFor(
    `the WSL log of window ${name}`,
    () => Promise.resolve(wslTerminalText().length > mark),
    30_000,
  ).catch(() => undefined);
  return wslTerminalText()
    .slice(mark)
    .split('\r\n')
    .filter(line => line !== '');
}

/** The progress title of a connect to `distro`. */
function titleOf(distro: string): string {
  return `Starting VS Code in WSL (${distro})`;
}

/**
 * The authority of the remote window whose first folder is `folder`, as the editor writes a folder's address: the
 * authority percent-encoded and in lower case. None for a folder that is not remote.
 */
function folderAuthorityOf(folder: string | undefined): string | undefined {
  const match = /^vscode-remote:\/\/([^/]+)/.exec(folder ?? '');
  return match === null ? undefined : decodeURIComponent(match[1] ?? '');
}

/**
 * Waits until window `name` is connected to `authority`: its folder is on that authority, and its remote indicator no
 * longer reads that it is opening. The folder's address names the authority, since only Remote - SSH reports a
 * window's authority to the harness.
 */
async function connectedTo(name: string, authority: string): Promise<string> {
  let indicator = '';
  await waitFor(
    `window ${name} to connect to ${authority}`,
    async () => {
      const state = await windowState(name);
      if (
        state.remoteName !== 'wsl' ||
        folderAuthorityOf(state.folders[0])?.toLowerCase() !==
          authority.toLowerCase()
      ) {
        return false;
      }
      indicator = await statusBarText(name, 'status.host').catch(() => '');
      return indicator !== '' && indicator !== RESOLVING_INDICATOR;
    },
    CONNECT_MILLISECONDS,
  );
  return indicator;
}

/** The stage text of a connect to a stopped distro while its Linux subsystem starts. */
const STARTING_STAGE = 'Starting Linux Subsystem';

/** What the first toast with {@link STARTING_STAGE} showed: its severity, its button count and its links' addresses, decoded. */
interface StartingToast {
  severity: string;
  buttons: number;
  links: string[];
}

/** A stage as the record gives it: the toast's message, its progress bar and the width of a discrete bar in percent. */
interface Stage {
  message: string;
  progress: string;
  worked: number | undefined;
}

/** The stages of a connect in the order sampled, from the record's lines `message [bar width]`. */
function stagesOf(lines: readonly string[]): Stage[] {
  return lines.flatMap(line => {
    const match = /^(.*) \[(infinite|discrete|none) (\d+|-)\]$/u.exec(line);
    return match === null
      ? []
      : [
          {
            message: match[1] ?? '',
            progress: match[2] ?? '',
            worked: match[3] === '-' ? undefined : Number(match[3]),
          },
        ];
  });
}

/** Whether `indicator` reads exactly `WSL: <distro>` once its icon is dropped. */
function readsExactly(indicator: string, distro: string): boolean {
  return indicator.trim().replace(/^[^A-Za-z]+/u, '') === indicatorFor(distro);
}

/** A line of a page's toast record, `message | bar width`, as a stage: `message [bar width]`. */
function stageOf(recorded: string): string {
  return recorded.replace(/ \| ([^|]*)$/u, ' [$1]');
}

/**
 * Opens `folder` of the distro the authority names as `authorityName` in a window named `label`, and waits for it to
 * connect; gives the indicator's text, each state of every toast the window showed, as `message [bar]`, and when the
 * record began, undefined when it never did. A window
 * takes its name only once its resolve is over, so the record starts in the one page the open added, as soon as it is
 * there, and is read every round, so a state gone before a round, and a record a reload drops, are both kept.
 */
async function connectWatched(
  authorityName: string,
  distro: string,
  folder: string,
  label: string,
): Promise<{
  indicator: string;
  stages: string[];
  seconds: number;
  recordingAfterSeconds: number | undefined;
  firstStageAfterSeconds: number | undefined;
  starting: StartingToast | undefined;
  dialogs: string[];
}> {
  const authority = `wsl+${authorityName}`;
  const stages = new Set<string>();
  const started = Date.now();
  const gate = {done: false};
  const misses: string[] = [];
  const watched: number[] = [];
  const recording: number[] = [];
  const starting: StartingToast[] = [];
  const firstStage: number[] = [];
  const dialogs = new Set<string>();
  const pagesBefore = await pageAddresses();
  let page: string | undefined;
  async function recorded(): Promise<void> {
    if (page === undefined) {
      const fresh = (await pageAddresses()).filter(
        address => !pagesBefore.includes(address),
      );
      if (fresh.length !== 1) {
        return;
      }
      page = fresh[0];
      watched.push((Date.now() - started) / 1000);
    }
    if (page === undefined) {
      return;
    }
    if ((await watchToastsAt(page, '', true)) && recording.length === 0) {
      recording.push((Date.now() - started) / 1000);
    }
    for (const each of await toastsSeenAt(page)) {
      stages.add(stageOf(each));
    }
    if (stages.size > 0 && firstStage.length === 0) {
      firstStage.push((Date.now() - started) / 1000);
    }
    const first = (await toastFactsAt(page)).find(each =>
      each.message.includes(STARTING_STAGE),
    );
    if (first !== undefined && starting.length === 0) {
      starting.push({
        severity: first.severity,
        buttons: first.buttons.length,
        links: first.links.map(link => decodeURIComponent(link.href)),
      });
    }
    const dialog = await dialogTextAt(page);
    if (dialog !== undefined) {
      dialogs.add(dialog);
    }
  }
  function missed(caught: unknown): void {
    if (misses.length === 0) {
      misses.push(caught instanceof Error ? caught.message : String(caught));
    }
  }
  const sampler = (async () => {
    while (!gate.done) {
      await recorded().catch(missed);
      await new Promise(resolve => setTimeout(resolve, 80));
    }
  })();
  try {
    await inWindow(
      'local',
      'acceptance.agent.openWindow',
      `vscode-remote://${authority}${folder}`,
    );
    // A window's agent starts once its resolve is over, and a fresh server install takes minutes.
    await waitFor(
      `window ${label} to activate its agent`,
      () => windowEvents(label).some(each => each.event === 'activated'),
      CONNECT_MILLISECONDS,
    );
    const indicator = await connectedTo(label, authority);
    await recorded().catch(missed);
    console.log(
      `${label}: ${JSON.stringify({
        distro,
        stages: [...stages],
        firstMiss: misses[0] ?? null,
        watchedAfterSeconds: watched[0] ?? null,
        recordingAfterSeconds: recording[0] ?? null,
        connectedAfterSeconds: (Date.now() - started) / 1000,
      })}`,
    );
    return {
      indicator,
      stages: [...stages],
      seconds: (Date.now() - started) / 1000,
      recordingAfterSeconds: recording[0],
      firstStageAfterSeconds: firstStage[0],
      starting: starting[0],
      dialogs: [...dialogs],
    };
  } finally {
    gate.done = true;
    await sampler;
  }
}

/**
 * Closes window `label` at the end of a row without hiding a failed close: a window left open keeps its lease on the
 * distro's proxy, which the next row would join.
 */

/** The unknown-distro notices window `label` shows, with their button counts, once one is there. */
async function unknownNotices(
  label: string,
): Promise<Array<{message: string; buttons: number}>> {
  let facts: Array<{message: string; buttons: number}> = [];
  await waitFor(
    `the unknown-distro notice in ${label}`,
    async () => {
      facts = (await toastFacts(label).catch(() => []))
        .filter(each => each.message.startsWith('Unknown distro'))
        .map(each => ({message: each.message, buttons: each.buttons.length}));
      return facts.length > 0;
    },
    120_000,
  );
  return facts;
}

describe('the WSL connect (card #5226)', function () {
  this.timeout(900_000);

  it('F-6201 AC-5, AC-2, AC-4 (con6-fresh): a stopped distro with no server starts, shows "Starting Linux Subsystem" with an indefinite bar and no button, then unpacks the server of the commit under a rising bar and connects, to a window that shows "Connected to remote." with no folder', async () => {
    const {ubuntu2} = distros();
    inDistro(ubuntu2, 'rm', '-rf', serverFolderOf());
    const folder = folderIn(ubuntu2, 'c6-fresh');
    terminate(ubuntu2);
    const label = 'c6-fresh';
    const title = titleOf(ubuntu2);
    try {
      const {
        indicator,
        stages: lines,
        starting,
        dialogs,
      } = await connectWatched(ubuntu2, ubuntu2, folder, label);
      const stages = stagesOf(lines);
      const after = stages.slice(
        stages.findLastIndex(each => each.message.includes(STARTING_STAGE)) + 1,
      );
      const unpacking = stages.filter(each =>
        /: Unpacking: \d+%$/u.test(each.message),
      );
      const afterUnpacking = stages.slice(
        stages.findLastIndex(each => /: Unpacking: \d+%$/u.test(each.message)) +
          1,
      );
      const empty = await pickedInto(
        'local',
        'remote-wsl.connectUsingDistroInNewWindow',
        ubuntu2,
      );
      let welcome: {folders: string[]; connected: boolean};
      try {
        await inWindow(empty, 'workbench.view.explorer');
        let text = '';
        await waitFor(
          `the explorer of window ${empty} to say it is connected`,
          async () => {
            text = await pageText(empty);
            return text.includes('Connected to remote.');
          },
          60_000,
        );
        welcome = {
          folders: (await windowState(empty)).folders,
          connected: text.includes('Connected to remote.'),
        };
      } finally {
        await closedQuietly(empty);
      }
      deepStrictEqual(
        {
          indicator: readsExactly(indicator, ubuntu2),
          running: running(ubuntu2),
          server: inDistro(
            ubuntu2,
            'sh',
            '-c',
            `test -d '${serverFolderOf()}' && echo yes`,
          ),
          subsystem: stages.some(
            each =>
              each.message === `${title}: ${STARTING_STAGE}` &&
              each.progress === 'infinite' &&
              each.worked === undefined,
          ),
          starting: starting && {
            severity: starting.severity,
            buttons: starting.buttons,
          },
          dialogs,
          welcome,
          discreteAfter:
            after.length > 0 &&
            after.every(each => each.progress === 'discrete'),
          firstWidth: (after[0]?.worked ?? 100) <= 2,
          unpacking:
            unpacking.length > 0 &&
            unpacking.every(
              each => (each.worked ?? 0) >= 1 && (each.worked ?? 100) <= 50,
            ),
          titleAlone: afterUnpacking.some(
            each =>
              each.message === title &&
              (each.worked ?? 0) >= 40 &&
              (each.worked ?? 100) <= 50,
          ),
        },
        {
          indicator: true,
          running: true,
          server: 'yes',
          subsystem: true,
          starting: {severity: 'info', buttons: 0},
          dialogs: [],
          welcome: {folders: [], connected: true},
          discreteAfter: true,
          firstWidth: true,
          unpacking: true,
          titleAlone: true,
        },
        [...lines, ...(await wslLogOf(label))].join('\n'),
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-7, AC-4 (con6-installed): a stopped distro whose server is installed connects with no download or unpack stage, the title alone under a bar near its end, within seconds', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-installed');
    terminate(ubuntu2);
    const label = 'c6-installed';
    const title = titleOf(ubuntu2);
    try {
      const {
        stages: lines,
        seconds,
        firstStageAfterSeconds,
        recordingAfterSeconds,
      } = await connectWatched(ubuntu2, ubuntu2, folder, label);
      const stages = stagesOf(lines);
      const measured = seconds - (firstStageAfterSeconds ?? seconds);
      console.log(
        `${label}: connected ${String(measured)} s after the first stage`,
      );
      deepStrictEqual(
        {
          recording: recordingAfterSeconds !== undefined,
          stages: lines.filter(each => /Downloading|Unpacking/u.test(each)),
          titleAlone: stages.some(
            each =>
              each.message === title &&
              (each.worked ?? 0) >= 80 &&
              (each.worked ?? 0) <= 100,
          ),
          fast: measured <= 10,
        },
        {recording: true, stages: [], titleAlone: true, fast: true},
        `${lines.join('\n')}; connected ${String(measured)} s after the first stage`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-27 (con6-running): a running distro with its server connects within 5 s with no download or unpack stage', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-running');
    const label = 'c6-running';
    try {
      const {stages, seconds, recordingAfterSeconds} = await connectWatched(
        ubuntu2,
        ubuntu2,
        folder,
        label,
      );
      console.log(`${label}: connected ${String(seconds)} s after the ask`);
      deepStrictEqual(
        {
          recording: recordingAfterSeconds !== undefined,
          stages: stages.filter(each => /Downloading|Unpacking/u.test(each)),
          fast: seconds <= 5,
        },
        {recording: true, stages: [], fast: true},
        `${stages.join('\n')}; connected in ${String(seconds)} s`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-12 (con6-case): a distro named in another letter case connects to the registered one, and the progress title and the indicator show the registered spelling', async () => {
    const {ubuntu2} = distros();
    const typed = ubuntu2.toUpperCase();
    const folder = folderIn(ubuntu2, 'c6-case');
    terminate(ubuntu2);
    const label = 'c6-case';
    try {
      const {indicator, stages} = await connectWatched(
        typed,
        ubuntu2,
        folder,
        label,
      );
      const messages = stagesOf(stages).map(each => each.message);
      deepStrictEqual(
        {
          differs: typed !== ubuntu2,
          registered: messages.some(each => each.startsWith(titleOf(ubuntu2))),
          typed: messages.filter(each => each.startsWith(titleOf(typed))),
          indicator: readsExactly(indicator, ubuntu2),
        },
        {differs: true, registered: true, typed: [], indicator: true},
        `${indicator}; ${stages.join('\n')}`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-10, AC-28 (con6-wsl1): a WSL 1 distro connects like a fresh one, with the server in place, and shows no "Starting Linux Subsystem" stage', async () => {
    const {ubuntu1} = distros();
    const folder = folderIn(ubuntu1, 'c6-wsl1');
    const label = 'c6-wsl1';
    try {
      const {indicator, stages, recordingAfterSeconds} = await connectWatched(
        ubuntu1,
        ubuntu1,
        folder,
        label,
      );
      deepStrictEqual(
        {
          connected: readsExactly(indicator, ubuntu1),
          running: running(ubuntu1),
          server: inDistro(
            ubuntu1,
            'sh',
            '-c',
            `test -d '${serverFolderOf()}' && echo yes`,
          ),
          recording: recordingAfterSeconds !== undefined,
          subsystem: stages.filter(each => each.includes(STARTING_STAGE)),
        },
        {
          connected: true,
          running: true,
          server: 'yes',
          recording: true,
          subsystem: [],
        },
        `${indicator}; ${stages.join('\n')}`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-13 (con6-unknown): a distro no registered one matches shows "Unknown distro: <name>" with no button and no dialog, starts no distro, and leaves the window unconnected', async () => {
    const label = 'c6-unknown';
    const typed = 'no-such-distro';
    const runningBefore = runningNames();
    try {
      await openAddress(
        `vscode-remote://wsl+${typed}/home/user/${label}`,
        label,
      );
      const facts = await unknownNotices(label);
      const indicator = await statusBarText(label, 'status.host').catch(
        () => '',
      );
      console.log(`${label}: the indicator reads ${JSON.stringify(indicator)}`);
      deepStrictEqual(
        {
          facts,
          dialog: (await dialogOf(label)) !== undefined,
          running: runningNames(),
          authority: folderAuthorityOf((await windowState(label)).folders[0]),
          unconnected:
            !indicator.includes('WSL: ') && indicator !== RESOLVING_INDICATOR,
        },
        {
          facts: [{message: `Unknown distro: ${typed}`, buttons: 0}],
          dialog: false,
          running: runningBefore,
          authority: `wsl+${typed}`,
          unconnected: true,
        },
        indicator,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-1 (con6-restricted): a window opened in Restricted Mode still has the extension resolve its authority, on the activation event the manifest names, and connects', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-restricted');
    const label = 'c6-restricted';
    try {
      await setWorkspaceTrust(true);
      await setUserSetting('security.workspace.trust.startupPrompt', 'never');
      let indicator = '';
      const {logFile} = await windowWithLog(async () => {
        ({indicator} = await connectWatched(ubuntu2, ubuntu2, folder, label));
        return label;
      });
      deepStrictEqual(
        {
          trusted: await trustSettled(label, false),
          indicator: readsExactly(indicator, ubuntu2),
          active: await extensionActive(label, 'remote-oss.remote-wsl'),
          event: activationsOf(logFile).find(
            each => each.id === 'remote-oss.remote-wsl',
          )?.event,
        },
        {
          trusted: false,
          indicator: true,
          active: true,
          event: 'onResolveRemoteAuthority:wsl',
        },
        indicator,
      );
    } finally {
      await closedQuietly(label);
      await setUserSetting('security.workspace.trust.startupPrompt', undefined);
      await setWorkspaceTrust(undefined);
    }
  });

  it('F-6201 AC-3 (con6-show-log): the progress notification links to the command remote-wsl.showLog, and running it shows the WSL log', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-show-log');
    terminate(ubuntu2);
    const label = 'c6-show-log';
    try {
      const started = Date.now();
      const {starting} = await connectWatched(ubuntu2, ubuntu2, folder, label);
      await inWindow(label, 'workbench.action.terminal.new');
      const plain = await terminalFacts(label);
      const asked = Date.now();
      await inWindow(label, 'remote-wsl.showLog');
      let shown = await terminalFacts(label);
      await waitFor(
        `the WSL terminal of window ${label} to be the active one`,
        async () => {
          shown = await terminalFacts(label);
          return shown.active === 'WSL';
        },
        30_000,
      ).catch(() => undefined);
      const stamps = (shown.text ?? '')
        .split('\n')
        .map(
          line =>
            /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\] .*server listening on 127\.0\.0\.1:\d+ in the distro/u.exec(
              line,
            )?.[1],
        )
        .flatMap(stamp =>
          stamp === undefined
            ? []
            : [Date.parse(`${stamp.replace(' ', 'T')}Z`)],
        );
      deepStrictEqual(
        {
          link: (starting?.links ?? []).some(
            address => address === 'command:remote-wsl.showLog',
          ),
          plainFirst: plain.active !== null && plain.active !== 'WSL',
          active: shown.active,
          ofThisConnect:
            stamps.length > 0 &&
            stamps.every(time => time >= started - 2000 && time <= asked),
        },
        {link: true, plainFirst: true, active: 'WSL', ofThisConnect: true},
        JSON.stringify({starting, plain, shown}),
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-32 (con6-reload-terminated-part): a window reloaded after its distro was terminated connects with a working connection, never through the proxy its old server left', async () => {
    const {ubuntu2} = distros();
    const label = 'c6-reload-terminated';
    const folder = folderIn(ubuntu2, label);
    const authority = `wsl+${ubuntu2}`;
    try {
      await connectWatched(ubuntu2, ubuntu2, folder, label);
      terminate(ubuntu2);
      await reloadWindow(label, CONNECT_MILLISECONDS);
      const indicator = await connectedTo(label, authority);
      let read = 'never tried';
      await waitFor(
        `window ${label} to read its folder through the distro`,
        async () => {
          read = await inWindow(label, 'acceptance.agent.statFolder').then(
            () => 'read',
            (caught: unknown) =>
              caught instanceof Error ? caught.message : String(caught),
          );
          return read === 'read';
        },
        120_000,
      ).catch(() => undefined);
      deepStrictEqual(
        {
          indicator: indicator.includes(indicatorFor(ubuntu2)),
          running: running(ubuntu2),
          read,
        },
        {indicator: true, running: true, read: 'read'},
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-14 (con6-unknown-reload): reloading the window of an unknown distro shows "Unknown distro: <name>" again', async () => {
    const label = 'c6-unknown-reload';
    const typed = 'no-such-distro';
    try {
      await openAddress(
        `vscode-remote://wsl+${typed}/home/user/${label}`,
        label,
      );
      await unknownNotices(label);
      await reloadWindow(label);
      deepStrictEqual(await unknownNotices(label), [
        {message: `Unknown distro: ${typed}`, buttons: 0},
      ]);
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-23 (con6-state): a connect stores no key of its own in the extension’s global state but the per-platform usage time', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-state');
    const label = 'c6-state';
    const before = await extensionStateOf('remote-oss.remote-wsl');
    try {
      await connectWatched(ubuntu2, ubuntu2, folder, label);
    } finally {
      await closedQuietly(label);
    }
    const after = await extensionStateOf('remote-oss.remote-wsl');
    deepStrictEqual(
      changedKeys(before, after).filter(key => !key.startsWith('usageTime.')),
      [],
      JSON.stringify(after),
    );
  });
});
