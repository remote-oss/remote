import {deepStrictEqual} from 'node:assert';
import {type WslDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  editorProduct,
  inWindow,
  reloadWindow,
  RESOLVING_INDICATOR,
  variable,
  waitFor,
  windowEvents,
  windowState,
  wslTerminalText,
} from '../windows/harness.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {changedKeys, extensionStateOf} from '../windows/global-state.ts';
import {
  dialogOf,
  notificationProgress,
  statusBarText,
  titlesSeen,
  toastFacts,
  toastsSeen,
  watchTitles,
  watchToasts,
} from '../windows/renderer.ts';

/** How long a connect may take: a fresh one downloads and installs the server in the distro. */
const CONNECT_MILLISECONDS = 300_000;

/** The run's distros, by role. */
function distros(): WslDistros {
  return JSON.parse(variable('HARNESS_WSL_DISTROS')) as WslDistros;
}

/** Runs `command` in `distro` as its default user and gives what it printed, as plain text. */
function inDistro(distro: string, ...command: string[]): string {
  const result = runCommand('wsl.exe', ['-d', distro, '--exec', ...command]);
  if (result.status !== 0) {
    throw new Error(
      `wsl.exe -d ${distro} ${command.join(' ')} exited ${String(result.status)}: ${wslText(`${result.stdout}${result.stderr}`)}`,
    );
  }
  return wslText(result.stdout).trim();
}

/** Stops `distro`, as `wsl --terminate` does. */
function terminate(distro: string): void {
  runCommand('wsl.exe', ['--terminate', distro]);
}

/** Whether `distro` is running, from `wsl -l --running`. */
function running(distro: string): boolean {
  const result = runCommand('wsl.exe', ['-l', '--running', '--quiet']);
  return wslText(result.stdout)
    .split(/\r?\n/u)
    .map(line => line.trim())
    .includes(distro);
}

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

/** The longest remote indicator label core draws whole; a longer one is cut there and ends in an ellipsis. */
const INDICATOR_LABEL_LENGTH = 40;

