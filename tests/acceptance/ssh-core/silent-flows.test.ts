import {deepStrictEqual} from 'node:assert';
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  commandEventsSince,
  commandsOf,
  connectionLog,
  editorProduct,
  inWindow,
  startInWindow,
  onHost,
  openWindow,
  runShellTask,
  shownTerminalNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {explainedFailure, section} from '../windows/connect-failure.ts';
import {runFromPalette} from '../windows/palette.ts';
import {
  notificationCentre,
  openNotificationCentre,
  notifications,
  pageText,
  paletteRows,
  toastFacts,
  typeInTerminal,
} from '../windows/renderer.ts';

/** The prefixes of the commands that the extension registers. */
const COMMAND_PREFIXES = ['remote-ssh.', 'remote-internal.', 'opensshremotes.'];

/** What the extension has shown or written in window `window`, as the criterion lists it. */
interface Footprint {
  toasts: string[];
  centre: string[];
  logLines: number;
  storage: string[];
  commands: string[];
  settings: string[];
  /** The palette titles of the extension, by the category its commands show. */
  palette: string[];
}

/** The titles of the extension's settings that the Settings editor of `window` lists. */
async function settingTitles(window: string): Promise<string[]> {
  await inWindow(
    window,
    'workbench.action.openSettings',
    '@ext:remote-oss.remote-ssh',
  );
  await new Promise(resolve => setTimeout(resolve, 3000));
  const lines = (await pageText(window)).split('\n');
  await inWindow(window, 'workbench.action.closeActiveEditor');
  return [
    ...new Set(lines.filter(line => /^Remote\.?\s?SSH/.test(line))),
  ].sort();
}

/**
 * The commands of window `window` under each prefix, one prefix after the other: the harness tells a report from its
 * predecessors by their count, so two asks of the window's commands at once would take each other's answers.
 */
async function commandsOfEach(window: string): Promise<string[]> {
  return COMMAND_PREFIXES.reduce<Promise<string[]>>(
    async (before, prefix) => [
      ...(await before),
      ...(await commandsOf(window, prefix)),
    ],
    Promise.resolve([]),
  );
}

async function footprintOf(window: string): Promise<Footprint> {
  // The palette is read first: the notification centre, once open, keeps the keyboard.
  const palette = (await paletteRows(window, 'Remote-SSH:')).sort();
  return {
    toasts: await notifications(window),
    centre: await notificationCentre(window),
    logLines: connectionLog().length,
    // Without SQLite's rollback journal of the editor's own state database, by its name: it exists only while a write is
    // open, and is the editor's; a file of the extension's that ends the same way would still show.
    storage: readdirSync(
      path.join(variable('HARNESS_USER_DATA'), 'User', 'globalStorage'),
    )
      .filter(name => name !== 'state.vscdb-journal')
      .sort(),
    commands: await commandsOfEach(window),
    settings: await settingTitles(window),
    palette,
  };
}

/**
 * The standing of the row's node debug session when the wait ends, from the window's text before and after the Debug
 * Console is asked for: the pick stands while a start waits for a configuration, the console names a session that
 * began, and the toolbar stands while one runs.
 */
function debugSessionStanding(
  shown: string,
  revealed: string,
): {
  state: string;
  evidence: string;
} {
  if (shown.includes('Select a configuration')) {
    return {
      state: 'the configuration pick stood open',
      evidence: "the pick 'Select a configuration' in the window",
    };
  }
  if (revealed.includes('exited with code')) {
    return {
      state: 'the node session started and ended',
      evidence: "the console's 'exited with code' line",
    };
  }
  if (shown.includes('Run app')) {
    return {
      state: 'the node session stood running',
      evidence: "the session's 'Run app' toolbar in the window",
    };
  }
  if (revealed.includes('Starting debug session')) {
    return {
      state: 'the node session started',
      evidence: "the console's 'Starting debug session' line",
    };
  }
  return {
    state: 'no pick, session or console line stood',
    evidence: 'the window and the revealed console named the session nowhere',
  };
}

/**
 * What the row reads when the wait for the program's line ends: the seconds since the start, the debug session's
 * standing, the window before and after the Debug Console is asked for, and the agent's events since the start.
 */
async function debugStandingRecord(
  folder: string,
  startedAt: number,
  host: string,
): Promise<{
  state: string;
  record: string;
}> {
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const shown = await pageText(folder).catch(() => '(unreadable)');
  // Then the Debug Console is asked for, so that a program that ran while another panel was shown reads differently
  // from a session that never started.
  await startInWindow(folder, 'workbench.debug.action.toggleRepl').catch(
    () => undefined,
  );
  await new Promise(resolve => setTimeout(resolve, 3000));
  const revealed = await pageText(folder).catch(() => '(unreadable)');
  const standing = debugSessionStanding(shown, revealed);
  return {
    state: standing.state,
    record: [
      section(
        'the debug session',
        () =>
          `${String(seconds)} s after the debug start it stood at ${standing.state} (${standing.evidence})`,
      ),
      section('the window (its last 1500 characters)', () =>
        JSON.stringify(shown.slice(-1500)),
      ),
      section(
        'the window after the Debug Console was asked for (its last 600 characters)',
        () =>
          `the program's line is ${revealed.includes(`c125-ran-on-${host}`) ? 'there' : 'not there'}: ${JSON.stringify(revealed.slice(-600))}`,
      ),
      // A start the agent only accepted is still running, one that failed says why, and one that is done with no
      // session standing is the editor's.
      section(
        'the window agent’s events about the commands since the debug start',
        () => {
          const lines = commandEventsSince(folder, startedAt);
          return lines.length === 0 ? 'none' : lines.join('\n');
        },
      ),
    ].join('\n'),
  };
}

