import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedWithin,
  editorProduct,
  inspectedIn,
  inWindow,
  onHost,
  openWindow,
  reloadWindow,
  settingIn,
  shownTerminalNames,
  terminalNames,
  waitFor,
} from '../windows/harness.ts';
import {runFromPalette} from '../windows/palette.ts';
import {
  chooseQuickPickRow,
  pageText,
  pressEscape,
  quickPickGroups,
  quickPickRows,
  terminalText,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** Writes `text` to `path` on the host, making the folder first. */
async function writeOnHost(path: string, text: string): Promise<void> {
  await onHost(
    'sh',
    '-c',
    `mkdir -p "$(dirname '${path}')" && cat > '${path}' <<'EOF'\n${text}\nEOF`,
  );
}

/**
 * Opens window `folder` on the host and creates its first terminal: the editor's lists of terminal profiles, debug
 * configurations and tasks stay empty in a remote window until it has used its terminals, whatever the extension does.
 */
async function windowWithTerminal(folder: string): Promise<void> {
  await openWindow('harness', folder);
  await inWindow(folder, 'workbench.action.terminal.new');
  await waitFor(
    'the first terminal',
    async () => (await shownTerminalNames(folder)).length === 1,
    30_000,
  );
  await new Promise(resolve => setTimeout(resolve, 4000));
}

/** The process ids of the server's pid files on the host, sorted: the same ones before and after mean the same server. */
async function serverProcessIds(): Promise<string[]> {
  const pidText = await onHost(
    'sh',
    '-c',
    `cat /home/harness/${editorProduct().serverDataFolderName}/.*.pid`,
  );
  return pidText
    .split('\n')
    .filter(line => line.trim() !== '')
    .sort();
}

/** Waits until the quick pick of window `folder` has rows, and gives the label of each with the heading of the group it starts. */
async function groupsOf(folder: string): Promise<Array<[string, string]>> {
  await waitFor(
    'the rows of the pick',
    async () => (await quickPickGroups(folder)).length > 0,
    30_000,
  );
  return quickPickGroups(folder);
}

/** The setting that names the profile a new terminal opens. */
const DEFAULT_PROFILE = 'terminal.integrated.defaultProfile.linux';

/**
 * What tells a window that missed the emptying of the host's machine settings from one that never could read it: what the
 * window reads and every scope of the setting it knows, what the host holds at the file, and whether the window reads
 * the setting without zsh once the file is written with another content, and after how long.
 */
async function cleanupFacts(window: string, file: string): Promise<string> {
  const onFile = await onHost(
    'sh',
    '-c',
    `ls -l '${file}' 2>&1; cat '${file}' 2>&1`,
  ).catch((failed: unknown) => String(failed));
  const facts: Record<string, unknown> = {
    value: await settingIn(window, DEFAULT_PROFILE),
    inspected: await inspectedIn(window, DEFAULT_PROFILE),
    onHost: onFile,
  };
  await onHost('sh', '-c', `printf '%s' '{"c2641.probe": true}' > '${file}'`);
  const began = Date.now();
  facts.readWithoutZshAfterRewriteMilliseconds = await waitFor(
    `window ${window} to read ${DEFAULT_PROFILE} without zsh after the file was written again`,
    async () => (await settingIn(window, DEFAULT_PROFILE)) !== 'zsh',
    10_000,
  ).then(
    () => Date.now() - began,
    () => 'not within 10 s',
  );
  await onHost('sh', '-c', `printf '%s' '{}' > '${file}'`);
  return JSON.stringify(facts);
}

describe('the lists and the reload of an SSH window that uses its terminals (card connect-125)', function () {
  this.timeout(300_000);

  it('F-2508 AC-14 (reading-1768-terminal-first): Select Default Profile lists the host’s shells, each detected one with a path that exists on the host', async () => {
    await windowWithTerminal('c125-profiles');
    try {
      await runFromPalette('c125-profiles', 'Terminal: Select Default Profile');
      await waitForQuickPick('c125-profiles', 30_000);
      await waitFor(
        'the profiles',
        async () => (await quickPickRows('c125-profiles')).length > 0,
        30_000,
      );
      const rows = await quickPickRows('c125-profiles');
      await pressEscape('c125-profiles');
      const detected = rows
        .map(entry => entry.description)
        .filter(description => description.startsWith('/'));
      const missing = (
        await onHost(
          'sh',
          '-c',
          `for path in ${detected.join(' ')}; do [ -e "$path" ] || echo "$path"; done`,
        )
      ).trim();
      deepStrictEqual(
        [
          missing,
          ['/bin/ash', '/bin/sh', '/bin/csh'].every(path =>
            detected.includes(path),
          ),
        ],
        ['', true],
      );
    } finally {
      await closeWindow('c125-profiles').catch(() => undefined);
    }
  });

  it('F-2508 AC-28 (reading-1768-terminal-first): Select and Start Debugging lists the configuration used before under Most Recent, the other under launch.json, then Node.js... under contributed and Add Configuration... under configure', async () => {
    const root = '/home/harness/c125-select';
    await writeOnHost(`${root}/app.js`, "console.log('c125');");
    await writeOnHost(
      `${root}/.vscode/launch.json`,
      JSON.stringify({
        version: '0.2.0',
        configurations: ['Run app', 'Other app'].map(name => ({
          type: 'node',
          request: 'launch',
          name,
          program: '${workspaceFolder}/app.js',
        })),
      }),
    );
    await windowWithTerminal('c125-select');
    try {
      inWindow('c125-select', 'workbench.action.debug.selectandstart').catch(
        () => undefined,
      );
      await groupsOf('c125-select');
      await chooseQuickPickRow('c125-select', 'Run app');
      await waitFor(
        'the configuration to have run',
        async () =>
          (await pageText('c125-select')).includes('Debugging started'),
        60_000,
      );
      await inWindow('c125-select', 'workbench.action.debug.stop');
      // The editor records the configuration it ran a moment after the session ends: ask again until it lists it first.
      let groups: Array<[string, string]> = [];
      let placeholder = '';
      for (let attempt = 0; attempt < 6; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 3000));
        inWindow('c125-select', 'workbench.action.debug.selectandstart').catch(
          () => undefined,
        );
        groups = await groupsOf('c125-select');
        placeholder = (await waitForQuickPick('c125-select', 30_000))
          .placeholder;
        await pressEscape('c125-select');
        if (groups[0]?.[1] === 'Most Recent') {
          break;
        }
      }
      deepStrictEqual(
        [placeholder, groups],
        [
          'Type the name of a launch configuration to run.',
          [
            ['Run app', 'Most Recent'],
            ['Other app', 'launch.json'],
            ['Node.js...', 'contributed'],
            ['Add Configuration...', 'configure'],
          ],
        ],
      );
    } finally {
      await closeWindow('c125-select').catch(() => undefined);
    }
  });

  it('F-2508 AC-29 (reading-1768-terminal-first): Run Task runs a shell task of the host in a terminal named after it, which shows the host’s name between the two lines', async () => {
    await writeOnHost(
      '/home/harness/c125-task/.vscode/tasks.json',
      JSON.stringify({
        version: '2.0.0',
        tasks: [
          {
            label: 'where',
            type: 'shell',
            command: 'echo "TASKHOST:$(hostname)"',
          },
        ],
      }),
    );
    await windowWithTerminal('c125-task');
    try {
      inWindow('c125-task', 'workbench.action.tasks.runTask').catch(
        () => undefined,
      );
      await groupsOf('c125-task');
      await chooseQuickPickRow('c125-task', 'where');
      await groupsOf('c125-task');
      await chooseQuickPickRow(
        'c125-task',
        'Continue without scanning the task output',
      );
      await waitFor(
        'the task’s terminal to have ended its run',
        async () =>
          (await terminalText('c125-task')).includes(
            'Terminal will be reused by tasks, press any key to close it.',
          ),
        60_000,
      );
      const host = (await onHost('hostname')).trim();
      const text = await terminalText('c125-task');
      const start = text.indexOf('Executing task: ');
      const output = text.indexOf(`TASKHOST:${host}`);
      const end = text.indexOf(
        'Terminal will be reused by tasks, press any key to close it.',
      );
      deepStrictEqual(
        [
          (await terminalNames('c125-task')).includes('where'),
          start >= 0 && start < output && output < end,
        ],
        [true, true],
      );
    } finally {
      await closeWindow('c125-task').catch(() => undefined);
    }
  });

  it('F-2508 AC-17 (c125-reload): after Reload Window the window is connected again and its terminals are revived', async () => {
    await windowWithTerminal('c125-reload');
    try {
      await inWindow('c125-reload', 'workbench.action.terminal.new');
      await waitFor(
        'two terminals',
        async () => (await shownTerminalNames('c125-reload')).length === 2,
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, 5000));
      const before = await shownTerminalNames('c125-reload');
      const serverBefore = await serverProcessIds();
      await reloadWindow('c125-reload');
      await connectedWithin('c125-reload', 60_000);
      // A revived terminal is listed before it is named, so the wait is for the names, not the count.
      await waitFor(
        'the terminals to be revived under their names',
        async () =>
          JSON.stringify(await shownTerminalNames('c125-reload')) ===
          JSON.stringify(before),
        60_000,
      );
      deepStrictEqual(
        [await shownTerminalNames('c125-reload'), await serverProcessIds()],
        [before, serverBefore],
      );
    } finally {
      await closeWindow('c125-reload').catch(() => undefined);
    }
  });

  it('F-2508 AC-36 (c125-zsh-default): terminal.integrated.defaultProfile.linux set to zsh in the remote settings of a host that has zsh gives a new terminal whose tab is zsh', async () => {
    const file = `/home/harness/${editorProduct().serverDataFolderName}/data/Machine/settings.json`;
    await onHost(
      'sh',
      '-c',
      `mkdir -p "$(dirname '${file}')" && printf '%s' '{"terminal.integrated.defaultProfile.linux": "zsh"}' > '${file}'`,
    );
    await openWindow('harness', 'c125-zsh');
    const failures: unknown[] = [];
    try {
      await inWindow('c125-zsh', 'workbench.action.terminal.new');
      await waitFor(
        'a tab named zsh',
        async () => (await shownTerminalNames('c125-zsh')).includes('zsh'),
        30_000,
      );
      deepStrictEqual(await shownTerminalNames('c125-zsh'), ['zsh']);
    } catch (error) {
      failures.push(error);
    }
    // The file is emptied, not removed: the server missed a removal of it every second time in a measurement (card #2641;
    // twelve rounds on a runner, the window kept reading zsh for 20 s), and read every write of it.
    await onHost('sh', '-c', `printf '%s' '{}' > '${file}'`);
    try {
      // The server reads its machine settings as they change, not at once: the next terminal of the launch opens in the
      // default shell only when the window reads the setting without zsh (a terminal of zsh in c80-shell, batch 7).
      await waitFor(
        `window c125-zsh to read ${DEFAULT_PROFILE} without zsh`,
        async () => (await settingIn('c125-zsh', DEFAULT_PROFILE)) !== 'zsh',
        30_000,
      );
    } catch (error) {
      failures.push(
        new Error(
          `${error instanceof Error ? error.message : String(error)}; facts: ${await cleanupFacts('c125-zsh', file).catch((failed: unknown) => `not gathered: ${String(failed)}`)}`,
          {cause: error},
        ),
      );
    }
    await closeWindow('c125-zsh').catch(() => undefined);
    // The row's own error comes first; a wait that timed out after a passing row fails the row by itself.
    if (failures.length > 0) {
      throw failures[0];
    }
  });
});