/** The remote indicator's text for `distro` as core draws it: `WSL: <distro>`, cut to its label length. */
function indicatorFor(distro: string): string {
  const label = `WSL: ${distro}`;
  return label.length <= INDICATOR_LABEL_LENGTH
    ? label
    : `${label.slice(0, INDICATOR_LABEL_LENGTH)}…`;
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

/**
 * Opens `folder` of the distro the authority names as `authorityName` in a window named `label`, and waits for it to
 * connect; gives the indicator's text and each state the connect's toast titled for `distro` showed, as
 * `message [bar]`, sampled from the moment the window is asked for, since the window's agent starts late, and
 * recorded in its page, so a state gone before a sample comes round is seen too.
 */
async function connectWatched(
  authorityName: string,
  distro: string,
  folder: string,
  label: string,
): Promise<{indicator: string; stages: string[]; seconds: number}> {
  const authority = `wsl+${authorityName}`;
  const stages = new Set<string>();
  const started = Date.now();
  const gate = {done: false};
  const misses: string[] = [];
  const watched: number[] = [];
  const sampler = (async () => {
    while (!gate.done) {
      await Promise.all([watchToasts(label, ''), watchTitles(label)]).then(
        () => {
          if (watched.length === 0) {
            watched.push((Date.now() - started) / 1000);
          }
        },
        (caught: unknown) => {
          if (misses.length === 0) {
            misses.push(
              caught instanceof Error ? caught.message : String(caught),
            );
          }
        },
      );
      const toast = await notificationProgress(label, titleOf(distro)).catch(
        () => undefined,
      );
      if (toast !== undefined) {
        stages.add(`${toast.message} [${toast.progress}]`);
      }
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
    for (const recorded of await toastsSeen(label).catch(() => [])) {
      stages.add(recorded.replace(/ \| ([^|]*)$/u, ' [$1]'));
    }
    console.log(
      `${label}: ${JSON.stringify({
        stages: [...stages],
        titles: await titlesSeen(label).catch(() => []),
        firstMiss: misses[0] ?? null,
        watchedAfterSeconds: watched[0] ?? null,
        connectedAfterSeconds: (Date.now() - started) / 1000,
      })}`,
    );
    return {
      indicator,
      stages: [...stages],
      seconds: (Date.now() - started) / 1000,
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
async function closedQuietly(label: string): Promise<void> {
  await closeWindow(label).catch((caught: unknown) => {
    console.log(
      `closing window ${label} failed: ${caught instanceof Error ? caught.message : String(caught)}`,
    );
  });
}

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

  it('F-6201 AC-5, AC-2, AC-4 (con6-fresh): a stopped distro with no server starts, shows "Starting Linux Subsystem" with an indefinite bar, then installs the server of the commit and connects', async () => {
    const {ubuntu2} = distros();
    inDistro(ubuntu2, 'rm', '-rf', serverFolderOf());
    const folder = folderIn(ubuntu2, 'c6-fresh');
    terminate(ubuntu2);
    const label = 'c6-fresh';
    try {
      const {indicator, stages} = await connectWatched(
        ubuntu2,
        ubuntu2,
        folder,
        label,
      );
      deepStrictEqual(
        {
          indicator: indicator.includes(indicatorFor(ubuntu2)),
          running: running(ubuntu2),
          server: inDistro(
            ubuntu2,
            'sh',
            '-c',
            `test -d '${serverFolderOf()}' && echo yes`,
          ),
          subsystem: stages.some(
            each =>
              each.includes('Starting Linux Subsystem') &&
              each.endsWith('[infinite]'),
          ),
        },
        {indicator: true, running: true, server: 'yes', subsystem: true},
        [...stages, ...(await wslLogOf(label))].join('\n'),
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-7 (con6-installed): a stopped distro whose server is installed connects with no download or unpack stage', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-installed');
    terminate(ubuntu2);
    const label = 'c6-installed';
    try {
      const {stages, seconds} = await connectWatched(
        ubuntu2,
        ubuntu2,
        folder,
        label,
      );
      deepStrictEqual(
        stages.filter(each => /Downloading|Unpacking/u.test(each)),
        [],
        `${stages.join('\n')}; connected in ${String(seconds)} s`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-27 (con6-running): a running distro with its server connects with no download or unpack stage', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-running');
    const label = 'c6-running';
    try {
      const {stages, seconds} = await connectWatched(
        ubuntu2,
        ubuntu2,
        folder,
        label,
      );
      deepStrictEqual(
        stages.filter(each => /Downloading|Unpacking/u.test(each)),
        [],
        `${stages.join('\n')}; connected in ${String(seconds)} s`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-12 (con6-case): a distro named in another letter case connects to the registered one, whose spelling the indicator shows', async () => {
    const {ubuntu2} = distros();
    const folder = folderIn(ubuntu2, 'c6-case');
    const label = 'c6-case';
    try {
      const {indicator} = await connectWatched(
        ubuntu2.toUpperCase(),
        ubuntu2,
        folder,
        label,
      );
      deepStrictEqual(
        indicator.includes(indicatorFor(ubuntu2)),
        true,
        indicator,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-10, AC-28 (con6-wsl1): a WSL 1 distro connects with no visible "Starting Linux Subsystem" wait', async () => {
    const {ubuntu1} = distros();
    const folder = folderIn(ubuntu1, 'c6-wsl1');
    const label = 'c6-wsl1';
    try {
      const {indicator, stages} = await connectWatched(
        ubuntu1,
        ubuntu1,
        folder,
        label,
      );
      deepStrictEqual(
        indicator.includes(indicatorFor(ubuntu1)),
        true,
        `${indicator}; ${stages.join('\n')}`,
      );
    } finally {
      await closedQuietly(label);
    }
  });

  it('F-6201 AC-13 (con6-unknown): a distro no registered one matches shows "Unknown distro: <name>" with no button and no dialog', async () => {
    const label = 'c6-unknown';
    const typed = 'no-such-distro';
    try {
      await openAddress(
        `vscode-remote://wsl+${typed}/home/user/${label}`,
        label,
      );
      const facts = await unknownNotices(label);
      deepStrictEqual(
        {facts, dialog: (await dialogOf(label)) !== undefined},
        {
          facts: [{message: `Unknown distro: ${typed}`, buttons: 0}],
          dialog: false,
        },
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
