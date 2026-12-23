/**
 * @fileoverview The windows of the harness display through `xdotool`, `xprop` and `wmctrl`, the key driver the display
 * step installs: the window of a name, its activation through the window manager, the window the display's active
 * window is, the display's visible windows at an instant, with their names, their WM_CLASS and their managedness, and
 * the read of the window a leftover close asks the display to close, with the ownership that says whose it is. A
 * page read over the protocol cannot say what the window manager gave its active window to, so the display says it.
 * The activation asks
 * for the window the manager manages: `xdotool search` returns the children of a name as well, and a child window
 * takes no activation.
 */

import {execFile, execFileSync} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** The environment of a display read: the process's, with the harness display as the default. */
function displayEnv(): NodeJS.ProcessEnv {
  return {...process.env, DISPLAY: process.env.DISPLAY ?? ':99'};
}

/** Runs `xdotool` with `words` on the harness display and gives its output. */
export async function drive(...words: string[]): Promise<string> {
  const {stdout} = await execFileAsync('xdotool', words, {
    env: displayEnv(),
  });
  return stdout.trim();
}

/** Runs `xdotool` with `words` on the harness display and waits for its output, so a readout can say the display's windows at once. */
function driveSync(...words: string[]): string {
  return execFileSync('xdotool', words, {
    env: displayEnv(),
    encoding: 'utf8',
  }).trim();
}

/** A key driver over the harness display that waits for each answer, so a readout can say the display's windows at once. */
export type KeyDriverSync = typeof driveSync;

/** The X window `id`'s `property` through `xprop`, giving its output. */
function xpropRead(windowId: string, property: string): string {
  return execFileSync('xprop', ['-id', windowId, property], {
    env: displayEnv(),
    encoding: 'utf8',
  });
}

/** Whether a window holds a WM_STATE, read at once: a window or display that is gone by the read says no. */
function hasWmStateSync(windowId: string): boolean {
  try {
    return xpropRead(windowId, 'WM_STATE').includes('WM_STATE(');
  } catch {
    return false;
  }
}

/** The X window `id`'s WM_CLASS, as `xprop` prints it after the `=`, none while the display gives it none. */
function windowClassOf(windowId: string): string {
  try {
    const printed = xpropRead(windowId, 'WM_CLASS');
    const equals = printed.indexOf('=');
    const value = equals < 0 ? '' : printed.slice(equals + 1).trim();
    return value === '' ? 'none' : value;
  } catch {
    return 'none';
  }
}

/** The X window `id`'s _NET_WM_PID, read at once, none while the display gives it none. */
export function windowPidSyncOf(windowId: string): string | undefined {
  try {
    const windowPid = driveSync('getwindowpid', windowId);
    return windowPid === '' ? undefined : windowPid;
  } catch (caught) {
    // `xdotool getwindowpid` exits with 1 when the window holds no _NET_WM_PID, and a display that cannot be reached
    // fails the same way: both are no answers, and a driver that fails otherwise is an error.
    const error = caught as {code?: unknown; status?: unknown};
    if (error.status === 1 || error.code === 'ENOENT') {
      return undefined;
    }
    throw caught;
  }
}

/** A key driver over the harness display: the harness installs `xdotool`, and a test stands a stand-in in its place. */
export type KeyDriver = typeof drive;

/** Reads the X window `id`'s WM_STATE on the harness display: a managed top-level holds it, and a child window does not. */
async function hasWmState(windowId: string): Promise<boolean> {
  try {
    await execFileAsync('xprop', ['-id', windowId, 'WM_STATE'], {
      env: displayEnv(),
    });
    return true;
  } catch {
    // A window gone by the read (a BadWindow), a property that is absent, and a missing tool all say no: the close must not red the launch for a window that already closed, as the sync reader says.
    return false;
  }
}

/** Whether a window is managed, read on the display, so a test can stand a display in for the harness's. */
export type WmReader = (windowId: string) => Promise<boolean>;

/** A window the display holds for a name, with whether the window manager manages it. */
export interface WindowCandidate {
  /** The X window id. */
  id: string;
  /** Whether the window holds a WM_STATE, which only a managed top-level does. */
  managed: boolean;
}

/** How long the window manager is given to confirm a `--sync` activation, in milliseconds. */
const SYNC_ACTIVATION_MILLISECONDS = 5_000;

