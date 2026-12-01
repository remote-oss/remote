import {
  closeWindow,
  connectedWithin,
  connectionLog,
  inWindow,
  onHostAs,
  openWindow,
  appendScript,
  recordLines,
  runProcessTask,
  terminalNames,
  waitFor,
} from '../windows/harness.ts';
import {
  connectSurface,
  statusItemText,
  windowTitle,
} from '../windows/renderer.ts';
import {
  closeAllButLocal,
  dismissals,
  INSTALL_MILLISECONDS,
} from '../windows/maintenance.ts';

/** Writes `text` as `file` under the home folder of host user `user`; the text goes through base64, so any text is safe. */
export async function writeHomeFile(
  user: string,
  file: string,
  text: string,
): Promise<void> {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  await onHostAs(
    user,
    'sh',
    '-c',
    `mkdir -p "$(dirname "$HOME/${file}")" && printf %s '${encoded}' | base64 -d > "$HOME/${file}"`,
  );
}

/** Removes the files `files` under the home folder of host user `user`. */
export async function removeHomeFiles(
  user: string,
  ...files: string[]
): Promise<void> {
  await onHostAs(
    user,
    'sh',
    '-c',
    `cd "$HOME" && rm -rf ${files.map(each => `'${each}'`).join(' ')}`,
  );
}

/** Whether a server of the editor runs as host user `user`. */
async function serverRuns(user: string): Promise<boolean> {
  const output = await onHostAs(
    user,
    'sh',
    '-c',
    'pgrep -u "$(id -u)" -f "[v]scodium-server-insiders" || true',
  );
  return output.trim() !== '';
}

/** Stops the server of host user `user`, so that the next connect starts one that reads the startup files again. */
async function stopServer(user: string): Promise<void> {
  await onHostAs(
    user,
    'sh',
    '-c',
    'pkill -u "$(id -u)" -f "[v]scodium-server-insiders" || true',
  );
  await waitFor(
    `the server of ${user} to stop`,
    async () => !(await serverRuns(user)),
    30_000,
  );
}

/**
 * Opens window `window` on the alias of host user `user`, on a folder in the home of `owner`, connects it, runs `body`,
 * and closes the window. The owner is the account that logs in where another account may not enter its home.
 */
export async function withWindow<Result>(
  user: string,
  window: string,
  body: () => Promise<Result>,
  owner = 'harness',
): Promise<Result> {
  const mark = connectionLog().length;
  await openWindow(user, window, owner);
  try {
    try {
      await connectedWithin(window, INSTALL_MILLISECONDS, owner);
    } catch (caught) {
      // The connection log of the window says how far the connect got.
      throw new Error(
        `${caught instanceof Error ? caught.message : String(caught)}; the log since the window opened: ${JSON.stringify(connectionLog().slice(mark).slice(-40))}`,
        {cause: caught},
      );
    }
    return await body();
  } finally {
    await closeWindow(window);
  }
}

/** The environment the server of `window` gives a task, as a map: the task writes it to a file that is read as `user`. */
export async function taskEnvironment(
  window: string,
  user: string,
  label: string,
): Promise<Record<string, string>> {
  const file = `/tmp/${label}-env`;
  await runProcessTask(window, '/bin/sh', ['-c', `env > ${file}`]);
  return takeEnvironment(user, file);
}

/** The `NAME=value` lines of `file`, written on the host as `user`, as a map; the file is removed. */
export async function takeEnvironment(
  user: string,
  file: string,
): Promise<Record<string, string>> {
  const text = await onHostAs(user, 'cat', file);
  await onHostAs(user, 'rm', '-f', file);
  return Object.fromEntries(
    text
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  );
}

/** Opens a new terminal in `window` and gives whether a tab is named exactly `shell`, polling for up to 10 s. */
export async function newTerminalIs(
  window: string,
  shell: string,
): Promise<boolean> {
  await inWindow(window, 'workbench.action.terminal.new');
  const deadline = Date.now() + 10_000;
  let named = (await terminalNames(window)).includes(shell);
  while (!named && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    named = (await terminalNames(window)).includes(shell);
  }
  return named;
}

/** The lines of the record of `window` for a surface: the notices, the failure dialogs. */
export function surfaceLines(window: string, surface: string): string[] {
  return recordLines(surface, window).map(line => line.question);
}

/** The names of the variables of `environment` that start with `prefix`, sorted. */
export function marked(
  environment: Record<string, string>,
  prefix: string,
): string[] {
  return Object.keys(environment)
    .filter(key => key.startsWith(prefix))
    .sort();
}

/** The buttons of the failure dialog, in the order the editor lists them. */
export const FAILURE_BUTTONS = ['Close Remote', 'Retry', 'More Actions...'];

/** The failure dialog and the pick lines of a window whose connect failed. */
export interface FailedConnect {
  /**
   * The first failure dialog: its text, its buttons, the milliseconds from the window's opening to it, and from the
   * first progress of the connect to it.
   */
  dialog: {
    question: string;
    buttons: string[];
    milliseconds: number;
    sinceConnectStarted: number;
  };
}

/**
 * Opens window `window` on the alias of host user `user`, with the dialog of its failure and the pick after it
 * dismissed, and gives that dialog once it is shown.
 */
export async function failedOn(
  user: string,
  window: string,
  wait = 120_000,
): Promise<FailedConnect> {
  appendScript([...dismissals(window)]);
  const began = Date.now();
  await openWindow(user, window);
  await waitFor(
    `the failure dialog of ${window}`,
    () => recordLines('failureDialog', window).some(line => line.time >= began),
    wait,
  );
  const line = recordLines('failureDialog', window).find(
    each => each.time >= began,
  );
  const connecting = recordLines('progress', window).find(
    each =>
      each.time >= began && each.question.startsWith('Setting up SSH Host'),
  );
  return {
    dialog: {
      question: line?.question ?? '',
      buttons: line?.buttons ?? [],
      milliseconds: (line?.time ?? began) - began,
      sinceConnectStarted: (line?.time ?? began) - (connecting?.time ?? began),
    },
  };
}

/**
 * Makes the next connect of host user `user` start everything again: every window but the local one is closed and the
 * shared SSH helper with it, so that no layer one captured earlier is kept, and the user's server is stopped.
 */
export async function freshServer(user: string): Promise<void> {
  await closeAllButLocal();
  await stopServer(user);
}

/** The title of window `window` and its remote indicator once that reads `indicator`, with the toasts it shows. */
export async function windowFace(
  window: string,
  indicator: string,
): Promise<{title: string; indicator: string; toasts: string[]}> {
  const read = await statusItemText(window, 'status.host', indicator, 30_000);
  return {
    title: await windowTitle(window),
    indicator: read,
    toasts: (await connectSurface(window)).toasts,
  };
}

/** How long a new terminal's name is given to settle, in milliseconds: it is named after it opens. */
const TERMINAL_NAME_MILLISECONDS = 15_000;

/**
 * The names of window `window`'s terminals once one of them is named exactly `shell`, or as they are when the wait for
 * it ends: a new terminal is named after it opens, later on a slower machine, so a read right after it opens can miss it.
 */
export async function terminalsNamed(
  window: string,
  shell: string,
): Promise<string[]> {
  const deadline = Date.now() + TERMINAL_NAME_MILLISECONDS;
  let names = await terminalNames(window);
  while (!names.includes(shell) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    names = await terminalNames(window);
  }
  return names;
}
