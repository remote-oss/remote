/**
 * @fileoverview The renderer of a plainly started editor, read and clicked over the Chrome DevTools Protocol, as a user
 * sees and uses the window: a view's rows, a click on a row's or a view's action, and core's dialogs, read and
 * answered. Only a launch with a debugging port has it. The editor writes the port it chose into the user-data folder,
 * and a window's title follows the launch's `window.title`: the folder name in brackets, the remote name after it on
 * the explorer launches, so that a window is found by what its agent reports of it. The selectors read the workbench
 * of the run's pinned VSCodium build.
 */

import {combineQuickPickReads, type QuickPickRead} from './quick-pick-reads.ts';
import {enumOptionsPageOf} from './settings-reader.ts';

import {
  mergeReads,
  shownLabels,
  wheelDirection,
  wheelTopProbe,
  type ViewRowRead,
} from '../../../tools/view-rows.ts';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  DIALOG_BOX,
  DIALOG_BUTTONS,
  DIALOG_READING_EXPRESSION,
  readingOf,
  type DialogKind,
  type DialogReading,
  type PageDialog,
} from './dialog-reading.ts';
import type {InputBoxFacts} from './settled-answer.ts';
import {
  connectDiagnosis,
  environmentOf,
  inWindow,
  isOpen,
  variable,
  windowEvents,
  windowNames,
  windowState,
} from './harness.ts';
import {staleFailure} from './stale-windows.ts';
import {
  activateWindowWithin,
  activeWindowName,
  drive,
  windowsOf,
  type ActivationOutcome,
  type KeyDriver,
  type WindowCandidate,
  type WindowInstant,
} from './display.ts';
import {explainedFailure} from './connect-failure.ts';
import {
  commandListed,
  filteredBy,
  type Listing,
  settledListing,
} from './palette-wait.ts';
import {indicatorAfterOpening} from './indicator.ts';
import {
  dispatchAt,
  evaluateAt,
  LONG_READ_MILLISECONDS,
  unavailableWhenNoAnswer,
} from './page-protocol.ts';
import {dismissalOf} from './close-dismissal.ts';
import {backKeybinding, closeWindowStroke} from './platform-forms.ts';
import {
  type AgentAnswer,
  agentDescription,
  answerOf,
  askedState,
  type DebugTarget,
  listedTargets,
  localPageAmong,
  pageAmong,
  pagesDescription,
  portIn,
  REMEMBERED_PAGES,
  restartDescription,
} from './page-list.ts';

/** How long a wait for the renderer lasts, in milliseconds. */
const WAIT_MILLISECONDS = 60_000;

const POLL_MILLISECONDS = 200;

/**
 * The page-side code the reads of a virtualized list share (card #2960), standing on the pane and on the list it
 * finds in it: the container that overflows and holds treeitems, the wheel of its viewport, the labels of the rows
 * that move, and the wheel to the list's top.
 */

/** The pane's outermost element that overflows and holds treeitems, the container of its virtualized list. */
const LIST_CONTAINER = `const overflowing = [...pane.querySelectorAll('*')].filter(el =>
  el.scrollHeight > el.clientHeight + 1 &&
  el.querySelector('[role="treeitem"]') !== null
);
const list = overflowing.find(el =>
  overflowing.every(other => other === el || !other.contains(el))
);`;

/** A wheel of the list's container, then the settle of its smooth scroll. */
const WHEEL_SETTLE = `const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const wheel = delta => {
  list.dispatchEvent(
    new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      deltaY: delta,
      deltaMode: 0,
    })
  );
  return wait(600);
};`;

/**
 * The labels of the rows of the list's viewport, and `first`, the pair of its first and last row, each by its list
 * index and label (a run of rows of one label, as a list of many containers of one image has, moves under a
 * label-only pair unseen): the sticky (pinned) rows are left out — they do not move with the list, so they tell nothing about where a wheel went — and
 * a list that overflows by less than a row moves its last row in while the first stays, so the first alone does
 * not tell that the list moved.
 */
const ROW_LABELS = `const labels = () =>
  [...pane.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)')]
    .filter(row => row.getAttribute('aria-level') !== null)
    .map(row => row.querySelector('.label-name')?.textContent ?? '');
const first = () => {
  const rows = [...pane.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)')];
  const mark = row => (row?.getAttribute('data-index') ?? '') + ' ' + (row?.querySelector('.label-name')?.textContent ?? '');
  return mark(rows[0]) + '\u0000' + mark(rows.at(-1));
};`;

/**
 * The probe of the wheel to the list's top, standing on the list's `labels` and `move`: the wheel's sign that
 * scrolls the list up varies with the build, so it is probed — at a boundary only one sign moves — and a move's
 * direction, told by its labels with `wheelDirection`'s own text (the page runs the very functions the unit rows
 * test), settles the sign; a list that is still filling its rows tells no direction from three reads, and the
 * probe stands unsettled, for the walk to read the list where it stands. `toTop` wheels the list up with the
 * settled sign, and fails when 200 moves do not reach the top.
 */
const WHEEL_TOP_PROBE = `const wheelDirection = ${wheelDirection.toString()};
const wheelTopProbe = ${wheelTopProbe.toString()};
const probe = async delta => {
  const before = labels();
  const moved = await move(delta);
  return {delta, moved, before, after: labels()};
};
const wheelTop = await wheelTopProbe(probe);
const toTop = async sign => {
  let moves = 0;
  while (sign !== 0 && moves < 200 && (await move(sign))) {
    moves += 1;
  }
  if (sign !== 0 && moves >= 200) {
    throw new Error('the list did not reach its top in 200 moves');
  }
};`;

/** A row of a view, as the window shows it. */
export interface ViewRow {
  label: string;
  description: string;
  level: number;
  expanded: boolean | undefined;
}

/** A row of a view with the icon it draws: the codicon (`vm-running`), or the file name of its own icon (`vm-active.svg`); empty when it draws none. */
export interface IconViewRow extends ViewRow {
  icon: string;
}

/** A dialog of core's, as the window shows it: its message, its detail and its buttons' labels in order. */
export interface ShownDialog {
  message: string;
  details: string;
  buttons: string[];
}

/** Polls `attempt` until it gives a value, for up to `milliseconds`; it fails naming what it waited for. */
async function settled<Value>(
  description: () => string,
  attempt: () => Promise<Value | undefined>,
  milliseconds = WAIT_MILLISECONDS,
): Promise<Value> {
  const deadline = Date.now() + milliseconds;
  for (;;) {
    const value = await attempt();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${description()}`);
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS));
  }
}

/**
 * The messages of the toasts shown by every page of the editor, whatever its title: a window that reloads onto another
 * folder has the title `[]` while it resolves, so no harness name reaches its page.
 */
export async function toastsOfPages(): Promise<string[]> {
  const messages: string[] = [];
  for (const page of await pages()) {
    if (page.webSocketDebuggerUrl === undefined) {
      continue;
    }
    messages.push(
      ...(await evaluateAt<string[]>(
        page.webSocketDebuggerUrl,
        'a page',
        `[...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].map(each => each.textContent ?? '')`,
      )),
    );
  }
  return messages;
}

/**
 * The details of the dialog each page of the editor has open, whatever the page's title: a window whose page cannot be
 * told from another's (two folder-less windows are both titled `[]`) still shows its dialog here.
 */
export async function dialogsOfPages(): Promise<string[]> {
  const shown: string[] = [];
  for (const page of await pages()) {
    if (page.webSocketDebuggerUrl === undefined) {
      continue;
    }
    const dialog = await evaluateAt<ShownDialog | null>(
      page.webSocketDebuggerUrl,
      'a page',
      DIALOG_EXPRESSION,
    );
    if (dialog !== null) {
      shown.push(`${dialog.message} ${dialog.details}`.trim());
    }
  }
  return shown;
}

/** Whether the launch's editor has a debugging port, which the renderer helpers need: a plain launch may have none. */
export function rendererAvailable(): boolean {
  return existsSync(
    path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort'),
  );
}

/** The port the editor chose, from the file it writes in the launch's user-data folder. */
async function debuggingPort(): Promise<number> {
  const file = path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort');
  return settled(
    () => `the editor's debugging port in ${file}`,
    () => Promise.resolve(portIn(file)),
  );
}

/** What a window reports of itself for the page choice: its folders, and the remote it is on. */
export interface PageState {
  folders: readonly string[];
  remoteName: string | null;
  /** The window's workspace file, or null (or absent) for a folder window. */
  workspaceFile?: string | null;
}

/** The window title's part of a folder: its name in the last path part, decoded from the URI's percent-encoding. */
function folderName(folder: string): string {
  const encoded = path.basename(folder);
  try {
    return decodeURIComponent(encoded);
  } catch {
    // A name with a stray percent sign has no decoding.
    return encoded;
  }
}

/**
 * The name core gives a workspace window in its title, `<file name without .code-workspace> (Workspace)`, and
 * `Untitled (Workspace)` for one that isn't saved ([oss] `src/vs/platform/workspace/common/workspace.ts`).
 */
function workspaceTitleName(workspaceFile: string): string {
  if (workspaceFile.startsWith('untitled:')) {
    return 'Untitled (Workspace)';
  }
  return `${folderName(workspaceFile).replace(/\.code-workspace$/, '')} (Workspace)`;
}

/** The test of a title for a window of this state: the workspace's name, the folder name in brackets (a remote window's followed by its remote name), or `[]`. */
function titleMatcher(state: PageState): (title: string) => boolean {
  const folder = state.folders[0];
  const workspaceFile = state.workspaceFile ?? null;
  const bracketed =
    workspaceFile !== null
      ? workspaceTitleName(workspaceFile)
      : folder === undefined
        ? undefined
        : folderName(folder);
  return title =>
    bracketed === undefined
      ? state.remoteName === null
        ? title === '[]'
        : title.startsWith('[]') && title !== '[]'
      : title === `[${bracketed}]` ||
        title.startsWith(`[${bracketed} [`) ||
        (state.remoteName !== null && title.startsWith(`[${bracketed}]`));
}

/**
 * The title of the page of a window with this state among `titles`: the workspace's name for a workspace window, else
 * the folder name in brackets, `[]` for a local window with no folder, and `[]` plus the remote name for a remote one.
 * It fails when two titles match, naming both. Pages with the same title are told apart by `pageAmong`.
 */
export function pageTitleFor(
  state: PageState,
  titles: readonly string[],
): string | undefined {
  const matching = titles.filter(titleMatcher(state));
  if (matching.length > 1) {
    throw new Error(
      `two pages match the window's state: ${JSON.stringify(matching)}`,
    );
  }
  return matching[0];
}

/**
 * Of pages whose titles all fit one folder, those of a remote window when `remote`, else those of a local one: a remote
 * window's title has the remote name after the folder's, so two windows on one folder, one connected, differ by it.
 */
export function pagesOfRemoteness(
  candidates: readonly DebugTarget[],
  remote: boolean,
): DebugTarget[] {
  return candidates.filter(page => page.title.includes(' [') === remote);
}

/**
 * The pages whose titles fit a window's state. A window with no folder that is resolving a remote has the remote's name
 * but not yet its title, which core completes once the connection is made, so when no title fits and the window has no
 * folder and no workspace, the pages titled `[]` are the candidates.
 */
export function pagesForState(
  found: readonly DebugTarget[],
  state: PageState,
): DebugTarget[] {
  const matches = titleMatcher(state);
  const fitting = found.filter(page => matches(page.title));
  const folderless =
    state.folders.length === 0 && (state.workspaceFile ?? null) === null;
  return fitting.length === 0 && folderless && state.remoteName !== null
    ? found.filter(page => page.title === '[]')
    : fitting;
}

/** The pages of the renderer, from the debugging port's list. */
async function pages(): Promise<DebugTarget[]> {
  const targets = await listedTargets(await debuggingPort());
  return targets.filter(target => target.type === 'page');
}

/**
 * A window's title without the ` [Administrator]` the editor adds to every title when it runs elevated, as it does on
 * Windows runners. The mark is core's, not the product's, and no criterion's title has it, so a row that asserts a
 * title drops it and asserts everything else as it stands, the engine's suffix and the labels included; the lookup of a
 * page by its title drops it too, so that the empty window is `[]` there as well and a title with the mark does not
 * read as a remote one. Only the exact trailing mark is dropped.
 */
export function withoutAdministratorMark(title: string): string {
  return title.replace(/ \[Administrator\]$/u, '');
}

/**
 * What every renderer page says of its focus and its quick input, for the error of a palette that did not show: the
 * page that has the focus, the element that holds it, and whether the quick input is displayed and has items.
 */
export async function pageFocusFacts(): Promise<string[]> {
  const lines: string[] = [];
  for (const page of await pages()) {
    const address = page.webSocketDebuggerUrl;
    if (address === undefined) {
      lines.push(`${page.title}: no address`);
      continue;
    }
    const facts = await evaluateAt<unknown>(
      address,
      `page ${page.title}`,
      `(() => {
        const widget = document.querySelector('.quick-input-widget');
        return {
          focus: document.hasFocus(),
          visibility: document.visibilityState,
          active: document.activeElement?.className ?? null,
          quick: widget === null ? null : widget.style.display,
          items: widget === null ? 0 : widget.querySelectorAll('.quick-input-list .monaco-list-row').length,
        };
      })()`,
    ).catch((caught: unknown) => String(caught));
    lines.push(`${page.title}: ${JSON.stringify(facts)}`);
  }
  return lines;
}

/** The class of the element that holds the keyboard in the page of window `name`, read the way the focus facts read it; an empty one while the page has no active element. */
async function activeElementClassOf(name: string): Promise<string> {
  const address = await pageOf(name);
  return evaluateAt<string>(
    address,
    `page ${name}`,
    `(() => {
      const element = document.activeElement;
      return element === null ? '' : String(element.className);
    })()`,
  );
}

/** The class of the element that holds a terminal's keyboard: the helper textarea of the window's terminal widget. */
const TERMINAL_TEXTAREA_CLASS = 'xterm-helper-textarea';

/**
 * The command that puts the keyboard where a palette command reaches it, given the class of the page's active
 * element: while the keyboard is in the terminal's textarea, the editor group's focus, the way a user clicking the
 * editor would. A revealed login terminal holds the keyboard for the life of the connection (F-2308), and a quick
 * input does not take it from there, so a palette command sent to such a window reaches the terminal, not the
 * workbench (#2424).
 */
export function paletteCommandWhen(classOfActive: string): string | undefined {
  return classOfActive === TERMINAL_TEXTAREA_CLASS
    ? 'workbench.action.focusActiveEditorGroup'
    : undefined;
}

/**
 * Puts the keyboard of window `name` where a palette command reaches it: a page whose active element is the
 * terminal's textarea gets the editor group focused, with the move told on stderr and the element that held the
 * keyboard named; a page a read cannot say is left as it is.
 */
export async function focusForPalette(name: string): Promise<void> {
  const classOfActive = await activeElementClassOf(name).catch(() => '');
  const command = paletteCommandWhen(classOfActive);
  if (command !== undefined) {
    process.stderr.write(
      `window ${name}, before a palette command: the keyboard stood in ${classOfActive}, and the editor group takes it\n`,
    );
    await inWindow(name, command);
  }
}

/** The number of renderer pages, one per open window: a window that reloads in place keeps its page count. */
export async function pageCount(): Promise<number> {
  return (await pages()).length;
}

/**
 * The titles among `titles` that window `name`'s folder name gives: `[<name>]`, `[<name> [...` once a remote window has
 * its label, `[<name>]<authority>` while it has none yet, and `[]` for `local`.
 */
function titlesOfName(name: string, titles: readonly string[]): string[] {
  return titles.filter(title =>
    name === 'local'
      ? title === '[]'
      : title.startsWith(`[${name}]`) ||
        title.startsWith(`[${name} [`) ||
        // The window of the in-memory folder memfs:/ is titled by the folder's name, which is its root.
        (name === 'memfs' && title === '[/]'),
  );
}

/**
 * The one title among `titles` that window `name`'s folder name gives; none when no title or more than one fits. It
 * needs nothing from the window's agent, so it finds the page of a window whose agent is busy, for example with a
 * command that waits on a modal dialog.
 */
export function pageTitleByName(
  name: string,
  titles: readonly string[],
): string | undefined {
  const matching = titlesOfName(name, titles);
  return matching.length === 1 ? matching[0] : undefined;
}

/**
 * What a failure says of the window's restart: the windows whose agent activated after its last deactivation, and the
 * tail of the extension host's log from the folder its last activation reported.
 */
function agentsSinceDeactivation(name: string): string {
  try {
    return agentsSinceDeactivationOf(name);
  } catch (caught) {
    // A failure's own text must not hide the failure: a record that cannot be read is said so.
    return `the restart could not be read: ${caught instanceof Error ? caught.message : String(caught)}`;
  }
}

/** The restart's facts of window `name`, which throw when a record or the log cannot be read. */
function agentsSinceDeactivationOf(name: string): string {
  return restartDescription(
    windowEvents(name),
    new Map(
      windowNames()
        .filter(other => other !== name)
        .map(other => [other, windowEvents(other)] as const),
    ),
    file => (existsSync(file) ? readFileSync(file, 'utf8') : undefined),
  );
}

/**
 * The protocol address of window `name`'s page: the one page its name gives a title to, or else the one page that
 * carries the title its state gives it (a folder-less window, or a folder name the title decodes).
 */
export async function pageOf(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<string> {
  let titles: string[] = [];
  let described = '';
  let answer: AgentAnswer = 'not asked';
  const started = Date.now();
  return settled(
    () =>
      `one page of window ${name} among ${JSON.stringify(titles)}; the pages and who remembers each: ${described}; ${agentDescription(
        windowEvents(name).map(each => each.event),
        answer,
      )}; ${agentsSinceDeactivation(name)}`,
    async () => {
      const found = (await pages()).map(page => ({
        ...page,
        title: withoutAdministratorMark(page.title),
      }));
      titles = found.map(page => page.title);
      described = pagesDescription(found, REMEMBERED_PAGES, isOpen);
      const named = pageTitleByName(name, titles);
      if (named !== undefined) {
        const page = found.find(each => each.title === named);
        if (page !== undefined) {
          REMEMBERED_PAGES.set(name, page.id);
        }
        return page?.webSocketDebuggerUrl;
      }
      const remembered = found.find(
        page => page.id === REMEMBERED_PAGES.get(name),
      );
      // Two pages that carry the name (a window that came back on a new page beside the old one) do not say which is
      // the window's, so the remembered page is not taken for it.
      if (
        remembered !== undefined &&
        isOpen(name) &&
        titlesOfName(name, titles).length < 2
      ) {
        return remembered.webSocketDebuggerUrl;
      }
      // The local window is the one titled `[]`, so with several such pages it is chosen from them as its state would, without
      // asking its agent: the agent may be running the command whose pick the caller waits for, and takes nothing else.
      const local =
        name === 'local'
          ? localPageAmong(found, REMEMBERED_PAGES, isOpen)
          : undefined;
      if (local !== undefined) {
        REMEMBERED_PAGES.set(name, local.id);
        return local.webSocketDebuggerUrl;
      }
      const state = await askedState(
        () => windowState(name),
        name,
        isOpen,
        milliseconds - (Date.now() - started),
      );
      answer = answerOf(state);
      if (state === undefined) {
        return undefined;
      }
      const candidates = pagesForState(found, {
        folders: state.folders,
        remoteName: state.remoteName,
        workspaceFile: state.workspaceFile,
      });
      const chosen =
        pageAmong(candidates, name, REMEMBERED_PAGES, isOpen) ??
        pageAmong(
          pagesOfRemoteness(candidates, state.remoteName !== null),
          name,
          REMEMBERED_PAGES,
          isOpen,
        );
      if (chosen === undefined && candidates.length > 1) {
        throw new Error(
          `two pages match the window's state: ${JSON.stringify(candidates.map(page => page.title))}`,
        );
      }
      if (chosen !== undefined) {
        REMEMBERED_PAGES.set(name, chosen.id);
      }
      return chosen?.webSocketDebuggerUrl;
    },
    milliseconds,
  );
}

/**
 * Remembers the page window `name` has now, so that a later window with the same title, a further folder-less local
 * one, is told apart from it. A suite that opens such a window calls it for `local` before the first one opens.
 */
export async function rememberPage(name: string): Promise<void> {
  await pageOf(name);
}

/**
 * Remembers the page at `address` for window `name`, without the page choice: the page a window's own open added to
 * the editor's list is its own, whatever titles the list holds.
 */
export async function rememberPageAt(
  name: string,
  address: string,
): Promise<void> {
  const found = await pages();
  const page = found.find(each => each.webSocketDebuggerUrl === address);
  if (page === undefined) {
    throw new Error(
      `no page of the editor's list is at ${address}; the list holds ${JSON.stringify(
        found.map(each => each.title),
      )}`,
    );
  }
  REMEMBERED_PAGES.set(name, page.id);
}

/**
 * The title and address of each page of the editor's list at `addresses`, for the addresses the list still
 * holds: the words a failure that cannot tell the pages apart names in its message.
 */
export async function titledPagesAt(
  addresses: string[],
): Promise<Array<[string, string]>> {
  const found = await pages();
  return addresses.flatMap((address): Array<[string, string]> => {
    const page = found.find(each => each.webSocketDebuggerUrl === address);
    return page === undefined ? [] : [[page.title, address]];
  });
}

/**
 * Evaluates `expression` in window `name`'s page and returns its value; a thrown error fails with its text. A read that
 * a reload of the window meets (Retry at a connection dialog reloads it) ends with the protocol's "Inspected target
 * navigated or closed", since the page it asked is gone: it asks the page that replaces it, for as long as a wait lasts.
 */
async function evaluate<Value>(
  name: string,
  expression: string,
  milliseconds?: number,
  diagnosticsExpression?: string,
): Promise<Value> {
  const deadline = Date.now() + WAIT_MILLISECONDS;
  for (;;) {
    try {
      return await evaluateAt<Value>(
        await pageOf(name),
        `window ${name}`,
        expression,
        milliseconds,
        diagnosticsExpression,
      );
    } catch (caught) {
      if (
        !(caught instanceof Error) ||
        !caught.message.includes('Inspected target navigated or closed') ||
        Date.now() > deadline
      ) {
        throw caught;
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS));
    }
  }
}

/** Whether the page of window `name` holds the focus: its own report, over the debugging port, on every client. */
export function pageHasFocus(name: string): Promise<boolean> {
  return evaluate<boolean>(name, 'document.hasFocus()');
}

/**
 * The reads of a focus wait, so a test can stand a display driver and a page in for the harness's: the grab, the
 * page's own report of the focus, the window the display's active window is, and the display's windows at the row's
 * instants.
 */
export interface FocusReads {
  /** Asks the window manager to give window `name` the display's focus, bounded, so a manager that never confirms goes on as no answer; off Linux, where there is no key driver to ask, the window's page is asked for the focus over the protocol, as a click on the window does. */
  activate(name: string): Promise<ActivationOutcome>;
  /** Whether the page of window `name` holds the focus. */
  pageHasFocus(name: string): Promise<boolean>;
  /** The window the display's active window is. */
  activeWindowName(): Promise<string>;
  /** The display's visible windows at named instants of the row, for the timeout readout; none while the row holds no instants. */
  windowInstants?(): Promise<WindowInstant[]>;
}

/**
 * The reads of a focus wait over the harness's own display and pages. The activation reads the display through the
 * key driver, and Windows and macOS have no X display and no key driver, as `displayStepFor` says: there the window's
 * page is asked for the focus over the protocol, as a click on the window does, and the window the page belongs to
 * comes to the front with it. The wait ends on the page's own report of the focus, as it does everywhere else, and a
 * bring to front that fails is no answer, as the wait's other failed reads are. The platform, the key driver and the
 * bring to front are parameters, so a unit row can stand each in for the row's own.
 */
export function harnessFocusReads(
  platform: string = process.platform,
  driver: KeyDriver = drive,
  bringToFront: (name: string) => Promise<void> = bringPageToFront,
): FocusReads {
  return {
    activate: async name => {
      if (platform === 'linux') {
        return activateWindowWithin(name, driver);
      }
      await bringToFront(name).catch(() => undefined);
      return {windowId: undefined, confirmed: false, candidates: []};
    },
    pageHasFocus,
    activeWindowName,
  };
}

/** Brings the page of window `name` to the front over the protocol, as a click on the window does; the window the page belongs to comes to the front with it, so a window that holds the focus gives it to this one. */
async function bringPageToFront(name: string): Promise<void> {
  await dispatchAt(await pageOf(name), name, [
    {method: 'Page.bringToFront', params: {}},
  ]);
}

/** What a focus wait last read of the display, for its timeout: the window it held, the display's windows for the name and their managedness, whether the manager confirmed it, the active window, and the display's windows at the row's instants. */
interface FocusReadout {
  windowId: string | undefined;
  candidates: WindowCandidate[];
  confirmed: boolean;
  activeWindowName: string;
  instants: WindowInstant[];
}

/** The focus wait's timeout, naming the window the display last held for the name, the display's windows for the name with their managedness, whether the manager confirmed it, the window the display's active window is, and the display's windows at the row's instants. */
function focusTimeout(name: string, readout: FocusReadout): string {
  const held =
    readout.windowId === undefined
      ? 'no visible window'
      : `window ${readout.windowId}`;
  const windows =
    readout.candidates.length === 0
      ? ''
      : `, the display's windows for it ${readout.candidates
          .map(
            each => `${each.id} (${each.managed ? 'managed' : 'no WM_STATE'})`,
          )
          .join(', ')}`;
  const instants =
    readout.instants.length === 0
      ? ''
      : `, the display's windows ${readout.instants
          .map(instant => `${instant.label} ${windowsOf(instant.windows)}`)
          .join(', and ')}`;
  return (
    `window ${name} to hold the focus: the display last held ${held} for it${windows}, ` +
    `its activation was ${readout.confirmed ? 'confirmed' : 'not confirmed'} by the window manager, ` +
    `and the display's active window is ${readout.activeWindowName}${instants}`
  );
}

/**
 * Gives window `name` the display's focus through the window manager, as a click on the window does, and waits for
 * the page to report the focus: a window the window manager left unfocused hides its quick input, and a palette run in
 * it never shows. The manager's `--sync` activation is asked for on every pass, so the grab stays ordered against
 * what the display does between the passes.
 */
export async function focusWindow(
  name: string,
  reads: FocusReads = harnessFocusReads(),
  waitMilliseconds: number = WAIT_MILLISECONDS,
): Promise<void> {
  // The row's instants are its own fixed snapshots of the display, so the read asks them once; a read that fails is no answer.
  const instants = await (
    reads.windowInstants?.() ?? Promise.resolve([] as WindowInstant[])
  ).catch(() => [] as WindowInstant[]);
  const readout: FocusReadout = {
    windowId: undefined,
    candidates: [],
    confirmed: false,
    activeWindowName: 'unreadable',
    instants,
  };
  await settled(
    () => focusTimeout(name, readout),
    async () => {
      const outcome = await reads.activate(name);
      readout.windowId = outcome.windowId;
      readout.candidates = outcome.candidates;
      readout.confirmed = outcome.confirmed;
      readout.activeWindowName = await reads
        .activeWindowName()
        .catch((reading: unknown) => String(reading));
      return (await reads.pageHasFocus(name)) || undefined;
    },
    waitMilliseconds,
  );
}

/** How many terminals' text areas window `name`'s page holds and the titles of its terminal tabs. */
export interface TerminalPageFacts {
  rows: number;
  tabs: string[];
}

/** How long the page may take to answer a read of its terminals, in milliseconds. */
const PAGE_FACTS_MILLISECONDS = 10_000;

/** What window `name`'s page holds of terminals, or `unavailable` when it does not answer within 10 s. */
export async function terminalPageFacts(
  name: string,
): Promise<TerminalPageFacts | 'unavailable'> {
  return unavailableWhenNoAnswer(
    evaluate<TerminalPageFacts>(
      name,
      `({
        rows: document.querySelectorAll('.xterm-rows').length,
        tabs: [...document.querySelectorAll('.terminal-tabs-entry')].map(each => (each.textContent ?? '').trim()),
      })`,
      PAGE_FACTS_MILLISECONDS,
    ),
  );
}

/** The page-side lookup of a view's pane by its header title; `undefined` when no pane has it. */
function paneExpression(viewName: string): string {
  return `[...document.querySelectorAll('.pane')].find(pane => pane.querySelector('.pane-header .title')?.textContent === ${JSON.stringify(viewName)})`;
}

/**
 * The page-side lookup of the rows of the pane in scope (`pane`) labelled `rowLabel`, an array. A sticky (pinned) copy
 * of a row, which core draws above a scrolled list, is not the row: counting it makes two rows of one.
 */
function rowsLabelled(rowLabel: string): string {
  return `[...(pane?.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)') ?? [])].filter(row => row.querySelector('.label-name')?.textContent === ${JSON.stringify(rowLabel)})`;
}

/** Whether the keyboard focus of window `name` is inside the pane whose header title is `viewName`. */
export async function paneFocused(
  name: string,
  viewName: string,
): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return pane !== undefined && pane.contains(document.activeElement);
    })()`,
  );
}

/** Whether the pane whose header title is `viewName` in window `name` is expanded; none when no pane has that title. */
export async function paneExpanded(
  name: string,
  viewName: string,
): Promise<boolean | undefined> {
  return (
    (await evaluate<boolean | null>(
      name,
      `(() => {
        const pane = ${paneExpression(viewName)};
        const header = pane?.querySelector('.pane-header');
        return header === undefined || header === null ? null : header.classList.contains('expanded');
      })()`,
    )) ?? undefined
  );
}

/** The drawn height in pixels of the body of the pane titled `viewName` in window `name`; none when no pane has that title. */
export async function paneBodyHeight(
  name: string,
  viewName: string,
): Promise<number | undefined> {
  return (
    (await evaluate<number | null>(
      name,
      `(() => {
        const pane = ${paneExpression(viewName)};
        return pane?.querySelector('.pane-body')?.clientHeight ?? null;
      })()`,
    )) ?? undefined
  );
}

/** Clicks the header of the pane titled `viewName` in window `name`, which collapses or expands it as a user's click does. */
export async function togglePane(
  name: string,
  viewName: string,
): Promise<void> {
  const missing = await evaluate<boolean>(
    name,
    `(() => {
      const title = ${paneExpression(viewName)}?.querySelector('.pane-header .title');
      if (title === undefined || title === null) {
        return true;
      }
      title.click();
      return false;
    })()`,
  );
  if (missing) {
    throw new Error(`window ${name}: no pane titled ${viewName}`);
  }
}

/** A row of a view as the list renders it now, with the size of the set it belongs to. */
export interface RenderedRow {
  label: string;
  description: string;
  level: number;
  setSize: number;
}

/**
 * The rows view `viewName` of window `name` renders now, without scrolling: a virtualized list's viewport only, each
 * with its `aria-setsize`, which counts the rows of its set also when they are off screen; none when the view isn't
 * there.
 */
export async function renderedRows(
  name: string,
  viewName: string,
): Promise<RenderedRow[]> {
  return evaluate<RenderedRow[]>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return [...(pane?.querySelectorAll('[role="treeitem"]') ?? [])]
        .filter(row => row.getAttribute('aria-level') !== null)
        .map(row => ({
          label: row.querySelector('.label-name')?.textContent ?? '',
          description: row.querySelector('.label-description')?.textContent ?? '',
          level: Number(row.getAttribute('aria-level')),
          setSize: Number(row.getAttribute('aria-setsize')),
        }));
    })()`,
  );
}

