import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  commandEventsSince,
  connectedToContainer,
  containersLog,
  devContainersOf,
  inWindow,
  reloadingAction,
  reloadingCommand,
  reloadWindow,
  rendererLines,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {removeContainers} from '../windows/folder-windows.ts';
import {
  resolveMillisecondsOf,
  resolveStartDelayOf,
  stampedContainersLogBetween,
} from '../windows/containers-log-times.ts';
import {logLinesBetween} from '../windows/reconnection-state.ts';
import {
  RELOAD_RESOLVE_STARTS_WITHIN_MILLISECONDS,
  reloadConnectedMilliseconds,
  reloadResolveMilliseconds,
} from '../windows/reload-bounds.ts';
import {
  containerLabel,
  coreButtons,
  labelNote,
} from '../windows/platform-forms.ts';
import {
  answerDialog,
  answerNotification,
  dialogKindOf,
  dialogOf,
  notificationCentre,
  paletteRows,
  primaryButtonOf,
  statusBarText,
  toastDetails,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {
  COUNTDOWN,
  NOTICE_START,
  docker,
  eventually,
  logSince,
  serverPortsOf,
  serverProcessesOf,
  settledWindow,
} from './resolve-support.ts';

/** What core's terminal dialog for a connection that cannot be restored says. */
const CANNOT_RECONNECT = 'Cannot reconnect. Please reload the window.';

/** The lines of our log that answer one reconnection attempt of core. */
function attemptsIn(lines: readonly string[]): string[] {
  return lines.filter(line => line.startsWith('reconnection: '));
}

/** The gaps in milliseconds between core's first four reconnection attempts: at once, then after 5, 5 and 10 s (BR-7). */
const SCHEDULE_GAPS = [5000, 5000, 10_000];

/** The S286 phases "Reconnection attempt N" that the lines hold, one per attempt of core. */
function phasesIn(lines: readonly string[]): string[] {
  return lines.filter(line => /^Reconnection attempt \d+$/.test(line));
}

/** The gaps in milliseconds between core's first eight reconnection attempts: at once, then after 5, 5, then 10 s five times (BR-7). */
const FULL_SCHEDULE = [5000, 5000, 10_000, 10_000, 10_000, 10_000, 10_000];

/** The numbers of the S286 phases that the lines hold, in order. */
function numbersOf(lines: readonly string[]): number[] {
  return phasesIn(lines).map(line => Number(/\d+/.exec(line)?.[0]));
}

/** The gaps in milliseconds between consecutive `arrivals`. */
function gapsOf(arrivals: readonly number[]): number[] {
  return arrivals
    .slice(1)
    .map((arrival, index) => arrival - (arrivals[index] ?? 0));
}

/** Waits `milliseconds`. */
async function pause(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** Kills every server process of container `containerId`. */
async function killServer(containerId: string): Promise<void> {
  const servers = await serverProcessesOf(containerId);
  await docker(
    'exec',
    containerId,
    'kill',
    '-9',
    ...servers.map(server => String(server.processId)),
  );
}

/** The text of the countdown dialog of window `name`, once it shows, within `milliseconds`. */
async function countdownIn(name: string, milliseconds: number) {
  return eventually(
    'the countdown dialog',
    async () => {
      const shown = await dialogOf(name);
      return shown !== undefined && COUNTDOWN.test(shown.details)
        ? shown
        : undefined;
    },
    milliseconds,
  );
}

/** Connects a settled window on a new folder named `label` and gives it with the server's port and the log mark taken before. */
async function connectedWithPort(label: string) {
  const mark = containersLog().length;
  const connected = await settledWindow(label);
  const [port = 0] = serverPortsOf(logSince(mark));
  return {...connected, port};
}

/** How often the reload of c43-five-minutes samples what its window shows, in milliseconds. */
const SAMPLE_MILLISECONDS = 5000;

const execFileAsync = promisify(execFile);

/** How long `program` takes to run with `programArguments`, in milliseconds, or how it failed. */
async function runMilliseconds(
  program: string,
  programArguments: string[],
): Promise<string> {
  const began = Date.now();
  try {
    await execFileAsync(program, programArguments, {timeout: 120_000});
    return String(Date.now() - began);
  } catch (caught) {
    return `failed after ${String(Date.now() - began)} (${String(caught).slice(0, 80)})`;
  }
}

/**
 * How fast the engine runs a program in container `containerId`: the server's node, and `true`, three times each
 * through `docker exec -i` as the relay of every socket of the window starts one, and the VM the engine runs in.
 */
async function engineSpeedOf(containerId: string): Promise<string> {
  const node =
    '"$(dirname "$(readlink -f "$HOME"/.*-server*/bin/*/node)")"/node';
  const nodeRuns: string[] = [];
  const trueRuns: string[] = [];
  for (let round = 0; round < 3; round += 1) {
    nodeRuns.push(
      await runMilliseconds('docker', [
        'exec',
        '-i',
        containerId,
        'sh',
        '-c',
        `${node} -e 0`,
      ]),
    );
  }
  for (let round = 0; round < 3; round += 1) {
    trueRuns.push(
      await runMilliseconds('docker', ['exec', '-i', containerId, 'true']),
    );
  }
  const machine = await execFileAsync('colima', ['status']).then(
    done => `${done.stdout}${done.stderr}`.trim().slice(0, 300),
    (caught: unknown) => `unavailable: ${String(caught).slice(0, 100)}`,
  );
  return `docker exec of the server's node -e 0: ${nodeRuns.join(', ')} ms; of true: ${trueRuns.join(', ')} ms; colima status: ${machine}`;
}

/** The lines of a window's renderer log that tell what its remote connection did. */
const REMOTE_CONNECTION_LINE =
  /remote|Management|ExtensionHost|reconnect|connection|timed out/iu;

/** How long a call to the window's remote file system takes to be answered, in milliseconds. */
async function remoteCallMilliseconds(name: string): Promise<number> {
  const began = Date.now();
  await inWindow(name, 'acceptance.agent.statFolder');
  return Date.now() - began;
}

/** The lines of window `name`'s renderer log about its remote connection from `sinceMs` on, or what stopped them being read. */
function remoteConnectionLines(name: string, sinceMs: number): string[] {
  try {
    return logLinesBetween(
      rendererLines(name).filter(line => REMOTE_CONNECTION_LINE.test(line)),
      sinceMs,
      Date.now() + 60_000,
      80,
      220,
    );
  } catch (caught) {
    return [`the renderer log could not be read: ${String(caught)}`];
  }
}

/**
 * What window `name` shows now, `since` milliseconds after the click, told to `tell` as it is read: first the indicator
 * and the title, which the page answers, then its remote name, which the window's agent answers and which does not
 * come back while the agent is hung. A line that is told stays, so a hung agent leaves the indicator and the title.
 */
async function windowSeen(
  name: string,
  since: number,
  tell: (line: string) => void,
): Promise<void> {
  const after = `${String((Date.now() - since) / 1000)} s`;
  let shown: string;
  try {
    shown = `indicator ${JSON.stringify(await statusBarText(name, 'status.host'))}, title ${JSON.stringify(await windowTitle(name))}`;
  } catch (caught) {
    shown = `the page is not readable (${String(caught).slice(0, 80)})`;
  }
  tell(`${after}: ${shown}, remote name not answered yet`);
  try {
    tell(
      `${after}: ${shown}, remote ${String((await windowState(name)).remoteName)}`,
    );
  } catch (caught) {
    tell(
      `${after}: ${shown}, remote name not readable (${String(caught).slice(0, 80)})`,
    );
  }
}

describe('F-0502 reconnection and the give-up rules (card containers-43)', function () {
  this.timeout(900_000);

  it('F-0502 AC-6 (c43-stop): a stopped container gives core’s terminal dialog within 15 s with the indicator disconnected and one answered attempt; Reload Window starts the container and a new server on a new port', async () => {
    const {name, containerId, folder, port} =
      await connectedWithPort('c43-stop');
    try {
      const mark = containersLog().length;
      const began = Date.now();
      await docker('stop', containerId);
      const dialog = await waitForDialog(name, 30_000);
      const seconds = (Date.now() - began) / 1000;
      const indicator = await statusBarText(name, 'status.host');
      await pause(20_000);
      const attempts = phasesIn(logSince(mark));
      await answerDialog(name, 'Reload Window');
      await connectedToContainer(name);
      const state = {
        details: dialog.details,
        buttons: [...dialog.buttons],
        withinFifteenSeconds: seconds < 15,
        indicator,
        attempts,
        status: await docker('inspect', '-f', '{{.State.Status}}', containerId),
        newPort: serverPortsOf(logSince(mark)).every(each => each !== port),
      };
      await closeWindow(name);
      deepStrictEqual(
        state,
        {
          details: CANNOT_RECONNECT,
          buttons: coreButtons(['Cancel', 'Reload Window']),
          withinFifteenSeconds: true,
          indicator: `Disconnected from ${containerLabel('c43-stop')}`,
          attempts: ['Reconnection attempt 1'],
          status: 'running',
          newPort: true,
        },
        labelNote('c43-stop'),
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-40 (c43-restart): a restarted container gives the terminal dialog within 6 s and keeps it for 60 s although the container runs again, with one attempt; Reload Window connects a new server on a new port', async () => {
    const {name, containerId, folder, port} =
      await connectedWithPort('c43-restart');
    try {
      const mark = containersLog().length;
      const began = Date.now();
      await docker('restart', '-t', '2', containerId);
      const dialog = await waitForDialog(name, 30_000);
      const seconds = (Date.now() - began) / 1000;
      await pause(60_000);
      const state = {
        details: dialog.details,
        buttons: [...dialog.buttons],
        withinSixSeconds: seconds < 6,
        stillShown: (await dialogOf(name))?.details,
        indicator: await statusBarText(name, 'status.host'),
        running: await docker(
          'inspect',
          '-f',
          '{{.State.Status}}',
          containerId,
        ),
        attempts: phasesIn(logSince(mark)).length,
      };
      await answerDialog(name, 'Reload Window');
      await connectedToContainer(name);
      const newPort = serverPortsOf(logSince(mark)).every(
        each => each !== port,
      );
      await closeWindow(name);
      deepStrictEqual(
        {...state, newPort},
        {
          details: CANNOT_RECONNECT,
          buttons: coreButtons(['Cancel', 'Reload Window']),
          withinSixSeconds: true,
          stillShown: CANNOT_RECONNECT,
          indicator: `Disconnected from ${containerLabel('c43-restart')}`,
          running: 'running',
          attempts: 1,
          newPort: true,
        },
        labelNote('c43-restart'),
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-39 (c43-pause): a paused container is waited for with attempts and no give-up, and after the unpause the window is connected again to its server without a start', async () => {
    const {name, containerId, folder} = await connectedWithPort('c43-pause');
    try {
      const mark = containersLog().length;
      await docker('pause', containerId);
      const reconnecting = await eventually(
        'the Reconnecting indicator',
        async () => {
          const text = await statusBarText(name, 'status.host');
          return text.startsWith('Reconnecting to Dev Container:')
            ? text
            : undefined;
        },
        60_000,
      );
      await countdownIn(name, 90_000);
      await pause(40_000);
      const whilePaused = {
        terminal: (await dialogOf(name))?.details === CANNOT_RECONNECT,
        attempts: phasesIn(logSince(mark)),
      };
      await docker('unpause', containerId);
      const returned = await eventually(
        `the indicator to return (${labelNote('c43-pause')})`,
        async () => {
          const text = await statusBarText(name, 'status.host');
          return text === containerLabel('c43-pause') ? text : undefined;
        },
        60_000,
      );
      const after = logSince(mark);
      const serverLog = await docker(
        'exec',
        containerId,
        'sh',
        '-c',
        "find / -xdev -name '*.log' -exec grep -l 'The client has reconnected.' {} + 2>/dev/null | head -n 1",
      );
      const dialog = await dialogOf(name);
      await closeWindow(name);
      deepStrictEqual(
        {
          reconnecting,
          terminal: whilePaused.terminal,
          attemptsWhilePaused: whilePaused.attempts.length >= 2,
          gaveUp: after.some(line => line.endsWith('containerGone')),
          notRunning: after.some(line => line.includes('is not running')),
          numbered: numbersOf(after).every(
            (number, index) => number === index + 1,
          ),
          returned,
          dialog,
          startedAgain: after.includes('Starting VS Code Server'),
          newPort: serverPortsOf(after),
          clientReconnected: serverLog !== '',
        },
        {
          reconnecting: `Reconnecting to ${containerLabel('c43-pause')}...`,
          terminal: false,
          attemptsWhilePaused: true,
          gaveUp: false,
          notRunning: false,
          numbered: true,
          returned: containerLabel('c43-pause'),
          dialog: undefined,
          startedAgain: false,
          newPort: [],
          clientReconnected: true,
        },
        labelNote('c43-pause'),
      );
    } finally {
      await docker('unpause', containerId).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-3 (c43-server-killed): a killed server turns the indicator to Reconnecting within 10 s, the countdown dialog comes after 40 s, and our log answers one attempt each at core’s schedule', async () => {
    const {name, containerId, folder} = await connectedWithPort('c43-killed');
    try {
      const mark = containersLog().length;
      const began = Date.now();
      await killServer(containerId);
      const arrivals: number[] = [];
      let indicatorAt = 0;
      let dialogAt = 0;
      let buttons: string[] = [];
      while (dialogAt === 0 && Date.now() - began < 120_000) {
        const count = phasesIn(logSince(mark)).length;
        while (arrivals.length < count) {
          arrivals.push(Date.now() - began);
        }
        if (
          indicatorAt === 0 &&
          (await statusBarText(name, 'status.host').catch(() => '')).startsWith(
            'Reconnecting to Dev Container: c43-killed',
          )
        ) {
          indicatorAt = Date.now() - began;
        }
        const shown = await dialogOf(name).catch(() => undefined);
        if (shown !== undefined && COUNTDOWN.test(shown.details)) {
          dialogAt = Date.now() - began;
          buttons = [...shown.buttons];
        }
        await pause(250);
      }
      const gaps = gapsOf(arrivals).slice(0, 3);
      const numbers = numbersOf(logSince(mark)).slice(0, 4);
      await answerDialog(name, 'Dismiss').catch(() => undefined);
      await closeWindow(name);
      deepStrictEqual(
        {
          indicatorWithinTen: indicatorAt > 0 && indicatorAt < 10_000,
          dialogAfterForty: dialogAt > 40_000,
          buttons,
          numbers,
          firstAtOnce: (arrivals[0] ?? 99_999) < 8000,
          gapsNearSchedule: SCHEDULE_GAPS.map(
            (expected, index) => Math.abs((gaps[index] ?? 0) - expected) < 3000,
          ),
        },
        {
          indicatorWithinTen: true,
          dialogAfterForty: true,
          buttons: coreButtons(['Reload Window', 'Dismiss', 'Reconnect Now']),
          numbers: [1, 2, 3, 4],
          firstAtOnce: true,
          gapsNearSchedule: [true, true, true],
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-4 (c43-reconnect-now): Reconnect Now runs an attempt at once and restarts the countdown while the server is down, and Dismiss turns the countdown into a notification with Reconnect Now and Reload Window', async () => {
    const {name, containerId, folder} = await connectedWithPort('c43-now');
    try {
      const mark = containersLog().length;
      await killServer(containerId);
      await countdownIn(name, 120_000);
      const before = attemptsIn(logSince(mark)).length;
      await answerDialog(name, 'Reconnect Now');
      const atOnce = await eventually(
        'an attempt after Reconnect Now',
        () =>
          Promise.resolve(
            attemptsIn(logSince(mark)).length > before ? true : undefined,
          ),
        8000,
      );
      const restarted = await countdownIn(name, 30_000);
      await answerDialog(name, 'Dismiss');
      const notice = await eventually(
        'the countdown notification',
        async () =>
          (await toastDetails(name)).find(toast =>
            toast.message.startsWith('Attempting to reconnect in'),
          ),
        30_000,
      );
      await closeWindow(name);
      deepStrictEqual(
        {
          atOnce,
          restarted: [...restarted.buttons],
          notice: [COUNTDOWN.test(notice.message), [...notice.buttons]],
        },
        {
          atOnce: true,
          restarted: coreButtons(['Reload Window', 'Dismiss', 'Reconnect Now']),
          notice: [true, ['Reconnect Now', 'Reload Window']],
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0502 AC-5 (c43-five-minutes): after 5 minutes with the container running and the server down, the countdown still counts and the indicator still reads Reconnecting; Reload Window connects a new server on a new port within 8 s', async () => {
    const {name, containerId, folder, port} =
      await connectedWithPort('c43-five');
    try {
      console.log(
        `c43-five-minutes: in the first connect a call to the remote file system is answered in ${String(await remoteCallMilliseconds(name))} ms`,
      );
      const mark = containersLog().length;
      const killed = Date.now();
      await killServer(containerId);
      const arrivals: number[] = [];
      while (Date.now() - killed < 300_000) {
        const count = phasesIn(logSince(mark)).length;
        while (arrivals.length < count) {
          arrivals.push(Date.now() - killed);
        }
        await pause(500);
      }
      const dialog = await countdownIn(name, 60_000);
      const indicator = await statusBarText(name, 'status.host');
      const reloadMark = containersLog().length;
      const began = Date.now();
      await answerDialog(name, 'Reload Window');
      const clicked = Date.now();
      // What the window shows while the wait runs, every few seconds, for the message of a red: a reload that took a
      // minute either stalled in the window or was not read as connected (card #2523).
      const seen: string[] = [];
      const sampling = setInterval(() => {
        // Each sample keeps its own place, whatever order its reads finish in.
        const place = seen.length;
        seen.push('');
        void windowSeen(name, clicked, line => {
          seen[place] = line;
        });
      }, SAMPLE_MILLISECONDS);
      // When the indicator first reads the connected label, read every 250 ms: the sample above is every few seconds.
      const indicatorRead: {readAt?: number} = {};
      const indicatorPoll = setInterval(() => {
        void statusBarText(name, 'status.host').then(
          text => {
            if (
              indicatorRead.readAt === undefined &&
              text.startsWith('Dev Container')
            ) {
              indicatorRead.readAt = Date.now();
            }
          },
          // The window is reloading: there is nothing to read yet.
          () => undefined,
        );
      }, 250);
      try {
        await connectedToContainer(name);
      } finally {
        clearInterval(sampling);
        clearInterval(indicatorPoll);
      }
      const connectedAt = Date.now();
      const seconds = (connectedAt - began) / 1000;
      console.log(
        `c43-five-minutes: in the reloaded window a call to the remote file system is answered in ${String(await remoteCallMilliseconds(name))} ms, and its renderer log says about the remote connection from the click:\n${remoteConnectionLines(name, clicked).join('\n')}`,
      );
      console.log(
        `c43-five-minutes: the engine's speed in the row's container: ${await engineSpeedOf(containerId)}`,
      );
      // Where the time of the reload went, for the message of a red: the click's own call, and the wait that follows it.
      const spans = `the click's call took ${String((clicked - began) / 1000)} s and the wait for the connected window ${String((connectedAt - clicked) / 1000)} s, the indicator first read connected ${indicatorRead.readAt === undefined ? 'never' : `${String((indicatorRead.readAt - clicked) / 1000)} s after the click`}`;
      console.log(
        `c43-five-minutes: the reload took ${String(seconds)} s: ${spans}`,
      );
      const stamped = stampedContainersLogBetween(clicked, Date.now());
      const startDelay = resolveStartDelayOf(stamped, clicked);
      const resolveMilliseconds = resolveMillisecondsOf(stamped);
      const resolveBound = reloadResolveMilliseconds();
      console.log(
        `c43-five-minutes: the resolve began ${String(startDelay)} ms after the click and took ${String(resolveMilliseconds)} ms`,
      );
      const gaps = gapsOf(arrivals);
      const state = {
        numbered: numbersOf(logSince(mark))
          .slice(0, arrivals.length)
          .every((number, index) => number === index + 1),
        scheduled: FULL_SCHEDULE.map(
          (expected, index) => Math.abs((gaps[index] ?? 0) - expected) < 3000,
        ),
        everyThirty: gaps
          .slice(7)
          .every(interval => Math.abs(interval - 30_000) < 3000),
        tail: gaps.length > 7,
        countdown: COUNTDOWN.test(dialog.details),
        indicator,
        startsPromptly:
          startDelay !== undefined &&
          startDelay < RELOAD_RESOLVE_STARTS_WITHIN_MILLISECONDS,
        resolveWithinBound:
          resolveBound === undefined ||
          (resolveMilliseconds !== undefined &&
            resolveMilliseconds <= resolveBound),
        connectedWithinBound: seconds * 1000 < reloadConnectedMilliseconds(),
        newPort: serverPortsOf(logSince(mark)).every(each => each !== port),
        started: logSince(mark).includes('Starting VS Code Server'),
      };
      await closeWindow(name);
      deepStrictEqual(
        state,
        {
          numbered: true,
          scheduled: [true, true, true, true, true, true, true],
          everyThirty: true,
          tail: true,
          countdown: true,
          indicator: `Reconnecting to ${containerLabel('c43-five')}...`,
          startsPromptly: true,
          resolveWithinBound: true,
          connectedWithinBound: true,
          newPort: true,
          started: true,
        },
        `the reload took ${String(seconds)} s from the click to the connected window (${spans}); the window every ${String(SAMPLE_MILLISECONDS / 1000)} s after the click: ${JSON.stringify(seen)}; what the agent reported of the commands sent since the click: ${JSON.stringify(commandEventsSince(name, began))}; the log since the click: ${JSON.stringify(logSince(reloadMark).filter(line => /Resolving Remote|Starting container|Starting VS Code Server|server listening|lifecycle commands finished|Reading configuration/.test(line)))}; ${labelNote('c43-five')}`,
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0405 AC-11 (c67-host-stop): a container stopped from the host gives the Disconnected indicator and core’s modal error Cannot reconnect dialog with Cancel and Reload Window as the primary button; Cancel leaves the window disconnected, and after the container is started again Reload Window, from the command or from the dialog’s button, re-attaches it', async () => {
    const outcomes: unknown[] = [];
    for (const variant of ['cancel', 'button']) {
      const label = `c67-host-stop-${variant}`;
      const {name, containerId, folder} = await settledWindow(label);
      try {
        await docker('stop', containerId);
        const dialog = await waitForDialog(name, 30_000);
        const seen = {
          details: dialog.details,
          message: dialog.message,
          buttons: [...dialog.buttons],
          kind: await dialogKindOf(name),
          primary: await primaryButtonOf(name),
          indicator: await statusBarText(name, 'status.host'),
        };
        if (variant === 'cancel') {
          await answerDialog(name, 'Cancel');
          await pause(3000);
        }
        const afterCancel =
          variant === 'cancel'
            ? {
                dialog: await dialogOf(name),
                indicator: await statusBarText(name, 'status.host'),
              }
            : null;
        await docker('start', containerId);
        if (variant === 'cancel') {
          await reloadWindow(name);
        } else {
          await answerDialog(name, 'Reload Window');
        }
        await connectedToContainer(name);
        outcomes.push({
          variant,
          seen,
          afterCancel,
          reattached: await statusBarText(name, 'status.host'),
          containers: await devContainersOf(folder),
        });
        await closeWindow(name);
      } finally {
        await removeContainers(folder);
      }
    }
    deepStrictEqual(
      outcomes.map(each => ({
        ...(each as {containers: string[]}),
        containers: (each as {containers: string[]}).containers.length,
      })),
      ['cancel', 'button'].map(variant => ({
        variant,
        seen: {
          details: CANNOT_RECONNECT,
          message: '',
          buttons: coreButtons(['Cancel', 'Reload Window']),
          kind: 'error',
          primary: 'Reload Window',
          indicator: `Disconnected from ${containerLabel(`c67-host-stop-${variant}`)}`,
        },
        afterCancel:
          variant === 'cancel'
            ? {
                dialog: undefined,
                indicator: `Disconnected from ${containerLabel('c67-host-stop-cancel')}`,
              }
            : null,
        reattached: containerLabel(`c67-host-stop-${variant}`),
        containers: 1,
      })),
      ['cancel', 'button']
        .map(variant => labelNote(`c67-host-stop-${variant}`))
        .join('; '),
    );
  });

  it('F-0502 AC-7 (c110-removed): a removed container gives the terminal dialog, the log names it, and Reopen in Container is absent from the palette; Reopen Folder Locally reloads the window local with the offer again, and Reopen in Container creates a new container and connects', async () => {
    const {name, containerId, folder} = await settledWindow('c110-removed');
    try {
      const mark = containersLog().length;
      const began = Date.now();
      await docker('rm', '-f', containerId);
      const dialog = await waitForDialog(name, 30_000);
      const seconds = (Date.now() - began) / 1000;
      const indicator = await statusBarText(name, 'status.host');
      await pause(20_000);
      const lines = logSince(mark);
      // The terminal dialog blocks the palette, so the resulting window is the one after it.
      await answerDialog(name, 'Cancel');
      const palette = await paletteRows(name, 'Reopen');
      await reloadingCommand(name, 'remote-containers.reopenLocally');
      await waitFor(
        'the discovery offer in the local window',
        async () =>
          (await notificationCentre(name).catch(() => [])).some(text =>
            text.startsWith(NOTICE_START),
          ),
        60_000,
      );
      const local = await windowState(name);
      // The click reloads the window; it follows to the next activation, as the reload ends the
      // extension host before it can answer.
      await reloadingAction(
        name,
        'the reopen offer answered with Reopen in Container',
        () => answerNotification(name, NOTICE_START, 'Reopen in Container'),
      );
      await eventually(
        'the connected indicator',
        async () =>
          (await statusBarText(name, 'status.host')) ===
          containerLabel('c110-removed')
            ? true
            : undefined,
        120_000,
      );
      const containers = await devContainersOf(folder);
      const [fresh = ''] = containers;
      const state = {
        details: dialog.details,
        buttons: [...dialog.buttons],
        withinFifteenSeconds: seconds < 15,
        indicator,
        logNamesIt: lines.some(line => line.includes(containerId.slice(0, 12))),
        palette: palette.filter(label => label.startsWith('Dev Containers:')),
        local: [local.remoteName, local.folders.length],
        freshCreated: fresh !== '',
        count: containers.length,
        host: await statusBarText(name, 'status.host'),
      };
      await closeWindow(name);
      deepStrictEqual(
        state,
        {
          details: CANNOT_RECONNECT,
          buttons: coreButtons(['Cancel', 'Reload Window']),
          withinFifteenSeconds: true,
          indicator: `Disconnected from ${containerLabel('c110-removed')}`,
          logNamesIt: true,
          palette: [
            'Dev Containers: Reopen Folder Locally',
            "Dev Containers: Reset Don't Show Reopen Notification",
          ],
          local: [null, 1],
          freshCreated: true,
          count: 1,
          host: containerLabel('c110-removed'),
        },
        labelNote('c110-removed'),
      );
    } finally {
      await removeContainers(folder);
    }
  });
});
