import {deepStrictEqual} from 'node:assert';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  listedPagesNow,
  rememberNewPage,
  reopenInContainer,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  dialogOf,
  dialogsOfPages,
  notifications,
  pressEscape,
  quickPickOf,
  rememberPage,
  statusItem,
} from '../windows/renderer.ts';
import {pickedContainerAmong} from '../windows/attach-support.ts';
import {
  composeFolder,
  dockerRun,
  openedCompose,
  removeComposeContainers,
  serviceContainerOf,
} from '../windows/compose-support.ts';
import {
  closeOtherWindows,
  COMPOSE_STOP_WINDOW,
  eventsSince,
  lifecycleEvents,
  type Outcome,
  stayedRunning,
  stoppedWithin,
  watched,
} from './support.ts';

/** The services of the shared project and the windows that connect to it. */
const SERVICES = ['app', 'db'] as const;
const WINDOWS = ['first', 'second'] as const;

/** One window of the shared project: the service it connects to and what its configuration adds. */
type WindowName = (typeof WINDOWS)[number];

/** How long a close is watched when nothing is to stop, in seconds. */
const QUIET_SECONDS = 42;
/** How long a close that stops something is watched, in seconds. */
const STOP_SECONDS = 20;

/**
 * Writes a Compose project `project` whose services all mount both windows' folders, and the two folders
 * `<project>-first` and `<project>-second`, each with a configuration of its own service, and gives the folders.
 */
function sharedProject(
  project: string,
  extra: (service: string) => Readonly<Record<string, unknown>>,
): Record<WindowName, string> {
  const root = path.join(variable('HARNESS_RUN_FOLDER'), project);
  const folders = {
    first: path.join(root, `${project}-first`),
    second: path.join(root, `${project}-second`),
  };
  mkdirSync(root, {recursive: true});
  const mounts = WINDOWS.map(
    window => `      - "${folders[window]}:/workspaces/${project}-${window}"`,
  );
  const labels = [
    '    labels:',
    `      - "remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}"`,
    '      - "remote-oss.acceptance.devcontainer=1"',
  ];
  const composeFile = path.join(root, 'docker-compose.yml');
  writeFileSync(
    composeFile,
    [
      `name: ${project}`,
      'services:',
      ...SERVICES.flatMap(service => [
        `  ${service}:`,
        `    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}`,
        '    command: sleep infinity',
        '    volumes:',
        ...mounts,
        ...labels,
      ]),
      '',
    ].join('\n'),
  );
  WINDOWS.forEach((window, position) => {
    const folder = folders[window];
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        name: `${project}-${window}`,
        dockerComposeFile: path.relative(
          path.join(folder, '.devcontainer'),
          composeFile,
        ),
        service: SERVICES[position],
        workspaceFolder: `/workspaces/${project}-${window}`,
        ...extra(SERVICES[position] ?? 'app'),
      }),
    );
  });
  return folders;
}

/** Whether window `name` still shows a Dev Container indicator and no dialog. */
async function stillConnected(name: string): Promise<boolean> {
  return (
    (await statusItem(name, 'status.host')).text.startsWith('Dev Container') &&
    (await dialogOf(name)) === undefined
  );
}

/** Attaches a new window to the running container `containerId` from the window `local`, and gives its name once it is connected as an attached container. */
async function attachedTo(containerId: string): Promise<string> {
  // The attach window is titled `[]` as `local` is, and an earlier file may have left another page of that title: the
  // attach window's page is the one the editor lists after the pick and did not before it.
  await rememberPage('local');
  const pagesBefore = await listedPagesNow();
  const before = windowNames();
  const containerName = await dockerRun(
    'inspect',
    '--format',
    '{{.Name}}',
    containerId,
  );
  // A pick the picker lists again under the click does not open a window: the pick is made again, up to three times,
  // while no new window has come.
  function opened(): boolean {
    return windowNames().some(name => !before.includes(name));
  }
  for (let attempt = 1; attempt <= 3 && !opened(); attempt += 1) {
    await pickedContainerAmong(containerName);
    await waitFor(
      'the attach window to open',
      () => Promise.resolve(opened()),
      attempt === 3 ? 240_000 : 60_000,
    ).catch(async (caught: unknown) => {
      if (attempt < 3) {
        await pressEscape('local').catch(() => undefined);
        return;
      }
      throw new Error(
        `${caught instanceof Error ? caught.message : String(caught)}; the dialog of local: ${JSON.stringify(await dialogOf('local').catch(() => 'unreadable'))}; its pick: ${JSON.stringify(await quickPickOf('local').catch(() => 'unreadable'))}; its notifications: ${JSON.stringify(await notifications('local').catch(() => 'unreadable'))}; the windows: ${windowNames().join(', ')}`,
        {cause: caught},
      );
    });
  }
  const attached = windowNames().find(name => !before.includes(name)) ?? '';
  await rememberNewPage(attached, pagesBefore);
  await waitFor(
    'the attach window to connect as an attached container',
    async () =>
      (await windowState(attached)).remoteName === 'attached-container',
    240_000,
  );
  return attached;
}