/** The reads of a virtualized list's walk, and whether the walk stood at the list's top. */
interface ViewRowsWalk {
  settled: boolean;
  reads: ViewRowRead[][];
  probeReads?: number;
}

/**
 * The rows of view `viewName` in window `name`, in the order shown; `undefined` when the window has no such view. A
 * virtualized list keeps only the rows of its viewport in the DOM, so a list that overflows its container is read
 * from its top: the list is wheeled to its top first, since a read that stands mid-list never reaches the rows
 * above it, and the top's read and the reads of the walk over the list are merged with the values of the read that
 * first shows a row. The list is wheeled back to its top, so a later user action finds it there. The wheel's sign
 * that scrolls a list varies with the build, so it is probed, and a list that overflows moves for exactly one of
 * the two. A list that is still filling its rows tells the wheel no direction, so the read stands where the list
 * stands, is told on stderr with the rows it shows, and the list is left where it is for the next read's own
 * wheel.
 */
export async function viewRowsWithIcons(
  name: string,
  viewName: string,
): Promise<IconViewRow[] | undefined> {
  const walk = await evaluate<ViewRowsWalk | null>(
    name,
    `(async () => {
      const pane = ${paneExpression(viewName)};
      if (pane === undefined) {
        return null;
      }
      const read = () =>
        [...pane.querySelectorAll('[role="treeitem"]')]
          .filter(row => row.getAttribute('aria-level') !== null)
          .map(row => {
            const indexAttr = row.getAttribute('data-index');
            const index = Number(indexAttr);
            // The merge keys rows by the list's own index of each: a row without a whole-number one would merge
            // away, so the read fails naming it.
            if (indexAttr === null || indexAttr === '' || !Number.isInteger(index)) {
              throw new Error('a list row without its data-index: ' + JSON.stringify(row.querySelector('.label-name')?.textContent ?? ''));
            }
            return {
              label: row.querySelector('.label-name')?.textContent ?? '',
              description: row.querySelector('.label-description')?.textContent ?? '',
              level: Number(row.getAttribute('aria-level')),
              // null across the protocol: a row without the attribute is not expanded.
              expanded: row.hasAttribute('aria-expanded') ? row.getAttribute('aria-expanded') === 'true' : null,
              icon: (() => {
                const icon = row.querySelector('.custom-view-tree-node-item-icon');
                const image = icon?.style.backgroundImage.match(/([^/]+\\.svg)/)?.[1];
                const codicon = [...(icon?.classList ?? [])].find(each => each.startsWith('codicon-') && each !== 'codicon-colored');
                return image ?? codicon?.slice('codicon-'.length) ?? '';
              })(),
              index,
            };
          });
      ${LIST_CONTAINER}
      if (list === undefined) {
        return {settled: true, reads: [read()]};
      }
      ${ROW_LABELS}
      ${WHEEL_SETTLE}
      // The trace of this walk, for a read that no one answers: the page's clock at the expression's start, the
      // page's visibility at the start and at each change, and each move's wall time against the 600 ms it set. It
      // stands on the page, so a read that dies on its bound can still ask the page for it (the protocol's
      // diagnostics read); a finished walk clears it.
      const walkStart = Date.now();
      const walkTrace = [
        'pageStart ' + walkStart,
        'visibilityState ' + document.visibilityState,
      ];
      let walkVisibility = document.visibilityState;
      let walkStep = 0;
      const markWalk = part => {
        if (document.visibilityState !== walkVisibility) {
          walkTrace.push(
            'visibilityState ' + walkVisibility + ' -> ' + document.visibilityState,
          );
          walkVisibility = document.visibilityState;
        }
        walkTrace.push(part);
      };
      window.remoteOssViewRowsTrace = walkTrace.join(' ');
      const move = async delta => {
        const before = first();
        const waitStartedAt = Date.now();
        await wheel(delta);
        walkStep += 1;
        markWalk(
          'move ' +
            walkStep +
            ' +' +
            (waitStartedAt - walkStart) +
            'ms took ' +
            (Date.now() - waitStartedAt) +
            'ms',
        );
        window.remoteOssViewRowsTrace = walkTrace.join(' ');
        return first() !== before;
      };
      ${WHEEL_TOP_PROBE}
      if (!wheelTop.settled) {
        // The list is still filling its rows, and its wheel tells no direction: the walk reads it where it stands
        // and stands, so the read's wait may wheel it again once its rows have told.
        window.remoteOssViewRowsTrace = undefined;
        return {settled: false, reads: [read()], probeReads: wheelTop.reads};
      }
      await toTop(wheelTop.sign);
      // The walk stands at the list's top now, where a fresh read would, so the reads after it read the list the
      // way a fresh one would: the top's read, the read after the probe of the wheel that scrolls the list down,
      // the reads of the walk over the list, and the read that closes it, once the list is wheeled back to its top
      // for the next user action.
      const topFirst = first();
      const reads = [read()];
      let down = 0;
      if (await move(-400)) {
        down = -400;
      } else if (await move(400)) {
        down = 400;
      }
      reads.push(read());
      let downMoves = 0;
      while (down !== 0 && downMoves < 200) {
        if (!(await move(down))) {
          break;
        }
        reads.push(read());
        downMoves += 1;
      }
      let backMoves = 0;
      while (down !== 0 && backMoves < 200) {
        await move(-down);
        if (first() === topFirst) {
          break;
        }
        backMoves += 1;
      }
      await wait(200);
      reads.push(read());
      window.remoteOssViewRowsTrace = undefined;
      return {settled: true, reads};
    })()`,
    LONG_READ_MILLISECONDS,
    'String(window.remoteOssViewRowsTrace ?? null)',
  );
  if (walk === null) {
    return undefined;
  }
  if (!walk.settled) {
    process.stderr.write(
      `window ${name}, view ${viewName}: the wheel to the top could not tell its direction in ${String(
        walk.probeReads,
      )} reads, and the list stands where it is, showing ${
        shownLabels(walk.reads.flatMap(read => read.map(each => each.label))) ||
        'no row'
      }\n`,
    );
  }
  // The protocol returns values as JSON, where `expanded: undefined` would drop: the null a read did not draw
  // is no state.
  return mergeReads(walk.reads).map(each => ({
    label: each.label,
    description: each.description,
    level: each.level,
    expanded: each.expanded ?? undefined,
    icon: each.icon,
  }));
}

/** The rows of view `viewName` in window `name`, in the order shown, whole and without their icons: `viewRowsWithIcons`'s walk. */
export async function viewRows(
  name: string,
  viewName: string,
): Promise<ViewRow[] | undefined> {
  return (await viewRowsWithIcons(name, viewName))?.map(each => ({
    label: each.label,
    description: each.description,
    level: each.level,
    expanded: each.expanded,
  }));
}

/**
 * Clicks the action titled `actionTitle` in the part of view `viewName` that `scope` finds, as a user's click. A row's
 * inline actions stay out of sight until the row is hovered, so `stage` — the hover of the scope — is made again before
 * each re-read until the action is drawn, for up to the wait; it fails then naming what the last read did not find.
 */
async function clickAction(
  name: string,
  viewName: string,
  scope: string,
  actionTitle: string,
  stage: () => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + WAIT_MILLISECONDS;
  for (;;) {
    const found = await evaluate<string | null>(
      name,
      `(() => {
        const pane = ${paneExpression(viewName)};
        if (pane === undefined) {
          return 'no view ' + ${JSON.stringify(viewName)};
        }
        const scopes = ${scope};
        if (scopes.length !== 1) {
          return scopes.length + ' places for the action';
        }
        const action = [...scopes[0].querySelectorAll('.actions .action-label')].find(
          label => label.getAttribute('aria-label') === ${JSON.stringify(actionTitle)},
        );
        if (action === undefined) {
          return 'no action ' + ${JSON.stringify(actionTitle)};
        }
        action.click();
        return null;
      })()`,
    );
    if (found === null) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`window ${name}, view ${viewName}: ${found}`);
    }
    await stage();
    await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS));
  }
}

/**
 * Wheels the one row labelled `rowLabel` of view `viewName` in window `name` into the viewport of its virtualized
 * list, so the row is drawn where an action on it is looked for: the list is wheeled to its top and then down over
 * the row, and it stands where the row was found; a list that is still filling its rows is wheeled down over the
 * row where it stands; `false` when the row is not drawn then, so the look for the action stands and fails naming
 * it.
 */
async function ensureRowDrawn(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(async () => {
      const pane = ${paneExpression(viewName)};
      if (pane === undefined) {
        return false;
      }
      const drawn = () =>
        [...pane.querySelectorAll('[role="treeitem"]')].some(
          row =>
            row.getAttribute('aria-level') !== null &&
            row.querySelector('.label-name')?.textContent === ${JSON.stringify(rowLabel)}
        );
      if (drawn()) {
        return true;
      }
      ${LIST_CONTAINER}
      if (list === undefined) {
        return false;
      }
      ${ROW_LABELS}
      ${WHEEL_SETTLE}
      const move = async delta => {
        const before = first();
        await wheel(delta);
        return first() !== before;
      };
      ${WHEEL_TOP_PROBE}
      if (wheelTop.settled) {
        await toTop(wheelTop.sign);
      }
      let down = 0;
      if (await move(-400)) {
        down = -400;
      } else if (await move(400)) {
        down = 400;
      }
      let downMoves = 0;
      while (down !== 0 && downMoves < 200 && !drawn()) {
        if (!(await move(down))) {
          break;
        }
        downMoves += 1;
      }
      return drawn();
    })()`,
    LONG_READ_MILLISECONDS,
  );
}

/**
 * Clicks the inline action `actionTitle` of the one row labelled `rowLabel` in view `viewName` of window `name`. The
 * action is looked for where the row is drawn, and a virtualized list keeps only the rows of its viewport in the
 * DOM, so the row is wheeled into the list's viewport first; the row's actions stay out of sight until it is
 * hovered, so the row is hovered again before each re-read until they are drawn.
 */

/**
 * Clicks the inline action `actionTitle` of the one row labelled `rowLabel` in view `viewName` of window `name`. The
 * action is looked for where the row is drawn, and a virtualized list keeps only the rows of its viewport in the
 * DOM, so the row is wheeled into the list's viewport first; the row's actions stay out of sight until it is
 * hovered, so the row is hovered again before each re-read until they are drawn. A sticky (pinned) copy of a row is not
 * the row.
 */
export async function rowAction(
  name: string,
  viewName: string,
  rowLabel: string,
  actionTitle: string,
): Promise<void> {
  await ensureRowDrawn(name, viewName, rowLabel);
  await clickAction(name, viewName, rowsLabelled(rowLabel), actionTitle, () =>
    hoverRowIfPresent(name, viewName, rowLabel),
  );
}

/**
 * The text of the tooltip the editor draws for the row `rowLabel` of view `viewName` of window `name`, read from the
 * property `property` of the hover's content while the mouse rests on the row; the mouse is moved away again. It waits
 * for the row to be drawn, so a row that is not drawn yet, or is mid-render, is found; it fails naming the row when it
 * never is.
 */
async function hoverTextOf(
  name: string,
  viewName: string,
  rowLabel: string,
  property: 'textContent' | 'innerText',
  position?: RowPosition,
): Promise<string> {
  await ensureRowDrawn(name, viewName, rowLabel);
  await hoverRow(name, viewName, rowLabel, position);
  const point = await settled(
    () =>
      `the row ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    () =>
      rowPoint(name, viewName, rowLabel, position).then(
        point => point ?? undefined,
      ),
  );
  await dispatchAt(await pageOf(name), name, [
    {
      method: 'Input.dispatchMouseEvent',
      params: {type: 'mouseMoved', ...point},
    },
  ]);
  const deadline = Date.now() + 4_000;
  let text = '';
  while (text === '' && Date.now() < deadline) {
    text = await evaluate<string>(
      name,
      `document.querySelector('.monaco-hover .monaco-hover-content')?.${property} ?? ''`,
    );
    if (text === '') {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  await hoverRow(name, viewName, undefined);
  // A markdown tooltip keeps its blanks as non-breaking spaces, which the words read as blanks.
  return text.replaceAll('\u00a0', ' ');
}

/**
 * The tooltip the editor draws for the row `rowLabel` of view `viewName` of window `name`, read while the mouse rests
 * on the row; the mouse is moved away again. It waits for the row to be drawn, so a row that is not drawn yet, or is
 * mid-render, is found; it fails naming the row when it never is.
 */
export async function rowTooltip(
  name: string,
  viewName: string,
  rowLabel: string,
  position?: RowPosition,
): Promise<string> {
  return hoverTextOf(name, viewName, rowLabel, 'textContent', position);
}

/**
 * The lines of the tooltip the editor draws for the row `rowLabel` of view `viewName` of window `name`: the lines the
 * hover draws as separate lines, each trimmed, with the empty ones dropped. It reads like {@link rowTooltip}, and the
 * first hover often draws nothing, so the read is made again, up to three times, until the hover shows a text.
 */
export async function rowTooltipLines(
  name: string,
  viewName: string,
  rowLabel: string,
  position?: RowPosition,
): Promise<string[]> {
  let text = '';
  for (let attempt = 0; attempt < 3 && text === ''; attempt += 1) {
    text = await hoverTextOf(name, viewName, rowLabel, 'innerText', position);
  }
  return text
    .split('\n')
    .map(each => each.trim())
    .filter(each => each !== '');
}

/** The tooltip of the row labelled `rowLabel`; a rebuild of the row by the events takes the hover away, so it is asked again. */
export async function rowTooltipAfterRebuild(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<string> {
  let tooltip = '';
  for (let attempt = 0; attempt < 6 && tooltip === ''; attempt += 1) {
    tooltip = await rowTooltip(name, viewName, rowLabel);
  }
  return tooltip;
}

/**
 * The titles of the inline actions of the one row labelled `rowLabel` in view `viewName` of window `name`, in the
 * order shown. It waits for the row to be drawn, so a row that is not drawn yet, or is mid-render, is found.
 */
export async function rowActionTitles(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<string[]> {
  return settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const titles = await evaluate<string[] | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          const rows = ${rowsLabelled(rowLabel)};
          return rows.length !== 1
            ? null
            : [...rows[0].querySelectorAll('.actions .action-label')].map(label => label.getAttribute('aria-label') ?? '');
        })()`,
      );
      return titles ?? undefined;
    },
  );
}

/**
 * The point of the one row labelled `rowLabel` in view `viewName` of window `name`, the centre of its box, or to the
 * corner of the window when `rowLabel` is `undefined`, so that no row is hovered; none when the view has not one. A
 * sticky (pinned) copy of a row is not the row.
 */
async function rowPoint(
  name: string,
  viewName: string,
  rowLabel: string | undefined,
  position: RowPosition = {index: 0, count: 1},
): Promise<{x: number; y: number} | null> {
  return evaluate<{x: number; y: number} | null>(
    name,
    `(() => {
      if (${JSON.stringify(rowLabel ?? null)} === null) {
        return {x: 1, y: 1};
      }
      const pane = ${paneExpression(viewName)};
      const rows = ${rowsLabelled(rowLabel ?? '')};
      if (rows.length !== ${String(position.count)}) {
        return null;
      }
      const box = rows[${String(position.index)}].getBoundingClientRect();
      return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    })()`,
  );
}

/** Moves the mouse of window `name` to the point and waits for what the hover draws. */
async function moveMouseTo(
  name: string,
  point: {x: number; y: number},
): Promise<void> {
  await dispatchAt(await pageOf(name), name, [
    {
      method: 'Input.dispatchMouseEvent',
      params: {type: 'mouseMoved', ...point},
    },
  ]);
  await new Promise(resolve => setTimeout(resolve, 300));
}

/**
 * Moves the mouse of window `name` onto the one row labelled `rowLabel` of view `viewName`, or to the corner of the
 * window when `rowLabel` is `undefined`, so that no row is hovered. It waits for the row to be drawn, so a row that is
 * not drawn yet, or is mid-render, is found; it fails naming the row when it never is.
 */
export async function hoverRow(
  name: string,
  viewName: string,
  rowLabel: string | undefined,
  position?: RowPosition,
): Promise<void> {
  const point = await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    () =>
      rowPoint(name, viewName, rowLabel, position).then(
        found => found ?? undefined,
      ),
  );
  await moveMouseTo(name, point);
}

/**
 * Takes the mouse of window `name` off every row and waits until no hover widget is shown, so a hover that an earlier
 * look left, as a title action's, is not read as the tooltip of the row hovered next. The editor keeps the widgets it
 * drew before in the page, hidden: only a shown one counts.
 */
export async function hoverCleared(
  name: string,
  viewName: string,
): Promise<void> {
  await hoverRow(name, viewName, undefined);
  await settled(
    () => `no hover shown in window ${name}`,
    async () =>
      (await evaluate<boolean>(
        name,
        `[...document.querySelectorAll('.monaco-hover')].every(hover => {
          const box = hover.getBoundingClientRect();
          const style = getComputedStyle(hover);
          return box.width === 0 || box.height === 0 || style.visibility === 'hidden' || style.display === 'none';
        })`,
      ))
        ? true
        : undefined,
  );
}

/**
 * Moves the mouse of window `name` onto the one row labelled `rowLabel` of view `viewName` when the view has one, so a
 * row that is mid-render is found again on the next try; it waits alone when the view has not one yet.
 */
async function hoverRowIfPresent(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  const point = await rowPoint(name, viewName, rowLabel);
  if (point === null) {
    return;
  }
  await moveMouseTo(name, point);
}

/**
 * The text of the hover that the row labelled `rowLabel` of view `viewName` in window `name` draws, as the editor draws
 * it two seconds after the mouse rests on the row (not its accessible label, which the screen reader reads); the mouse
 * is then taken off every row. With `position`, the row is the one at that place among the rows with the label.
 */
export async function rowHoverText(
  name: string,
  viewName: string,
  rowLabel: string,
  position?: RowPosition,
): Promise<string> {
  await hoverRow(name, viewName, rowLabel, position);
  await new Promise(resolve => setTimeout(resolve, 2_000));
  // The editor keeps the hover widgets it drew before in the page, hidden and empty: the one that shows is the one read.
  const text = await evaluate<string>(
    name,
    `(() => {
      const shown = [...document.querySelectorAll('.monaco-hover')].filter(hover => {
        const box = hover.getBoundingClientRect();
        const style = getComputedStyle(hover);
        return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      });
      return shown.at(-1)?.querySelector('.monaco-hover-content')?.textContent ?? '';
    })()`,
  );
  await hoverRow(name, viewName, undefined);
  return text;
}

/**
 * Clicks the label of the one row labelled `rowLabel` in view `viewName` of window `name` with the mouse, which selects
 * and focuses it. It waits for the row to be drawn, so a row that is not drawn yet, or is mid-render, is found.
 */
export async function clickRowLabel(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  const point = await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const found = await evaluate<{x: number; y: number} | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          const rows = ${rowsLabelled(rowLabel)};
          if (rows.length !== 1) {
            return null;
          }
          const box = rows[0].querySelector('.label-name').getBoundingClientRect();
          return {x: box.x + box.width / 2, y: box.y + box.height / 2};
        })()`,
      );
      return found ?? undefined;
    },
  );
  await dispatchAt(
    await pageOf(name),
    name,
    ['mousePressed', 'mouseReleased'].map(type => ({
      method: 'Input.dispatchMouseEvent',
      params: {type, ...point, button: 'left', clickCount: 1},
    })),
  );
}

/**
 * The labels of the rows of the Remote Explorer's "Help and feedback" pane, in the order they are drawn. That pane's
 * renderer is core's own: each row carries its text in its `.help-item-label`, and holds no standard tree row's
 * `.label-name`. None when the window has no such pane.
 */
export async function helpPanelRows(
  name: string,
): Promise<string[] | undefined> {
  const labels = await evaluate<string[] | null>(
    name,
    `(() => {
      const pane = ${paneExpression('Help and feedback')};
      if (pane === undefined) {
        return null;
      }
      return [...pane.querySelectorAll('[role="treeitem"]')]
        .map(row => row.querySelector('.help-item-label')?.textContent ?? '');
    })()`,
  );
  return labels ?? undefined;
}

/**
 * Clicks with the mouse the one row labelled `rowLabel` of the "Help and feedback" pane of window `name`, which
 * selects and focuses it, and gives back the point the click landed on. Its rows hold their text in
 * `.help-item-label`, so the row is found there, where `clickRowLabel` finds no `.label-name`. The click waits for
 * the row's stillness: the list drops a click that lands while the pane is still settling after its expansion, so
 * the row's place is read twice, a poll apart, and the click waits until the two reads give the same box — the row
 * did not move between the two reads, and the click lands where the row was. Each call starts by clearing the
 * stored place, so the two reads are the call's own; a read that finds no one row drawn clears it.
 */
async function clickHelpPanelRow(
  name: string,
  rowLabel: string,
): Promise<{x: number; y: number}> {
  await evaluate<undefined>(name, 'window.remoteOssHelpRowPlace = undefined;');
  const point = await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of the Help and feedback pane in window ${name}`,
    async () => {
      const found = await evaluate<{x: number; y: number} | null>(
        name,
        `(() => {
          const pane = ${paneExpression('Help and feedback')};
          const rows = [...(pane?.querySelectorAll('[role="treeitem"]') ?? [])].filter(row => row.querySelector('.help-item-label')?.textContent === ${JSON.stringify(rowLabel)});
          if (rows.length !== 1) {
            window.remoteOssHelpRowPlace = undefined;
            return null;
          }
          const box = rows[0].querySelector('.help-item-label').getBoundingClientRect();
          const place = {x: box.x, y: box.y, width: box.width, height: box.height};
          const last = window.remoteOssHelpRowPlace;
          const still = last !== undefined && last.label === ${JSON.stringify(rowLabel)} && last.place.x === place.x && last.place.y === place.y && last.place.width === place.width && last.place.height === place.height;
          window.remoteOssHelpRowPlace = {label: ${JSON.stringify(rowLabel)}, place};
          return still ? {x: place.x + place.width / 2, y: place.y + place.height / 2} : null;
        })()`,
      );
      return found ?? undefined;
    },
  );
  await dispatchAt(
    await pageOf(name),
    name,
    ['mousePressed', 'mouseReleased'].map(type => ({
      method: 'Input.dispatchMouseEvent',
      params: {type, ...point, button: 'left', clickCount: 1},
    })),
  );
  return point;
}

/**
 * What the list of the "Help and feedback" pane of window `name` holds after the click on the one row labelled
 * `rowLabel`: whether that row is the selected one, whether its box still holds the point the click landed on, and
 * the label of the row the list holds selected, or none. The pane's rows select on a click, and the selected row is
 * what an Enter then activates.
 */
async function helpRowSelection(
  name: string,
  rowLabel: string,
  point: {x: number; y: number},
): Promise<{
  selected: boolean;
  boxHoldsPoint: boolean;
  selectedRow: string | null;
}> {
  return evaluate<{
    selected: boolean;
    boxHoldsPoint: boolean;
    selectedRow: string | null;
  }>(
    name,
    `(() => {
      const pane = ${paneExpression('Help and feedback')};
      const rows = [...(pane?.querySelectorAll('[role="treeitem"]') ?? [])];
      const row = rows.find(
        candidate =>
          candidate.querySelector('.help-item-label')?.textContent === ${JSON.stringify(rowLabel)},
      );
      const box = row?.querySelector('.help-item-label')?.getBoundingClientRect();
      const boxHoldsPoint =
        box !== undefined &&
        ${JSON.stringify(point.x)} >= box.x &&
        ${JSON.stringify(point.x)} <= box.x + box.width &&
        ${JSON.stringify(point.y)} >= box.y &&
        ${JSON.stringify(point.y)} <= box.y + box.height;
      const chosen = rows.find(candidate => candidate.classList.contains('selected'));
      return {
        selected: row !== undefined && row.classList.contains('selected'),
        boxHoldsPoint,
        selectedRow: chosen?.querySelector('.help-item-label')?.textContent ?? null,
      };
    })()`,
  );
}

/**
 * Activates the one row labelled `rowLabel` of the "Help and feedback" pane of window `name`: the click on the row
 * selects it and activates it at once — the activation opens the row's pick, or the row's link — so no key follows the
 * click, and an Enter there would be the pick's own accept of the row it has focused. The list drops a click that
 * lands while it is still settling after the pane's expansion: every click waits for the row's stillness before it
 * lands (`clickHelpPanelRow`), and a click still dropped is repeated, up to five, with a short pause between the
 * attempts, until the row is the selected one. When the row never becomes selected, the error names what each
 * attempt read: the point its click landed on, whether the row's box at the selection read still held that point,
 * and the row the list held selected, or none.
 */
export async function activateHelpPanelRow(
  name: string,
  rowLabel: string,
): Promise<void> {
  const attempts: Array<{
    point: {x: number; y: number};
    boxHoldsPoint: boolean;
    selectedRow: string | null;
  }> = [];
  let selected = false;
  for (let attempt = 0; attempt < 5 && !selected; attempt += 1) {
    const point = await clickHelpPanelRow(name, rowLabel);
    const selection = await helpRowSelection(name, rowLabel, point);
    selected = selection.selected;
    attempts.push({
      point,
      boxHoldsPoint: selection.boxHoldsPoint,
      selectedRow: selection.selectedRow,
    });
    if (!selected) {
      await new Promise(resolve => setTimeout(resolve, 300));
    }
  }
  if (!selected) {
    throw new Error(
      `the ${rowLabel} row of the Help and feedback pane of window ${name} never became its list's selected row; the attempts read, in order: ${JSON.stringify(attempts)}`,
    );
  }
}

/**
 * The labels of the rows the view `viewName` of window `name` has selected; the list of a single-selection view holds
 * at most one.
 */
export async function selectedRows(
  name: string,
  viewName: string,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return [...(pane?.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row).selected, [role="treeitem"]:not(.monaco-tree-sticky-row)[aria-selected="true"]') ?? [])].map(row => row.querySelector('.label-name')?.textContent ?? '');
    })()`,
  );
}
/**
 * The tooltip the editor draws for the inline action `actionTitle` of the one row labelled `rowLabel` in view
 * `viewName` of window `name`, read after the mouse rests on the action; the mouse is moved away again. The row's
 * actions stay out of sight until the row is hovered, so the row is hovered again before each re-read until the
 * action is drawn; it fails naming the action when it never is.
 */
export async function actionTooltip(
  name: string,
  viewName: string,
  rowLabel: string,
  actionTitle: string,
): Promise<string> {
  await hoverRow(name, viewName, rowLabel);
  const point = await settled(
    () =>
      `the action ${JSON.stringify(actionTitle)} on the row ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const found = await evaluate<{x: number; y: number} | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          const rows = ${rowsLabelled(rowLabel)};
          const action = rows.length === 1 ? [...rows[0].querySelectorAll('.actions .action-label')].find(label => (label.getAttribute('aria-label') ?? '').startsWith(${JSON.stringify(actionTitle)})) : undefined;
          if (action === undefined) {
            return null;
          }
          const box = action.getBoundingClientRect();
          return {x: box.x + box.width / 2, y: box.y + box.height / 2};
        })()`,
      );
      if (found === null) {
        await hoverRowIfPresent(name, viewName, rowLabel);
      }
      return found ?? undefined;
    },
  );
  await dispatchAt(await pageOf(name), name, [
    {
      method: 'Input.dispatchMouseEvent',
      params: {type: 'mouseMoved', ...point},
    },
  ]);
  await new Promise(resolve => setTimeout(resolve, 2_000));
  const text = await evaluate<string>(
    name,
    "document.querySelector('.monaco-hover .monaco-hover-content')?.textContent ?? ''",
  );
  await hoverRow(name, viewName, undefined);
  return text;
}

/**
 * The titles of the inline actions of the one row labelled `rowLabel` in view `viewName` of window `name` that are
 * drawn now, in the order shown: the row's actions stay out of sight until it is hovered, focused or selected. It waits
 * for the row to be drawn, so a row that is not drawn yet, or is mid-render, is found.
 */
export async function shownRowActionTitles(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<string[]> {
  return settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const titles = await evaluate<string[] | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          const rows = ${rowsLabelled(rowLabel)};
          return rows.length !== 1
            ? null
            : [...rows[0].querySelectorAll('.actions .action-label')]
                .filter(label => label.getBoundingClientRect().width > 0 && getComputedStyle(label.closest('.actions')).display !== 'none')
                .map(label => label.getAttribute('aria-label') ?? '');
        })()`,
      );
      return titles ?? undefined;
    },
  );
}

/** The codicons of the inline actions shown on the row labelled `rowLabel` of view `viewName` in window `name`, in order. */
export async function shownRowActionIcons(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<string[]> {
  return settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const icons = await evaluate<string[] | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          const rows = ${rowsLabelled(rowLabel)};
          return rows.length !== 1
            ? null
            : [...rows[0].querySelectorAll('.actions .action-label')]
                .filter(label => label.getBoundingClientRect().width > 0 && getComputedStyle(label.closest('.actions')).display !== 'none')
                .map(label => {
                  const glyphs = [...label.classList, ...([...(label.querySelector('.codicon')?.classList ?? [])])];
                  const glyph = glyphs.find(each => each.startsWith('codicon-') && each !== 'codicon-modifier-spin');
                  return glyph?.slice('codicon-'.length) ?? '';
                });
        })()`,
      );
      return icons ?? undefined;
    },
  );
}

/** The titles of the title actions of view `viewName` in window `name`, in the order shown; none when the view is not there. */
export async function titleActions(
  name: string,
  viewName: string,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return pane === undefined
        ? []
        : [...pane.querySelectorAll('.pane-header .actions .action-label')].map(label => label.getAttribute('aria-label') ?? '');
    })()`,
  );
}