/** `name` as the regular expression of `xdotool search --name`. */
function namePattern(name: string): string {
  return name.replace(/[\]\\()[\]{}|^$.*+]/g, '\\$&');
}

/** The windows of a name on the display through `driver`, with whether each is managed; none while the name is not visible. */
async function windowCandidatesOf(
  name: string,
  driver: KeyDriver,
  wmReader: WmReader,
): Promise<WindowCandidate[]> {
  let found: string;
  try {
    found = await driver(
      'search',
      '--onlyvisible',
      '--name',
      namePattern(name),
    );
  } catch (caught) {
    // `xdotool search` exits with 1 when no window matches; a driver that is missing or fails otherwise is no answer.
    if ((caught as {code?: unknown}).code === 1) {
      return [];
    }
    throw caught;
  }
  const candidates: WindowCandidate[] = [];
  for (const windowId of found.split('\n')) {
    if (windowId !== '') {
      candidates.push({id: windowId, managed: await wmReader(windowId)});
    }
  }
  return candidates;
}

/** The window the activation asks for among `candidates`: the last one the manager manages, and the last of them while none is managed. */
export function managedPick(
  candidates: readonly WindowCandidate[],
): string | undefined {
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    if (candidate?.managed) {
      return candidate.id;
    }
  }
  const last = candidates[candidates.length - 1];
  return last?.id;
}

/** The managed window of a name on the harness display, or nothing while the name is not visible. */
export async function displayWindow(name: string): Promise<string | undefined> {
  return managedPick(await windowCandidatesOf(name, drive, hasWmState));
}

/**
 * The result of asking the window manager to give a window the display's focus, as the focus wait reads it: the window
 * the display held for it, and whether the manager confirmed the change within its limit.
 */
export interface ActivationOutcome {
  /** The window the display held for the name, or none while it was not visible. */
  windowId: string | undefined;
  /** Whether the window manager confirmed the activation within its limit. */
  confirmed: boolean;
  /** Every visible X window the name matched, with whether each is managed: the pick's candidates. */
  candidates: WindowCandidate[];
}

/**
 * Gives window `name` the display's focus through the window manager, as a click on the window asks it, with a limit on
 * the manager's `--sync` confirmation: a limit that passes, or a manager that fails, is no answer, so the wait around it
 * goes on instead of hanging or failing.
 */
export async function activateWindowWithin(
  name: string,
  driver: KeyDriver,
  limitMilliseconds: number = SYNC_ACTIVATION_MILLISECONDS,
  wmReader: WmReader = hasWmState,
): Promise<ActivationOutcome> {
  const candidates = await windowCandidatesOf(name, driver, wmReader);
  const windowId = managedPick(candidates);
  if (windowId === undefined) {
    return {windowId: undefined, confirmed: false, candidates};
  }
  const confirmed = await syncConfirmed(driver, windowId, limitMilliseconds);
  return {windowId, confirmed, candidates};
}

/** Whether the window manager confirms `windowId`'s `--sync` activation within `limitMilliseconds`. */
async function syncConfirmed(
  driver: KeyDriver,
  windowId: string,
  limitMilliseconds: number,
): Promise<boolean> {
  const activation = driver('windowactivate', '--sync', windowId);
  let timer: NodeJS.Timeout | undefined;
  const outcome = await new Promise<'confirmed' | 'failed' | 'timedout'>(
    resolve => {
      timer = setTimeout(() => {
        resolve('timedout');
      }, limitMilliseconds);
      void activation.then(
        () => {
          resolve('confirmed');
        },
        () => {
          resolve('failed');
        },
      );
    },
  );
  if (timer !== undefined) {
    clearTimeout(timer);
  }
  return outcome === 'confirmed';
}

/** Whether the display settles `words` within `limitMilliseconds`: a limit that passes, or a driver that fails, is no answer, so the wait around it goes on. */
async function settledWithin(
  driver: KeyDriver,
  limitMilliseconds: number,
  ...words: string[]
): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const settled = await new Promise<boolean>(resolve => {
    timer = setTimeout(() => {
      resolve(false);
    }, limitMilliseconds);
    void driver(...words).then(
      () => {
        resolve(true);
      },
      () => {
        resolve(false);
      },
    );
  });
  if (timer !== undefined) {
    clearTimeout(timer);
  }
  return settled;
}