/** What two windows of one project show after they close in an order. */
interface TwoWindows {
  /** After the first close, per service: the outcome of its container over the watch. */
  afterFirst: Outcome[];
  /** Whether the window that stayed open still showed a connection after the first watch. */
  otherConnected: boolean;
  /** After the second close, per service. */
  afterSecond: Outcome[];
  /** The kill, stop, die and start events of each container over the whole run after the first close. */
  events: string[][];
}

/**
 * Opens both windows of project `project` (the second one on a project the first one started), closes the one named
 * `first`, watches the containers for `firstSeconds`, then closes the other and watches for `STOP_SECONDS`.
 */
async function twoWindowsClosed(
  project: string,
  extra: (service: string) => Readonly<Record<string, unknown>>,
  first: WindowName,
  firstSeconds: number,
): Promise<TwoWindows> {
  const folders = sharedProject(project, extra);
  const names = {
    first: await openFolderWindow(folders.first),
    second: await openFolderWindow(folders.second),
  };
  await reopenInContainer(names.first);
  await reopenInContainer(names.second);
  const containers = await Promise.all(
    SERVICES.map(service => serviceContainerOf(project, service)),
  );
  const other = first === 'first' ? 'second' : 'first';
  await closeWindow(names[first]);
  const firstBegan = Date.now();
  const afterFirst = await Promise.all(
    containers.map(containerId =>
      watched(containerId, firstSeconds, firstBegan),
    ),
  );
  const otherConnected = await stillConnected(names[other]);
  await closeWindow(names[other]);
  const secondBegan = Date.now();
  const afterSecond = await Promise.all(
    containers.map(containerId =>
      watched(containerId, STOP_SECONDS, secondBegan),
    ),
  );
  const events = await Promise.all(
    containers.map(async containerId =>
      lifecycleEvents(await eventsSince(containerId, firstBegan)),
    ),
  );
  return {afterFirst, otherConnected, afterSecond, events};
}

/** The outcome at `index`; the rows always have both containers. */
function outcomeAt(outcomes: readonly Outcome[], index: number): Outcome {
  const outcome = outcomes[index];
  if (outcome === undefined) {
    throw new Error(`no container at ${String(index)}`);
  }
  return outcome;
}

