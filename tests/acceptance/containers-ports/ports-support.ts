import {execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {connect, createServer, type Server} from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  commandsOf,
  connectedToContainer,
  devContainerFolder,
  inWindow,
  reloadWindow,
  reopenStarted,
  runLabelArguments,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationCentre,
  portsRows,
  type PortsRow,
  quickInputsSince,
  watchQuickInput,
} from '../windows/renderer.ts';

export {freePort} from './free-ports.ts';

/** The prompts a window showed: a modal dialog open now, the placeholder of each quick input shown since the watch began, and every notification the centre holds. */
export interface Prompts {
  dialog: unknown;
  quickInputs: string[];
  notifications: string[];
}

/** Starts the history of the quick inputs of `window` and gives the mark that {@link promptsSince} reads from. */
export function watchPrompts(window: string): Promise<number> {
  return watchQuickInput(window);
}

/**
 * Every prompt of any kind that `window` has shown since `mark`, each read as a history: the dialog open, the quick
 * inputs that became visible and the notifications of the centre, which keeps those a toast let go of.
 */
export async function promptsSince(
  window: string,
  mark: number,
): Promise<Prompts> {
  return {
    dialog: await dialogOf(window),
    quickInputs: await quickInputsSince(window, mark),
    notifications: await notificationCentre(window),
  };
}

/** What a window that showed no prompt of any kind holds. */
export const NO_PROMPTS: Prompts = {
  dialog: undefined,
  quickInputs: [],
  notifications: [],
};

/** The command that focuses core's Ports view. */
const FOCUS_PORTS = '~remote.forwardedPorts.focus';

/** Whether a connection to `address` (`host:port`) is answered with what it sent. */
export function echoes(address: string): Promise<boolean> {
  const port = Number(address.slice(address.lastIndexOf(':') + 1));
  return new Promise(resolve => {
    const socket = connect({host: '127.0.0.1', port});
    socket.setTimeout(5000);
    socket.once('connect', () => {
      socket.write('ping\n');
    });
    socket.once('data', data => {
      socket.destroy();
      resolve(data.toString().includes('ping'));
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}

/** Shows the Ports view of window `window` once core has made it. */
export async function showPorts(window: string): Promise<void> {
  await waitFor(
    'core to register the Ports view',
    async () => (await commandsOf(window, FOCUS_PORTS)).includes(FOCUS_PORTS),
    30_000,
  );
  await inWindow(window, FOCUS_PORTS);
}

/**
 * The rows of the Ports view of window `window` once `ready` holds for them, or whatever they are after 30 s. Each read
 * is told to `trace` with the seconds since the call and the rows' ports, origins and processes, and with what
 * `alsoRead` gives at that read, so that a failure carries what the view showed.
 */
export async function rowsWhen(
  window: string,
  ready: (rows: PortsRow[]) => boolean,
  trace: string[] = [],
  alsoRead: () => Promise<string> = () => Promise.resolve(''),
): Promise<PortsRow[]> {
  let rows: PortsRow[] = [];
  const began = Date.now();
  await waitFor(
    'the Ports rows',
    async () => {
      rows = await portsRows(window).catch(() => []);
      const extra = await alsoRead().catch(() => 'unread');
      trace.push(
        `${String(Math.round((Date.now() - began) / 1000))} s: ${JSON.stringify(
          rows.map(shown => [shown.port, shown.origin, shown.runningProcess]),
        )}${extra === '' ? '' : ` ${extra}`}`,
      );
      return ready(rows);
    },
    30_000,
  ).catch(() => undefined);
  return rows;
}

/** The ports of the rows. */
export function portsOf(rows: readonly PortsRow[]): string[] {
  return rows.map(shown => shown.port);
}

/** The folder of the window `name` opened by `connectedWith`. */
export function folderOf(name: string): string {
  return path.join(variable('HARNESS_RUN_FOLDER'), name);
}

/** Writes `configuration` over the folder's devcontainer.json, as an edit of the file the window shows. */
export function editConfiguration(
  folder: string,
  configuration: Readonly<Record<string, unknown>>,
): void {
  writeFileSync(
    path.join(folder, '.devcontainer', 'devcontainer.json'),
    JSON.stringify({
      image: variable('HARNESS_DEVCONTAINER_IMAGE'),
      runArgs: runLabelArguments(),
      name: 'Forwards',
      ...configuration,
    }),
  );
}

/** Reloads window `window` and waits until it is connected to its container again. */
export async function reloaded(window: string): Promise<void> {
  await reloadWindow(window);
  await connectedToContainer(window);
}

/** The promisified docker runner of this suite. */
const execFileAsync = promisify(execFile);

/** Holds `port` on the host's loopback until the returned function is called. */
export async function occupy(port: number): Promise<() => Promise<void>> {
  const holder: Server = createServer();
  await new Promise<void>((resolve, reject) => {
    holder.once('error', reject);
    holder.listen(port, '127.0.0.1', resolve);
  });
  return () =>
    new Promise(resolve => {
      holder.close(() => {
        resolve();
      });
    });
}

/** Whether `port` can be bound on the host's loopback now. */
export async function isFree(port: number): Promise<boolean> {
  try {
    await (
      await occupy(port)
    )();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the client refuses at least one of `ports` on the loopback, where a forward binds by default: the condition
 * the rows of `elevateIfNeeded` and of a privileged remote port need. A client that binds them all (Windows, a macOS
 * that allows it, a Linux whose first unprivileged port is low) cannot make it.
 */
export async function clientRefusesAPortOf(
  ports: readonly number[],
): Promise<boolean> {
  const bound = await Promise.all(ports.map(port => isFree(port)));
  return bound.some(binds => !binds);
}

/**
 * Whether the client's own bind of `port` on the loopback is refused because another listener holds it (EADDRINUSE).
 * Any other refusal, such as EACCES on a privileged port that nothing holds, is not "held".
 */
async function isHeld(port: number): Promise<boolean> {
  const probe: Server = createServer();
  return new Promise<boolean>(resolve => {
    probe.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code === 'EADDRINUSE');
    });
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => {
        resolve(false);
      });
    });
  });
}