/** What a view showed at one moment: the facts a flash of the welcome text, of a message or of the title actions would change. */
export interface ViewFrame {
  /** The page's clock, in milliseconds since the epoch, when the frame was taken. */
  at: number;
  titleActions: string[];
  /** The words of the welcome text; empty when the view shows none. */
  welcome: string;
  /** The message the tree shows above its rows; empty when it shows none. */
  message: string;
  /** Each row that has a description, as `description icon`, in order. */
  rows: string[];
}

/**
 * Starts recording the frames of view `viewName` in window `name`: one at the start, and one on every change of the
 * page that changes what a frame holds, so that a state that lasts for one repaint is in the record. A record that
 * runs already is emptied.
 */
export async function watchView(name: string, viewName: string): Promise<void> {
  await evaluate<null>(
    name,
    `(() => {
      window.__viewWatch?.stop();
      const frames = [];
      const take = () => {
        const pane = ${paneExpression(viewName)};
        const message = pane?.querySelector('.message');
        const frame = {
          at: Date.now(),
          titleActions: pane === undefined ? [] : [...pane.querySelectorAll('.pane-header .actions .action-label')].map(label => label.getAttribute('aria-label') ?? ''),
          welcome: (pane?.querySelector('.welcome-view-content')?.innerText ?? '').replace(/\\s+/g, ' ').trim(),
          message: message !== null && message !== undefined && message.getClientRects().length > 0 ? (message.innerText ?? '').trim() : '',
          rows: [...(pane?.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)') ?? [])]
            .filter(row => (row.querySelector('.label-description')?.textContent ?? '') !== '')
            .map(row => {
              const icon = row.querySelector('.custom-view-tree-node-item-icon');
              const image = icon?.style.backgroundImage.match(/([^/]+\\.svg)/)?.[1];
              const codicon = [...(icon?.classList ?? [])].find(each => each.startsWith('codicon-') && each !== 'codicon-colored');
              return row.querySelector('.label-description').textContent + ' ' + (image ?? codicon?.slice('codicon-'.length) ?? '');
            }),
        };
        const last = frames[frames.length - 1];
        if (last === undefined || JSON.stringify({...last, at: 0}) !== JSON.stringify({...frame, at: 0})) {
          frames.push(frame);
        }
      };
      const observer = new MutationObserver(take);
      observer.observe(document.documentElement, {subtree: true, childList: true, characterData: true, attributes: true});
      const timer = setInterval(take, 50);
      window.__viewWatch = {frames, stop: () => { observer.disconnect(); clearInterval(timer); }};
      take();
      return null;
    })()`,
  );
}

/** The frames that {@link watchView} recorded in window `name`, in the order taken. */
export async function viewFrames(name: string): Promise<ViewFrame[]> {
  return evaluate<ViewFrame[]>(name, `[...(window.__viewWatch?.frames ?? [])]`);
}

/** Stops the record of {@link watchView} in window `name`. */
export async function unwatchView(name: string): Promise<void> {
  await evaluate<null>(name, `(window.__viewWatch?.stop(), null)`);
}

/** Clicks the title action `actionTitle` of view `viewName` in window `name`. */
export async function titleAction(
  name: string,
  viewName: string,
  actionTitle: string,
): Promise<void> {
  await clickAction(
    name,
    viewName,
    `[...pane.querySelectorAll('.pane-header')]`,
    actionTitle,
    () => Promise.resolve(),
  );
}

/**
 * Clicks the twistie of the one row labelled `rowLabel` in view `viewName` of window `name`, which collapses or expands
 * it. The row is wheeled into the list's viewport first, since a virtualized list keeps only the rows of its viewport
 * in the DOM; the look then waits for the row to be drawn, so a row that is not drawn yet, or is mid-render, is
 * found, and a look that never finds it fails naming what the last look saw. The look counts the rows of the list,
 * leaving the sticky (pinned) rows out — a pinned copy of the host row stands beside the real one whenever the list
 * stands scrolled into the host's section.
 */
export async function toggleRow(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  let lastLook = '';
  await ensureRowDrawn(name, viewName, rowLabel);
  await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}${
        lastLook === '' ? '' : ` (the last look: ${lastLook})`
      }`,
    async () => {
      const missing = await evaluate<string | null>(
        name,
        `(() => {
          const pane = ${paneExpression(viewName)};
          if (pane === undefined) {
            return 'no view ' + ${JSON.stringify(viewName)};
          }
          const rows = [...pane.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)')].filter(row => row.getAttribute('aria-level') !== null).filter(row => row.querySelector('.label-name')?.textContent === ${JSON.stringify(rowLabel)});
          if (rows.length !== 1) {
            return rows.length + ' rows labelled ' + ${JSON.stringify(JSON.stringify(rowLabel))};
          }
          rows[0].querySelector('.monaco-tl-twistie').click();
          return null;
        })()`,
      );
      lastLook = missing ?? '';
      return missing === null ? 'clicked' : undefined;
    },
  );
}

/** Which of the `count` rows that share a label a right click is made on: the `index`th in the view's order. */
export interface RowPosition {
  index: number;
  count: number;
}

/**
 * The page's script for a right click on the row `rowLabel` of view `viewName`: it opens the context menu, leaves its
 * item elements in `items` and runs `after`, which gives the script's value; it gives the JavaScript `missing` when the
 * view has not one such row.
 */
function rowMenuScript(
  viewName: string,
  rowLabel: string,
  missing: string,
  after: string,
  position: RowPosition = {index: 0, count: 1},
): string {
  return `(async () => {
      const pane = ${paneExpression(viewName)};
      const rows = ${rowsLabelled(rowLabel)};
      if (rows.length !== ${String(position.count)}) {
        return ${missing};
      }
      rows.splice(0, rows.length, rows[${String(position.index)}]);
      const box = rows[0].getBoundingClientRect();
      rows[0].dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: box.left + 20, clientY: box.top + 5}));
      await new Promise(resolve => setTimeout(resolve, 800));
      let items = [...document.querySelectorAll('.context-view .monaco-menu .action-label')];
      ${after}
    })()`;
}

/**
 * The labels of the context menu that a right click on the row `rowLabel` of view `viewName` in window `name` opens, in
 * order; none when it opens no menu. The menu is closed again. The row is wheeled into the list's viewport first, since a
 * virtualized list keeps only the rows of its viewport in the DOM. It waits for the row to be drawn, so a row that is
 * not drawn yet, or is mid-render, is found; it fails naming the row when it never is.
 */
export async function rowContextMenu(
  name: string,
  viewName: string,
  rowLabel: string,
  position?: RowPosition,
): Promise<string[]> {
  await ensureRowDrawn(name, viewName, rowLabel);
  return settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const menu = await evaluate<string[] | null>(
        name,
        rowMenuScript(
          viewName,
          rowLabel,
          'null',
          `for (const type of ['keydown', 'keyup']) {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true}));
      }
      return items.map(label => label.textContent ?? '');`,
          position,
        ),
      );
      return menu ?? undefined;
    },
  );
}

/**
 * Expands the row `rowLabel` of view `viewName` in window `name` by its twistie, when it is collapsed: a row that
 * turns into a parent while the view is shown keeps the state it had as a leaf. Waits until the row has a state.
 */
export async function expandedRow(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  await settled(
    () =>
      `the row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name} to have an expansion state`,
    async () => {
      const state = await evaluate<boolean | null>(
        name,
        `(() => {
      const pane = ${paneExpression(viewName)};
      const row = ${rowsLabelled(rowLabel)}[0];
      if (row === undefined || !row.hasAttribute('aria-expanded')) {
        return null;
      }
      if (row.getAttribute('aria-expanded') === 'false') {
        row.querySelector('.monaco-tl-twistie')?.dispatchEvent(new MouseEvent('click', {bubbles: true}));
      }
      return true;
    })()`,
      );
      return state ?? undefined;
    },
  );
}

/**
 * Collapses the row `rowLabel` of view `viewName` in window `name` by its twistie, when it is expanded: a row that
 * turns into a parent while the view is shown keeps the state it had as a leaf. Waits until the row has a state.
 */
export async function collapsedRow(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  await settled(
    () =>
      `the row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name} to have an expansion state`,
    async () => {
      const state = await evaluate<boolean | null>(
        name,
        `(() => {
      const pane = ${paneExpression(viewName)};
      const row = ${rowsLabelled(rowLabel)}[0];
      if (row === undefined || !row.hasAttribute('aria-expanded')) {
        return null;
      }
      if (row.getAttribute('aria-expanded') === 'true') {
        row.querySelector('.monaco-tl-twistie')?.dispatchEvent(new MouseEvent('click', {bubbles: true}));
      }
      return true;
    })()`,
      );
      return state ?? undefined;
    },
  );
}

/**
 * The titles of the inline actions that show when the pointer is over the row `rowLabel` of view `viewName` in window
 * `name`, in order. It waits for the row to be drawn, as `rowContextMenu` does.
 */
export async function rowInlineActions(
  name: string,
  viewName: string,
  rowLabel: string,
  position: RowPosition = {index: 0, count: 1},
): Promise<string[]> {
  await ensureRowDrawn(name, viewName, rowLabel);
  return settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const titles = await evaluate<string[] | null>(
        name,
        `(async () => {
      const pane = ${paneExpression(viewName)};
      const rows = ${rowsLabelled(rowLabel)};
      if (rows.length !== ${String(position.count)}) {
        return null;
      }
      const row = rows[${String(position.index)}];
      row.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
      await new Promise(resolve => setTimeout(resolve, 500));
      const titles = [...row.querySelectorAll('.actions-container .action-label')].map(label => label.getAttribute('aria-label') ?? label.getAttribute('title') ?? '');
      row.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}));
      return titles;
    })()`,
      );
      return titles ?? undefined;
    },
  );
}

/**
 * Clicks the item `itemLabel` of the context menu that a right click on the row `rowLabel` of view `viewName` in
 * window `name` opens. The row is wheeled into the list's viewport first, since a virtualized list keeps only the rows
 * of its viewport in the DOM. It waits for the row to be drawn, so a row that is not drawn yet, or is mid-render, is
 * found; it fails naming the row, or the menu's items, when it finds no such row or item.
 */
export async function rowMenuAction(
  name: string,
  viewName: string,
  rowLabel: string,
  itemLabel: string,
  position?: RowPosition,
): Promise<void> {
  await ensureRowDrawn(name, viewName, rowLabel);
  const outcome = await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const found = await evaluate<string | null>(
        name,
        rowMenuScript(
          viewName,
          rowLabel,
          `'no such row'`,
          `// The first menu of a window may not be drawn within the first wait, so the right click is made again.
      for (let again = 0; items.length === 0 && again < 3; again += 1) {
        rows[0].dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: box.left + 20, clientY: box.top + 5}));
        await new Promise(resolve => setTimeout(resolve, 1200));
        items = [...document.querySelectorAll('.context-view .monaco-menu .action-label')];
      }
      const item = items.find(label => label.textContent === ${JSON.stringify(itemLabel)});
      if (item === undefined) {
        return 'no item ' + ${JSON.stringify(JSON.stringify(itemLabel))} + ' among ' + JSON.stringify(items.map(label => label.textContent));
      }
      for (const type of ['mousedown', 'mouseup', 'click']) {
        (item.closest('li') ?? item).dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
      }
      return '';`,
          position,
        ),
      );
      return found === 'no such row' ? undefined : found;
    },
  );
  if (outcome !== '') {
    throw new Error(
      `window ${name}, view ${viewName}, row ${JSON.stringify(rowLabel)}: ${outcome ?? 'no reply'}`,
    );
  }
}

/**
 * Opens the context menu of the row `rowLabel` of view `viewName` in window `name`, runs `between` with the menu still
 * open, then clicks its item `itemLabel`: an action on a menu whose offer is stale by the time it is clicked. It gives the
 * items the menu offered when it opened, and fails naming them when the item is not among them.
 */
export async function rowMenuActionAfter(
  name: string,
  viewName: string,
  rowLabel: string,
  itemLabel: string,
  between: () => Promise<void>,
): Promise<string[]> {
  const offered = await settled(
    () =>
      `the one row labelled ${JSON.stringify(rowLabel)} of ${viewName} in window ${name}`,
    async () => {
      const items = await evaluate<string[] | null>(
        name,
        rowMenuScript(
          viewName,
          rowLabel,
          'null',
          `return items.map(label => label.textContent ?? '');`,
        ),
      );
      return items ?? undefined;
    },
  );
  if (!offered.includes(itemLabel)) {
    throw new Error(
      `window ${name}, view ${viewName}, row ${JSON.stringify(rowLabel)}: no item ${JSON.stringify(itemLabel)} among ${JSON.stringify(offered)}`,
    );
  }
  await between();
  const clicked = await evaluate<boolean>(
    name,
    `(() => {
      const item = [...document.querySelectorAll('.context-view .monaco-menu .action-label')].find(label => label.textContent === ${JSON.stringify(itemLabel)});
      if (item === undefined) {
        return false;
      }
      for (const type of ['mousedown', 'mouseup', 'click']) {
        (item.closest('li') ?? item).dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
      }
      return true;
    })()`,
  );
  if (!clicked) {
    throw new Error(
      `window ${name}, view ${viewName}, row ${JSON.stringify(rowLabel)}: the menu that offered ${JSON.stringify(itemLabel)} was gone before it was clicked`,
    );
  }
  return offered;
}

/** The text in the Extensions view's search box of window `name`; none when the view is not drawn. */
export async function extensionsSearchText(
  name: string,
): Promise<string | undefined> {
  return evaluate<string | null>(
    name,
    `(() => {
  const box = document.querySelector('.extensions-viewlet .suggest-input-container .monaco-editor .view-lines');
  return box === null ? null : (box.textContent ?? '').replaceAll('\\u00a0', ' ');
})()`,
  ).then(text => text ?? undefined);
}

/** One section of the Extensions view: its title and the display names of its entries. */
export interface ExtensionsSection {
  title: string;
  entries: string[];
}

/** The sections of the Extensions view of window `name`, in order, with the entries each lists. */
export async function extensionsViewSections(
  name: string,
): Promise<ExtensionsSection[]> {
  return evaluate<ExtensionsSection[]>(
    name,
    `[...document.querySelectorAll('.extensions-viewlet .split-view-view')].map(pane => ({
      title: pane.querySelector('.pane-header .title')?.textContent ?? '',
      entries: [...pane.querySelectorAll('.extension-list-item .name')].map(entry => entry.textContent ?? ''),
    }))`,
  );
}

/** The page-side list of the actions that `container` shows and has not disabled, by their labels. */
function actionsExpression(container: string): string {
  return `[...(${container}?.querySelectorAll('.monaco-action-bar .action-label') ?? [])].filter(each => !each.classList.contains('hide') && !each.classList.contains('disabled') && each.getAttribute('aria-disabled') !== 'true').map(each => each.getAttribute('aria-label') || each.textContent || '').filter(label => label !== '' && label !== 'More Actions...')`;
}

/** The page-side lookup of the Extensions view entries named `displayName`. */
function extensionRowsExpression(displayName: string): string {
  return `[...document.querySelectorAll('.extensions-viewlet .extension-list-item')].filter(row => row.querySelector('.name')?.textContent === ${JSON.stringify(displayName)})`;
}

/**
 * The labels of the context menu that a right click on the entry `displayName` of the Extensions view in window `name`
 * opens, in order. The menu is closed again. It fails naming the entry when the view lists it not once.
 */
export async function extensionContextMenu(
  name: string,
  displayName: string,
): Promise<string[]> {
  const menu = await evaluate<string[] | null>(
    name,
    `(async () => {
      const rows = ${extensionRowsExpression(displayName)};
      if (rows.length !== 1) {
        return null;
      }
      const box = rows[0].getBoundingClientRect();
      rows[0].dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: box.left + 20, clientY: box.top + 5}));
      await new Promise(resolve => setTimeout(resolve, 800));
      const labels = [...document.querySelectorAll('.context-view .monaco-menu .action-label')].map(label => label.textContent ?? '').filter(label => label !== '');
      for (const type of ['keydown', 'keyup']) {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true}));
      }
      return labels;
    })()`,
  );
  if (menu === null) {
    throw new Error(
      `window ${name}: not one Extensions entry named ${JSON.stringify(displayName)}`,
    );
  }
  return menu;
}

/**
 * The display language window `name` was started with (`--locale`), as the editor's configuration for its extension host
 * says it. The page's `navigator.language` follows `--locale` only where core passes Electron its language, which it
 * does not on macOS, and the language core resolved is `en` when no language pack is installed.
 */
export async function displayLanguageOf(name: string): Promise<string> {
  const configuration = await environmentOf(name, 'VSCODE_NLS_CONFIG');
  const {userLocale} = JSON.parse(configuration ?? '{}') as {
    userLocale?: string;
  };
  if (userLocale === undefined) {
    throw new Error(`window ${name}: its NLS configuration has no userLocale`);
  }
  return userLocale;
}

/** The language the editor's own strings of window `name` are in: the one an installed language pack gave it, else `en`. */
export async function nlsLanguageOf(name: string): Promise<string> {
  return evaluate<string>(name, 'window._VSCODE_NLS_LANGUAGE ?? ""');
}

/** The size of window `name`'s page, as `<width>x<height>`. */
export async function windowSizeOf(name: string): Promise<string> {
  return evaluate<string>(name, '`${window.innerWidth}x${window.innerHeight}`');
}

/** Whether the panel of window `name` is shown, as the page lays it out. */
export async function panelShown(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(() => {
      const panel = document.querySelector('.part.panel');
      return panel !== null && panel.getBoundingClientRect().height > 0 && !panel.classList.contains('hidden');
    })()`,
  );
}

/**
 * Whether a line holding `text` in a visible text editor of window `name`'s page carries the `Unnecessary` marker's
 * decorations, as the editor renders them, waiting for the mark when the editor is still laying the line out: the mark
 * the settings editor puts on a settings file's line when the key is not one it registers.
 */