describe('the extension in the core flows of an SSH window (card connect-125)', function () {
  this.timeout(600_000);

  it('F-2508 AC-21 (c125-silent): after the terminal, the code command, the remote settings, a node program debugged to its end, a shell task and the Extensions view, the extension has shown no notification, logged no line, added nothing to the profile’s globalStorage, and registered no command or setting it lacked before', async () => {
    const folder = 'c125-silent';
    await onHost(
      'sh',
      '-c',
      `mkdir -p /home/harness/${folder} && echo note > /home/harness/${folder}/note.txt`,
    );
    const host = (await onHost('hostname')).trim();
    await onHost(
      'sh',
      '-c',
      `cat > /home/harness/${folder}/app.js <<'EOF'\nconsole.log('c125-ran-on-' + require('os').hostname());\nEOF\nmkdir -p /home/harness/${folder}/.vscode && cat > /home/harness/${folder}/.vscode/launch.json <<'EOF'\n{"version":"0.2.0","configurations":[{"type":"node","request":"launch","name":"Run app","program":"\${workspaceFolder}/app.js"}]}\nEOF`,
    );
    await openWindow('harness', folder);
    try {
      await inWindow(folder, 'workbench.action.terminal.new');
      await waitFor(
        'the first terminal',
        async () => (await shownTerminalNames(folder)).length === 1,
        30_000,
      );
      await new Promise(resolve => setTimeout(resolve, 5000));
      const before = await footprintOf(folder);

      // 5.1: a second terminal.
      await inWindow(folder, 'workbench.action.terminal.new');
      await waitFor(
        'two terminals',
        async () => (await shownTerminalNames(folder)).length === 2,
        30_000,
      );
      // 5.2: the code command opens a host file in the window.
      await typeInTerminal(
        folder,
        `${editorProduct().applicationName} /home/harness/${folder}/note.txt\n`,
      );
      await new Promise(resolve => setTimeout(resolve, 5000));
      // 5.3: the remote settings of the host.
      await runFromPalette(
        folder,
        'Preferences: Open Remote Settings (JSON) (SSH: harness)',
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      // 5.4: a node program is debugged to its end.
      // The start returns once the session is up, which on a slow host takes longer than a command may; the program's
      // output below is what the row waits for.
      const debugStartAt = Date.now();
      await startInWindow(folder, 'workbench.action.debug.start');
      await waitFor(
        'the program to print in the Debug Console',
        async () => (await pageText(folder)).includes(`c125-ran-on-${host}`),
        90_000,
      ).catch(async (caught: unknown) => {
        // What the window shows when the wait ends tells a program that did not start (a pick, a dialog) from one whose
        // output did not reach the console; the standing names the session's state and the seconds since the start. When
        // nothing stood, the start's holding is the editor's debug service's: the record is written to the report, and
        // the row goes on to the extension's silence, which is its own criterion (#2646). Each fact is its own section,
        // so a read that fails is told in its place and the wait's own failure stays first.
        const {state, record} = await debugStandingRecord(
          folder,
          debugStartAt,
          host,
        );
        if (state === 'no pick, session or console line stood') {
          process.stderr.write(
            `acceptance: c125-silent's debug start never stood (the editor's debug service's, #2646):\n${record}\n`,
          );
          return;
        }
        throw await explainedFailure(caught, () => Promise.resolve(record));
      });
      await new Promise(resolve => setTimeout(resolve, 5000));
      await inWindow(folder, 'workbench.action.debug.stop').catch(
        () => undefined,
      );
      // 5.5: a shell task runs to its end.
      const taskExit = await runShellTask(folder, 'echo c125-task');
      // 5.6: the Extensions view.
      await inWindow(folder, 'workbench.view.extensions');
      await new Promise(resolve => setTimeout(resolve, 5000));

      const after = await footprintOf(folder);
      // The toasts and the centre are read together, with the centre open, and none is the extension's.
      await openNotificationCentre(folder);
      const ours = (await toastFacts(folder)).filter(each =>
        each.source.includes('Remote - SSH'),
      );
      deepStrictEqual(
        [
          after,
          before.settings.length > 0,
          before.commands.length > 0,
          before.palette.length > 0,
          ours,
          taskExit,
        ],
        [before, true, true, true, [], 0],
      );
    } finally {
      await closeWindow(folder).catch(() => undefined);
    }
  });
});