/**
 * Whether `local` is a substitute for the remote port `remote`: another port, which the forward holds, so that the
 * client's own bind of it is refused as in use. A privileged port that nothing holds is refused too, but as a denial,
 * and is not a substitute.
 */
export async function isSubstituteFor(
  remote: number,
  local: number,
): Promise<boolean> {
  return local !== remote && (await isHeld(local));
}

/** The local port of the one row `window` shows for remote `port`, once it is shown. */
export async function localPortOf(
  window: string,
  port: number,
): Promise<number> {
  const rows = await rowsWhen(window, shown =>
    portsOf(shown).includes(String(port)),
  );
  const address = rows.find(
    shown => shown.port === String(port),
  )?.forwardedAddress;
  return Number((address ?? '').split(':').at(-1));
}

/** How long a new terminal's shell may take to take a typed key, and how often the key is typed again until it does. */
const TERMINAL_READY_MILLISECONDS = 90_000;
const TERMINAL_READY_RETRY_MILLISECONDS = 5_000;

/**
 * Starts `command` in a new terminal of the window, as a user does: core's detection looks at the processes that
 * terminals started. The terminal has taken keys once a file it was told to touch is in the container, and the command
 * is typed only then: keys typed before a new terminal's shell is ready are lost, and a shell that is slow to start in a
 * window attached a moment before is not a listener that failed to run. The way to end every process of that command
 * comes back.
 */
async function inTerminal(
  window: string,
  containerId: string,
  command: string,
): Promise<() => Promise<void>> {
  const ready = `/tmp/terminal-ready-${String(Date.now())}`;
  await inWindow(window, 'workbench.action.terminal.new');
  const deadline = Date.now() + TERMINAL_READY_MILLISECONDS;
  let touched = false;
  while (!touched) {
    if (Date.now() > deadline) {
      throw new Error(
        `the new terminal of ${window} took no key in ${String(TERMINAL_READY_MILLISECONDS / 1000)} s: ${ready} was never made`,
      );
    }
    await inWindow(window, 'workbench.action.terminal.sendSequence', {
      text: `touch ${ready}\n`,
    });
    const until = Date.now() + TERMINAL_READY_RETRY_MILLISECONDS;
    while (!touched && Date.now() < until) {
      touched = await execFileAsync('docker', [
        'exec',
        containerId,
        'test',
        '-e',
        ready,
      ]).then(
        () => true,
        () => false,
      );
      if (!touched) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
  }
  await inWindow(window, 'workbench.action.terminal.sendSequence', {
    text: `${command} &\n`,
  });
  return async () => {
    await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      `pkill -f '[${command.charAt(0)}]${command.slice(1)}' || true`,
    ]).catch(() => undefined);
  };
}