export async function lineMarkedUnnecessary(
  name: string,
  text: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<boolean> {
  return settled(
    () => `a line holding ${text} marked unnecessary in window ${name}`,
    async () =>
      (await evaluate<boolean>(
        name,
        `(() => {
          const editors = [...document.querySelectorAll('.monaco-editor')].filter(editor => !editor.closest('.settings-header') && editor.offsetParent !== null);
          for (const editor of editors) {
            for (const line of editor.querySelectorAll('.view-line')) {
              if ((line.textContent ?? '').includes(${JSON.stringify(text)}) && line.querySelector('.squiggly-inline-unnecessary') !== null) {
                return true;
              }
            }
          }
          return false;
        })()`,
      ))
        ? true
        : undefined,
    milliseconds,
  );
}

/**
 * The rows the chat input's picker offers in window `name` after `text` is typed into the chat input, which must be
 * shown already, as "Chat: Open Chat (Ask)" leaves it shown: the picker's items, none while the picker is hidden;
 * a wait that sees no chat input at all fails. The typed text is verified in the input before the picker is read,
 * so a read is never made against an empty guess.
 */
export async function chatInputRows(
  name: string,
  text: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<string[]> {
  async function inputShown(): Promise<boolean> {
    return await evaluate<boolean>(
      name,
      `(() => {
        const input = document.querySelector('.chat-input-container');
        return input !== null && input.offsetParent !== null;
      })()`,
    );
  }
  await settled(
    () => `the chat input of window ${name}`,
    async () => ((await inputShown()) ? true : undefined),
    milliseconds,
  );
  const address = await pageOf(name);
  const point = await evaluate<{x: number; y: number} | null>(
    name,
    `(() => {
      const input =
        document.querySelector('.chat-input-container .chat-editor-container') ??
        document.querySelector('.chat-input-container');
      const box = input?.getBoundingClientRect();
      return box === undefined
        ? null
        : {x: box.x + box.width / 2, y: box.y + box.height / 2};
    })()`,
  );
  if (point === null) {
    return [];
  }
  await dispatchAt(
    address,
    name,
    ['mousePressed', 'mouseReleased'].map(type => ({
      method: 'Input.dispatchMouseEvent',
      params: {type, ...point, button: 'left', clickCount: 1},
    })),
  );
  await typeInFocus(name, text);
  await new Promise(resolve => setTimeout(resolve, 1000));
  const inInput = await evaluate<string>(
    name,
    `(() => {
      const container = document.querySelector('.chat-input-container');
      if (container === null) {
        return '';
      }
      const lines = [...container.querySelectorAll('.view-line')]
        .map(line => line.textContent ?? '')
        .join('');
      if (lines !== '') {
        return lines;
      }
      return [...container.querySelectorAll('textarea, input')]
        .map(field => field.value ?? '')
        .join('');
    })()`,
  );
  if (!inInput.includes(text)) {
    throw new Error(
      `window ${name}: ${JSON.stringify(text)} is not in the chat input (it held ${JSON.stringify(inInput)})`,
    );
  }
  return evaluate<string[]>(
    name,
    `(() => {
      const host = document.querySelector('.agent-host-chat-input-picker-host');
      if (
        host === null ||
        host.classList.contains('agent-host-chat-input-picker-host-hidden')
      ) {
        return [];
      }
      return [...host.querySelectorAll('.chat-input-picker-item')]
        .map(item => (item.textContent ?? '').trim())
        .filter(line => line !== '');
    })()`,
  );
}

/** The terminals the Terminal panel of window `name` lists in its tabs, in order; none while the panel is not shown. */
export async function terminalTabsOf(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.terminal-tabs-entry')].map(entry => (entry.textContent ?? '').trim()).filter(label => label !== '')`,
  );
}

/**
 * The label of the terminal tab of window `name` that is the active one, as the panel lists it: the row the tab list
 * shows selected; none while the panel is not shown or no tab is selected.
 */
export async function activeTerminalTab(
  name: string,
): Promise<string | undefined> {
  const label = await evaluate<string | null>(
    name,
    `(() => {
      const row = [...document.querySelectorAll('.terminal-tabs-entry')]
        .map(entry => entry.closest('.monaco-list-row'))
        .find(each => each !== null && each.classList.contains('selected'));
      return row === undefined ? null : (row.textContent ?? '').trim();
    })()`,
  );
  return label ?? undefined;
}

/** Clicks, with the mouse, the terminal tab of window `name` whose label starts with `prefix`, which makes it the active one. */
export async function clickTerminalTab(
  name: string,
  prefix: string,
): Promise<void> {
  const point = await evaluate<{x: number; y: number} | null>(
    name,
    `(() => {
      const entry = [...document.querySelectorAll('.terminal-tabs-entry')].find(each => (each.textContent ?? '').trim().startsWith(${JSON.stringify(prefix)}));
      if (entry === undefined) {
        return null;
      }
      const box = entry.getBoundingClientRect();
      return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    })()`,
  );
  if (point === null) {
    throw new Error(
      `window ${name}: no terminal tab starting ${JSON.stringify(prefix)}`,
    );
  }
  await dispatchAt(
    await pageOf(name),
    name,
    ['mousePressed', 'mouseReleased'].map(type => ({
      method: 'Input.dispatchMouseEvent',
      params: {type, ...point, button: 'left', clickCount: 1},
    })),
  );
}

/** The label of the selected tab of window `name`'s editor, the one shown; none when no tab is selected. With one group it is the active tab. */
export async function activeEditorTab(
  name: string,
): Promise<string | undefined> {
  const title = await evaluate<string | null>(
    name,
    `document.querySelector('.editor-group-container .tabs-container .tab[aria-selected="true"]')?.getAttribute('aria-label') ?? null`,
  );
  return title ?? undefined;
}

/**
 * The terminals the Terminal panel of window `name` lists, in order, whether as its one tab or as the tab list: a panel
 * with a single terminal hides the list and names the terminal in the panel's title; none while the panel is not shown. A
 * label repeats once for each terminal that bears it.
 */
export async function panelTerminalsOf(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const panel = document.querySelector('.part.panel');
      if (panel === null) {
        return [];
      }
      const labels = [...panel.querySelectorAll('.single-terminal-tab, .terminal-tabs-entry')]
        .map(each => (each.textContent ?? '').trim())
        .filter(label => label !== '');
      return labels;
    })()`,
  );
}

/** Whether the keyboard focus of window `name` is inside a terminal, as the page's active element tells it. */
export async function terminalFocused(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `document.activeElement?.closest('.xterm') != null`,
  );
}

/** What an Extensions view row shows. */
export interface ExtensionRow {
  name: string;
  description: string;
  publisher: string;
  /** The count on the row's icon, as a pack shows its members; empty for an extension that has none. */
  badge: string;
  /** The actions the row offers: those shown and not disabled, such as Manage or Install. */
  actions: string[];
}

/** The row of the entry `displayName` of the Extensions view in window `name`; it fails naming the entry when the view lists it not once. */
export async function extensionRowOf(
  name: string,
  displayName: string,
): Promise<ExtensionRow> {
  const found = await evaluate<ExtensionRow | null>(
    name,
    `(() => {
      const rows = ${extensionRowsExpression(displayName)};
      if (rows.length !== 1) {
        return null;
      }
      return {
        name: rows[0].querySelector('.name')?.textContent ?? '',
        description: rows[0].querySelector('.description')?.textContent ?? '',
        publisher: rows[0].querySelector('.publisher-name')?.textContent ?? '',
        badge: rows[0].querySelector('.extension-pack-badge')?.textContent ?? '',
        actions: ${actionsExpression('rows[0]')},
      };
    })()`,
  );
  if (found === null) {
    throw new Error(
      `window ${name}: not one Extensions entry named ${JSON.stringify(displayName)}`,
    );
  }
  return found;
}

/** The lines of the hover that the mouse resting on the entry `displayName` of the Extensions view in window `name` shows, without the empty ones. */
export async function extensionHoverOf(
  name: string,
  displayName: string,
): Promise<string[]> {
  const lines = await evaluate<string[] | null>(
    name,
    `(async () => {
      const rows = ${extensionRowsExpression(displayName)};
      if (rows.length !== 1) {
        return null;
      }
      rows[0].scrollIntoView();
      const box = rows[0].getBoundingClientRect();
      for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
        rows[0].dispatchEvent(new MouseEvent(type, {bubbles: true, clientX: box.left + 30, clientY: box.top + 10}));
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      const text = [...document.querySelectorAll('.monaco-hover, .workbench-hover')].map(hover => hover.innerText).join('\\n');
      rows[0].dispatchEvent(new MouseEvent('mouseleave', {bubbles: true}));
      return text.split('\\n').map(line => line.trim()).filter(line => line !== '');
    })()`,
  );
  if (lines === null) {
    throw new Error(
      `window ${name}: not one Extensions entry named ${JSON.stringify(displayName)}`,
    );
  }
  return lines;
}

/** What the details page of an extension shows. */
export interface ExtensionPage {
  title: string;
  publisher: string;
  description: string;
  /** The tabs of the page, in order. */
  tabs: string[];
  /** The category chips of the page's side column, in order. */
  categories: string[];
  /** The titles of the side column's blocks, such as Installation and Marketplace. */
  blocks: string[];
  /** The heading above the pack's members, such as `Extension Pack (2)`; empty for an extension that is no pack. */
  packHeader: string;
  /** The names the page lists under Extension Pack, in order; none for an extension that is no pack. */
  pack: string[];
  /** Whether the Extension Pack block comes above the rendered README. */
  packAboveReadme: boolean;
  /** The actions the page's header offers: those shown and not disabled, such as Disable, Uninstall and Manage. */
  actions: string[];
}

/**
 * Opens the details page of the entry `displayName` of the Extensions view in window `name`, and reads what it shows.
 * It fails naming the entry when the view lists it not once.
 */
export async function extensionPageOf(
  name: string,
  displayName: string,
): Promise<ExtensionPage> {
  const page = await evaluate<ExtensionPage | null>(
    name,
    `(async () => {
      const rows = ${extensionRowsExpression(displayName)};
      if (rows.length !== 1) {
        return null;
      }
      for (const type of ['mousedown', 'mouseup', 'click']) {
        rows[0].dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
      }
      const text = (element, selector) => element?.querySelector(selector)?.textContent ?? '';
      const read = () => {
        const editor = document.querySelector('.extension-editor');
        return {
          title: text(editor, '.header .details .title .name'),
          publisher: text(editor, '.header .details .subtitle .publisher-name'),
          description: text(editor, '.header .details > .description'),
          tabs: [...(editor?.querySelectorAll('.body .navbar .action-label') ?? [])].map(each => each.textContent ?? ''),
          categories: [...(editor?.querySelectorAll('.categories-container .category, .categories .category') ?? [])].map(each => each.textContent ?? ''),
          blocks: [...(editor?.querySelectorAll('.extension-editor .more-info-container .more-info-title, .additional-details-title') ?? [])].map(each => each.textContent ?? ''),
          packHeader: text(editor, '.extension-pack .header'),
          pack: [...(editor?.querySelectorAll('.extension-pack .extensions-grid-view .extension-list-item .name') ?? [])].map(each => each.textContent ?? ''),
          actions: ${actionsExpression("editor?.querySelector('.header')")},
          packAboveReadme: (editor?.querySelector('.extension-pack')?.compareDocumentPosition(editor?.querySelector('.readme-content') ?? document.body) ?? 0) === Node.DOCUMENT_POSITION_FOLLOWING,
        };
      };
      // The page opens at once; the pack list is read in after it, so the read ends when it shows or after 5 s.
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 200));
        const now = read();
        if (now.title === ${JSON.stringify(displayName)} && now.pack.length > 0) {
          return now;
        }
      }
      return read();
    })()`,
  );
  if (page === null) {
    throw new Error(
      `window ${name}: not one Extensions entry named ${JSON.stringify(displayName)}`,
    );
  }
  return page;
}

/** What the README of an extension's details page renders, read in its webview. */
export interface RenderedReadme {
  /** The headings in order, each as its level and text. */
  headings: Array<[number, string]>;
  /** The links in order, each as its text and its address. */
  links: Array<[string, string]>;
  /** The addresses of the images, in order. */
  images: string[];
  /** The text of each list item, in order, with its white space collapsed. */
  items: string[];
  /** For each table, code block and image in order, whether it fits the width of the README column. */
  widths: Array<[string, boolean]>;
}

/**
 * The README that the details page open in window `name` renders. The page's webview is a target of its own, so the
 * README is read there; it fails when no webview holds a rendered README.
 */
export async function extensionReadmeOf(name: string): Promise<RenderedReadme> {
  const address = await pageOf(name);
  const targets = await listedTargets(await debuggingPort());
  for (const target of targets.flatMap(each =>
    each.type === 'iframe' && each.webSocketDebuggerUrl !== undefined
      ? [each.webSocketDebuggerUrl]
      : [],
  )) {
    const readme = await evaluateAt<RenderedReadme | null>(
      target,
      `a webview of window ${name} (${address})`,
      `(() => {
        const body = document.getElementById('active-frame')?.contentDocument?.body;
        if (body === undefined || body === null || body.querySelector('h1') === null) {
          return null;
        }
        const collapse = text => (text ?? '').replace(/\\s+/g, ' ').trim();
        return {
          headings: [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(each => [Number(each.tagName.slice(1)), collapse(each.textContent)]),
          links: [...body.querySelectorAll('a[href]:not([href^="#"])')].map(each => [collapse(each.textContent), each.getAttribute('href')]),
          images: [...body.querySelectorAll('img')].map(each => each.getAttribute('src')),
          items: [...body.querySelectorAll('li')].map(each => collapse(each.textContent)),
          widths: [...body.querySelectorAll('table, pre, img')].map(each => [each.tagName.toLowerCase(), each.getBoundingClientRect().right <= body.clientWidth && each.scrollWidth <= each.clientWidth + 1]),
        };
      })()`,
    );
    if (readme !== null) {
      return readme;
    }
  }
  throw new Error(`window ${name}: no webview holds a rendered README`);
}

/**
 * The extensions the Issue Reporter window offers once its source is "A VS Code extension". The window must be open,
 * as `workbench.action.openIssueReporter` opens it; it is closed again. It fails when no such window opens.
 */
export async function issueReporterExtensions(): Promise<string[]> {
  const address = await settled(
    () => 'the Issue Reporter window',
    async () => {
      return (await listedTargets(await debuggingPort())).find(
        target => target.type === 'page' && target.title === 'Issue Reporter',
      )?.webSocketDebuggerUrl;
    },
  );
  const names = await evaluateAt<string[]>(
    address,
    'the Issue Reporter window',
    `(async () => {
      const source = document.getElementById('issue-source');
      source.value = [...source.options].find(option => /extension/i.test(option.text)).value;
      source.dispatchEvent(new Event('change', {bubbles: true}));
      await new Promise(resolve => setTimeout(resolve, 2000));
      const names = [...document.getElementById('extension-selector').options].map(option => option.text).filter(text => text !== 'Select extension');
      setTimeout(() => window.close(), 100);
      return names;
    })()`,
  );
  return names;
}

/** The form of an open "Issue Reporter" window as it holds it: the source it has selected, its Extension list and its selection, and the text of its body field. */
export interface IssueReporterForm {
  /** The text of the source option the form has selected. */
  source: string;
  /** The names its Extension list holds, in the order shown, without its prompt. */
  extensions: string[];
  /** The text of the Extension option the form has selected; none when the list holds a selection not yet. */
  extension: string | undefined;
  /** The text of its body field; none when the form holds no readable body field. */
  body: string | undefined;
}

/** The address of the open "Issue Reporter" window; it fails when no such window opens. */
async function issueReporterAddress(): Promise<string> {
  return settled(
    () => 'the Issue Reporter window',
    async () => {
      return (await listedTargets(await debuggingPort())).find(
        target => target.type === 'page' && target.title === 'Issue Reporter',
      )?.webSocketDebuggerUrl;
    },
  );
}

/**
 * The form of the open "Issue Reporter" window, read once as it holds it: the read changes nothing in it, and the
 * window stays open. Its Extension list may still fill when the read comes in, so a caller that needs a selection
 * waits for `extension` to be named.
 */
export async function issueReporterForm(): Promise<IssueReporterForm> {
  const form = await evaluateAt<{
    source: string;
    extensions: string[];
    extension: string | null;
    body: string | null;
  }>(
    await issueReporterAddress(),
    'the Issue Reporter window',
    `(() => {
      const optionText = option => (option?.textContent ?? '').trim();
      const source = [...(document.getElementById('issue-source')?.options ?? [])].find(option => option.selected);
      const selector = document.getElementById('extension-selector');
      const selected = [...(selector?.options ?? [])].find(option => option.selected);
      const body = [...document.querySelectorAll('textarea')].map(textarea => textarea.value).find(text => text !== '');
      return {
        source: optionText(source),
        extensions: [...(selector?.options ?? [])].map(optionText).filter(text => text !== '' && !/select extension/i.test(text)),
        extension: selected === undefined ? null : optionText(selected),
        body: body === undefined ? null : body,
      };
    })()`,
  );
  return {
    source: form.source,
    extensions: form.extensions,
    extension: form.extension ?? undefined,
    body: form.body ?? undefined,
  };
}

/** How many "Issue Reporter" windows the run's editor holds open. */
export async function issueReporterWindows(): Promise<number> {
  const targets = await listedTargets(await debuggingPort());
  return targets.filter(
    target => target.type === 'page' && target.title === 'Issue Reporter',
  ).length;
}

/** Closes the open "Issue Reporter" window, as the window's own close does; it fails when no such window opens. */
export async function closeIssueReporter(): Promise<void> {
  await evaluateAt(
    await issueReporterAddress(),
    'the Issue Reporter window',
    `(() => {
      setTimeout(() => window.close(), 100);
      return null;
    })()`,
  );
}

/** The text of the FEATURES tab of the details page open in window `name`, which the call selects. */
export async function extensionFeaturesOf(name: string): Promise<string> {
  return evaluate<string>(
    name,
    `(async () => {
      const tab = [...document.querySelectorAll('.extension-editor .body .navbar .action-label')].find(each => each.textContent === 'Features');
      for (const type of ['mousedown', 'mouseup', 'click']) {
        tab?.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
      return document.querySelector('.extension-editor .feature-contributions')?.textContent?.trim() ?? '';
    })()`,
  );
}

/**
 * Whether the entry `displayName` of the Extensions view in window `name` shows its status marker, the icon core puts
 * on an extension that Restricted Mode limits or disables; `undefined` when the view lists no such entry.
 */
export async function extensionStatusShown(
  name: string,
  displayName: string,
): Promise<boolean | undefined> {
  return evaluate<boolean | undefined>(
    name,
    `(() => {
      const row = ${extensionRowsExpression(displayName)}[0];
      const status = row?.querySelector('.extension-status');
      return status === undefined || status === null ? undefined : !status.classList.contains('hide');
    })()`,
  );
}

/** One row of core's Ports view. */
export interface PortsRow {
  /** The Port column as shown: `<label> (<port or key>)`, or the port or key alone. */
  port: string;
  forwardedAddress: string;
  runningProcess: string;
  origin: string;
  /** The row icon's codicon class, e.g. `codicon-ports-forwarded-with-process-icon`. */
  icon: string;
  /** The row's hover, non-breaking spaces read as spaces, as `statusItem` reads a hover. */
  tooltip: string;
}

/** The page-side lookup of the rows of core's Ports view, without its "Add Port" row, as each row's cells. */
const PORTS_ROWS_EXPRESSION = `(() => {
  const pane = ${paneExpression('Ports')};
  return [...(pane?.querySelectorAll('.monaco-table-tr') ?? [])]
    .map(row => ({
      row,
      cells: [...row.querySelectorAll('.monaco-table-td')].map(cell => (cell.textContent ?? '').replaceAll('\\u00a0', ' ').trim()),
    }))
    .filter(entry => entry.cells[1] !== 'Add Port');
})()`;

/**
 * The rows of core's Ports view in window `name`, in the order shown. A table that overflows its container keeps only
 * the rows of its viewport in the DOM, so it is read from its top, a viewport at a time, and scrolled back after.
 */
export async function portsRows(name: string): Promise<PortsRow[]> {
  const rows = await evaluate<PortsRow[] | string>(
    name,
    `(async () => {
      const pane = ${paneExpression('Ports')};
      if (pane === undefined || pane.querySelector('.monaco-table') === null) {
        return 'no Ports table';
      }
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const seen = new Map();
      const order = [];
      const readRow = async ({row, cells}) => {
        const icon = [...(row.querySelector('.codicon')?.classList ?? [])].find(each => each.startsWith('codicon-') && each !== 'codicon-modifier-spin') ?? '';
        const target = row.querySelectorAll('.monaco-table-td')[1].querySelector('.monaco-icon-label');
        for (const type of ['mouseenter', 'mouseover', 'mousemove']) {
          target.dispatchEvent(new MouseEvent(type, {bubbles: true, clientX: target.getBoundingClientRect().left + 5, clientY: target.getBoundingClientRect().top + 5}));
        }
        let hover = '';
        for (let tries = 0; tries < 30 && hover === ''; tries += 1) {
          await wait(100);
          hover = (document.querySelector('.workbench-hover, .monaco-hover')?.textContent ?? '').replaceAll('\\u00a0', ' ').trim();
        }
        for (const type of ['mouseleave', 'mouseout']) {
          target.dispatchEvent(new MouseEvent(type, {bubbles: true}));
        }
        for (let tries = 0; tries < 20 && document.querySelector('.workbench-hover') !== null; tries += 1) {
          await wait(100);
        }
        return {port: cells[1] ?? '', forwardedAddress: cells[2] ?? '', runningProcess: cells[3] ?? '', origin: cells[4] ?? '', icon, tooltip: hover};
      };
      const collect = async () => {
        for (const entry of ${PORTS_ROWS_EXPRESSION}) {
          const key = entry.cells[1] + '|' + entry.cells[4];
          if (!seen.has(key)) {
            seen.set(key, await readRow(entry));
            order.push(key);
          }
        }
      };
      const list = pane.querySelector('.monaco-table .monaco-list');
      const first = () => (${PORTS_ROWS_EXPRESSION}[0]?.cells[1] ?? '');
      // A wheel moves the list with a smooth scroll, so the next one waits for the move to settle; a step stays under
      // the rows of a viewport so that no row passes unseen. The wheel's sign that scrolls down varies with the build.
      const move = async delta => {
        const before = first();
        pane.querySelector('.monaco-table-tr').dispatchEvent(new WheelEvent('wheel', {bubbles: true, cancelable: true, deltaY: delta, deltaMode: 0}));
        await wait(600);
        return first() !== before;
      };
      // The rows come after the table: a read of no row at all is no position to scroll back to.
      for (let tries = 0; tries < 30 && first() === ''; tries += 1) {
        await wait(100);
      }
      const step = Math.max(44, Math.floor(list.clientHeight / 2));
      const topFirst = first();
      await collect();
      let down = 0;
      if (await move(-step)) {
        down = -step;
      } else if (await move(step)) {
        down = step;
      }
      let steps = 0;
      while (down !== 0 && steps < 100) {
        await collect();
        if (!(await move(down))) {
          break;
        }
        steps += 1;
      }
      await collect();
      while (down !== 0 && steps < 200 && first() !== topFirst) {
        await move(-down);
        steps += 1;
      }
      return order.map(key => seen.get(key));
    })()`,
    LONG_READ_MILLISECONDS,
  );
  if (typeof rows === 'string') {
    throw new Error(`window ${name}: ${rows}`);
  }
  return rows;
}

/** The count badge on the tab titled `title` of the panel in window `name`: its text, or nothing when it has none. */
export async function panelBadge(
  name: string,
  title: string,
): Promise<string | undefined> {
  const found = await evaluate<string | null>(
    name,
    `(() => {
      const tab = [...document.querySelectorAll('.part.panel .composite-bar .action-item')].find(each => (each.querySelector('.action-label')?.textContent ?? '').trim().startsWith(${JSON.stringify(title)}));
      return tab === undefined ? null : (tab.querySelector('.badge-content')?.textContent ?? '');
    })()`,
  );
  if (found === null) {
    throw new Error(`window ${name} has no panel tab ${title}`);
  }
  return found === '' ? undefined : found;
}

/** The titles of the columns of core's Ports view in window `name`, in order. */
export async function portsColumns(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const pane = ${paneExpression('Ports')};
      return [...(pane?.querySelectorAll('.monaco-table-th') ?? [])].map(cell => (cell.textContent ?? '').replaceAll('\\u00a0', ' ').trim()).filter(text => text !== '');
    })()`,
  );
}

/** The titles of row `port`'s inline actions on hover, and of its context menu's items, in order. */
export async function portRowActions(
  name: string,
  port: string,
): Promise<{inline: string[]; menu: string[]}> {
  const found = await evaluate<{inline: string[]; menu: string[]} | null>(
    name,
    `(async () => {
      const entries = ${PORTS_ROWS_EXPRESSION};
      const entry = entries.find(each => each.cells[1] === ${JSON.stringify(port)});
      if (entry === undefined) {
        return null;
      }
      entry.row.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
      await new Promise(resolve => setTimeout(resolve, 500));
      const inline = [...entry.row.querySelectorAll('.actions-container .action-label')].map(label => (label.getAttribute('aria-label') ?? label.getAttribute('title') ?? label.textContent ?? '').replace(/ \\([^)]*\\)$/, ''));
      const box = entry.row.getBoundingClientRect();
      entry.row.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: box.left + 20, clientY: box.top + 5}));
      for (let tries = 0; tries < 30 && document.querySelector('.context-view .monaco-menu .action-label') === null; tries += 1) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      const menu = [...document.querySelectorAll('.context-view .monaco-menu .action-label')].map(label => label.textContent ?? '').filter(label => label !== '');
      for (const type of ['keydown', 'keyup']) {
        (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true}));
      }
      entry.row.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}));
      return {inline, menu};
    })()`,
  );
  if (found === null) {
    throw new Error(`window ${name}: no Ports row for ${JSON.stringify(port)}`);
  }
  return found;
}

/** Clicks the inline action `title` of row `port` of core's Ports view, as a user's click on its icon. */
export async function portRowAction(
  name: string,
  port: string,
  title: string,
): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
      const entry = ${PORTS_ROWS_EXPRESSION}.find(each => each.cells[1] === ${JSON.stringify(port)});
      if (entry === undefined) {
        return 'no Ports row for ' + ${JSON.stringify(port)};
      }
      const action = [...entry.row.querySelectorAll('.actions-container .action-label')].find(
        label => (label.getAttribute('aria-label') ?? '').replace(/ \\([^)]*\\)$/, '') === ${JSON.stringify(title)},
      );
      if (action === undefined) {
        return 'no action ' + ${JSON.stringify(title)};
      }
      action.click();
      return null;
    })()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** How long the palette is read for a command to be listed: 120 reads, a quarter of a second apart. */
const PALETTE_LISTED_READS = 120;

/**
 * The rows of the quick pick of window `name` and the one the list has focused; none while the quick input does not
 * hold `typed` yet, so that rows left by a palette that is closing, or by the one typed before, are not read as this
 * one's.
 */
async function listingOf(name: string, typed: string): Promise<Listing> {
  if ((await inputBoxFacts(name)).value !== typed) {
    return {labels: [], focused: undefined, inputHeld: false};
  }
  const rows = await quickPickRows(name);
  return {
    labels: rows.map(each => each.label),
    focused: rows.find(each => each.focused)?.label,
    inputHeld: true,
  };
}

/** What the palette of window `name` lists, once its rows and focus stop changing, `maxReads` reads at most. */
function steadyListing(
  name: string,
  typed: string,
  listed: (listing: Listing) => boolean,
  maxReads: number,
): Promise<{labels: readonly string[]; listed: boolean}> {
  return settledListing(() => listingOf(name, typed), {
    steadyReads: 3,
    maxReads,
    listed,
    pause: () => new Promise(resolve => setTimeout(resolve, 250)),
  });
}

/**
 * Opens the Command Palette of window `name` with F1, types `text`, and gives the labels of its rows once they stop
 * changing and `listed` accepts them, with whether it did within `maxReads` reads. `listed` is also given what the
 * palette listed before the typing, which is read first when `withBaseline` is set.
 */
async function openedPalette(
  name: string,
  text: string,
  listed: (listing: Listing, baseline: Listing) => boolean = () => true,
  maxReads = 40,
  withBaseline = false,
): Promise<{
  labels: readonly string[];
  listed: boolean;
  before: readonly string[];
}> {
  await pressStroke(await pageOf(name), name, {
    key: 'F1',
    code: 'F1',
    windowsVirtualKeyCode: 112,
    nativeVirtualKeyCode: 112,
  });
  if (withBaseline) {
    // The palette may open with the text of the last time still in it, whose rows are not what it lists before a typing.
    await keyInFolderDialog(name, undefined, '>');
  }
  const baseline = withBaseline
    ? await steadyListing(
        name,
        '>',
        listing => listing.labels.length > 0,
        PALETTE_LISTED_READS,
      )
    : {labels: [], listed: true};
  if (!baseline.listed) {
    await pressEscape(name);
    throw new Error(
      `the Command Palette of window ${name} listed nothing before "${text}" was typed: ${JSON.stringify(baseline.labels)}`,
    );
  }
  // The palette starts with `>`, which is what makes it list commands.
  await keyInFolderDialog(name, undefined, `>${text}`);
  return {
    ...(await steadyListing(
      name,
      `>${text}`,
      listing =>
        listed(listing, {
          labels: baseline.labels,
          focused: undefined,
          inputHeld: true,
        }),
      maxReads,
    )),
    before: baseline.labels,
  };
}

/**
 * The labels of the rows the Command Palette of window `name` lists for `text`, once a row names `text` or the palette
 * says nothing matches, so that a row's absence is read from a filtered palette; one that never filters fails the call.
 * The palette is closed again with Escape.
 */
export async function paletteRows(
  name: string,
  text: string,
): Promise<string[]> {
  const {labels, listed, before} = await openedPalette(
    name,
    text,
    (listing, baseline) => filteredBy(listing, baseline),
    PALETTE_LISTED_READS,
    true,
  );
  await pressEscape(name);
  if (!listed) {
    throw new Error(
      `the Command Palette of window ${name} had not filtered by "${text}"; it listed ${JSON.stringify(labels)}, and before the typing ${JSON.stringify(before)}`,
    );
  }
  return [...labels];
}

/**
 * The labels of the rows the Command Palette of window `name` lists for `text`, filtered as {@link paletteRows} reads
 * them, and the label of the row the list has focused. The palette is closed again with Escape.
 */
export async function paletteFocus(
  name: string,
  text: string,
): Promise<{labels: string[]; focused: string | undefined}> {
  const {labels, listed, before} = await openedPalette(
    name,
    text,
    (listing, baseline) => filteredBy(listing, baseline),
    PALETTE_LISTED_READS,
    true,
  );
  const focused = (await quickPickRows(name)).find(
    entry => entry.focused,
  )?.label;
  await pressEscape(name);
  if (!listed) {
    throw new Error(
      `the Command Palette of window ${name} had not filtered by "${text}"; it listed ${JSON.stringify(labels)}, and before the typing ${JSON.stringify(before)}`,
    );
  }
  return {labels: [...labels], focused};
}

/**
 * Runs the first command the Command Palette of window `name` lists for `text`, as Enter on it does, once a row names
 * it: a palette that has not listed it yet is waited for, and one that never does fails the call, so that Enter never
 * reaches the focused terminal or a row of what the palette listed before.
 */
export async function paletteRun(name: string, text: string): Promise<void> {
  const {labels, listed} = await openedPalette(
    name,
    text,
    listing => commandListed(listing, text),
    PALETTE_LISTED_READS,
  );
  if (!listed) {
    await pressEscape(name);
    throw new Error(
      `the Command Palette of window ${name} did not list "${text}"; it listed ${JSON.stringify(labels)}`,
    );
  }
  await pressKey(await pageOf(name), name, 'Enter');
}

/**
 * Runs the command whose palette row is labelled `label` in the Command Palette of window `name`, which the palette
 * lists for `text`: unlike {@link paletteRun} it does not trust the row the fuzzy match puts first, which another
 * command that contains the words can take, but moves the focus to the row by the arrow keys, then presses Enter.
 */
export async function paletteRunRow(
  name: string,
  text: string,
  label: string,
): Promise<void> {
  const {labels, listed} = await openedPalette(
    name,
    text,
    listing => listing.labels.includes(label),
    PALETTE_LISTED_READS,
  );
  if (!listed) {
    await pressEscape(name);
    throw new Error(
      `the Command Palette of window ${name} did not list the row ${JSON.stringify(label)}; it listed ${JSON.stringify(labels)}`,
    );
  }
  await chooseQuickPickRow(name, label);
}

/** What the quick input box of window `name` shows now: whether it is open, its value, its message and whether it validates. */
export async function inputBoxFacts(name: string): Promise<InputBoxFacts> {
  return evaluate<InputBoxFacts>(
    name,
    `(() => {
      const input = ${FOLDER_DIALOG_INPUT};
      if (input === null) {
        return {open: false, value: '', message: '', validating: false, focused: false};
      }
      const widget = input.closest('.quick-input-widget');
      return {
        open: true,
        value: input.value,
        message: widget.querySelector('.quick-input-message')?.textContent ?? '',
        validating: widget.querySelector('.monaco-progress-container.active') !== null,
        focused: document.activeElement === input,
      };
    })()`,
  );
}

/** Sets the value of the input of the quick input box open in window `name`, as a user's typing would. */
export function typeInInputBox(name: string, text: string): Promise<void> {
  return keyInFolderDialog(name, undefined, text);
}

/** Types `text` into the input box a command of window `name` shows, and accepts it. */
export function answerInputBox(name: string, text: string): Promise<void> {
  return keyInFolderDialog(name, 'Enter', text);
}

/** One problem of the Problems panel, with the file it is listed under. */
export interface Problem {
  /** The file's folder and name, `.devcontainer/devcontainer.json`, or the name alone for a file at the root. */
  file: string;
  message: string;
  code: string;
  /** The link the code carries, or an empty string. */
  target: string;
  /** `error`, `warning` or `info`. */
  severity: string;
  line: number;
}

/** The windows whose Problems panel `problemsOf` maximized, so that it shows many rows at once. */
const maximizedPanels = new Set<string>();

/**
 * Focuses the Problems panel of window `name`, maximized, and reads its problems in the order shown. A sticky (pinned)
 * copy of a file's row is not a row.
 */
export async function problemsOf(name: string): Promise<Problem[]> {
  await paletteRun(name, 'Problems: Focus on Problems View');
  if (!maximizedPanels.has(name)) {
    maximizedPanels.add(name);
    await paletteRun(name, 'View: Toggle Maximized Panel');
  }
  return evaluate<Problem[]>(
    name,
    `(() => {
      const problems = [];
      let file = '';
      for (const row of document.querySelectorAll('.markers-panel [role="treeitem"]:not(.monaco-tree-sticky-row)')) {
        if (row.getAttribute('aria-level') === '1') {
          const folder = row.querySelector('.label-description')?.textContent ?? '';
          const label = row.querySelector('.label-name')?.textContent ?? '';
          file = folder === '' ? label : folder + '/' + label;
          continue;
        }
        const line = row.querySelector('.marker-line')?.textContent ?? '';
        problems.push({
          file,
          message: row.querySelector('.marker-message')?.textContent ?? '',
          code: row.querySelector('.marker-code')?.textContent ?? '',
          target: row.querySelector('a.monaco-link')?.getAttribute('href') ?? '',
          severity: row.querySelector('.marker-icon')?.classList.contains('error')
            ? 'error'
            : row.querySelector('.marker-icon')?.classList.contains('warning')
              ? 'warning'
              : 'info',
          line: Number(/Ln (\\d+)/.exec(line)?.[1] ?? 0),
        });
      }
      return problems;
    })()`,
  );
}

/** What a row of a view shows beyond its text: its icon and the accessible label that carries its tooltip. */
export interface RowDetails {
  label: string;
  description: string;
  /** The tooltip core gives a screen reader: the row's label, description and state. */
  ariaLabel: string;
  /** The codicon of the row (`vm-running`), or the file name of its own icon (`vm-active.svg`). */
  icon: string;
  /** Whether the row is expanded (`true`) or collapsed (`false`); none for a row with nothing under it. */
  expanded: boolean | undefined;
}

/** The rows of view `viewName` in window `name` with their icons and accessible labels; `undefined` when no pane has the view. */
export async function rowDetails(
  name: string,
  viewName: string,
): Promise<RowDetails[] | undefined> {
  return (
    (await evaluate<RowDetails[] | null>(
      name,
      `(() => {
      const pane = ${paneExpression(viewName)};
      if (pane === undefined) {
        return null;
      }
      return [...pane.querySelectorAll('[role="treeitem"]:not(.monaco-tree-sticky-row)')].map(row => {
        const icon = row.querySelector('.custom-view-tree-node-item-icon');
        const image = icon?.style.backgroundImage.match(/([^/]+\\.svg)/)?.[1];
        const codicon = [...(icon?.classList ?? [])].find(each => each.startsWith('codicon-') && each !== 'codicon-colored');
        return {
          label: row.querySelector('.label-name')?.textContent ?? '',
          description: row.querySelector('.label-description')?.textContent ?? '',
          ariaLabel: row.getAttribute('aria-label') ?? '',
          icon: image ?? codicon?.slice('codicon-'.length) ?? '',
          expanded: row.hasAttribute('aria-expanded') ? row.getAttribute('aria-expanded') === 'true' : undefined,
        };
      });
    })()`,
    )) ?? undefined
  );
}

/**
 * Whether the label of the row `label` of view `viewName` in window `name` is cut: its text is wider than the space the
 * row gives it, so core shows it with an ellipsis. Throws when the view has no such row.
 */
export async function labelCut(
  name: string,
  viewName: string,
  label: string,
): Promise<boolean> {
  const overflowing = await evaluate<boolean | null>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      const row = ${rowsLabelled(label)}[0];
      const container = row?.querySelector('.monaco-icon-label-container');
      return container === undefined || container === null
        ? null
        : container.scrollWidth > container.clientWidth;
    })()`,
  );
  if (overflowing === null) {
    throw new Error(`window ${name} shows no row ${label} in ${viewName}`);
  }
  return overflowing;
}

/**
 * The welcome text view `viewName` shows in window `name`, with its links as their words and a line break between its
 * blocks, as the user reads it; `undefined` when it shows none or an empty one.
 */
export async function welcomeText(
  name: string,
  viewName: string,
): Promise<string | undefined> {
  return (
    (await evaluate<string | null>(
      name,
      `(() => {
      const pane = ${paneExpression(viewName)};
      return pane?.querySelector('.welcome-view-content')?.innerText || null;
    })()`,
    )) ?? undefined
  );
}

/** The message the tree of view `viewName` in window `name` shows above its rows (`TreeView.message`); none when it shows none. */
export async function treeMessage(
  name: string,
  viewName: string,
): Promise<string | undefined> {
  return (
    (await evaluate<string | null>(
      name,
      `(() => {
      const pane = ${paneExpression(viewName)};
      const message = pane?.querySelector('.message');
      return message !== null && message !== undefined && message.getClientRects().length > 0 ? message.innerText || null : null;
    })()`,
    )) ?? undefined
  );
}

/** The words of the links in the welcome text of view `viewName` in window `name`, in order; none when it shows none. */
export async function welcomeLinks(
  name: string,
  viewName: string,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return [...(pane?.querySelectorAll('.welcome-view-content a') ?? [])].map(link => link.textContent ?? '');
    })()`,
  );
}

/** The links in the welcome text of view `viewName` in window `name`, in order, each as its words and the target it opens (`command:...`). */
export async function welcomeLinkTargets(
  name: string,
  viewName: string,
): Promise<string[][]> {
  return evaluate<string[][]>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      return [...(pane?.querySelectorAll('.welcome-view-content a') ?? [])].map(link => [link.textContent ?? '', link.getAttribute('data-href') ?? link.getAttribute('href') ?? '']);
    })()`,
  );
}

/** What the Extensions view shows of one extension's card. */
export interface ExtensionCard {
  name: string;
  publisher: string;
  description: string;
  /** The address of the card's icon image, empty when it shows core's default icon. */
  iconSource: string;
  /** The activation time core shows on the card (`12ms`); none when it shows none. */
  badge: string | undefined;
}

/** The card of the Extensions entry `displayName` in window `name`; it fails when the view lists it not once. */
export async function extensionCard(
  name: string,
  displayName: string,
): Promise<ExtensionCard> {
  const card = await evaluate<ExtensionCard | null>(
    name,
    `(() => {
      const rows = ${extensionRowsExpression(displayName)};
      if (rows.length !== 1) {
        return null;
      }
      const row = rows[0];
      const icon = row.querySelector('img.icon');
      return {
        name: row.querySelector('.name')?.textContent ?? '',
        publisher: row.querySelector('.publisher-name')?.textContent ?? '',
        description: row.querySelector('.description')?.textContent ?? '',
        iconSource: icon !== null && icon.style.display !== 'none' ? icon.getAttribute('src') ?? '' : '',
        badge: row.querySelector('.activationTime')?.textContent ?? undefined,
      };
    })()`,
  );
  if (card === null) {
    throw new Error(
      `window ${name}: not one Extensions entry named ${JSON.stringify(displayName)}`,
    );
  }
  return card;
}

/** Clicks the link of the welcome text of view `viewName` whose words are `linkText`; it fails naming what it did not find. */
export async function welcomeLink(
  name: string,
  viewName: string,
  linkText: string,
): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
      const pane = ${paneExpression(viewName)};
      if (pane === undefined) {
        return 'no view ' + ${JSON.stringify(viewName)};
      }
      const links = [...pane.querySelectorAll('.welcome-view-content a')];
      const link = links.find(each => each.textContent === ${JSON.stringify(linkText)});
      if (link === undefined) {
        return 'no link ' + ${JSON.stringify(JSON.stringify(linkText))} + ' among ' + JSON.stringify(links.map(each => each.textContent));
      }
      link.click();
      return null;
    })()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}, view ${viewName}: ${missing}`);
  }
}

/** The options of the Remote Explorer's "Switch Remote" dropdown of window `name`, in order. */
export async function remoteExplorerOptions(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('select[aria-label="Switch Remote"] option')].map(each => each.textContent ?? '')`,
  );
}

/** The option the Switch Remote dropdown shows as selected, or nothing when the window has no such dropdown. */
export async function selectedRemote(
  name: string,
): Promise<string | undefined> {
  return (
    (await evaluate<string | null>(
      name,
      `document.querySelector('select[aria-label="Switch Remote"]')?.value ?? null`,
    )) ?? undefined
  );
}

/** The titles of the sections of the Remote Explorer that are on screen, from the top. */
export async function remoteExplorerSections(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.pane')]
      .filter(pane => pane.offsetParent !== null && pane.getBoundingClientRect().height > 0)
      .map(pane => pane.querySelector('.pane-header .title')?.textContent ?? '')
      .filter(title => title !== '')`,
  );
}