/**
 * Gives the managed frame of window `name` the display's focus for a manager that may refuse it while another window
 * holds the focus: the frame is raised first, the manager's `--sync` activation is asked for with its limit as now,
 * and while the manager does not confirm it, the frame is asked for the focus plainly, so the wait around it goes on.
 */
export async function activateFrameWithin(
  name: string,
  driver: KeyDriver,
  limitMilliseconds: number = SYNC_ACTIVATION_MILLISECONDS,
  wmReader: WmReader = hasWmState,
): Promise<ActivationOutcome> {
  const candidates = await windowCandidatesOf(name, driver, wmReader);
  const windowId = managedPick(candidates);
  if (windowId === undefined) {
    return {windowId: undefined, confirmed: false, candidates};
  }
  await settledWithin(driver, limitMilliseconds, 'windowraise', windowId);
  const confirmed = await syncConfirmed(driver, windowId, limitMilliseconds);
  if (!confirmed) {
    await settledWithin(driver, limitMilliseconds, 'windowfocus', windowId);
  }
  return {windowId, confirmed, candidates};
}

/**
 * The name of the window the display's active window is through `driver`, `none` when the display reports no active
 * window, and `not read on <platform>` without calling `driver` off Linux, where no xdotool exists to ask.
 */
export async function activeWindowNameOf(
  driver: KeyDriver,
  platform: string = process.platform,
): Promise<string> {
  if (platform !== 'linux') {
    return `not read on ${platform}`;
  }
  try {
    const name = await driver('getactivewindow', 'getwindowname');
    return name === '' ? 'none' : name;
  } catch (caught) {
    // No active window on a minimal manager is a no-answer, not a failure of the driver.
    if ((caught as {code?: unknown}).code === 1) {
      return 'none';
    }
    throw caught;
  }
}

/** The name of the window the display's active window is, `none` when the display reports no active window, `not read on <platform>` off Linux. */
export async function activeWindowName(): Promise<string> {
  return await activeWindowNameOf(drive);
}

/** A visible window on the display, with its name and whether the window manager manages it. */
export interface TopLevelWindow {
  /** The X window id. */
  id: string;
  /** The window's name, or none while the display gives it none. */
  name: string;
  /** Whether the window holds a WM_STATE, which only a managed top-level does. */
  managed: boolean;
}

/** The display's visible windows at a named instant of a row, so a focus wait that never settles says what the display held then. */
export interface WindowInstant {
  /** What the instant is, as the readout says it. */
  label: string;
  /** The display's visible windows then. */
  windows: TopLevelWindow[];
}

/** The display's visible windows through `driver` and `wmReader`, each with its name and whether the manager manages it; none while the display is not visible. */
export async function topLevelWindowsOf(
  driver: KeyDriver,
  wmReader: WmReader,
): Promise<TopLevelWindow[]> {
  let found: string;
  try {
    found = await driver('search', '--onlyvisible', '--name', '.*');
  } catch (caught) {
    // `xdotool search` exits with 1 when no window matches; a driver that is missing or fails otherwise is no answer.
    if ((caught as {code?: unknown}).code === 1) {
      return [];
    }
    throw caught;
  }
  const windows: TopLevelWindow[] = [];
  for (const windowId of found.split('\n')) {
    if (windowId !== '') {
      windows.push({
        id: windowId,
        name: await driver('getwindowname', windowId).catch(() => ''),
        managed: await wmReader(windowId),
      });
    }
  }
  return windows;
}

/** The display's visible windows on the harness display, each with its name and whether the manager manages it. */
export function topLevelWindows(): Promise<TopLevelWindow[]> {
  return topLevelWindowsOf(drive, hasWmState);
}

/** The windows of a list, as the readout says them: each with its name and whether the window manager manages it. */
export function windowsOf(windows: readonly TopLevelWindow[]): string {
  return windows
    .map(
      each =>
        `${each.id} (${each.name === '' ? 'no name' : each.name}, ${
          each.managed ? 'managed' : 'no WM_STATE'
        })`,
    )
    .join(', ');
}

/** A visible window on the display at a readout, with its name, its WM_CLASS and whether the window manager manages it. */
export interface ListedWindow {
  /** The X window id. */
  id: string;
  /** The window's name, or none while the display gives it none. */
  name: string;
  /** The window's WM_CLASS, as xprop prints it, or none while the display gives it none. */
  windowClass: string;
  /** Whether the window holds a WM_STATE, which only a managed top-level does. */
  managed: boolean;
}