/** How many times a listener is started in a new terminal before the start is given up. */
const LISTENER_STARTS = 3;

/**
 * Starts a listener on `port` in a terminal of the window (an echo server on every address), and comes back once the
 * container listens on it. Keys typed before a new terminal's shell is ready are lost, so a start that never ran is
 * ended and made again in a new terminal; it throws when none of the starts ran.
 */
export async function listenInTerminal(
  window: string,
  containerId: string,
  port: number,
  address = '',
): Promise<() => Promise<void>> {
  const command = `nc -lk ${address === '' ? '' : `-s ${address} `}-p ${String(port)} -e cat`;
  for (let start = 1; start <= LISTENER_STARTS; start += 1) {
    const stop = await inTerminal(window, containerId, command);
    try {
      await waitFor(
        `a listener on ${String(port)}`,
        async () => (await listeningPorts(containerId)).includes(String(port)),
        15_000,
      );
      return stop;
    } catch {
      await stop();
    }
  }
  throw new Error(
    `the listener on ${String(port)} never ran in ${String(LISTENER_STARTS)} starts; the container's nc and its processes: ${await listenerFacts(containerId)}`,
  );
}

/** What the container says about `nc` and the processes that could hold a listener, for the message of a start that never ran. */
async function listenerFacts(containerId: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'sh',
    '-c',
    'command -v nc; nc -h 2>&1 | head -3; ps -eo pid,args 2>&1 | grep -E "[n]c -l|[s]hell|[b]ash|[s]h -c" | head -8',
  ]).catch((error: unknown) => ({stdout: String(error)}));
  return JSON.stringify(stdout);
}

/** The ports the container listens on, as its netstat reports them. */
export async function listeningPorts(containerId: string): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'netstat',
    '-ltn',
  ]);
  return stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('tcp'))
    .map(line => {
      const address = line.split(/\s+/)[3] ?? '';
      return address.slice(address.lastIndexOf(':') + 1);
    })
    .filter(text => text !== '')
    .sort();
}

/**
 * The port the server lib-server started in container `containerId` listens on, from the last ready line of the
 * server's own log; `undefined` when the log names a socket instead of a port. The start itself passes a
 * system-chosen port, so the ready line is the only place the bound port is.
 */
export async function serverPortOf(
  containerId: string,
): Promise<string | undefined> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    containerId,
    'sh',
    '-c',
    "find /home /root -maxdepth 3 -name '.*.log' 2>/dev/null | while read -r f; do sed -n 's/^Extension host agent listening on \\([0-9][0-9]*\\)$/\\1/p' \"$f\"; done | tail -n 1",
  ]);
  const port = stdout.trim();
  return port === '' ? undefined : port;
}

/**
 * Called inside a `describe`: closes the windows and removes the containers its `connectedWith` made after each row,
 * and gives that function, which opens a folder with `configuration` in a window and connects it to its container.
 */
export function portsWindows(): {
  connectedWith: (
    name: string,
    configuration: Readonly<Record<string, unknown>>,
    /** Runs once the window has reloaded into its container's authority and before it is connected, to watch what the connect does. */
    whileConnecting?: (window: string) => Promise<void>,
  ) => Promise<string>;
  /** Closes `window` now, so that the clean-up after the row does not. */
  closeNow: (window: string) => Promise<void>;
} {
  const opened: string[] = [];
  const folders: string[] = [];
  afterEach(async () => {
    for (const window of opened.splice(0)) {
      await closeWindow(window);
    }
    for (const folder of folders.splice(0)) {
      await removeContainers(folder);
    }
  });
  return {
    connectedWith: async (name, configuration, whileConnecting) => {
      const folder = devContainerFolder(name, {
        name: 'Forwards',
        ...configuration,
      });
      folders.push(folder);
      const window = await openFolderWindow(folder);
      opened.push(window);
      await reopenStarted(window);
      await whileConnecting?.(window);
      await connectedToContainer(window);
      return window;
    },
    closeNow: async window => {
      opened.splice(opened.indexOf(window), 1);
      await closeWindow(window);
    },
  };
}