/** Chooses `option` in the "Switch Remote" dropdown of window `name`, as a user's choice. */
export async function selectRemote(
  name: string,
  option: string,
): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
      const select = document.querySelector('select[aria-label="Switch Remote"]');
      if (select === null) {
        return 'no Switch Remote dropdown';
      }
      select.value = ${JSON.stringify(option)};
      if (select.value !== ${JSON.stringify(option)}) {
        return 'no option ' + ${JSON.stringify(JSON.stringify(option))};
      }
      select.dispatchEvent(new Event('change', {bubbles: true}));
      return null;
    })()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** The page-side reading of the open dialog, as its message, its detail and its buttons: `null` when none is open. */
const DIALOG_EXPRESSION = `(() => {
  const reading = ${DIALOG_READING_EXPRESSION};
  return reading === null ? null : {message: reading.message, details: reading.details, buttons: reading.buttons};
})()`;

/**
 * The text of each notification toast of window `name`, in the order shown: the toasts on screen only, with the
 * notification centre closed (card coverage-25a §2.3).
 */
export async function notifications(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].map(each => each.textContent ?? '')`,
  );
}

/** How long `notificationsSettled` gives a late toast to be drawn before it reads the toasts on screen. */
const NOTICE_WAIT_MILLISECONDS = 5_000;

/**
 * The notification toasts of window `name`, after a wait for the late ones: a toast the extension host shows reaches
 * the page some time after the command that raised it has returned, so the read stands until one is drawn or the
 * wait expires, and a notice that comes late is still read; with none shown it answers the empty list.
 */
export async function notificationsSettled(name: string): Promise<string[]> {
  const deadline = Date.now() + NOTICE_WAIT_MILLISECONDS;
  let shown = await notifications(name);
  while (shown.length === 0 && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 200));
    shown = await notifications(name);
  }
  return shown;
}

/** The state of a toast's progress bar, read in the page: core draws `infinite` on an indeterminate bar's `.monaco-progress-container` ([oss] `src/vs/base/browser/ui/progressbar/progressbar.ts`). */
const TOAST_PROGRESS = `(() => {
    const bar = item.parentElement?.querySelector('.monaco-progress-container') ?? null;
    const shown = bar !== null && bar.classList.contains('active') && !bar.classList.contains('done');
    return !shown ? 'none' : bar.classList.contains('infinite') ? 'infinite' : 'discrete';
  })()`;

/**
 * The page expression for the width, in percent, of a toast's discrete progress bar (`.progress-bit`'s `style.width`);
 * null for an infinite bar and for none. It reads `item` as {@link TOAST_PROGRESS} does.
 */
const TOAST_WORKED = `(() => {
    const bar = item.parentElement?.querySelector('.monaco-progress-container') ?? null;
    if (bar === null || !bar.classList.contains('active') || bar.classList.contains('done') || bar.classList.contains('infinite')) {
      return null;
    }
    const width = parseFloat(bar.querySelector('.progress-bit')?.style.width ?? '');
    return Number.isNaN(width) ? null : width;
  })()`;

/** The state of a toast's progress bar: `infinite` or `discrete`, or `none` when it shows no progress. */
type ToastProgress = 'infinite' | 'discrete' | 'none';

/** The connecting toast of a window: its message and its bar. */
export interface ConnectingToast {
  message: string;
  progress: ToastProgress;
  /** The width of the discrete bar in percent; undefined for an infinite bar or none. */
  worked: number | undefined;
}

/** The toast of window `name` whose message starts with `messageStart`, with the state of its progress bar, or nothing when there is none. */
export async function notificationProgress(
  name: string,
  messageStart: string,
): Promise<ConnectingToast | undefined> {
  return evaluate<
    (Omit<ConnectingToast, 'worked'> & {worked: number | null}) | null
  >(
    name,
    `(() => {
  const item = [...document.querySelectorAll('.notifications-toasts .notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  if (item === undefined) {
    return null;
  }
  return {
    message: item.querySelector('.notification-list-item-message')?.textContent ?? '',
    progress: ${TOAST_PROGRESS},
    worked: ${TOAST_WORKED},
  };
})()`,
  ).then(found =>
    found === null ? undefined : {...found, worked: found.worked ?? undefined},
  );
}

/**
 * The page expression that starts the record of {@link watchToasts}, once per page, and gives whether the page is
 * recording: a page whose document is not built yet is not, and the next call tries again.
 */
function toastWatchExpression(
  messageStart: string,
  withWidth: boolean,
): string {
  return `(() => {
      if (window.__toastLog === undefined && document.documentElement !== null) {
        const log = new Set();
        const read = () => {
          for (const item of document.querySelectorAll('.notifications-toasts .notification-list-item')) {
            const message = item.querySelector('.notification-list-item-message')?.textContent ?? '';
            if (message.startsWith(${JSON.stringify(messageStart)})) {
              log.add(message + ' | ' + ${TOAST_PROGRESS}${withWidth ? ` + ' ' + ((width) => width === null ? '-' : String(Math.round(width)))(${TOAST_WORKED})` : ''});
            }
          }
        };
        new MutationObserver(read).observe(document.documentElement, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['class'],
        });
        window.__toastLog = log;
        read();
      }
      return window.__toastLog !== undefined;
    })()`;
}

/**
 * Starts recording, in the page of window `name`, each toast that starts with `messageStart` as it is drawn and
 * each state of its progress bar (`message | bar`), so a toast that is gone before a read of the page comes round is
 * still seen; gives whether the page is recording. With `withWidth` each state also names the width of the discrete
 * bar, `message | bar width`, the width rounded to a whole percent and `-` for no discrete bar. A page that reloads
 * loses its record, so a row that waits across a reload calls this again, and calling it again keeps the record.
 */
export async function watchToasts(
  name: string,
  messageStart: string,
  withWidth = false,
): Promise<boolean> {
  return evaluate<boolean>(name, toastWatchExpression(messageStart, withWidth));
}

/** {@link watchToasts} in the page at `address`, for a window that has no name yet: one still resolving its remote. */
export async function watchToastsAt(
  address: string,
  messageStart: string,
  withWidth = false,
): Promise<boolean> {
  return evaluateAt<boolean>(
    address,
    `page ${address}`,
    toastWatchExpression(messageStart, withWidth),
  );
}

/**
 * Starts recording, in the page of window `name`, each title the page has, so that a title that is replaced before a
 * read of the page comes round is still seen. A page that reloads loses its record, so a row that waits across a
 * reload calls this again, and calling it again keeps the record.
 */
export async function watchTitles(name: string): Promise<void> {
  await evaluate<null>(
    name,
    `(() => {
      if (window.__titleLog === undefined) {
        const log = new Set();
        window.__titleLog = log;
        const read = () => log.add(document.title);
        new MutationObserver(read).observe(document.querySelector('title') ?? document.head, {
          subtree: true,
          childList: true,
          characterData: true,
        });
        read();
      }
      return null;
    })()`,
  );
}

/** The titles that {@link watchTitles} recorded in window `name`, in the order the page had them. */
export async function titlesSeen(name: string): Promise<string[]> {
  return evaluate<string[]>(name, `[...(window.__titleLog ?? [])]`);
}

/** The page expression that reads the record of {@link watchToasts}. */
const TOASTS_SEEN = `[...(window.__toastLog ?? [])]`;

/** The toasts that {@link watchToasts} recorded in window `name`, as `message | bar`. */
export async function toastsSeen(name: string): Promise<string[]> {
  return evaluate<string[]>(name, TOASTS_SEEN);
}

/** {@link toastsSeen} in the page at `address`. */
export async function toastsSeenAt(address: string): Promise<string[]> {
  return evaluateAt<string[]>(address, `page ${address}`, TOASTS_SEEN);
}

/** Empties the record of {@link watchToasts} in window `name`, for a row that reads one attempt at a time. */
export async function forgetToasts(name: string): Promise<void> {
  await evaluate<null>(name, `(window.__toastLog?.clear(), null)`);
}

/** The percentage a toast's progress bar shows, from the width of its bit, or nothing when the toast or the bar is not there or is indeterminate. */
export async function notificationPercent(
  name: string,
  messageStart: string,
): Promise<number | undefined> {
  return evaluate<number | null>(
    name,
    `(() => {
  const item = [...document.querySelectorAll('.notifications-toasts .notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  const bit = item?.parentElement?.querySelector('.monaco-progress-container:not(.infinite) .progress-bit') ?? null;
  const width = bit === null ? '' : bit.style.width;
  return width.endsWith('%') ? Number(width.slice(0, -1)) : null;
})()`,
  ).then(found => found ?? undefined);
}

/** Puts the keyboard focus on the toast list of window `name`, as "Notifications: Focus Notification Toast" does; false when no toast is shown. */
export async function focusToasts(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(() => {
  const list = document.querySelector('.notifications-toasts .monaco-list');
  list?.focus();
  return list !== null;
})()`,
  );
}

/** Presses Delete in window `name` wherever its page has the focus, as the keyboard does. */
export async function pressDelete(name: string): Promise<void> {
  await pressKey(await pageOf(name), name, 'Delete');
}

/** The text of the status bar item `itemId` of window `name`, read at once with no hover; empty when there is none. */
export async function statusBarText(
  name: string,
  itemId: string,
): Promise<string> {
  return evaluate<string>(
    name,
    `(document.getElementById(${JSON.stringify(itemId)})?.textContent ?? '').trim()`,
  );
}

/**
 * The remote indicator of window `name`, which has connected a moment ago, once it has left `Opening Remote...` (up to ten
 * seconds): `connectedWithin` proves the remote file system works, not that core has painted the indicator.
 */
export async function connectedIndicator(name: string): Promise<string> {
  try {
    return await indicatorAfterOpening({
      read: () => statusBarText(name, 'status.host'),
      pause: () => new Promise(resolve => setTimeout(resolve, 50)),
      now: () => Date.now(),
    });
  } catch (caught) {
    throw await explainedFailure(caught, () => connectDiagnosis(name));
  }
}

/**
 * Gives core's remote indicator of window `name` up to `milliseconds` (a second) to read "Disconnected", for a row that
 * reads it at the moment a failure dialog is recorded. The spec has the dialog and the indicator at the same moment and
 * orders neither (F-2601 5.0 step 3, F-2003 6.4 step 2), and the log reveal of a failed connect lets the indicator follow
 * the dialog by about a quarter of a second (measured on #2537: "Disconnected" by 317 ms in 12 windows); athena's
 * ruling on #2537 is that such a row waits at most a second. It never fails: the row's own read says what it found.
 */
export async function indicatorDisconnects(
  name: string,
  milliseconds = 1000,
): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    const text = await statusBarText(name, 'status.host').catch(() => '');
    if (text.startsWith('Disconnected')) {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

/** The DOM ids of every status bar item window `name` shows, in the order of the bar. */
export async function statusBarItemIds(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.statusbar-item')].map(each => each.id)`,
  );
}

/** The remote indicator's text and the text of each notification toast of window `name`, read in one go so that a sample is quick. */
export async function connectSurface(
  name: string,
): Promise<{indicator: string; toasts: string[]}> {
  return evaluate<{indicator: string; toasts: string[]}>(
    name,
    `({
      indicator: (document.getElementById('status.host')?.textContent ?? '').trim(),
      toasts: [...document.querySelectorAll('.notifications-toasts .notification-list-item-message')].map(each => each.textContent ?? ''),
    })`,
  );
}

/** One notification toast as the window shows it: its text, links, buttons, toolbar actions and progress bar. */
export interface ToastDetails extends Omit<ConnectingToast, 'worked'> {
  /** The words and the address of each link in the message. */
  links: NotificationLink[];
  /** The labels of the buttons. */
  buttons: string[];
  /** The accessible names of the toolbar's actions. */
  toolbar: string[];
}

/** The toasts on screen of window `name` in the order shown, each with what a user sees and can click on it. */
export async function toastDetails(name: string): Promise<ToastDetails[]> {
  return evaluate<ToastDetails[]>(
    name,
    `[...document.querySelectorAll('.notifications-toasts .notification-list-item')].map(item => ({
  message: item.querySelector('.notification-list-item-message')?.textContent ?? '',
  links: [...item.querySelectorAll('.notification-list-item-message a')].map(each => ({text: each.textContent ?? '', href: each.getAttribute('href') ?? each.getAttribute('data-href') ?? ''})),
  buttons: [...item.querySelectorAll('.notification-list-item-buttons-container .monaco-button')].map(each => each.textContent ?? ''),
  toolbar: [...item.querySelectorAll('.notification-list-item-toolbar-container .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
  progress: ${TOAST_PROGRESS},
}))`,
  );
}

/** One notification toast with what its chrome says besides its words: its source, its severity and which button is primary. */
export interface ToastFacts {
  message: string;
  /** The extension or area that raised it, as the toast prints it. */
  source: string;
  /** `info`, `warning` or `error`, from the toast's icon. */
  severity: string;
  /** The links of the message: their words and addresses. */
  links: NotificationLink[];
  /** The buttons in order, each with whether it is drawn as the primary one. */
  buttons: Array<{label: string; primary: boolean}>;
}

/** The page script that reads each notification item `selector` matches, in the order shown, as {@link ToastFacts}. */
function factsScript(selector: string): string {
  return `[...document.querySelectorAll('${selector}')].map(item => ({
  message: item.querySelector('.notification-list-item-message')?.textContent ?? '',
  source: (item.querySelector('.notification-list-item-details-row .monaco-button-dropdown, .notification-list-item-source')?.textContent ?? '').trim(),
  severity: ['info', 'warning', 'error'].find(each => item.querySelector('.notification-list-item-icon.codicon-' + each) !== null) ?? '',
  links: [...item.querySelectorAll('.notification-list-item-message a')].map(each => ({text: each.textContent ?? '', href: each.getAttribute('href') ?? each.getAttribute('data-href') ?? ''})),
  buttons: [...item.querySelectorAll('.notification-list-item-buttons-container .monaco-button')].map(each => ({label: each.textContent ?? '', primary: !each.classList.contains('secondary')})),
}))`;
}

/** The notifications on screen of window `name` (its toasts, or the centre once that is open) in the order shown, each with its source, severity, links and buttons. */
export async function toastFacts(name: string): Promise<ToastFacts[]> {
  return evaluate<ToastFacts[]>(
    name,
    factsScript(
      `.notifications-toasts .notification-list-item, ${OPEN_CENTRE} .notification-list-item`,
    ),
  );
}

/** {@link toastFacts} in the page at `address`, for a window that has no name yet: one still resolving its remote. */
export async function toastFactsAt(address: string): Promise<ToastFacts[]> {
  return evaluateAt<ToastFacts[]>(
    address,
    `page ${address}`,
    factsScript(
      `.notifications-toasts .notification-list-item, ${OPEN_CENTRE} .notification-list-item`,
    ),
  );
}

/** Clicks the link `linkText` in the message of the toast of window `name` that starts with `messageStart`; fails naming the toasts it found. */
export async function clickToastLink(
  name: string,
  messageStart: string,
  linkText: string,
): Promise<void> {
  const found = await evaluate<string>(
    name,
    `(() => {
  const items = [...document.querySelectorAll('.notifications-toasts .notification-list-item')];
  const item = items.find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  if (item === undefined) {
    return 'toasts: ' + JSON.stringify(items.map(each => each.querySelector('.notification-list-item-message')?.textContent));
  }
  const links = [...item.querySelectorAll('.notification-list-item-message a')];
  const link = links.find(each => each.textContent === ${JSON.stringify(linkText)});
  if (link === undefined) {
    return 'links: ' + JSON.stringify(links.map(each => each.textContent));
  }
  link.click();
  return 'clicked';
})()`,
  );
  if (found !== 'clicked') {
    throw new Error(
      `the link "${linkText}" of the toast "${messageStart}" in window ${name} was not clicked (${found})`,
    );
  }
}

/** The titles (tooltips) of the links in the message of the toast of window `name` that starts with `messageStart`, in order; none when there is no such toast. */
export async function toastLinkTitles(
  name: string,
  messageStart: string,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
  const item = [...document.querySelectorAll('.notifications-toasts .notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  return item === undefined ? [] : [...item.querySelectorAll('.notification-list-item-message a')].map(each => each.getAttribute('title') ?? '');
})()`,
  );
}

/** The notification centre once open, and the status bar's bell that opens it ([oss] `src/vs/workbench/browser/parts/notifications/`). */
const OPEN_CENTRE = '.notifications-center.visible';

const CENTRE_BELL = '[id="status.notifications"] a';

/** A notification of the centre: its text and the labels of its buttons. */
export interface CentreNotification {
  message: string;
  buttons: string[];
}

/** Opens the notification centre of the page when it is closed, and gives whether it is open. */
const CENTRE_OPENS = `(() => {
  if (document.querySelector('${OPEN_CENTRE}') !== null) {
    return true;
  }
  document.querySelector('${CENTRE_BELL}')?.click();
  return false;
})()`;

/** Closes the notification centre of the page when it is open, and gives whether it is closed. */
const CENTRE_CLOSES = `(() => {
  if (document.querySelector('${OPEN_CENTRE}') === null) {
    return true;
  }
  document.querySelector('${CENTRE_BELL}')?.click();
  return false;
})()`;

/**
 * Opens the notification centre of window `name` and leaves it open, for a read that takes the centre's notifications
 * with the toasts; gives whether the centre was closed, so the caller can close it again.
 */
export async function openNotificationCentre(name: string): Promise<boolean> {
  let wasClosed = false;
  await settled(
    () => `the notification centre of window ${name} to open`,
    async () => {
      if (await evaluate<boolean>(name, CENTRE_OPENS)) {
        return true;
      }
      wasClosed = true;
      return undefined;
    },
  );
  return wasClosed;
}

/** Closes the notification centre of window `name`, which shows the window's new notifications as toasts again. */
export async function closeNotificationCentre(name: string): Promise<void> {
  await settled(
    () => `the notification centre of window ${name} to close`,
    async () =>
      (await evaluate<boolean>(name, CENTRE_CLOSES)) ? true : undefined,
  );
}

/** The notifications the open notification centre of window `name` lists, newest first. */
async function centreList(name: string): Promise<CentreNotification[]> {
  return evaluate<CentreNotification[]>(
    name,
    `[...document.querySelectorAll('${OPEN_CENTRE} .notification-list-item')].map(item => ({
  message: item.querySelector('.notification-list-item-message')?.textContent ?? '',
  buttons: [...item.querySelectorAll('.notification-list-item-buttons-container .monaco-button')].map(each => each.textContent ?? ''),
}))`,
  );
}

/** Whether two notifications of a list have the same key: their message and their buttons. */
function listedTwice(keys: readonly unknown[]): boolean {
  const texts = keys.map(each => JSON.stringify(each));
  return new Set(texts).size !== texts.length;
}

/**
 * The notifications `read` gives from the notification centre of window `name`, which holds a notification core did not
 * raise as a toast. The read leaves the centre as it found it: a centre it opened is closed again, since an open centre
 * keeps core from raising new notifications as toasts.
 *
 * Core never holds two equal notifications: it closes the older one. Its centre can still list one twice, after the
 * centre was open with nothing in it, got a notification and was closed, since closing then leaves the list it hid on
 * opening as it was, and the next opening adds every notification to that list again. A read that lists one twice (by
 * `key`) is that list; closing the centre once it has shown clears the list, so the read closes it, opens it and reads
 * again.
 */
async function centreRead<T>(
  name: string,
  read: () => Promise<T[]>,
  key: (each: T) => unknown,
): Promise<T[]> {
  const opened = await openNotificationCentre(name);
  let list = await read();
  if (listedTwice(list.map(key))) {
    await closeNotificationCentre(name);
    await openNotificationCentre(name);
    list = await read();
  }
  if (opened) {
    await closeNotificationCentre(name);
  }
  return list;
}

/** Each notification of window `name`, newest first, read in the notification centre (see {@link centreRead}). */
export async function centreNotifications(
  name: string,
): Promise<CentreNotification[]> {
  return centreRead(
    name,
    () => centreList(name),
    each => [each.message, each.buttons],
  );
}

/**
 * Each notification of window `name`, newest first, with its source, severity, links and buttons, read in the
 * notification centre (see {@link centreRead}), for a row that counts the notifications it reads.
 */
export async function centreFacts(name: string): Promise<ToastFacts[]> {
  return centreRead(
    name,
    () =>
      evaluate<ToastFacts[]>(
        name,
        factsScript(`${OPEN_CENTRE} .notification-list-item`),
      ),
    each => [each.message, each.buttons.map(button => button.label)],
  );
}

/** Whether a notice is the editor's own startup progress: it shows while a window starts, later on a slower machine, and is the notice of no extension. */
function isActivationProgress(text: string): boolean {
  return text.startsWith('Activating Extensions');
}

/**
 * The notifications of window `name` in the notification centre once the editor's own progress, "Activating
 * Extensions...", is gone, for a row that asserts that no notice shows. Fails naming the progress and listing the notices
 * still shown. A read that expects a notice keeps `notificationCentre`.
 */
export async function noticesOnceSettled(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<string[]> {
  let shown: string[] = [];
  await settled(
    () =>
      `the editor’s activation progress in window ${name} to be gone (notices shown: ${JSON.stringify(shown)})`,
    async () => {
      shown = await notificationCentre(name);
      return shown.some(isActivationProgress) ? undefined : true;
    },
    milliseconds,
  );
  return shown;
}

/**
 * The toasts of window `name` once the editor's own progress has gone, for a row that asserts that no toast shows. It
 * reads the toasts only.
 */
export async function toastsOnceSettled(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<string[]> {
  let shown: string[] = [];
  await settled(
    () =>
      `the editor’s activation progress in window ${name} to be gone (toasts shown: ${JSON.stringify(shown)})`,
    async () => {
      shown = await notifications(name);
      return shown.some(isActivationProgress) ? undefined : true;
    },
    milliseconds,
  );
  return shown;
}

/** The text of each notification of window `name`, newest first, read in the notification centre. */
export async function notificationCentre(name: string): Promise<string[]> {
  return (await centreNotifications(name)).map(each => each.message);
}

/** A link inside a notification's message: its words and the address it opens. */
export interface NotificationLink {
  text: string;
  href: string;
}

/** The links in the message of the notification of window `name` that starts with `messageStart`, read in the notification centre, which this opens. */
export async function notificationLinks(
  name: string,
  messageStart: string,
): Promise<NotificationLink[]> {
  return settled(
    () => `the notification "${messageStart}" in window ${name}`,
    async () =>
      (await evaluate<NotificationLink[] | null>(
        name,
        `(() => {
  const centre = document.querySelector('${OPEN_CENTRE}');
  if (centre === null) {
    document.querySelector('${CENTRE_BELL}')?.click();
    return null;
  }
  const item = [...centre.querySelectorAll('.notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  return item === undefined ? null : [...item.querySelectorAll('.notification-list-item-message a')].map(each => ({text: each.textContent ?? '', href: each.getAttribute('href') ?? each.getAttribute('data-href') ?? ''}));
})()`,
      )) ?? undefined,
  );
}

/**
 * Clicks the button labelled `label` of the notification of window `name` whose message starts with `messageStart`,
 * found in the notification centre, which this opens. It fails naming the notifications or the buttons it found.
 */
export async function answerNotification(
  name: string,
  messageStart: string,
  label: string,
): Promise<void> {
  let found = '';
  await settled(
    () =>
      `the notification "${messageStart}" with "${label}" in window ${name} (${found})`,
    async () => {
      found = await evaluate<string>(
        name,
        `(() => {
  const centre = document.querySelector('${OPEN_CENTRE}');
  if (centre === null) {
    document.querySelector('${CENTRE_BELL}')?.click();
    return 'the centre is closed';
  }
  const items = [...centre.querySelectorAll('.notification-list-item')];
  const item = items.find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  if (item === undefined) {
    return 'notifications: ' + JSON.stringify(items.map(each => each.querySelector('.notification-list-item-message')?.textContent));
  }
  const buttons = [...item.querySelectorAll('.monaco-button')];
  const button = buttons.find(each => each.textContent === ${JSON.stringify(label)});
  if (button === undefined) {
    return 'buttons: ' + JSON.stringify(buttons.map(each => each.textContent));
  }
  button.click();
  return 'clicked';
})()`,
      );
      return found === 'clicked' ? true : undefined;
    },
  );
}

/**
 * Clicks the button labelled `label` of the notification toast of window `name` whose message starts with
 * `messageStart`, with the notification centre closed as it stays. It fails naming the toasts or the buttons it found.
 */
export async function answerToast(
  name: string,
  messageStart: string,
  label: string,
): Promise<void> {
  let found = '';
  await settled(
    () =>
      `the toast "${messageStart}" with "${label}" in window ${name} (${found})`,
    async () => {
      found = await evaluate<string>(
        name,
        `(() => {
  const items = [...document.querySelectorAll('.notifications-toasts .notification-list-item')];
  const item = items.find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  if (item === undefined) {
    return 'toasts: ' + JSON.stringify(items.map(each => each.querySelector('.notification-list-item-message')?.textContent));
  }
  const buttons = [...item.querySelectorAll('.monaco-button')];
  const button = buttons.find(each => each.textContent === ${JSON.stringify(label)});
  if (button === undefined) {
    return 'buttons: ' + JSON.stringify(buttons.map(each => each.textContent));
  }
  button.click();
  return 'clicked';
})()`,
      );
      return found === 'clicked' ? true : undefined;
    },
  );
}

/** Whether the toast of window `name` whose message starts with `messageStart` shows an indeterminate progress bar (core draws it beside the notification, in its list row); none when no such toast has a bar. */
export async function toastProgressIndeterminate(
  name: string,
  messageStart: string,
): Promise<boolean | undefined> {
  return evaluate<boolean | undefined>(
    name,
    `(() => {
      const item = [...document.querySelectorAll('.notifications-toasts .notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
      const bar = item?.closest('.monaco-list-row')?.querySelector('.monaco-progress-container');
      return bar === undefined || bar === null ? undefined : bar.classList.contains('infinite');
    })()`,
  );
}

/**
 * What `read` (the text of a function of the notification element `item`, giving an array of strings) gives for the
 * notification of window `name` whose message starts with `messageStart`, from the centre, which this opens.
 */
async function readFromCentreItem(
  name: string,
  messageStart: string,
  read: string,
): Promise<string[]> {
  return settled(
    () => `the notification "${messageStart}" in window ${name}`,
    async () =>
      (await evaluate<string[] | null>(
        name,
        `(() => {
  const centre = document.querySelector('${OPEN_CENTRE}');
  if (centre === null) {
    document.querySelector('${CENTRE_BELL}')?.click();
    return null;
  }
  const item = [...centre.querySelectorAll('.notification-list-item')].find(each => (each.querySelector('.notification-list-item-message')?.textContent ?? '').startsWith(${JSON.stringify(messageStart)}));
  return item === undefined ? null : (${read})(item);
})()`,
      )) ?? undefined,
  );
}

/** The labels of the buttons of window `name`'s notification whose message starts with `messageStart`, from the centre. */
export async function notificationButtons(
  name: string,
  messageStart: string,
): Promise<string[]> {
  return readFromCentreItem(
    name,
    messageStart,
    `item => [...item.querySelectorAll('.monaco-button')].map(each => each.textContent ?? '')`,
  );
}

/**
 * The source lines of the notification of window `name` whose message starts with `messageStart`, from the centre: none
 * for a notification with no source, whose source element core draws empty.
 */
export async function notificationSources(
  name: string,
  messageStart: string,
): Promise<string[]> {
  return readFromCentreItem(
    name,
    messageStart,
    `item => [...item.querySelectorAll('.notification-list-item-source')].map(each => each.textContent ?? '').filter(text => text !== '')`,
  );
}

/** The id core gives window `name`, which a reload in place keeps; `null` when the page has none. */
export async function vscodeWindowId(name: string): Promise<number | null> {
  return evaluate<number | null>(
    name,
    `(() => (typeof window.vscodeWindowId === 'number' ? window.vscodeWindowId : null))()`,
  );
}

/** One row of the Keyboard Shortcuts editor: the command's own text and the keybinding it shows, empty for none. */
export interface KeybindingRow {
  command: string;
  keybinding: string;
}

/**
 * The rows window `name`'s Keyboard Shortcuts editor shows once its search holds `query`, read when their number has
 * stood for two seconds. The editor takes the keyboard focus in its search box when it opens, where the query is typed;
 * a row's cells are an empty one for its actions, then the command, the keybinding, the `when` and the source. A table
 * with no row fails with what the editor shows, so that an empty read is never taken for a list of commands without a
 * keybinding.
 */
export async function keybindingRows(
  name: string,
  query: string,
): Promise<KeybindingRow[]> {
  await inWindow(name, 'workbench.action.openGlobalKeybindings');
  await typeInFocus(name, query);
  function read(): Promise<KeybindingRow[]> {
    return evaluate<KeybindingRow[]>(
      name,
      `[...document.querySelectorAll('.keybindings-editor .monaco-table-tr')].map(row => {
        const cells = [...row.querySelectorAll('.monaco-table-td')].map(cell => (cell.textContent ?? '').trim());
        return {command: cells[1] ?? '', keybinding: cells[2] ?? ''};
      })`,
    );
  }
  let rows: KeybindingRow[] = [];
  let steady = 0;
  for (let attempt = 0; attempt < 60 && steady < 4; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const next = await read();
    steady =
      next.length > 0 && JSON.stringify(next) === JSON.stringify(rows)
        ? steady + 1
        : 0;
    rows = next;
  }
  if (rows.length === 0) {
    const shown = await evaluate<string>(
      name,
      `(document.querySelector('.keybindings-editor')?.innerText ?? '(no keybindings editor)').slice(0, 600)`,
    );
    throw new Error(
      `window ${name}'s Keyboard Shortcuts editor shows no row for ${JSON.stringify(query)}: it shows ${JSON.stringify(shown)}`,
    );
  }
  return rows;
}

/** Window `name`'s title, as its page has it. */
export async function windowTitle(name: string): Promise<string> {
  return evaluate<string>(name, 'document.title');
}

/** What a status bar item shows: its visible label, its accessible label, and the text of its hover. */
export interface StatusItem {
  text: string;
  ariaLabel: string;
  hover: string;
}

/** How long a row waits for the remote indicator to read the container once the window is connected. */
export const INDICATOR_MILLISECONDS = 30_000;

/**
 * The text of the status bar item `itemId` of window `name` once it reads `expected`, or its last text after
 * `milliseconds`: core updates the remote indicator a moment after the window connects, and on a loaded machine that
 * moment is longer than a row's read.
 */
export async function statusItemText(
  name: string,
  itemId: string,
  expected: string,
  milliseconds: number,
): Promise<string> {
  const deadline = Date.now() + milliseconds;
  let text = (await statusItem(name, itemId)).text;
  while (text !== expected && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 300));
    text = (await statusItem(name, itemId)).text;
  }
  return text;
}