/** The display's visible windows through `driver`, `wmReader` and `classReader`, with name, WM_CLASS and managedness. */
export function listedWindowsOf(
  driver: KeyDriverSync,
  wmReader: (windowId: string) => boolean,
  classReader: (windowId: string) => string,
): ListedWindow[] {
  let found: string;
  try {
    found = driver('search', '--onlyvisible', '--name', '.*');
  } catch (caught) {
    // `xdotool search` exits with 1 when no window matches, and a display that cannot be reached fails the same
    // way, saying so on its error: the empty answer without the error is the no-windows one.
    const error = caught as {status?: number; stderr?: string};
    if (error.status === 1 && (error.stderr ?? '').trim() === '') {
      return [];
    }
    throw caught;
  }
  const windows: ListedWindow[] = [];
  for (const windowId of found.split('\n')) {
    if (windowId !== '') {
      let name: string;
      try {
        name = driver('getwindowname', windowId);
      } catch {
        // A name the display does not give is none at the readout.
        name = '';
      }
      windows.push({
        id: windowId,
        name,
        windowClass: classReader(windowId),
        managed: wmReader(windowId),
      });
    }
  }
  return windows;
}

/** The display's visible windows on the harness display, each with its name, its WM_CLASS and whether the manager manages it. */
export function listedWindows(): ListedWindow[] {
  return listedWindowsOf(driveSync, hasWmStateSync, windowClassOf);
}

/** The X window `id`'s _NET_WM_PID through `driver`, none while the display gives it none. */
export async function windowPidOf(
  driver: KeyDriver,
  windowId: string,
): Promise<string | undefined> {
  try {
    const windowPid = await driver('getwindowpid', windowId);
    return windowPid === '' ? undefined : windowPid;
  } catch (caught) {
    // `xdotool getwindowpid` exits with 1 when the window holds no _NET_WM_PID, and a display that cannot be reached fails
    // the same way: both are no answers, and a driver that fails otherwise is an error.
    const code = (caught as {code?: unknown}).code;
    if (code === 1 || code === 'ENOENT') {
      return undefined;
    }
    throw caught;
  }
}

/**
 * Whether closing window `id` asks the window manager: its `WM_PROTOCOLS` lists `WM_DELETE_WINDOW`, read with `xprop`.
 * A window that does not list it is closed only by the manager killing its client, so a close that must not kill the
 * editor's client is skipped while it does not.
 */
export function mayCloseOnDisplay(windowId: string): Promise<boolean> {
  return execFileAsync('xprop', ['-id', windowId, 'WM_PROTOCOLS'], {
    env: displayEnv(),
  })
    .then(({stdout}) => stdout.includes('WM_DELETE_WINDOW'))
    .catch(() => {
      // A window gone by the read (a BadWindow), a property that is absent, and a missing tool all say no: the close must not red the launch for a window that already closed, as the sync reader says.
      return false;
    });
}

/** Closes the X window `id`: a `_NET_CLOSE_WINDOW` through `wmctrl` to the window manager, as a user's close asks it. */
export function closeWindowOnDisplay(windowId: string): Promise<void> {
  return execFileAsync('wmctrl', ['-i', '-c', windowId], {
    env: displayEnv(),
  }).then(
    () => undefined,
    (caught: unknown) => {
      // A window that is gone by the close, or a display the manager does not serve, leaves nothing to close.
      const code = (caught as {code?: unknown}).code;
      if (code === 1 || code === 'ENOENT') {
        return;
      }
      throw caught;
    },
  );
}

/** Whether the display's name `title` holds the window name `name`, the way the display's name search does. */
export function nameHoldsName(title: string, name: string): boolean {
  return new RegExp(namePattern(name)).test(title);
}

/**
 * The titles the pages of the open agents `names` show, each agent's page being the one `remembered` gives it and
 * `listed` the pages the editor lists now; none when an agent has no remembered page or its page is not listed, since
 * then a window cannot be told from that agent's.
 */
export function liveTitlesOf(
  names: readonly string[],
  remembered: ReadonlyMap<string, string>,
  listed: ReadonlyArray<{id: string; title: string}>,
): string[] | undefined {
  const titles: string[] = [];
  for (const name of names) {
    const page = listed.find(each => each.id === remembered.get(name));
    if (page === undefined) {
      return undefined;
    }
    titles.push(page.title);
  }
  return titles;
}