describe('what closing one of two windows of a Compose project does (card containers-144)', function () {
  this.timeout(900_000);

  // An earlier file's row may leave a window of its own, whose page is titled `[]` beside `local`'s (card #3741).
  before(closeOtherWindows);

  afterEach(async () => {
    await removeComposeContainers();
  });

  /** Closing `first` stops nothing for 40 seconds and leaves the other window connected; the last close kills everything. */
  async function quietThenKilled(first: WindowName): Promise<void> {
    const result = await twoWindowsClosed(
      `c144-two-${first}`,
      () => ({}),
      first,
      QUIET_SECONDS,
    );
    deepStrictEqual(
      {
        quiet: result.afterFirst.map(stayedRunning),
        otherConnected: result.otherConnected,
        killed: result.afterSecond.map(outcome =>
          stoppedWithin(outcome, 137, COMPOSE_STOP_WINDOW),
        ),
      },
      {quiet: [true, true], otherConnected: true, killed: [true, true]},
    );
  }

  /** With `runServices` of each window naming its own service, each close kills its own container only. */
  async function ownKilled(first: WindowName): Promise<void> {
    const firstIndex = WINDOWS.indexOf(first);
    const otherIndex = 1 - firstIndex;
    const result = await twoWindowsClosed(
      `c144-own-${first}`,
      service => ({runServices: [service]}),
      first,
      STOP_SECONDS,
    );
    deepStrictEqual(
      {
        firstKilled: stoppedWithin(
          outcomeAt(result.afterFirst, firstIndex),
          137,
          COMPOSE_STOP_WINDOW,
        ),
        otherUp: stayedRunning(outcomeAt(result.afterFirst, otherIndex)),
        otherConnected: result.otherConnected,
        otherKilled: stoppedWithin(
          outcomeAt(result.afterSecond, otherIndex),
          137,
          COMPOSE_STOP_WINDOW,
        ),
      },
      {
        firstKilled: true,
        otherUp: true,
        otherConnected: true,
        otherKilled: true,
      },
    );
  }

  /**
   * A dev container window of a Compose project with services `app` (its own) and `db`, and an attach window on the
   * container of `attachedService`: closing the dev container window kills the other service's container 11 to 17 s
   * later, and the attached container stays running and its window connected without a dialog.
   */
  async function attachedClose(
    project: string,
    attachedService: 'app' | 'db',
  ): Promise<void> {
    const opened = await openedCompose(
      composeFolder({name: project, place: 'devcontainer'}),
    );
    const primary = opened.containerId;
    const database = await serviceContainerOf(opened.project, 'db');
    const attachedContainer = attachedService === 'app' ? primary : database;
    const otherContainer = attachedService === 'app' ? database : primary;
    const attached = await attachedTo(attachedContainer);
    await closeWindow(opened.name);
    const began = Date.now();
    const [other, kept] = await Promise.all([
      watched(otherContainer, STOP_SECONDS, began),
      watched(attachedContainer, STOP_SECONDS, began),
    ]);
    // The attach window is told by its agent (its page cannot be told from `local`'s by title), and the dialog the reference shows it, read on every page, must not be up.
    const attachedRemote = (await windowState(attached)).remoteName;
    const dialogs = await dialogsOfPages();
    const connected =
      attachedRemote === 'attached-container' &&
      !dialogs.some(text => text.includes('Cannot reconnect'));
    await closeWindow(attached);
    deepStrictEqual(
      {
        otherKilled: stoppedWithin(other, 137, COMPOSE_STOP_WINDOW),
        attachedStayedUp: stayedRunning(kept),
        attachWindowConnected: connected,
      },
      {otherKilled: true, attachedStayedUp: true, attachWindowConnected: true},
      JSON.stringify([attachedRemote, dialogs]),
    );
  }

  it('F-0417 AC-15 (c144-attach-other): an attach window on db keeps db up and connected, and the close of the dev container window kills app 11 to 17 seconds later', async () =>
    attachedClose('c144-attach-other', 'db'));

  it('F-0417 AC-15 (c144-attach-primary): an attach window on the primary app keeps it up and connected, and the close of the dev container window kills db 11 to 17 seconds later', async () =>
    attachedClose('c144-attach-primary', 'app'));

  it('F-0417 AC-38 (c144-two-first-first): closing the first window stops nothing for 40 seconds and leaves the second window connected, and the last close kills every container 11 to 17 seconds later', () =>
    quietThenKilled('first'));

  it('F-0417 AC-16 (c144-two-second-first): closing the second window stops nothing for 40 seconds and leaves the first window connected, and the last close kills every container 11 to 17 seconds later', () =>
    quietThenKilled('second'));

  it('F-0417 AC-39 (c144-own-first-first): with runServices naming only its own service, closing the first window kills only its container, and the second window’s close kills the other', () =>
    ownKilled('first'));

  it('F-0417 AC-40 (c144-own-second-first): with runServices naming only its own service, closing the second window kills only its container, and the first window’s close kills the other', () =>
    ownKilled('second'));

  it('F-0417 AC-18 (c144-two-none): with shutdownAction none in both configurations no container stops through either close, and Docker shows no kill or stop', async () => {
    const result = await twoWindowsClosed(
      'c144-two-none',
      () => ({shutdownAction: 'none'}),
      'first',
      QUIET_SECONDS,
    );
    deepStrictEqual(
      {
        quiet: result.afterFirst.map(stayedRunning),
        otherConnected: result.otherConnected,
        stillUp: result.afterSecond.map(stayedRunning),
        events: result.events,
      },
      {
        quiet: [true, true],
        otherConnected: true,
        stillUp: [true, true],
        events: [[], []],
      },
    );
  });
});