/**
 * The status bar item of window `name` whose DOM id is `itemId` (core's remote indicator is `status.host`). The hover
 * is read by moving the pointer onto the item and back off, with its non-breaking spaces read as spaces. It fails
 * naming the window and the item when there's none.
 */
export async function statusItem(
  name: string,
  itemId: string,
): Promise<StatusItem> {
  const found = await evaluate<StatusItem | null>(
    name,
    `(async () => {
  const item = document.getElementById(${JSON.stringify(itemId)});
  if (item === null) {
    return null;
  }
  const link = item.querySelector('a') ?? item;
  const text = (link.textContent ?? '').trim();
  const ariaLabel = link.getAttribute('aria-label') ?? item.getAttribute('aria-label') ?? '';
  link.dispatchEvent(new MouseEvent('mouseenter', {bubbles: true}));
  link.dispatchEvent(new MouseEvent('mouseover', {bubbles: true}));
  let hover = '';
  for (let tries = 0; tries < 20 && hover === ''; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 100));
    hover = (document.querySelector('.workbench-hover, .monaco-hover')?.textContent ?? '').replaceAll('\u00a0', ' ').trim();
  }
  link.dispatchEvent(new MouseEvent('mouseleave', {bubbles: true}));
  link.dispatchEvent(new MouseEvent('mouseout', {bubbles: true}));
  return {text, ariaLabel, hover};
})()`,
  );
  if (found === null) {
    throw new Error(`window ${name} has no status bar item ${itemId}`);
  }
  return found;
}

/** The dialog open in window `name`, or `undefined` when none is. */
export async function dialogOf(name: string): Promise<ShownDialog | undefined> {
  return (
    (await evaluate<ShownDialog | null>(name, DIALOG_EXPRESSION)) ?? undefined
  );
}

/**
 * Whether the open dialog of window `name` shows a message line: the editor draws the `.dialog-message-text` element of
 * a modal only when its options carry a detail, so a dialog with no detail shows its one text in the detail element
 * and has no message line. `false` when no dialog is open.
 */
export async function dialogHasMessageLine(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(() => {
      const box = document.querySelector('${DIALOG_BOX}');
      if (box === null) {
        return false;
      }
      return box.querySelector('.dialog-message-text') !== null;
    })()`,
  );
}

/**
 * Answers the dialog that stops window `name` from closing: "Don't Save" where the dialog has that button (core's save
 * prompt of a window with unsaved changes), Escape for any other.
 */
export async function dismissClosing(name: string): Promise<void> {
  const dismissal = dismissalOf((await dialogOf(name))?.buttons ?? []);
  if (dismissal === 'escape') {
    await pressEscape(name);
  } else {
    await answerDialog(name, dismissal.button);
  }
}

/** Clicks the status bar item `itemId` of window `name`, as a user's click on its label does. */
export async function clickStatusItem(
  name: string,
  itemId: string,
): Promise<void> {
  const missing = await evaluate<boolean>(
    name,
    `(() => {
      const item = document.getElementById(${JSON.stringify(itemId)});
      if (item === null) {
        return true;
      }
      (item.querySelector('a') ?? item).click();
      return false;
    })()`,
  );
  if (missing) {
    throw new Error(`window ${name}: no status bar item ${itemId}`);
  }
}

/** Whether core's Ports view is on screen in window `name`: its pane exists and has a size. */
export async function portsViewShown(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `(() => {
      const pane = ${paneExpression('Ports')};
      return pane !== undefined && pane.getBoundingClientRect().height > 0 && pane.offsetParent !== null;
    })()`,
  );
}

/**
 * The protocol choices of the row `port` of core's Ports view, as its context menu shows them: the menu's labels, and
 * the items of the Change Port Protocol submenu with whether each is checked (none when the menu has no such submenu).
 * The menus are closed again.
 */
export async function portProtocolChoices(
  name: string,
  port: string,
): Promise<{menu: string[]; choices: Array<[string, boolean]>}> {
  const found = await evaluate<{
    menu: string[];
    choices: Array<[string, boolean]>;
  } | null>(
    name,
    `(async () => {
      const entry = ${PORTS_ROWS_EXPRESSION}.find(each => each.cells[1] === ${JSON.stringify(port)});
      if (entry === undefined) {
        return null;
      }
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const box = entry.row.getBoundingClientRect();
      entry.row.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, button: 2, clientX: box.left + 20, clientY: box.top + 5}));
      for (let tries = 0; tries < 30 && document.querySelector('.context-view .monaco-menu .action-label') === null; tries += 1) {
        await wait(100);
      }
      await wait(300);
      const menu = [...document.querySelectorAll('.context-view .monaco-menu .action-label')].map(label => label.textContent ?? '').filter(label => label !== '');
      const submenu = [...document.querySelectorAll('.context-view .monaco-menu .action-item')].find(item => (item.querySelector('.action-label')?.textContent ?? '') === 'Change Port Protocol');
      let choices = [];
      if (submenu !== undefined) {
        for (const type of ['mouseover', 'mouseenter', 'mousedown', 'mouseup', 'click']) {
          submenu.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
        }
        await wait(800);
        choices = [...document.querySelectorAll('.context-view .monaco-menu .action-item')]
          .filter(item => ['HTTP', 'HTTPS'].includes(item.querySelector('.action-label')?.textContent ?? ''))
          .map(item => {
            // Core marks a toggled menu item on its link, with aria-checked and the checked class.
            const link = item.querySelector('.action-menu-item') ?? item;
            return [item.querySelector('.action-label')?.textContent ?? '', link.getAttribute('aria-checked') === 'true' || link.classList.contains('checked')];
          });
      }
      for (let press = 0; press < 3; press += 1) {
        for (const type of ['keydown', 'keyup']) {
          (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true}));
        }
        await wait(200);
      }
      return {menu, choices};
    })()`,
  );
  if (found === null) {
    throw new Error(`window ${name}: no Ports row for ${JSON.stringify(port)}`);
  }
  return found;
}

/** The codicons of the status bar item `itemId` of window `name`, such as `alert` for a disconnected remote indicator. */
export async function statusItemIcons(
  name: string,
  itemId: string,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...(document.getElementById(${JSON.stringify(itemId)})?.querySelectorAll('.codicon') ?? [])].flatMap(each => [...each.classList].filter(entry => entry.startsWith('codicon-') && entry !== 'codicon-modifier-spin').map(entry => entry.slice('codicon-'.length)))`,
  );
}

export type {DialogKind};

/** The dialog open in window `name`, read at one instant with its primary button and its kind, or `undefined` when none is. */
export async function dialogReadingOf(
  name: string,
): Promise<DialogReading | undefined> {
  return readingOf(
    await evaluate<PageDialog | null>(name, DIALOG_READING_EXPRESSION),
  );
}

/** The kind of the dialog open in window `name`, or `undefined` when none is open or its icon names no kind. */
export async function dialogKindOf(
  name: string,
): Promise<DialogKind | undefined> {
  return (await dialogReadingOf(name))?.kind;
}

/**
 * The classes of the icon of the dialog open in window `name`: `dialog-icon codicon codicon-loading codicon-modifier-spin`
 * for the countdown of a connection that is being restored, an error or warning icon for the others; `undefined` when
 * no dialog is open or it draws no icon.
 */
export async function dialogIconOf(name: string): Promise<string | undefined> {
  return (
    (await evaluate<string | null>(
      name,
      `document.querySelector('${DIALOG_BOX} .dialog-icon')?.className ?? null`,
    )) ?? undefined
  );
}

/** The text of each link in the message of the dialog open in window `name` (its buttons are not links), in order; empty when there is none or no dialog. */
export async function dialogLinks(name: string): Promise<string[]> {
  return (
    (await evaluate<string[] | null>(
      name,
      `[...document.querySelectorAll('${DIALOG_BOX} .dialog-message-container a')].map(link => link.textContent)`,
    )) ?? []
  );
}

/** The whole text of the dialog open in window `name`, the markdown details included, or `undefined` when none is. */
export async function dialogText(name: string): Promise<string | undefined> {
  return (
    (await evaluate<string | null>(
      name,
      `document.querySelector('${DIALOG_BOX}')?.textContent ?? null`,
    )) ?? undefined
  );
}

/** Waits until window `name` shows a dialog and returns it; it fails naming the window and every page's open dialog. */
export async function waitForDialog(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<ShownDialog> {
  const leftover = staleFailure(name, isOpen);
  if (leftover !== undefined) {
    throw new Error(leftover);
  }
  try {
    return await settled(
      () => `a dialog in window ${name}`,
      () => dialogOf(name),
      milliseconds,
    );
  } catch (caught) {
    const shown = await Promise.all(
      (await pages()).map(async page => {
        const open =
          page.webSocketDebuggerUrl === undefined
            ? null
            : await evaluateAt<ShownDialog | null>(
                page.webSocketDebuggerUrl,
                `page ${page.title}`,
                DIALOG_EXPRESSION,
              );
        return `${page.title} (page ${page.id}): ${open?.message ?? 'none'}`;
      }),
    );
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; open dialogs: ${shown.join('; ')}; the page remembered for ${name}: ${REMEMBERED_PAGES.get(name) ?? 'none'}`,
      {cause: caught},
    );
  }
}

/** Waits until window `name` shows a dialog and returns it as one reading, its primary button and kind with it; it fails naming the window. */
export async function waitForDialogReading(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<DialogReading> {
  return settled(
    () => `a dialog in window ${name}`,
    () => dialogReadingOf(name),
    milliseconds,
  );
}

/**
 * The two sets of buttons core's trust dialogs have: the question a window shows at start asks with a yes and a no, and
 * the dialog a request for trust has "Trust Folder & Continue" and "Cancel" for them. Which of the two a machine shows
 * first varies, and one window can show both in turn, so a row that answers the trust question means the button of
 * whichever set is open.
 */
const TRUST_BUTTON_GROUPS: ReadonlyArray<readonly string[]> = [
  ['Yes, I trust the authors', 'Trust Folder & Continue'],
  ["No, I don't trust the authors", 'Cancel'],
];

/** The labels that stand for `label` when a dialog is answered: itself, and the other set's button for the same answer. */
function answerLabelsOf(label: string): readonly string[] {
  return TRUST_BUTTON_GROUPS.find(group => group.includes(label)) ?? [label];
}

/** The page-side click of the dialog button labelled `label`: `null` when it was clicked, else what was missing. */
function clickDialogButtonExpression(label: string): string {
  return `(() => {
      const box = document.querySelector('${DIALOG_BOX}');
      if (box === null) {
        return 'no dialog open';
      }
      const buttons = [...box.querySelectorAll('${DIALOG_BUTTONS}')];
      const wanted = ${JSON.stringify([label, ...answerLabelsOf(label)])};
      const button = wanted.map(text => buttons.find(each => each.textContent === text)).find(each => each !== undefined);
      if (button === undefined) {
        return 'no button ' + ${JSON.stringify(JSON.stringify(label))} + ' among ' + JSON.stringify(buttons.map(each => each.textContent));
      }
      button.click();
      return null;
    })()`;
}

/** Clicks the button labelled exactly `label` of the dialog open in window `name`; it fails naming what it found. */
export async function answerDialog(name: string, label: string): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    clickDialogButtonExpression(label),
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** A dialog open in a page other than window `name`'s, and the address that answers it. */
export interface DialogElsewhere {
  dialog: ShownDialog;
  address: string;
}

/** The titles of the editor's pages now, for a failure to name what is open. */
export async function pageTitles(): Promise<string[]> {
  return (await pages()).map(page => page.title);
}

/** The addresses of the renderer's pages now, for a later wait that only takes a page opened after them. */
export async function pageAddresses(): Promise<string[]> {
  return (await pages()).flatMap(page =>
    page.webSocketDebuggerUrl === undefined ? [] : [page.webSocketDebuggerUrl],
  );
}

/**
 * Waits until a page other than window `name`'s, and none of the pages at `skipped`, shows a dialog, for a window that
 * has no agent to name it by (a failed attach shows its dialog and reports nothing). A page left from an earlier row
 * can hold a dialog of its own, so a row that opens a window gives the pages it saw before.
 */
export async function waitForDialogElsewhere(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
  skipped: readonly string[] = [],
): Promise<DialogElsewhere> {
  const own = await pageOf(name);
  return settled(
    () => `a dialog in a page other than window ${name}'s`,
    async () => {
      for (const page of await pages()) {
        const address = page.webSocketDebuggerUrl;
        if (
          address !== undefined &&
          address !== own &&
          !skipped.includes(address)
        ) {
          const dialog = await evaluateAt<ShownDialog | null>(
            address,
            `page ${page.title}`,
            DIALOG_EXPRESSION,
          ).catch(() => null);
          if (dialog !== null) {
            return {dialog, address};
          }
        }
      }
      return undefined;
    },
    milliseconds,
  );
}

/**
 * Waits until a page that carries window `name`'s title shows a dialog, and gives the dialog and the page's address.
 * Two pages can carry one name, a window that came back beside the one that was there, and the window's own state
 * does not tell them apart while a dialog keeps its agent from reporting; the page that shows the dialog is the one.
 */
export async function waitForDialogOfName(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<DialogElsewhere> {
  return settled(
    () => `a dialog in a page that carries the name of window ${name}`,
    async () => {
      for (const page of await pages()) {
        const address = page.webSocketDebuggerUrl;
        if (
          address !== undefined &&
          titlesOfName(name, [withoutAdministratorMark(page.title)]).length > 0
        ) {
          const dialog = await evaluateAt<ShownDialog | null>(
            address,
            `page ${page.title}`,
            DIALOG_EXPRESSION,
          ).catch(() => null);
          if (dialog !== null) {
            return {dialog, address};
          }
        }
      }
      return undefined;
    },
    milliseconds,
  );
}

/** The whole text of the dialog open in the page at `address`, or `undefined` when none is. */
export async function dialogTextAt(
  address: string,
): Promise<string | undefined> {
  return (
    (await evaluateAt<string | null>(
      address,
      `page ${address}`,
      `document.querySelector('${DIALOG_BOX}')?.textContent ?? null`,
    )) ?? undefined
  );
}

/** The dialog open in the page at `address`, read at one instant with its primary button and its kind, or `undefined` when none is. */
export async function dialogReadingAt(
  address: string,
): Promise<DialogReading | undefined> {
  return readingOf(
    await evaluateAt<PageDialog | null>(
      address,
      `page ${address}`,
      DIALOG_READING_EXPRESSION,
    ),
  );
}

/** Clicks the button `label` of the dialog open in the page at `address`. */
export async function answerDialogAt(
  address: string,
  label: string,
): Promise<void> {
  const missing = await evaluateAt<string | null>(
    address,
    `page ${address}`,
    clickDialogButtonExpression(label),
  );
  if (missing !== null) {
    throw new Error(`page ${address}: ${missing}`);
  }
}

/** Closes the window whose page is at `address`, which no agent names, and waits until the page has left the list. */
export async function closePageAt(
  address: string,
  milliseconds = 30_000,
): Promise<void> {
  if (!(await pageAddresses()).includes(address)) {
    return;
  }
  await pressStroke(address, `page ${address}`, closeWindowStroke());
  const deadline = Date.now() + milliseconds;
  for (;;) {
    if (!(await pageAddresses()).includes(address)) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `page ${address}: still listed ${String(milliseconds)} ms after Close Window`,
      );
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

/** Presses Escape in window `name`: a key event on the element that has focus, as the keyboard sends it. */
export async function pressEscape(name: string): Promise<void> {
  await evaluate<null>(
    name,
    `(() => {
      const target = document.activeElement ?? document.body;
      for (const type of ['keydown', 'keyup']) {
        target.dispatchEvent(new KeyboardEvent(type, {key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true}));
      }
      return null;
    })()`,
  );
}

/**
 * The lines of the detail of the dialog open in window `name`, as the dialog draws them: core renders a line break of
 * the detail as an element, which the detail's `textContent` leaves out. Empty when no dialog is open.
 */
export async function dialogDetailLines(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
  const detail = document.querySelector('${DIALOG_BOX} .dialog-message-detail');
  return detail === null ? [] : detail.innerText.split('\\n');
})()`,
  );
}

/**
 * The label of the dialog's primary button in window `name`, the one the custom dialog draws without the secondary
 * style and activates on Enter; `undefined` when no dialog is open or no one button is primary.
 */
export async function primaryButtonOf(
  name: string,
): Promise<string | undefined> {
  return (await dialogReadingOf(name))?.primary;
}

/** The quick pick the window shows ([oss] `src/vs/platform/quickinput/browser/`): its widget, its input and its rows. */
const QUICK_WIDGET = '.quick-input-widget';

/** What a quick pick shows: the input's placeholder, and the label of each row in order. */
export interface ShownQuickPick {
  placeholder: string;
  items: string[];
}

const QUICK_PICK_EXPRESSION = `(() => {
  const widget = document.querySelector('${QUICK_WIDGET}');
  if (widget === null || widget.style.display === 'none') {
    return null;
  }
  return {
    placeholder: widget.querySelector('.quick-input-box input')?.getAttribute('placeholder') ?? '',
    items: [...widget.querySelectorAll('.quick-input-list .monaco-list-row')].map(row => row.querySelector('.label-name')?.textContent ?? ''),
  };
})()`;

/**
 * Starts recording, in the page of window `name`, each time its quick input (a quick pick or an input box) becomes
 * visible, and gives how many it has recorded so far: the mark to give {@link quickInputsSince}. A page that reloads
 * loses its record, so this is called once the page is the one the row reads. Calling it again keeps the record.
 */
export async function watchQuickInput(name: string): Promise<number> {
  return evaluate<number>(
    name,
    `(() => {
      if (window.__quickInputLog === undefined) {
        const log = [];
        window.__quickInputLog = log;
        let shown = false;
        new MutationObserver(() => {
          const widget = document.querySelector('${QUICK_WIDGET}');
          const visible = widget !== null && widget.style.display !== 'none';
          if (visible && !shown) {
            log.push(widget.querySelector('.quick-input-box input')?.getAttribute('placeholder') ?? '');
          }
          shown = visible;
        }).observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['style', 'class'],
        });
      }
      return window.__quickInputLog.length;
    })()`,
  );
}

/** The placeholder of each quick input that became visible in window `name` after `mark` of them, as {@link watchQuickInput} recorded. */
export async function quickInputsSince(
  name: string,
  mark: number,
): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(window.__quickInputLog ?? []).slice(${String(mark)})`,
  );
}

/** The quick pick open in window `name`, or `undefined` when none is. */
export async function quickPickOf(
  name: string,
): Promise<ShownQuickPick | undefined> {
  return (
    (await evaluate<ShownQuickPick | null>(name, QUICK_PICK_EXPRESSION)) ??
    undefined
  );
}

/** What an input box of the quick input shows: its placeholder, its value as the box holds it, whether it masks, and its title, message and item rows. */
export interface ShownInputBox {
  placeholder: string;
  value: string;
  masked: boolean;
  title: string;
  message: string;
  items: number;
}

/** The input box open in window `name`, or `undefined` when the quick input is closed. */
export async function inputBoxOf(
  name: string,
): Promise<ShownInputBox | undefined> {
  return (
    (await evaluate<ShownInputBox | null>(
      name,
      `(() => {
  const widget = document.querySelector('${QUICK_WIDGET}');
  if (widget === null || widget.style.display === 'none') {
    return null;
  }
  const box = widget.querySelector('.quick-input-box input');
  const visible = element => element !== null && element.getBoundingClientRect().height > 0;
  return {
    placeholder: box?.getAttribute('placeholder') ?? '',
    value: box?.value ?? '',
    masked: box?.getAttribute('type') === 'password',
    title: (visible(widget.querySelector('.quick-input-title')) ? widget.querySelector('.quick-input-title')?.textContent : '') ?? '',
    message: (widget.querySelector('.quick-input-message')?.textContent ?? '').trim(),
    items: widget.querySelectorAll('.quick-input-list .monaco-list-row').length,
  };
})()`,
    )) ?? undefined
  );
}

/** One row of a quick pick: its label, its description, the buttons beside it, and whether the list has it focused. */
export interface QuickPickRow {
  label: string;
  description: string;
  buttons: string[];
  focused: boolean;
}

/** A row of a quick pick as {@link detailedQuickPickRows} reads it: also its second line and its codicons. */
export interface DetailedQuickPickRow extends QuickPickRow {
  /** The second line of the row, the text the pick shows beside the label; empty when the line is hidden. */
  detail: string;
  /** The codicon classes the row carries, such as `codicon-verified`. */
  icons: string[];
  /** Whether the row's checkbox is checked; false for a pick with no checkboxes. */
  checked: boolean;
}

/** The label of each row of the quick pick open in window `name` with the heading of the group the row starts, empty for a row that starts none. */
export async function quickPickGroups(
  name: string,
): Promise<Array<[string, string]>> {
  return evaluate<Array<[string, string]>>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].map(row => [
      (row.querySelector('.label-name')?.textContent ?? row.querySelector('.monaco-highlighted-label')?.textContent ?? '').trim(),
      row.querySelector('.quick-input-list-separator')?.textContent ?? '',
    ])`,
  );
}

/** The rows of the quick pick open in window `name`, with what each shows; none when no quick pick is open. */
export async function quickPickRows(name: string): Promise<QuickPickRow[]> {
  return evaluate<QuickPickRow[]>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].map(row => ({
      label: row.querySelector('.label-name')?.textContent ?? '',
      description: row.querySelector('.label-description')?.textContent ?? '',
      buttons: [...row.querySelectorAll('.quick-input-list-entry .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
      focused: row.classList.contains('focused'),
    }))`,
  );
}

/** A row of a quick pick with the separator that starts its group, when it starts one. */
export interface GroupedQuickPickRow {
  label: string;
  separator: string | undefined;
}

/** The rows of the quick pick open in window `name` with the separator that opens each group; none when no quick pick is open. */
export async function groupedQuickPickRows(
  name: string,
): Promise<GroupedQuickPickRow[]> {
  return evaluate<GroupedQuickPickRow[]>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].map(row => ({
      label: row.querySelector('.label-name')?.textContent ?? '',
      separator: row.querySelector('.quick-input-list-separator')?.textContent ?? undefined,
    }))`,
  );
}

/** The labels of the rows of the group that `separator` opens in `rows`, up to the next separator, in order. */
export function groupLabelsOf(
  rows: readonly GroupedQuickPickRow[],
  separator: string,
): string[] {
  const labels: string[] = [];
  let inGroup = false;
  for (const each of rows) {
    if (each.separator) {
      inGroup = each.separator === separator;
    }
    if (inGroup) {
      labels.push(each.label);
    }
  }
  return labels;
}

/** The name of the output channel the Output panel of window `name` shows, or nothing when the panel shows none. */
export async function outputChannelOf(
  name: string,
): Promise<string | undefined> {
  const shown = await evaluate<string | null>(
    name,
    `document.querySelector('.part.panel select')?.selectedOptions[0]?.textContent ?? null`,
  );
  return shown ?? undefined;
}

/** The rows of the quick pick open in window `name` with their second lines and codicons as well; none when no quick pick is open. */
export async function detailedQuickPickRows(
  name: string,
): Promise<DetailedQuickPickRow[]> {
  return evaluate<DetailedQuickPickRow[]>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].map(row => ({
      label: row.querySelector('.label-name')?.textContent ?? '',
      description: row.querySelector('.label-description')?.textContent ?? '',
      detail: [...row.querySelectorAll('.quick-input-list-label-meta .monaco-icon-label')].filter(each => each.style.display !== 'none').map(each => each.textContent).join(''),
      icons: [...row.querySelectorAll('.codicon')].flatMap(each => [...each.classList].filter(name => name.startsWith('codicon-'))),
      buttons: [...row.querySelectorAll('.quick-input-list-entry .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
      focused: row.classList.contains('focused'),
    }))`,
  );
}

/** What the filter highlights in a row of a quick pick: the matched pieces of its label and of its second line. */
export interface QuickPickHighlights {
  label: string;
  /** The pieces of the label the filter marks, in order. */
  inLabel: string[];
  /** The pieces of the second line the filter marks, in order. */
  inDetail: string[];
}