/** What the titles of the live agents' pages are told from: the open agents, their remembered pages, the editor's list, and a look for a page. */
export interface LiveAgentPorts {
  /** The names of the launch's open agents. */
  names(): readonly string[];
  /** The page each agent remembers, by name. */
  remembered: ReadonlyMap<string, string>;
  /** Looks for the page of agent `name`, which remembers it when found; a page not found is no error. */
  findPage(name: string): Promise<void>;
  /** How long a pass waits for a look, in milliseconds: a look that has not ended then is left to end on its own. */
  lookMilliseconds: number;
  /** The pages the editor lists now; none when the list cannot be read. */
  listed(): Promise<ReadonlyArray<{id: string; title: string}> | undefined>;
}

/** `look`, or its end after `milliseconds`, whichever comes first: a look that asks a window that does not answer is not waited for. */
async function lookWithin(
  look: Promise<void>,
  milliseconds: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      look,
      new Promise<void>(resolve => {
        timer = setTimeout(resolve, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The titles of the open agents' pages (`liveTitlesOf`), after one look for the page of each agent that remembers none.
 * An agent is looked for once in a launch, whether the page was found or not: `lookedFor` holds the names already looked
 * for, so a pass pays the look for an agent whose page cannot be told once and not at every pass.
 */
export async function liveTitlesOfAgents(
  ports: LiveAgentPorts,
  lookedFor: Set<string>,
): Promise<string[] | undefined> {
  for (const name of ports.names()) {
    if (ports.remembered.get(name) === undefined && !lookedFor.has(name)) {
      lookedFor.add(name);
      await lookWithin(ports.findPage(name), ports.lookMilliseconds);
    }
  }
  const listed = await ports.listed();
  return listed === undefined
    ? undefined
    : liveTitlesOf(ports.names(), ports.remembered, listed);
}

/**
 * The step a leftover close runs on: the display's windows, the ownership it reads and the close it sends. The launch
 * runs it on the harness display, and a test stands a table in its place.
 */
export interface DisplayStep {
  /** The display's visible windows, each with its name and whether the manager manages it. */
  windows(): Promise<TopLevelWindow[]>;
  /** The window `windowId`'s _NET_WM_PID, while the display gives it one. */
  pidOf(windowId: string): Promise<string | undefined>;
  /** The launch's editor main process, while the launch can say which process it is. */
  editorPid(): Promise<string | undefined>;
  /** Whether closing window `windowId` asks the window manager. */
  mayClose(windowId: string): Promise<boolean>;
  /** Closes window `windowId`, as a user's close asks the window manager. */
  close(windowId: string): Promise<void>;
  /**
   * The titles the pages of the launch's open agents show now, or none when one cannot be told. A top-level that shows
   * one of them is a window with a live agent, whatever its title says, and is never a leftover.
   */
  liveTitles(): Promise<string[] | undefined>;
}

/**
 * The step of a platform with no X display for the key driver to read, as Windows is: it sees no window, so that a
 * leftover close reaches only the windows whose agents are open and never asks a driver that is not there.
 */
export const INERT_DISPLAY_STEP: DisplayStep = {
  windows: () => Promise.resolve([]),
  pidOf: () => Promise.resolve(undefined),
  editorPid: () => Promise.resolve(undefined),
  mayClose: () => Promise.resolve(false),
  close: () => Promise.resolve(),
  liveTitles: () => Promise.resolve([]),
};

/**
 * The display step of `platform`: `x11Step`'s on Linux, where the launch has an X display and a key driver, and the
 * inert one everywhere else, as on Windows and macOS, which have neither.
 */
export function displayStepFor(
  platform: NodeJS.Platform,
  x11Step: () => DisplayStep,
): DisplayStep {
  return platform === 'linux' ? x11Step() : INERT_DISPLAY_STEP;
}

/**
 * The display's visible windows on `platform`: the harness display's on Linux, and none on Windows and macOS, which
 * have no X display (displayStepFor; athena's ruling on #5197, Q8).
 */
export function displayWindows(
  platform: NodeJS.Platform = process.platform,
): Promise<TopLevelWindow[]> {
  return displayStepFor(platform, () => ({
    ...INERT_DISPLAY_STEP,
    windows: () => topLevelWindows(),
  })).windows();
}