/** The rows of the quick pick open in window `name` with the text the filter highlights in each one's label and second line; none when no quick pick is open. */
export async function quickPickHighlights(
  name: string,
): Promise<QuickPickHighlights[]> {
  return evaluate<QuickPickHighlights[]>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].map(row => ({
      label: row.querySelector('.label-name')?.textContent ?? '',
      inLabel: [...row.querySelectorAll('.label-name .highlight')].filter(each => each.closest('.quick-input-list-label-meta') === null).map(each => each.textContent ?? ''),
      inDetail: [...row.querySelectorAll('.quick-input-list-label-meta .monaco-icon-label .highlight')].map(each => each.textContent ?? ''),
    }))`,
  );
}

/**
 * The text of the hover that the second line of the row labelled `label` of the quick pick open in window `name`
 * draws when the mouse rests on it, within 3 s of the mouse arriving; the mouse is then taken off the pick. Empty when
 * the row has no second line or the hover never comes.
 */
export async function quickPickDetailHover(
  name: string,
  label: string,
): Promise<string> {
  const point = await evaluate<{x: number; y: number} | null>(
    name,
    `(() => {
      const row = [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].find(each => each.querySelector('.label-name')?.textContent === ${JSON.stringify(label)});
      const detail = row?.querySelector('.quick-input-list-label-meta .monaco-icon-label');
      if (detail === null || detail === undefined) {
        return null;
      }
      const box = detail.getBoundingClientRect();
      return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    })()`,
  );
  if (point === null) {
    return '';
  }
  await moveMouseTo(name, point);
  let hover = '';
  for (let tries = 0; tries < 30 && hover === ''; tries += 1) {
    hover = (
      await evaluate<string>(
        name,
        `(document.querySelector('.workbench-hover, .monaco-hover')?.textContent ?? '').replaceAll('\\u00a0', ' ').trim()`,
      )
    ).trim();
    if (hover === '') {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  await moveMouseTo(name, {x: 1, y: 1});
  return hover;
}

/** How the second line of a quick pick row fits its row: the CSS that cuts a long line, and whether the line runs past the row. */
export interface QuickPickDetailFit {
  textOverflow: string;
  whiteSpace: string;
  overflows: boolean;
}

/**
 * How the second line of the row labelled `label` of the quick pick open in window `name` fits its row, read from the
 * line's text box: its computed `text-overflow` and `white-space`, and whether its text is wider than the box shows.
 * None when the row has no second line.
 */
export async function quickPickDetailFit(
  name: string,
  label: string,
): Promise<QuickPickDetailFit | undefined> {
  const read = await evaluate<QuickPickDetailFit | null>(
    name,
    `(() => {
      const row = [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].find(each => each.querySelector('.label-name')?.textContent === ${JSON.stringify(label)});
      const line = row?.querySelector('.quick-input-list-label-meta .monaco-icon-label-container');
      if (line === null || line === undefined) {
        return null;
      }
      const style = getComputedStyle(line);
      return {textOverflow: style.textOverflow, whiteSpace: style.whiteSpace, overflows: line.scrollWidth > line.clientWidth};
    })()`,
  );
  return read ?? undefined;
}

/**
 * The whole quick pick open in window `name`, in list order, however many rows its virtualized list renders at once.
 * The list reveals its rows only to the pick's arrow key (a wheel moves it not at all), so the read walks the focus
 * down to the set's `aria-setsize` and back to the row the pick opened on, keeping the focus where the next action
 * of the test expects it. None when no quick pick is open.
 */
export async function allQuickPickRows(
  name: string,
): Promise<DetailedQuickPickRow[]> {
  const reads = await evaluate<QuickPickRead[] | null>(
    name,
    `{(async () => {
      const widget = document.querySelector('${QUICK_WIDGET}');
      if (widget === null || widget.style.display === 'none') {
        return null;
      }
      const list = widget.querySelector('.quick-input-list .monaco-list');
      if (list === null) {
        return null;
      }
      const rowOf = row => ({
        position: Number(row.getAttribute('aria-posinset')),
        setSize: Number(row.getAttribute('aria-setsize')),
        label: row.querySelector('.label-name')?.textContent ?? '',
        description: row.querySelector('.label-description')?.textContent ?? '',
        detail: [...row.querySelectorAll('.quick-input-list-label-meta .monaco-icon-label')].filter(each => each.style.display !== 'none').map(each => each.textContent).join(''),
        icons: [...row.querySelectorAll('.codicon')].flatMap(each => [...each.classList].filter(name => name.startsWith('codicon-'))),
        buttons: [...row.querySelectorAll('.quick-input-list-entry .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
        focused: row.classList.contains('focused'),
        checked: row.getAttribute('aria-checked') === 'true',
      });
      const focusOf = () => {
        const focused = list.querySelector('.monaco-list-row.focused');
        return focused ? Number(focused.getAttribute('aria-posinset')) : null;
      };
      const read = () => {
        const rows = [...list.querySelectorAll('.monaco-list-row')].map(rowOf);
        return {rows, setSize: rows[0]?.setSize ?? 0, focus: focusOf()};
      };
      // The list reveals its next rows to the pick's arrow key; a synthetic wheel moves it not at all.
      const key = name => list.dispatchEvent(new KeyboardEvent('keydown', {
        key: name,
        code: name,
        keyCode: name === 'ArrowDown' ? 40 : 38,
        which: name === 'ArrowDown' ? 40 : 38,
        bubbles: true,
        cancelable: true,
      }));
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const settled = async before => {
        for (let tick = 0; tick < 40 && focusOf() === before; tick += 1) {
          await wait(16);
        }
        await wait(16);
      };
      const first = read();
      const setSize = first.setSize;
      if (setSize <= 1 || first.rows.length >= setSize) {
        return [first];
      }
      const startFocus = first.focus;
      const reads = [first];
      const seen = new Set(first.rows.map(row => row.position));
      let guard = 0;
      while (seen.size < setSize && guard < setSize + 20) {
        const before = focusOf() ?? startFocus;
        key('ArrowDown');
        await settled(before);
        const step = read();
        reads.push(step);
        for (const row of step.rows) {
          seen.add(row.position);
        }
        guard += 1;
      }
      // Restore the row the pick opened on: the test's next action moves from it, so it meets the pick as it did.
      if (startFocus !== null) {
        const now = focusOf() ?? startFocus;
        const down = (startFocus - now + setSize) % setSize;
        const up = (now - startFocus + setSize) % setSize;
        const useDown = down <= up;
        for (let step = 0; step < (useDown ? down : up); step += 1) {
          const before = focusOf();
          key(useDown ? 'ArrowDown' : 'ArrowUp');
          await settled(before);
        }
      }
      reads.push(read());
      return reads;
    })()}`,
    LONG_READ_MILLISECONDS,
  );
  return reads === null ? [] : combineQuickPickReads(reads);
}

/** Presses the button `button` beside the row labelled `label` of the quick pick open in window `name`. */
export async function pressQuickPickRowButton(
  name: string,
  label: string,
  button: string,
): Promise<void> {
  const pressed = await evaluate<boolean>(
    name,
    `(() => {
      const rows = [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')];
      const row = rows.find(each => each.querySelector('.label-name')?.textContent === ${JSON.stringify(label)});
      const target = [...(row?.querySelectorAll('.quick-input-list-entry .action-label') ?? [])].find(each => (each.getAttribute('aria-label') ?? each.getAttribute('title')) === ${JSON.stringify(button)});
      if (target === undefined) {
        return false;
      }
      target.dispatchEvent(new MouseEvent('click', {bubbles: true}));
      return true;
    })()`,
  );
  if (!pressed) {
    throw new Error(
      `window ${name}: no button ${JSON.stringify(button)} on the row ${JSON.stringify(label)}`,
    );
  }
}

/** Waits until window `name` shows a quick pick, empty and busy or with items, and returns it. */
export async function waitForOpenQuickPick(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<ShownQuickPick> {
  return settled(
    () => `an open quick pick in window ${name}`,
    () => quickPickOf(name),
    milliseconds,
  );
}

/** Waits until window `name` shows a quick pick and returns it. */
export async function waitForQuickPick(
  name: string,
  milliseconds = WAIT_MILLISECONDS,
): Promise<ShownQuickPick> {
  return settled(
    () => `a quick pick in window ${name}`,
    async () => {
      const shown = await quickPickOf(name);
      return shown === undefined || shown.items.length === 0
        ? undefined
        : shown;
    },
    milliseconds,
  );
}

/** How long a typed filter has to leave the item in the pick's list before the item counts as missing. */
const FILTER_MILLISECONDS = 10_000;

/** What the choice of an item of a quick pick asks of a window, so a test can stand a pick whose list draws few rows in. */
export interface ItemPickReads {
  /** Waits for the quick pick open in window `name`; a pick that does not show in time fails. */
  quickPick(name: string): Promise<ShownQuickPick>;
  /** Types `text` into the pick's input, which filters its items. */
  type(name: string, text: string): Promise<void>;
  /** Whether the pick's list, once the filter has applied, holds the item labelled `label`. */
  lists(name: string, label: string): Promise<boolean>;
  /** Empties the pick's input and gives the labels of every item, drawn or not. */
  everyLabel(name: string): Promise<string[]>;
  /** Presses Enter in window `name`. */
  enter(name: string): Promise<void>;
}

/** The reads of the choice of an item over the harness's own pick. */
function harnessItemPickReads(): ItemPickReads {
  return {
    quickPick: name => waitForQuickPick(name, 30_000),
    type: typeInQuickPick,
    lists: (name, label) =>
      settled(
        () => `the item ${JSON.stringify(label)} in the pick of window ${name}`,
        async () =>
          (await quickPickOf(name))?.items.some(
            item => item === label || item.trim() === label,
          )
            ? true
            : undefined,
        FILTER_MILLISECONDS,
      ).then(
        () => true,
        () => false,
      ),
    everyLabel: async name => {
      await clearQuickPickInput(name);
      return (await allQuickPickRows(name)).map(entry => entry.label);
    },
    enter: pressEnter,
  };
}

/**
 * Chooses the item labelled `label` of the quick pick open in window `name`, a label an icon leaves a leading space in
 * counting as the label: it types the label into the pick's input,
 * which leaves that item alone and active, and presses Enter. The label is looked for in the list after the filter has
 * applied, because the pick's virtualized list draws only as many rows as its window has room for, and the item can be
 * one it has not drawn. It fails naming every item of the pick when the filter leaves none labelled `label`.
 */
export async function chooseQuickPickItem(
  name: string,
  label: string,
  reads: ItemPickReads = harnessItemPickReads(),
): Promise<void> {
  await reads.quickPick(name);
  await reads.type(name, label);
  if (!(await reads.lists(name, label))) {
    throw new Error(
      `window ${name}: no item ${JSON.stringify(label)} among ${JSON.stringify(await reads.everyLabel(name))}`,
    );
  }
  await reads.enter(name);
}

/** The reads of a quick pick's row wait, so a test can stand a window's pick and the display's active window in for the harness's. */
export interface PickReads {
  /** Waits for the quick pick open in window `name`; a pick that does not show in time fails. */
  quickPick(name: string): Promise<ShownQuickPick>;
  /** The window the display's active window is. */
  activeWindowName(): Promise<string>;
}

/** The reads of a quick pick's row wait over the harness's own pick and display. */
function harnessPickReads(): PickReads {
  return {
    quickPick: name => waitForQuickPick(name, 30_000),
    activeWindowName,
  };
}

/**
 * Chooses the row labelled `label` of the quick pick open in window `name` by the keys a user presses: the arrow keys
 * from the focused row to it, then Enter. Unlike {@link chooseQuickPickItem} it types no filter, so every row stays. A
 * pick that does not settle fails naming the pages and the display's active window, so that a taker of the focus the
 * pages cannot see is named with the failure.
 */
export async function chooseQuickPickRow(
  name: string,
  label: string,
  reads: PickReads = harnessPickReads(),
): Promise<void> {
  try {
    await reads.quickPick(name);
  } catch (caught) {
    const pages = await pageFocusFacts().catch((reading: unknown) => [
      `unreadable: ${String(reading)}`,
    ]);
    const displayWindowName = await reads
      .activeWindowName()
      .catch((reading: unknown) => String(reading));
    throw new Error(
      `${String(caught)}; pages ${JSON.stringify(pages)}, the display's active window ${JSON.stringify(displayWindowName)}`,
      {cause: caught},
    );
  }
  const address = await pageOf(name);
  for (let presses = 0; presses < 100; presses += 1) {
    const rows = await quickPickRows(name);
    const target = rows.findIndex(entry => entry.label === label);
    if (target === -1) {
      throw new Error(
        `window ${name}: no row ${JSON.stringify(label)} among ${JSON.stringify(rows.map(entry => entry.label))}`,
      );
    }
    const focused = rows.findIndex(entry => entry.focused);
    if (focused === target) {
      await pressKey(address, name, 'Enter');
      return;
    }
    await pressKey(address, name, focused < target ? 'ArrowDown' : 'ArrowUp');
  }
  throw new Error(
    `window ${name}: the row ${JSON.stringify(label)} never got the focus`,
  );
}

/** What the frame of a quick pick shows: its title, its placeholder, the title-bar buttons and whether it picks several. */
export interface QuickPickFacts {
  title: string;
  placeholder: string;
  titleButtons: string[];
  multiSelect: boolean;
}

/** The frame of the quick pick open in window `name`; `undefined` when none is. */
export async function quickPickFacts(
  name: string,
): Promise<QuickPickFacts | undefined> {
  return (
    (await evaluate<QuickPickFacts | null>(
      name,
      `(() => {
        const widget = document.querySelector('${QUICK_WIDGET}');
        if (widget === null || widget.style.display === 'none') {
          return null;
        }
        return {
          title: widget.querySelector('.quick-input-title')?.textContent ?? '',
          placeholder: widget.querySelector('.quick-input-box input')?.getAttribute('placeholder') ?? '',
          titleButtons: [...widget.querySelectorAll('.quick-input-titlebar .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
          multiSelect: widget.querySelector('.quick-input-list .monaco-list-row[role=checkbox]') !== null,
        };
      })()`,
    )) ?? undefined
  );
}

/** What the input of the quick pick open in window `name` holds. */
export async function quickPickValue(name: string): Promise<string> {
  return evaluate<string>(
    name,
    `document.querySelector('${QUICK_WIDGET} .quick-input-box input')?.value ?? ''`,
  );
}

/** Presses the arrow key `key` in window `name`, which moves the focus of the quick pick that is open. */
export async function moveQuickPickFocus(
  name: string,
  key: 'ArrowUp' | 'ArrowDown',
): Promise<void> {
  await pressKey(await pageOf(name), name, key);
}

/** Sets the input of the quick pick open in window `name` to `text`, whether or not the list has a row. */
async function setQuickPickInput(name: string, text: string): Promise<void> {
  // The check and the focus are one evaluate, and a pick that is not there yet or no more is waited for.
  await settled(
    () => `the input of the quick pick of window ${name}`,
    async () =>
      (await evaluate<boolean>(
        name,
        `(() => {
      const input = document.querySelector('${QUICK_WIDGET} .quick-input-box input');
      if (input === null) {
        return false;
      }
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event('input', {bubbles: true}));
      return true;
    })()`,
      ))
        ? true
        : undefined,
  );
}

/** Types `text` into the input of the quick pick open in window `name`, replacing what is there, and leaves it open. */
export async function typeInQuickPick(
  name: string,
  text: string,
): Promise<void> {
  await settled(
    () => `a quick pick in window ${name}`,
    async () => ((await quickPickOf(name)) === undefined ? undefined : true),
    30_000,
  );
  await setQuickPickInput(name, text);
}

/** Empties the input of the quick pick open in window `name`, which brings back the rows a typed text had filtered out. */
export async function clearQuickPickInput(name: string): Promise<void> {
  await setQuickPickInput(name, '');
}

/** Presses Enter in window `name` wherever its page has the focus, as the keyboard does. */
export async function pressEnter(name: string): Promise<void> {
  await pressKey(await pageOf(name), name, 'Enter');
}

/** The modifier bit of Control in the protocol's key events. */
const CONTROL = 2;

/** Presses Ctrl+Enter in window `name`, which accepts the active item of the quick pick that is open as the item to open in a new window. */
export async function pressControlEnter(name: string): Promise<void> {
  await pressStroke(await pageOf(name), name, {
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: VIRTUAL_KEY_CODES.Enter,
    nativeVirtualKeyCode: VIRTUAL_KEY_CODES.Enter,
    text: '\r',
    modifiers: CONTROL,
  });
}

/** Presses Enter in window `name`, which accepts the active item of the quick pick that is open. */
export function acceptQuickPick(name: string): Promise<void> {
  return pressEnter(name);
}

/** One editor tab: its label, whether it is the active one, and whether it is a preview (shown in italics until kept). */
export interface EditorTab {
  label: string;
  active: boolean;
  preview: boolean;
  /** Whether the tab shows unsaved changes. */
  dirty: boolean;
}

/** The editor tabs of window `name` by editor group, in the order the groups are shown; read from the page, so it works while a modal dialog is open. */
export async function editorGroups(name: string): Promise<EditorTab[][]> {
  return evaluate<EditorTab[][]>(
    name,
    `[...document.querySelectorAll('.editor-group-container')].map(group => [...group.querySelectorAll('.tabs-container .tab')].map(tab => ({
      label: tab.querySelector('.label-name')?.textContent ?? '',
      active: tab.classList.contains('active'),
      preview: tab.querySelector('.monaco-icon-label')?.classList.contains('italic') ?? false,
      dirty: tab.classList.contains('dirty'),
    })))`,
  );
}

/** The full names the tabs of window `name` carry as their `aria-label` and as their tooltip, in the order shown. */
export async function editorTabNames(name: string): Promise<string[][]> {
  return evaluate<string[][]>(
    name,
    `[...document.querySelectorAll('.editor-group-container .tabs-container .tab')].map(tab => [tab.getAttribute('aria-label') ?? '', tab.getAttribute('title') ?? '', tab.querySelector('.monaco-icon-label')?.getAttribute('title') ?? ''])`,
  );
}

/** The tab labels of each editor group of window `name`, the groups in the order shown. */
export async function editorGroupLabels(name: string): Promise<string[][]> {
  return (await editorGroups(name)).map(group =>
    group.map(entry => entry.label),
  );
}

/** The index of the editor group of window `name` that has the focus, in the order the groups are shown, or `undefined` when none is. */
export async function focusedEditorGroup(
  name: string,
): Promise<number | undefined> {
  const found = await evaluate<number>(
    name,
    `[...document.querySelectorAll('.editor-group-container')].findIndex(group => group.classList.contains('active'))`,
  );
  return found === -1 ? undefined : found;
}

/** The editor tabs of window `name`, in the order shown; read from the page, so it works while a modal dialog is open. */
export async function editorTabs(name: string): Promise<EditorTab[]> {
  return (await editorGroups(name)).flat();
}

/** Whether the keyboard focus of window `name` is inside the Output panel. */
export async function outputPanelFocused(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    'document.activeElement?.closest(\'[id="workbench.panel.output"]\') != null',
  );
}

/** Whether the keyboard focus of window `name` is inside a text editor. */
export async function editorHasFocus(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    "document.activeElement?.closest('.monaco-editor') != null",
  );
}

/** One scope tab of the Settings editor: its label and whether it is the selected one. */
export interface SettingsTab {
  label: string;
  selected: boolean;
}

/**
 * Selects the Settings editor's scope tab labelled exactly `label` in window `name`, as a click on its label does. It
 * fails naming the tabs found when there is no such tab.
 */
export async function settingsTab(name: string, label: string): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
  const root = document.querySelector('.settings-editor');
  const tabs = [...(root?.querySelectorAll('*') ?? [])].filter(each => each.children.length === 0 && /^(User|Remote \\[.*\\]|Workspace)$/.test((each.textContent ?? '').trim()) && each.closest('.settings-header') !== null);
  const wanted = tabs.filter(each => (each.textContent ?? '').trim() === ${JSON.stringify(label)});
  if (wanted.length !== 1) {
    return 'no ' + ${JSON.stringify(label)} + ' tab among ' + JSON.stringify(tabs.map(each => (each.textContent ?? '').trim()));
  }
  (wanted[0].closest('.action-item, [role="tab"]') ?? wanted[0]).dispatchEvent(
    new MouseEvent('click', {bubbles: true}),
  );
  return null;
})()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** The scope tabs of the Settings editor open in window `name`, in the order shown. */
export async function settingsTabs(name: string): Promise<SettingsTab[]> {
  return evaluate<SettingsTab[]>(
    name,
    `(() => {
      const root = document.querySelector('.settings-editor');
      const wanted = [...(root?.querySelectorAll('*') ?? [])].filter(each => each.children.length === 0 && /^(User|Remote \\[.*\\]|Workspace)$/.test((each.textContent ?? '').trim()) && each.closest('.settings-header') !== null);
      return wanted.map(each => {
        const holder = each.closest('.action-item, [role="tab"]') ?? each;
        const classes = holder.className + ' ' + each.className;
        return {
          label: (each.textContent ?? '').trim(),
          selected: /checked|selected|active/.test(classes) || holder.getAttribute('aria-selected') === 'true' || holder.getAttribute('aria-checked') === 'true',
        };
      });
    })()`,
  );
}

/** Whether the status bar of window `name` has an item whose DOM id is `itemId`. */
export async function hasStatusItem(
  name: string,
  itemId: string,
): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `document.getElementById(${JSON.stringify(itemId)}) !== null`,
  );
}

/** The text of the status bar of window `name`, item by item as the bar shows them. */
export async function statusBarContents(name: string): Promise<string> {
  return evaluate<string>(
    name,
    "document.querySelector('.part.statusbar')?.innerText ?? ''",
  );
}

/** The text the Output panel of window `name` shows now: the lines of the channel it has open. */
export async function outputPanelText(name: string): Promise<string> {
  return evaluate<string>(
    name,
    "document.querySelector('.part.panel .view-lines')?.innerText ?? ''",
  );
}

/** The text of the window `name`'s page, as a reader sees it: the editors, the views and the status bar. */
export async function pageText(name: string): Promise<string> {
  return evaluate<string>(name, 'document.body.innerText');
}

/**
 * Clicks the button of an editor of window `name` whose text is exactly `label`: a button of an editor's page, which
 * `answerDialog` does not reach since that one is a dialog's. It fails naming what it found.
 */
export async function clickButton(name: string, label: string): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
      const buttons = [...document.querySelectorAll('.editor-instance .monaco-button')];
      const button = buttons.find(each => each.textContent?.trim() === ${JSON.stringify(label)});
      if (button === undefined) {
        return 'no button ' + ${JSON.stringify(JSON.stringify(label))} + ' among ' + JSON.stringify(buttons.map(each => each.textContent));
      }
      button.click();
      return null;
    })()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** The input of the in-window folder dialog (`files.simpleDialog.enable`) in the page, or `null` when none is open. */
const FOLDER_DIALOG_INPUT =
  'document.querySelector(\'.quick-input-widget:not([style*="display: none"]) input.input\')';

/** Whether the in-window folder dialog is open in window `name`. */
export async function folderDialogOpen(name: string): Promise<boolean> {
  return evaluate<boolean>(name, `${FOLDER_DIALOG_INPUT} !== null`);
}

/** What the in-window folder dialog of a window shows: its input, buttons, rows and focus. */
export interface FolderDialogFacts {
  placeholder: string;
  value: string;
  buttons: string[];
  titleButtons: string[];
  rows: string[];
  inputFocused: boolean;
  focusedRow: string | null;
}

/** What the in-window folder dialog of window `name` shows now. */
export async function folderDialogFacts(
  name: string,
): Promise<FolderDialogFacts> {
  return evaluate<FolderDialogFacts>(
    name,
    `(() => {
      const input = ${FOLDER_DIALOG_INPUT};
      const widget = input.closest('.quick-input-widget');
      const rows = [...widget.querySelectorAll('.quick-input-list .monaco-list-row')];
      const focused = rows.find(each => each.classList.contains('focused'));
      return {
        placeholder: input.getAttribute('placeholder') ?? '',
        value: input.value,
        buttons: [...widget.querySelectorAll('.quick-input-action .monaco-button')].filter(each => each.getBoundingClientRect().width > 0).map(each => each.textContent.trim()),
        titleButtons: [...widget.querySelectorAll('.quick-input-titlebar .action-label')].map(each => each.getAttribute('aria-label') ?? each.getAttribute('title') ?? ''),
        rows: rows.map(each => each.querySelector('.label-name')?.textContent ?? each.textContent.trim()),
        inputFocused: document.activeElement === input,
        focusedRow: focused === undefined ? null : (focused.querySelector('.label-name')?.textContent ?? focused.textContent.trim()),
      };
    })()`,
  );
}

/** What a folder dialog reads: whether it is open, its input's value and its first rows. */
export interface FolderDialogReading {
  open: boolean;
  value: string;
  rows: string[];
}

/** How long a key waits for the folder dialog to close before it is pressed again, and how often the dialog is read. */
const REPRESS_MILLISECONDS = 2000;
const CLOSE_CHECK_MILLISECONDS = 200;

/** How long a folder dialog reading looks for the window's page. */
const PAGE_LOOKUP_MILLISECONDS = 1500;

/** The folder dialog of the page as a {@link FolderDialogReading}: another pick in the same widget reads as closed. */
const FOLDER_DIALOG_READING = `(() => {
  const input = ${FOLDER_DIALOG_INPUT};
  if (input === null || input.getAttribute('placeholder') !== 'Folder path') {
    return {open: false, value: '', rows: []};
  }
  const rows = [...input.closest('.quick-input-widget').querySelectorAll('.quick-input-list .monaco-list-row')];
  return {
    open: true,
    value: input.value,
    rows: rows.slice(0, 3).map(each => each.querySelector('.label-name')?.textContent ?? each.textContent.trim()),
  };
})()`;

/** What a wait for a folder dialog to show a typed path has seen so far: since when it has held the path without listing the folder, and whether the path was typed again with a closing slash. */
export interface FolderDialogWait {
  waitingSince?: number | undefined;
  slashed: boolean;
}

/** How long the dialog holds the typed path without listing the folder before the path is typed again with a closing slash. */
const SLASH_AFTER_MILLISECONDS = 2000;

/**
 * What the wait for a folder dialog to show `typed` does with `reading` taken at `now`: `'shown'` when the input holds the
 * path (a closing slash aside) and the list is the folder's own, the text `typed` again when the input does not hold it (the dialog
 * fills it with its own folder once its first listing is in, which can come after the typing), the path with a closing slash
 * once, after {@link SLASH_AFTER_MILLISECONDS}, when the input holds it and the list stays the parent's, as it does for a
 * name that is not a folder (about one dialog in a hundred, measured on a folder that exists: the same text typed again
 * changes nothing for the dialog, a closing slash makes it list the folder), and nothing otherwise. The input is then
 * `typed/`, which the dialog takes for the same folder. For a `file` the slash would name a folder that does not exist,
 * so a path the input holds for that long with the parent's list is `'shown'`: the parent's list is a file's own.
 */
export function retypingOf(
  typed: string,
  reading: FolderDialogReading,
  wait: FolderDialogWait,
  now: number,
  file = false,
): 'shown' | {text: string} | undefined {
  if (reading.value.replace(/\/$/, '') !== typed.replace(/\/$/, '')) {
    wait.waitingSince = undefined;
    return {text: typed};
  }
  if (reading.rows[0] === '..') {
    return 'shown';
  }
  wait.waitingSince ??= now;
  if (file) {
    return now - wait.waitingSince > SLASH_AFTER_MILLISECONDS
      ? 'shown'
      : undefined;
  }
  if (
    !wait.slashed &&
    !typed.endsWith('/') &&
    now - wait.waitingSince > SLASH_AFTER_MILLISECONDS
  ) {
    wait.slashed = true;
    return {text: `${typed}/`};
  }
  return undefined;
}

/** Reads until the dialog is closed, for at most {@link REPRESS_MILLISECONDS}, and gives the last reading. */
async function closedWithin(
  read: () => Promise<FolderDialogReading>,
  pause: (milliseconds: number) => Promise<void>,
): Promise<FolderDialogReading> {
  let reading = await read();
  for (
    let waited = 0;
    reading.open && waited < REPRESS_MILLISECONDS;
    waited += CLOSE_CHECK_MILLISECONDS
  ) {
    await pause(CLOSE_CHECK_MILLISECONDS);
    reading = await read();
  }
  return reading;
}

/**
 * Presses a key in a folder dialog and waits for the dialog to close. A key the dialog still has open after
 * {@link REPRESS_MILLISECONDS} with the value it had at the press is pressed again, `retries` times at most; a changed
 * value means the dialog is acting on the key, so it only waits. It fails naming the dialog's value and first rows.
 */
export async function pressUntilClosed(
  press: () => Promise<void>,
  read: () => Promise<FolderDialogReading>,
  retries: number,
  pause: (milliseconds: number) => Promise<void>,
): Promise<void> {
  let pressedAt = (await read()).value;
  let last: FolderDialogReading = {open: true, value: pressedAt, rows: []};
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt === 0 || last.value === pressedAt) {
      await press();
    } else {
      pressedAt = last.value;
    }
    last = await closedWithin(read, pause);
    if (!last.open) {
      return;
    }
  }
  throw new Error(
    `the folder dialog is still open after ${String(retries + 1)} waits: it reads ${JSON.stringify(last.value)} and lists ${JSON.stringify(last.rows)}`,
  );
}

/**
 * Has window `name`'s in-window folder dialog take `key` (`Enter` or `Escape`), with `typed` in its input first when
 * given; with no key it only types. It waits for the dialog to open, and fails when none does. With `waiting`, a typed
 * value is waited for before the key (the input reads it and the list shows `..`), and the dialog is waited on to close
 * after it, with `retries` more presses of a key it did not take.
 */
async function keyInFolderDialog(
  name: string,
  key: 'Enter' | 'Escape' | undefined,
  typed?: string,
  waiting?: {retries: number; file?: boolean},
): Promise<void> {
  await settled(
    () => `the folder dialog of window ${name}`,
    async () => ((await folderDialogOpen(name)) ? true : undefined),
  );
  /**
   * Focuses the dialog's input and, when `text` is given, sets its value as a user's typing would; false when the input
   * is not in the page now. The check and the focus are one evaluate: an input that the page replaced between two of
   * them was found and gone, as `Cannot read properties of null (reading 'focus')`.
   */
  function typeInto(text: string | undefined = typed): Promise<boolean> {
    return evaluate<boolean>(
      name,
      `(() => {
      const input = ${FOLDER_DIALOG_INPUT};
      if (input === null) {
        return false;
      }
      input.focus();
      if (${JSON.stringify(text ?? null)} !== null) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(text ?? '')});
        input.dispatchEvent(new Event('input', {bubbles: true}));
      }
      return true;
    })()`,
    );
  }
  await settled(
    () => `the input of the folder dialog of window ${name} to take focus`,
    async () => ((await typeInto()) ? true : undefined),
  );
  // A key the dialog took can take the window to the folder, and then no page has its name: that reads as closed.
  async function read(): Promise<FolderDialogReading> {
    const address = await pageOf(name, PAGE_LOOKUP_MILLISECONDS).catch(
      () => undefined,
    );
    return address === undefined
      ? {open: false, value: '', rows: []}
      : evaluateAt<FolderDialogReading>(
          address,
          `window ${name}`,
          FOLDER_DIALOG_READING,
        );
  }
  if (waiting !== undefined && typed !== undefined) {
    let lastReading: FolderDialogReading | undefined;
    const wait: FolderDialogWait = {slashed: false};
    await settled(
      () =>
        `the folder dialog of window ${name} to show ${typed}${wait.slashed ? ' (typed again with a closing slash)' : ''}; it last read ${JSON.stringify(lastReading)}`,
      async () => {
        lastReading = await read();
        const next = retypingOf(
          typed,
          lastReading,
          wait,
          Date.now(),
          waiting.file === true,
        );
        if (next === 'shown') {
          return true;
        }
        if (next !== undefined) {
          await typeInto(next.text);
        }
        return undefined;
      },
    );
  }
  if (key === undefined) {
    return;
  }
  const pressed = key;
  async function press(): Promise<void> {
    await pressKey(await pageOf(name), name, pressed);
  }
  if (waiting === undefined) {
    await press();
    return;
  }
  await pressUntilClosed(
    press,
    read,
    waiting.retries,
    milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  );
}

/**
 * One key as the protocol's `Input.dispatchKeyEvent` takes it; `text` is what its key down inserts, when the key types
 * one, and `modifiers` the held modifier keys (2 is Control).
 */
interface KeyStroke {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  nativeVirtualKeyCode: number;
  text?: string;
  modifiers?: number;
}

/** Sends `stroke` to the page at protocol address `address`, with its key down and up. */
async function pressStroke(
  address: string,
  owner: string,
  stroke: KeyStroke,
): Promise<void> {
  await dispatchAt(
    address,
    owner,
    ['keyDown', 'keyUp'].map(type => ({
      method: 'Input.dispatchKeyEvent',
      params: {
        type,
        ...stroke,
        ...(type === 'keyDown' && stroke.text !== undefined
          ? {text: stroke.text}
          : {}),
      },
    })),
  );
}

/** Clicks, with the mouse, the row of the open quick pick in window `name` whose label is `label`. */
export async function clickQuickPickRow(
  name: string,
  label: string,
): Promise<void> {
  const point = await evaluate<{x: number; y: number} | null>(
    name,
    `(() => {
      const row = [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row')].find(each => each.querySelector('.label-name')?.textContent === ${JSON.stringify(label)});
      if (row === undefined) {
        return null;
      }
      const box = row.getBoundingClientRect();
      return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    })()`,
  );
  if (point === null) {
    throw new Error(
      `window ${name}: no quick pick row ${JSON.stringify(label)}`,
    );
  }
  await dispatchAt(
    await pageOf(name),
    name,
    ['mousePressed', 'mouseReleased'].map(type => ({
      method: 'Input.dispatchMouseEvent',
      params: {type, ...point, button: 'left', clickCount: 1},
    })),
  );
}

/** The protocol virtual key codes of the keys the helpers press. */
const VIRTUAL_KEY_CODES: Record<
  | 'Enter'
  | 'Escape'
  | 'Backspace'
  | 'Delete'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'Home'
  | 'End'
  | 'PageUp'
  | 'PageDown',
  number
> = {
  ArrowUp: 38,
  ArrowDown: 40,
  Home: 36,
  // eslint-disable-next-line id-length -- the name of the key
  End: 35,
  PageUp: 33,
  PageDown: 34,
  Enter: 13,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
};

/** A row of a virtualized list as its ARIA attributes give it: its label, its place among its siblings and their number. */
export interface ListRowReading {
  label: string;
  position: number;
  size: number;
}

/** The keys that move the focus of a list. */
export type ListKey =
  'Home' | 'End' | 'PageUp' | 'PageDown' | 'ArrowUp' | 'ArrowDown';

/**
 * The key that brings the focus of a list nearer to the row at `wanted` (1-based) among `size` siblings, from the
 * row at `current` (0 when the focus is on no row of that set). `page` is the number of rows the list shows at once,
 * so a page key never passes the row.
 */
export function nextListKey(
  current: number,
  wanted: number,
  size: number,
  page: number,
): ListKey {
  if (wanted === size) {
    return 'End';
  }
  if (wanted === 1 && current > 1) {
    return 'Home';
  }
  if (current < wanted) {
    return wanted - current >= page ? 'PageDown' : 'ArrowDown';
  }
  return current - wanted >= page ? 'PageUp' : 'ArrowUp';
}

/** Where a list is read: the page-side statement that focuses it, and the expression of its focused row. */
interface ListAccess {
  focus: string;
  /** An object with `label`, `position`, `size`, `level` of the focused row and `rendered`, the rows drawn. */
  focused: string;
}

/** What the walk needs of a list: the reading of its focused row, a key press, and the wait for the page to draw. */
export interface ListWalkPorts {
  read(): Promise<FocusedRow>;
  press(key: ListKey): Promise<void>;
  pause(): Promise<void>;
}

/** What the page says of a list's focused row. */
export interface FocusedRow {
  label: string;
  position: number;
  size: number;
  level: number | null;
  rendered: number;
}

/**
 * The row at 1-based `position` among the siblings of `level` (any row, for a flat list), reached by the keyboard alone:
 * `Home`, `End`, the page keys and the arrows, reading only the focused row's label and its `aria-posinset` and
 * `aria-setsize`. `End` reaches the last row of the whole list, so the set must end the list. Fails, naming the last
 * row it reached, when the focus doesn't arrive within a bound of key presses, set once when the focus first enters
 * the set.
 */
export async function walkToPosition(
  ports: ListWalkPorts,
  position: number,
  level: number | undefined,
): Promise<ListRowReading> {
  // Until a row of the set is reached its size is unknown, and the walk may take only a few steps to reach it.
  let size = 0;
  let bound = LIST_ENTRY_PRESSES;
  let last = '';
  for (let presses = 0; presses <= bound; presses += 1) {
    const reading = await ports.read();
    const inSet = level === undefined || reading.level === level;
    const current = inSet ? reading.position : 0;
    last = `${JSON.stringify(reading.label)} at ${String(current)} of ${String(reading.size)}`;
    if (inSet && current === position) {
      return {label: reading.label, position: current, size: reading.size};
    }
    const page = Math.max(1, reading.rendered);
    if (inSet && size === 0) {
      size = reading.size;
      bound = presses + Math.ceil(size / page) + 20;
    }
    await ports.press(
      size === 0 ? 'ArrowDown' : nextListKey(current, position, size, page),
    );
    await ports.pause();
  }
  throw new Error(
    `the list did not reach position ${String(position)}; the focus is on ${last}`,
  );
}

/** The walk over the list that `access` reaches in window `name`. */
async function rowAtPosition(
  name: string,
  access: ListAccess,
  position: number,
  level: number | undefined,
): Promise<ListRowReading> {
  await evaluate<null>(name, `(() => { ${access.focus}; return null; })()`);
  const address = await pageOf(name);
  try {
    return await walkToPosition(
      {
        read: () => evaluate<FocusedRow>(name, access.focused),
        press: key => pressKey(address, name, key),
        pause: () =>
          new Promise(resolve => {
            setTimeout(resolve, LIST_KEY_PAUSE);
          }),
      },
      position,
      level,
    );
  } catch (caught) {
    throw new Error(`window ${name}: ${String(caught)}`, {cause: caught});
  }
}

/** How many presses the walk may take to get its focus into the set of rows it looks for. */
const LIST_ENTRY_PRESSES = 10;

/** How long the page has to draw the row a key moved the focus to. */
const LIST_KEY_PAUSE = 150;

/** The page-side reading of the focused row of the list `list`, a selector's element. */
function focusedRowExpression(listElement: string): string {
  return `(() => {
    const list = ${listElement};
    const row = list?.querySelector('.monaco-list-row.focused');
    const rendered = list?.querySelectorAll('.monaco-list-row').length ?? 0;
    if (row === null || row === undefined) {
      return {label: '', position: 0, size: 0, level: null, rendered};
    }
    const level = row.getAttribute('aria-level');
    return {
      label: row.querySelector('.label-name')?.textContent ?? '',
      position: Number(row.getAttribute('aria-posinset')),
      size: Number(row.getAttribute('aria-setsize')),
      level: level === null ? null : Number(level),
      rendered,
    };
  })()`;
}

/**
 * The row at 1-based `position` among the rows of tree level `level` (the hosts under the SSH group, by default) of
 * view `viewName` in window `name`, reached by the keyboard alone; the rows of that level must end the list, since `End`
 * goes to the last row of the whole list. Nothing is restored: the focus stays on the row.
 */
export function viewRowAt(
  name: string,
  viewName: string,
  position: number,
  level = 2,
): Promise<ListRowReading> {
  const list = `${paneExpression(viewName)}?.querySelector('.monaco-list')`;
  return rowAtPosition(
    name,
    {focus: `${list}?.focus()`, focused: focusedRowExpression(list)},
    position,
    level,
  );
}

/**
 * The row at 1-based `position` of the quick pick open in window `name`, reached by the keyboard alone, with the
 * input keeping its text. Nothing is restored: the focus stays on the row.
 */
export function quickPickRowAt(
  name: string,
  position: number,
): Promise<ListRowReading> {
  const list = `document.querySelector('${QUICK_WIDGET} .quick-input-list .monaco-list')`;
  return rowAtPosition(
    name,
    {focus: `${list}?.focus()`, focused: focusedRowExpression(list)},
    position,
    undefined,
  );
}

/** Presses `key` in the page at protocol address `address`, as the keyboard does, with its key down and up. */
async function pressKey(
  address: string,
  owner: string,
  key: keyof typeof VIRTUAL_KEY_CODES,
): Promise<void> {
  await pressStroke(address, owner, {
    key,
    code: key,
    windowsVirtualKeyCode: VIRTUAL_KEY_CODES[key],
    nativeVirtualKeyCode: VIRTUAL_KEY_CODES[key],
    ...(key === 'Enter' ? {text: '\r'} : {}),
  });
}

/** The key that types the printable `character`, as the protocol takes it. */
function characterStroke(character: string): KeyStroke {
  const upper = character.toUpperCase();
  const virtualKeyCode =
    (upper >= 'A' && upper <= 'Z') || (character >= '0' && character <= '9')
      ? upper.charCodeAt(0)
      : 0;
  return {
    key: character,
    code:
      upper >= 'A' && upper <= 'Z'
        ? `Key${upper}`
        : character >= '0' && character <= '9'
          ? `Digit${character}`
          : character,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    text: character,
  };
}

/** Presses the printable `character` in the page at protocol address `address`, as the keyboard does. */
async function pressCharacter(
  address: string,
  owner: string,
  character: string,
): Promise<void> {
  await pressStroke(address, owner, characterStroke(character));
}

/** Types `text` into window `name`, as the keyboard does, a character at a time, into whatever of the page has the focus. */
export async function typeInFocus(name: string, text: string): Promise<void> {
  const address = await pageOf(name);
  for (const character of text) {
    await pressCharacter(address, name, character);
  }
}

/** The modifier bits of the protocol's key events. */
const ALT_BIT = 1;
const ALT_AND_CONTROL = 3;

/** The key events' fields of the characters that are not letters, which the keys press by their name. */
const NAMED_KEYS: Readonly<Record<string, {code: string; keyCode: number}>> = {
  '-': {code: 'Minus', keyCode: 189},
};

/** Presses Ctrl+Alt+`character` in window `name`, as the keyboard does, so that a keybinding on it runs its command. */
export async function pressControlAlt(
  name: string,
  character: string,
): Promise<void> {
  const upper = character.toUpperCase();
  const named = NAMED_KEYS[character];
  await pressStroke(await pageOf(name), name, {
    key: character,
    code: named?.code ?? `Key${upper}`,
    windowsVirtualKeyCode: named?.keyCode ?? upper.charCodeAt(0),
    nativeVirtualKeyCode: named?.keyCode ?? upper.charCodeAt(0),
    modifiers: ALT_AND_CONTROL,
  });
}

/** The modifier bit of Shift in the protocol's key events. */
const SHIFT = 8;

/** Presses the Space key in window `name`, as the keyboard does. */
export async function pressSpace(name: string): Promise<void> {
  await pressStroke(await pageOf(name), name, {
    key: ' ',
    code: 'Space',
    windowsVirtualKeyCode: 32,
    nativeVirtualKeyCode: 32,
  });
}

/** Presses Shift+ArrowDown or Shift+ArrowUp in window `name`, as the keyboard does. */
export async function pressShiftArrow(
  name: string,
  arrow: 'ArrowDown' | 'ArrowUp',
): Promise<void> {
  await pressStroke(await pageOf(name), name, {
    key: arrow,
    code: arrow,
    windowsVirtualKeyCode: VIRTUAL_KEY_CODES[arrow],
    nativeVirtualKeyCode: VIRTUAL_KEY_CODES[arrow],
    modifiers: SHIFT,
  });
}

/**
 * Presses Ctrl+Alt+F`number` in window `name`, as the keyboard does, so that a user keybinding on it runs its
 * command.
 */
export async function pressControlAltF(
  name: string,
  number: number,
): Promise<void> {
  const key = `F${String(number)}`;
  await pressStroke(await pageOf(name), name, {
    key,
    code: key,
    windowsVirtualKeyCode: 111 + number,
    nativeVirtualKeyCode: 111 + number,
    modifiers: ALT_AND_CONTROL,
  });
}

/** The protocol virtual key code of F10. */
const F10_KEY_CODE = 121;

/**
 * The labels of the context menu that Shift+F10 opens on the row `rowLabel` of view `viewName` in window `name`, in
 * order, once a click has put the focus on the row; none when it opens no menu. The menu is closed again.
 */
export async function rowContextMenuByKey(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<string[]> {
  await clickRowLabel(name, viewName, rowLabel);
  const labels = await menuByKey(name);
  await pressEscape(name);
  return labels;
}

/** The labels of the context menu that Shift+F10 opens in window `name` on the row that has the focus, in order; none when it opens no menu. It stays open. */
async function menuByKey(name: string): Promise<string[]> {
  let labels: string[] = [];
  // The first menu of a window may not be drawn within the first wait, so the key is pressed again.
  for (let again = 0; labels.length === 0 && again < 3; again += 1) {
    await pressStroke(await pageOf(name), name, {
      key: 'F10',
      code: 'F10',
      windowsVirtualKeyCode: F10_KEY_CODE,
      nativeVirtualKeyCode: F10_KEY_CODE,
      modifiers: SHIFT,
    });
    await new Promise(resolve => setTimeout(resolve, 1200));
    labels = await evaluate<string[]>(
      name,
      `[...document.querySelectorAll('.context-view .monaco-menu .action-label')].map(label => label.textContent ?? '')`,
    );
  }
  return labels;
}

/**
 * Opens the context menu on the row that has the focus in window `name` with Shift+F10, whatever rows are selected, and
 * clicks its item `itemLabel`; it fails naming the items the menu offered when it has none such.
 */
export async function focusedRowMenuAction(
  name: string,
  itemLabel: string,
): Promise<void> {
  const offered = await menuByKey(name);
  if (!offered.includes(itemLabel)) {
    const focus = await evaluate<string>(
      name,
      `(document.activeElement?.className ?? '') + ' | selected rows ' + document.querySelectorAll('.monaco-list-row.selected').length + ' | focused rows ' + document.querySelectorAll('.monaco-list-row.focused').length`,
    );
    await pressEscape(name);
    throw new Error(
      `window ${name}: no item ${JSON.stringify(itemLabel)} among ${JSON.stringify(offered)} in the menu of the focused row; focus ${focus}`,
    );
  }
  await evaluate<boolean>(
    name,
    `(() => {
      const item = [...document.querySelectorAll('.context-view .monaco-menu .action-label')].find(label => label.textContent === ${JSON.stringify(itemLabel)});
      for (const type of ['mousedown', 'mouseup', 'click']) {
        (item?.closest('li') ?? item)?.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true, button: 0}));
      }
      return item !== undefined;
    })()`,
  );
}

/**
 * Gives the row `rowLabel` of view `viewName` in window `name` the keyboard focus by the keys alone: the list is
 * focused, then Down is pressed until the focused row is the one; it fails naming the row it stopped on.
 */
export async function focusRowByKeys(
  name: string,
  viewName: string,
  rowLabel: string,
): Promise<void> {
  await evaluate<null>(
    name,
    `(() => { ${paneExpression(viewName)}?.querySelector('.monaco-list')?.focus(); return null; })()`,
  );
  const address = await pageOf(name);
  let focused = '';
  for (let presses = 0; presses < 40; presses += 1) {
    focused = await evaluate<string>(
      name,
      `(() => {
        const pane = ${paneExpression(viewName)};
        return pane?.querySelector('.monaco-list-row.focused .label-name')?.textContent ?? '';
      })()`,
    );
    if (focused === rowLabel) {
      return;
    }
    await pressKey(address, name, 'ArrowDown');
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(
    `window ${name}, view ${viewName}: the keys never gave the focus to row ${JSON.stringify(rowLabel)}; it stopped on ${JSON.stringify(focused)}`,
  );
}

/** The label of the activity bar item that is checked in window `name`, the side bar in front; empty when none is. */
export async function activeSideBar(name: string): Promise<string> {
  return evaluate<string>(
    name,
    `document.querySelector('.activitybar .action-item.checked .action-label')?.getAttribute('aria-label') ?? ''`,
  );
}

/** The labels of every activity bar item in window `name`, in order. */
export async function activityBarLabels(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.activitybar .action-item .action-label')].map(each => each.getAttribute('aria-label') ?? '')`,
  );
}

/** Types `folder` into window `name`'s folder dialog and confirms it, as Enter does with no item focused. */
export function answerFolderDialog(
  name: string,
  folder: string,
): Promise<void> {
  return keyInFolderDialog(name, 'Enter', folder, {retries: 3});
}

/**
 * Types the path of the file `file` into window `name`'s dialog and confirms it, as Enter does with no item focused. The
 * path is never typed again with a closing slash, which would name a folder that does not exist.
 */
export function answerFileDialog(name: string, file: string): Promise<void> {
  return keyInFolderDialog(name, 'Enter', file, {retries: 3, file: true});
}

/** Closes window `name`'s folder dialog with Escape. */
export function cancelFolderDialog(name: string): Promise<void> {
  return keyInFolderDialog(name, 'Escape', undefined, {retries: 1});
}

/** The page's terminal text rows: the one terminal of the launches these helpers serve, xterm's visible rows. */
const TERMINAL_ROWS = "document.querySelector('.xterm-rows')";

/** Whether window `name` has a terminal on its page. */
async function terminalPresent(name: string): Promise<boolean> {
  return evaluate<boolean>(name, `${TERMINAL_ROWS} !== null`);
}

/**
 * The visible text of window `name`'s active terminal, scrolled to its bottom so the cursor's row is in view. xterm
 * renders only the viewport into its rows, so a read at the top misses the prompt the input rows type into; the launch's
 * active terminal is the last of the page's, and its cursor's row is the last once its viewport is scrolled down.
 */
export async function terminalText(name: string): Promise<string> {
  await evaluate<string>(
    name,
    `(() => {
      const viewports = document.querySelectorAll('.xterm-viewport');
      const viewport = viewports[viewports.length - 1];
      if (viewport !== undefined) {
        viewport.scrollTop = viewport.scrollHeight;
      }
      return 'scrolled';
    })()`,
  );
  await new Promise(resolve => setTimeout(resolve, POLL_MILLISECONDS));
  return evaluate<string>(
    name,
    `(() => {
      const rows = document.querySelectorAll('.xterm-rows');
      const target = rows[rows.length - 1];
      return target?.innerText ?? '';
    })()`,
  );
}

/** One row of the active terminal: its text, and the texts of the runs in it that are drawn underlined, as a link is. */
export interface TerminalRow {
  text: string;
  underlined: string[];
}

/** The rows of window `name`'s active terminal that are in view, each with its underlined runs. */
export async function terminalRows(name: string): Promise<TerminalRow[]> {
  return evaluate<TerminalRow[]>(
    name,
    `(() => {
      const containers = document.querySelectorAll('.xterm-rows');
      const rows = [...(containers[containers.length - 1]?.children ?? [])];
      return rows.map(entry => ({
        text: entry.innerText,
        underlined: [...entry.querySelectorAll('span[class*="xterm-underline"]')].map(
          span => span.textContent ?? '',
        ),
      }));
    })()`,
  );
}

/** A run of text in the active terminal, with the number of the palette colour it is drawn in; none for the default. */
export interface TerminalSpan {
  text: string;
  foreground: number | undefined;
}

/** The runs of text of window `name`'s active terminal, in order, each with the palette colour xterm gave its cell. */
export async function terminalSpans(name: string): Promise<TerminalSpan[]> {
  return evaluate<TerminalSpan[]>(
    name,
    `(() => {
      const rows = document.querySelectorAll('.xterm-rows');
      const target = rows[rows.length - 1];
      return [...(target?.querySelectorAll('span') ?? [])].map(span => {
        const colour = /xterm-fg-(\\d+)/.exec(span.className);
        return {
          text: span.textContent ?? '',
          foreground: colour === null ? undefined : Number(colour[1]),
        };
      });
    })()`,
  );
}

/**
 * Gives window `name`'s active terminal the keyboard focus, as a click on it does: once a connect ends, its window's
 * editor holds the focus, and the input rows type into whatever has it.
 */
export async function focusTerminal(name: string): Promise<void> {
  await evaluate<string>(
    name,
    `(() => {
      const terms = document.querySelectorAll('.xterm');
      const term = terms[terms.length - 1];
      if (term === undefined) {
        return 'no-terminal';
      }
      const input = term.querySelector('.xterm-helper-textarea');
      (input ?? term).focus();
      return 'focused';
    })()`,
  );
}

/** Presses Ctrl+C in window `name`, wherever its page has focus, as the keyboard does: a `c` with Control held. */
export async function pressControlC(name: string): Promise<void> {
  await pressStroke(await pageOf(name), name, {
    key: 'c',
    code: 'KeyC',
    windowsVirtualKeyCode: 67,
    nativeVirtualKeyCode: 67,
    modifiers: 2,
    text: '\u0003',
  });
}

/**
 * Types `text` into window `name`, as the keyboard does, wherever its page has focus: a character at a time, `Enter`
 * for a newline, `Backspace` for a DEL, and `Delete` for an ESC (the delete key's stroke begins with it). The callers
 * arrange the focus, which a terminal takes when it opens.
 */
export async function typeInTerminal(
  name: string,
  text: string,
): Promise<void> {
  await settled(
    () => `the terminal of window ${name}`,
    async () => ((await terminalPresent(name)) ? true : undefined),
  );
  const address = await pageOf(name);
  for (const character of text) {
    if (character === '\n') {
      await pressKey(address, name, 'Enter');
    } else if (character === '\x7f') {
      await pressKey(address, name, 'Backspace');
    } else if (character === '\x1b') {
      await pressKey(address, name, 'Delete');
    } else {
      await pressCharacter(address, name, character);
    }
  }
}

/** The title the quick pick open in window `name` shows in its title bar. */
export async function quickPickTitle(name: string): Promise<string> {
  return evaluate<string>(
    name,
    `document.querySelector('${QUICK_WIDGET} .quick-input-title')?.textContent ?? ''`,
  );
}

/** Whether the keyboard focus of window `name` is inside the quick input, as it is for a pick that holds focus. */
export async function quickPickHasFocus(name: string): Promise<boolean> {
  return evaluate<boolean>(
    name,
    `document.querySelector('${QUICK_WIDGET}')?.contains(document.activeElement) ?? false`,
  );
}

/** Presses the Back button of the title bar of the quick pick open in window `name`. */
export async function pressQuickPickBack(name: string): Promise<void> {
  await evaluate<null>(
    name,
    `(() => {
      document.querySelector('${QUICK_WIDGET} .quick-input-titlebar .codicon-quick-input-back').click();
      return null;
    })()`,
  );
}

/** The protocol modifier bit a keybinding's modifier name names, so a chord's data reads as its bits. */
function backModifierBits(
  modifiers: 'ALT' | 'ALT_AND_CONTROL' | 'CONTROL',
): number {
  if (modifiers === 'ALT') {
    return ALT_BIT;
  }
  if (modifiers === 'ALT_AND_CONTROL') {
    return ALT_AND_CONTROL;
  }
  return CONTROL;
}

/**
 * Presses the platform's keybinding of the quick input's Back in window `name`, as the platform forms'
 * `backKeybinding` gives it (card #3484's derivation).
 */
export async function pressQuickPickBackKey(name: string): Promise<void> {
  const binding = backKeybinding();
  await pressStroke(await pageOf(name), name, {
    key: binding.key,
    code: binding.code,
    windowsVirtualKeyCode: binding.windowsVirtualKeyCode,
    nativeVirtualKeyCode: binding.windowsVirtualKeyCode,
    modifiers: backModifierBits(binding.modifiers),
  });
}

/** The rows of the multi-select quick pick open in window `name` with the state of each one's checkbox. */
export async function quickPickChecks(
  name: string,
): Promise<Array<{label: string; checked: boolean}>> {
  return evaluate<Array<{label: string; checked: boolean}>>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row[role=checkbox]')].map(row => ({
      label: row.getAttribute('aria-label') ?? '',
      checked: row.getAttribute('aria-checked') === 'true',
    }))`,
  );
}

/**
 * Clicks the checkbox of the row labelled `label` of the multi-select quick pick open in window `name`. A row the
 * virtualized list has not drawn is revealed by the pick's arrow key, as `allQuickPickRows` reveals them, so a list
 * of two-line rows, which draws fewer of them, meets the same call.
 */
export async function toggleQuickPickRow(
  name: string,
  label: string,
): Promise<void> {
  await evaluate<null>(
    name,
    `{(async () => {
      const list = document.querySelector('${QUICK_WIDGET} .quick-input-list .monaco-list');
      const rowOf = () => [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-list .monaco-list-row[role=checkbox]')].find(each => each.querySelector('.label-name')?.textContent === ${JSON.stringify(label)});
      const focusOf = () => list.querySelector('.monaco-list-row.focused')?.getAttribute('aria-posinset') ?? null;
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const setSize = Number(list.querySelector('.monaco-list-row')?.getAttribute('aria-setsize') ?? 0);
      for (let guard = 0; rowOf() === undefined && guard < setSize + 20; guard += 1) {
        const before = focusOf();
        list.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, which: 40, bubbles: true, cancelable: true}));
        for (let tick = 0; tick < 40 && focusOf() === before; tick += 1) {
          await wait(16);
        }
        await wait(16);
      }
      rowOf().querySelector('.monaco-custom-toggle').click();
      return null;
    })()}`,
    LONG_READ_MILLISECONDS,
  );
}

/** What the chrome of the multi-select quick pick open in window `name` shows besides its rows: the counter and whether it has an OK button. */
export async function quickPickChrome(
  name: string,
): Promise<{counter: string; okShown: boolean}> {
  return evaluate<{counter: string; okShown: boolean}>(
    name,
    `(() => {
      const widget = document.querySelector('${QUICK_WIDGET}');
      const ok = widget?.querySelector('.quick-input-action .monaco-button');
      return {
        counter: widget?.querySelector('.quick-input-count')?.textContent?.trim() ?? '',
        okShown: ok !== null && ok !== undefined && ok.getBoundingClientRect().width > 0,
      };
    })()`,
  );
}

/** The labels of the footer buttons of the multi-select quick pick open in window `name`, in the order they are drawn. */
export async function quickPickFooter(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('${QUICK_WIDGET} .quick-input-action .monaco-button')]
      .filter(button => button.getBoundingClientRect().width > 0)
      .map(button => button.textContent ?? '')`,
  );
}

/** Clicks the title-bar button of the quick pick open in window `name` whose tooltip is `tooltip`. */
export async function pressQuickPickTitleButton(
  name: string,
  tooltip: string,
): Promise<void> {
  const pressed = await evaluate<boolean>(
    name,
    `(() => {
      const button = [...document.querySelectorAll('${QUICK_WIDGET} .quick-input-titlebar .action-label')].find(each => (each.getAttribute('aria-label') ?? each.getAttribute('title')) === ${JSON.stringify(tooltip)});
      button?.click();
      return button !== undefined;
    })()`,
  );
  if (!pressed) {
    throw new Error(
      `window ${name}: no title-bar button ${JSON.stringify(tooltip)}`,
    );
  }
}

/** Clicks the OK button of the multi-select quick pick open in window `name`. */
export async function pressQuickPickOk(name: string): Promise<void> {
  await evaluate<null>(
    name,
    `(() => {
      document.querySelector('${QUICK_WIDGET} .quick-input-action .monaco-button').click();
      return null;
    })()`,
  );
}

/** Clicks the button whose text is `text` in the modal dialog open in window `name`; it fails naming the button when none is. */
export async function clickDialogButton(
  name: string,
  text: string,
): Promise<void> {
  const pressed = await evaluate<boolean>(
    name,
    `(() => {
      const button = [...document.querySelectorAll('.monaco-dialog-box .monaco-button')].find(each => (each.textContent ?? '').trim() === ${JSON.stringify(text)});
      button?.click();
      return button !== undefined;
    })()`,
  );
  if (!pressed) {
    throw new Error(`window ${name}: no dialog button ${JSON.stringify(text)}`);
  }
}
/**
 * Clicks the button of the quick input open in window `name` whose text is `label`: a button of the input's own, as
 * the folder dialog's "Show Local". It fails naming the buttons it found.
 */
export async function pressQuickInputButton(
  name: string,
  label: string,
): Promise<void> {
  const missing = await evaluate<string | null>(
    name,
    `(() => {
      const buttons = [...document.querySelectorAll('${QUICK_WIDGET} .monaco-button')];
      const button = buttons.find(each => each.textContent?.trim() === ${JSON.stringify(label)});
      if (button === undefined) {
        return 'no button ' + ${JSON.stringify(JSON.stringify(label))} + ' among ' + JSON.stringify(buttons.map(each => each.textContent));
      }
      button.click();
      return null;
    })()`,
  );
  if (missing !== null) {
    throw new Error(`window ${name}: ${missing}`);
  }
}

/** What the Settings editor shows for one setting. */
export interface SettingRow {
  /** The lines of the row's text, in order: the title with its indicator, then the description. */
  lines: string[];
  /** The state of the checkbox of a boolean setting; undefined for another kind. */
  checked: boolean | undefined;
  /** The tab the list is on: `User`, `Remote`, `Workspace`. */
  section: string;
  /** How many settings the list shows. */
  count: number;
}

/**
 * The first setting the Settings editor of window `name` lists, once a search has put it there; undefined when the
 * editor lists none.
 */
export async function settingRow(
  name: string,
): Promise<SettingRow | undefined> {
  return (
    (await evaluate<SettingRow | null>(
      name,
      `(() => {
        const items = [...document.querySelectorAll('.settings-editor .setting-item-contents')];
        const item = items[0];
        if (item === undefined) {
          return null;
        }
        const box = item.querySelector('[role="checkbox"]');
        return {
          lines: item.innerText.split('\\n').map(line => line.trim()).filter(line => line !== ''),
          checked: box === null ? undefined : box.getAttribute('aria-checked') === 'true',
          section: (document.querySelector('.settings-editor .settings-tabs-widget .action-label.checked')?.textContent ?? '').trim(),
          count: items.length,
        };
      })()`,
    )) ?? undefined
  );
}

/** The value the control of the first setting of the Settings editor of window `name` shows; empty when it shows none. */
export async function settingControlOf(name: string): Promise<string> {
  return (
    (await evaluate<string | null>(
      name,
      `(() => {
        const select = document.querySelector('.settings-editor .setting-item-control select');
        return select === null ? null : (select.selectedOptions[0]?.textContent ?? '');
      })()`,
    )) ?? ''
  );
}

/** The option values of the dropdown of the first setting of the Settings editor of window `name`; empty when its control is no dropdown. */
export async function settingControlOptions(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `(() => {
      const select = document.querySelector('.settings-editor .setting-item-control select');
      if (select === null) {
        return [];
      }
      return [...select.options].map(option => option.value);
    })()`,
  );
}

/** The accessible labels of the terminal tabs of window `name` that carry a warning icon: each names the terminal and core's reason for the mark. */
export async function markedTerminalTabs(name: string): Promise<string[]> {
  return evaluate<string[]>(
    name,
    `[...document.querySelectorAll('.single-terminal-tab, .terminal-tabs-entry')].filter(tab => tab.querySelector('.codicon-warning') !== null).map(tab => tab.getAttribute('aria-label') ?? tab.getAttribute('title') ?? (tab.textContent ?? '').trim())`,
  );
}

/** What the Settings editor shows for one setting: its title and description, and the lines its control holds. */
export interface SettingsItem {
  /** The title of the setting, with the indicator core appends, for example (Applies to all profiles). */
  title: string;
  /** The description below it, as written in the manifest. */
  description: string;
  /** The lines the control holds: the options of a dropdown with the highlighted one's description, or the empty list of a checkbox. */
  control: string[];
}

/** Each setting the Settings editor of window `name` lists, in order; none when it lists no setting. */
export async function settingsItems(name: string): Promise<SettingsItem[]> {
  return evaluate<SettingsItem[]>(
    name,
    `(() => {
      const items = [...document.querySelectorAll('.settings-editor .setting-item')];
      return items.map(item => ({
        title: (item.querySelector('.setting-item-title')?.textContent ?? '').trim(),
        description: (item.querySelector('.setting-item-description')?.textContent ?? '').trim(),
        control: (item.querySelector('.setting-item-control')?.innerText ?? '').split('\\n').map(line => line.trim()).filter(line => line !== ''),
      }));
    })()`,
  );
}

/** Chooses the option `option` in the first dropdown the Settings editor of window `name` lists. */
export async function chooseSettingOption(
  name: string,
  option: string,
): Promise<void> {
  const chosen = await evaluate<boolean>(
    name,
    `(() => {
      const select = document.querySelector('.settings-editor select');
      if (select === null) {
        return false;
      }
      select.value = ${JSON.stringify(option)};
      select.dispatchEvent(new Event('change', {bubbles: true}));
      return true;
    })()`,
  );
  if (!chosen) {
    throw new Error(`window ${name}: the settings editor lists no dropdown`);
  }
}

/** Each option of the enum setting `settingId`'s dropdown in window `name`, as its label and the description its details pane shows when highlighted; the dropdown is closed again with Escape and the setting is left as it was. When the control is a native select whose dropdown the editor draws no DOM for, the options are read from the select itself, with the descriptions it holds; when the editor lists no dropdown, the failure names the items it does list, each with its class and its keys, and the row's control when it has one. */
export async function enumOptionsOf(
  name: string,
  settingId: string,
): Promise<Array<{label: string; description: string}>> {
  const result = await evaluate<{
    options: Array<{label: string; description: string}> | null;
    readout: string;
    control: string;
  }>(name, enumOptionsPageOf(settingId));
  if (result.options === null) {
    throw new Error(
      `window ${name}: the settings editor lists no dropdown for ${JSON.stringify(settingId)}; the items stand ${result.readout}${result.control === '' ? '' : `, and the row's control is ${result.control}`}`,
    );
  }
  return result.options;
}
