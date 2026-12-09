import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {HeldConnection} from '../../src/connect/connector.ts';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import type {DetailsRow} from '../../src/explorer/details-model.ts';
import {
  type DetailsProvider,
  type DetailsView,
  type DetailsViewPorts,
  CHOICE_MILLISECONDS,
  detailsSpecOf,
  showDetails,
  showDetailsWhenRegistered,
} from '../../src/explorer/details-view.ts';
import {REGISTRATION_POLLS} from '../../src/explorer/when-registered.ts';
import {sharedContainerEvents} from '../../src/explorer/targets-events.ts';
import {contextKeys, views} from '../../src/identifiers.generated.ts';
import {fakeEngine, type FakeEngine} from './fake-engine.ts';
import {pendingOf, settled} from './pending.ts';

const RECORDED = readFileSync(
  path.join(
    import.meta.dirname,
    '..',
    'fixtures',
    'docker-inspect-details.json',
  ),
  'utf8',
);

const SHOW_KEY = contextKeys.remoteContainersShowDetails.id;
const CONTAINER = 'a1a1a1a1a1a1';

/** What a row steers, and what the fakes recorded. */
interface Scene {
  /** Whether the I/O performance hint applies. */
  hint: boolean;
  commands: string[];
  held: HeldConnection | undefined;
  /** What `docker inspect` answers; a function when a row holds the answer. */
  answer: () => EngineRunOutcome | Promise<EngineRunOutcome>;
  contextFailure: Error | undefined;
  runs: string[][];
  signals: AbortSignal[];
  contexts: Array<[string, boolean]>;
  titles: Array<string | undefined>;
  created: Array<{viewId: string; provider: DetailsProvider}>;
  visibility: Array<(visible: boolean) => void>;
  heldListeners: Set<() => void>;
  changes: number;
  timers: Array<{milliseconds: number; callback: () => void}>;
  disposed: string[];
  /** How many times the view was given the focus. */
  focused: number;
  /** The fake `docker` whose spawns are the events processes. */
  docker: FakeEngine;
  sink: MemorySink;
}

function sceneOf(): Scene {
  return {
    hint: false,
    commands: [`${views.detailsContainers}.focus`],
    held: undefined,
    answer: () => ({kind: 'ran', status: 0, stdout: RECORDED, stderr: ''}),
    contextFailure: undefined,
    runs: [],
    signals: [],
    contexts: [],
    titles: [],
    created: [],
    visibility: [],
    heldListeners: new Set(),
    changes: 0,
    timers: [],
    disposed: [],
    focused: 0,
    docker: fakeEngine(),
    sink: new MemorySink(),
  };
}

function engineOf(scene: Scene): EngineHost {
  return {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: (argv, input, options) => {
      scene.runs.push([...argv]);
      scene.signals.push(options.cancellation);
      return Promise.resolve(scene.answer());
    },
    spawn: (argv, options) => scene.docker.spawn(argv, options),
  };
}

function connectionOf(scene: Scene): HeldConnection {
  return {
    containerId: CONTAINER,
    hostPath: '/tmp/c33w',
    remoteWorkspaceFolder: '/workspaces/c33w',
    engine: engineOf(scene),
    shell: engineOf(scene),
    dockerPath: 'docker',
    engineHost: 'local',
    remoteUser: 'vscode',
    configFile: '/tmp/c33w/.devcontainer/devcontainer.json',
    created: false,
  };
}

/** Makes the connection of the scene known to the view, as the connector does. */
function connect(scene: Scene, held: HeldConnection | undefined): void {
  scene.held = held;
  for (const listener of [...scene.heldListeners]) {
    listener();
  }
}

/** The tree view the fake editor makes: it records what the view does to it. */
function treeViewOver(scene: Scene, viewId: string, provider: DetailsProvider) {
  scene.created.push({viewId, provider});
  const changes = provider.onDidChangeTreeData(() => {
    scene.changes += 1;
  });
  return {
    setTitle: (title: string | undefined) => scene.titles.push(title),
    onDidChangeVisibility: (listener: (visible: boolean) => void) => {
      scene.visibility.push(listener);
      return {dispose: () => scene.disposed.push('visibility')};
    },
    dispose: () => {
      scene.disposed.push('view');
      changes.dispose();
    },
  };
}

/** What the fake editor does when a context key is set: it records the key, and fails when the scene says so. */
function contextSetOn(
  scene: Scene,
  key: string,
  value: boolean,
): Promise<void> {
  scene.contexts.push([key, value]);
  const failure = scene.contextFailure;
  return failure === undefined ? Promise.resolve() : Promise.reject(failure);
}

function portsOf(scene: Scene): DetailsViewPorts {
  return {
    platform: 'linux',
    editor: {
      commandIds: () => Promise.resolve(scene.commands),
      setContext: (key, value) => contextSetOn(scene, key, value),
      createTreeView: (viewId, provider) =>
        treeViewOver(scene, viewId, provider),
      focus: () => {
        scene.focused += 1;
        return Promise.resolve();
      },
    },
    held: () => scene.held,
    engine: () => engineOf(scene),
    events: sharedContainerEvents({
      engine: () => scene.held?.engine,
      setTimer: (milliseconds, callback) => {
        scene.timers.push({milliseconds, callback});
        return () => {
          scene.timers.pop();
        };
      },
      logger: createLogger(scene.sink, {minimumLevel: () => 'info'}),
    }),
    setTimer: (milliseconds, callback) => {
      const timer = {milliseconds, callback};
      scene.timers.push(timer);
      return () => {
        const index = scene.timers.indexOf(timer);
        if (index >= 0) {
          scene.timers.splice(index, 1);
        }
      };
    },
    onHeldChanged: listener => {
      scene.heldListeners.add(listener);
      return () => {
        scene.heldListeners.delete(listener);
        scene.disposed.push('held');
      };
    },
    mountPerformanceHint: () => scene.hint,
    translate: template => template,
    logger: createLogger(scene.sink, {minimumLevel: () => 'info'}),
  };
}

/** The view shown over the scene; it fails when the editor had no view to make. */
async function shown(
  scene: Scene,
): Promise<{view: DetailsView; provider: DetailsProvider}> {
  const view = await showDetails(portsOf(scene));
  const provider = scene.created[0]?.provider;
  if (view === undefined || provider === undefined) {
    throw new Error('no view was shown');
  }
  await settled();
  return {view, provider};
}

/** The labels of the sections and of the rows under them. */
async function labelsOf(provider: DetailsProvider): Promise<string[]> {
  const sections = await provider.getChildren(undefined);
  const rows = await Promise.all(
    sections.map(section => provider.getChildren(section)),
  );
  return [
    ...sections.map(section => section.label),
    ...rows.flat().map(node => node.label),
  ];
}

function lines(scene: Scene): string[] {
  return scene.sink.lines.map(line => `${line.level}: ${line.message}`);
}

/** Lets `polls` looks of the wait for the view pass, each finding nothing. */
async function missed(scene: Scene, polls: number): Promise<void> {
  for (let poll = 0; poll < polls; poll += 1) {
    await settled();
    scene.timers.at(-1)?.callback();
  }
}

/** The view shown over a scene with a connection, and the next read held until the row settles it. */
async function shownThenHeld(scene: Scene) {
  scene.held = connectionOf(scene);
  const shownView = await shown(scene);
  const hold = pendingOf<EngineRunOutcome>();
  scene.answer = () => hold.promise;
  return {...shownView, hold};
}

describe('the Details view (card containers-33)', () => {
  it('F-0903 §16: without the view’s focus command the view is not made', async () => {
    const scene = sceneOf();
    scene.commands = [];
    deepStrictEqual(
      [await showDetails(portsOf(scene)), scene.created.length],
      [undefined, 0],
    );
  });

  it('#995: the view is made when core registers it, looked for again every second until then', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showDetailsWhenRegistered(portsOf(scene));
    await settled();
    const waiting = [
      scene.timers.map(timer => timer.milliseconds),
      scene.created.length,
    ];
    scene.commands = [`${views.detailsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    view.dispose();
    deepStrictEqual([waiting, scene.created.length], [[[1000], 0], 1]);
  });

  it('#1367: a view that is never registered is looked for at every poll and gives exactly one log line, at the end', async () => {
    const scene = sceneOf();
    scene.commands = [];
    showDetailsWhenRegistered(portsOf(scene));
    await missed(scene, REGISTRATION_POLLS);
    await settled();
    deepStrictEqual(lines(scene), [
      'info: the Details view is not registered, so it is not shown',
    ]);
  });

  it('#1367: a view found after some misses logs nothing', async () => {
    const scene = sceneOf();
    scene.commands = [];
    showDetailsWhenRegistered(portsOf(scene));
    await missed(scene, 3);
    scene.commands = [`${views.detailsContainers}.focus`];
    scene.timers.at(-1)?.callback();
    await settled();
    deepStrictEqual([lines(scene), scene.created.length], [[], 1]);
  });

  it('F-0903 AC-1, 6.4: with a connection the key is true, the container is read once by its id with nothing else, and the title and the rows are its', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {provider} = await shown(scene);
    deepStrictEqual(
      [
        scene.created[0]?.viewId,
        scene.contexts,
        scene.runs,
        scene.titles,
        await labelsOf(provider),
      ],
      [
        views.detailsContainers,
        [[SHOW_KEY, true]],
        [['inspect', '--type', 'container', CONTAINER]],
        ['c33w'],
        [
          'Attributes',
          'Mounts',
          'Workspace',
          'Name',
          'Image',
          'Configuration',
          'Volume mount',
          'Volume mount',
          'Bind mount',
        ],
      ],
    );
  });

  /** A pod window's connection, whose engine is a kubectl that records what it's asked to run. */
  function podConnectionOf(scene: Scene): {
    held: HeldConnection;
    kubectlRuns: string[][];
  } {
    const kubectlRuns: string[][] = [];
    return {
      held: {
        ...connectionOf(scene),
        engine: {
          // eslint-disable-next-line id-length -- the port's method is named run
          run: argv => {
            kubectlRuns.push([...argv]);
            return Promise.resolve({
              kind: 'ran',
              status: 1,
              stdout: '',
              stderr: '',
            });
          },
          spawn: (argv, options) => scene.docker.spawn(argv, options),
        },
        podWindow: true,
      },
      kubectlRuns,
    };
  }

  it('#3776, F-0903 AC-37: a pod window has no Details section: the key stays false, also after a Refresh, and nothing is read', async () => {
    const scene = sceneOf();
    const {held, kubectlRuns} = podConnectionOf(scene);
    scene.held = held;
    const {view, provider} = await shown(scene);
    await view.refresh();
    deepStrictEqual(
      [scene.contexts, kubectlRuns, scene.runs, await labelsOf(provider)],
      [
        [
          [SHOW_KEY, false],
          [SHOW_KEY, false],
        ],
        [],
        [],
        [],
      ],
    );
  });

  it('#3776, F-0903 AC-37: in a pod window Show Details of a listed container reads it through the local engine, as in an unconnected window, never through kubectl', async () => {
    const scene = sceneOf();
    const {held, kubectlRuns} = podConnectionOf(scene);
    scene.held = held;
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    deepStrictEqual(
      [kubectlRuns, scene.runs, (await labelsOf(provider)).slice(0, 1)],
      [[], [['inspect', '--type', 'container', OTHER]], ['Attributes']],
    );
  });

  it('F-0903 BR-6: with no connection the key is false, the title is the registered name and there is nothing to show', async () => {
    const scene = sceneOf();
    const {provider} = await shown(scene);
    deepStrictEqual(
      [scene.contexts, scene.runs, scene.titles, await labelsOf(provider)],
      [[[SHOW_KEY, false]], [], [undefined], []],
    );
  });

  it('F-0903 AC-29, 7.E1: a container that is gone shows no rows, gives back the registered title, keeps the key and says nothing but in the log', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view, provider} = await shown(scene);
    scene.answer = () => ({kind: 'ran', status: 1, stdout: '[]', stderr: ''});
    await view.refresh();
    deepStrictEqual(
      [
        scene.titles,
        await labelsOf(provider),
        scene.contexts.at(-1),
        lines(scene),
      ],
      [
        ['c33w', undefined],
        [],
        [SHOW_KEY, true],
        ['info: the container could not be read: exit status 1'],
      ],
    );
  });

  it('F-0903 7.E2: an engine that cannot be run shows no rows and says why in the log', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    scene.answer = () => ({kind: 'failed', detail: 'no docker'});
    const {provider} = await shown(scene);
    deepStrictEqual(
      [await labelsOf(provider), lines(scene)],
      [[], ['info: the container could not be read: no docker']],
    );
  });

  it('F-0903 AC-35, 7.E8: Refresh only reads, one inspect of the shown id, and replaces the tree in one change', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    const before = scene.changes;
    await view.refresh();
    deepStrictEqual(
      [scene.runs.map(argv => argv[0]), scene.changes - before],
      [['inspect', 'inspect'], 1],
    );
  });

  const OTHER = 'b2b2b2b2b2b2';

  it('F-0902 AC-13: Show Details of a container the window does not hold reads it by its id on the view’s engine, shows it under the row’s label with the key set, and gives the view the focus', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    const before = scene.runs.length;
    await view.showContainer(OTHER, 'My App');
    deepStrictEqual(
      [
        scene.runs.slice(before),
        scene.titles.at(-1),
        scene.contexts.at(-1),
        scene.focused,
        (await labelsOf(provider)).slice(0, 1),
      ],
      [
        [['inspect', '--type', 'container', OTHER]],
        'My App',
        [SHOW_KEY, true],
        1,
        ['Attributes'],
      ],
    );
  });

  it('F-0903 AC-19 (c165-shown-registered-part): the view that waits for core says nothing is shown before it is registered, and which container it shows once it is', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showDetailsWhenRegistered(portsOf(scene));
    await settled();
    const before = view.shownContainerId();
    scene.commands = [`${views.detailsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    await view.showContainer(OTHER, 'My App');
    const after = view.shownContainerId();
    view.dispose();
    deepStrictEqual([before, after], [undefined, OTHER]);
  });

  it("F-0903 AC-19 (c165-shown): the view says which container it shows: the window's own, then the chosen one, and none in a window that holds nothing", async () => {
    const held = sceneOf();
    held.held = connectionOf(held);
    const {view: ownView} = await shown(held);
    const before = ownView.shownContainerId();
    await ownView.showContainer(OTHER, 'My App');
    const chosen = ownView.shownContainerId();
    const empty = sceneOf();
    empty.held = undefined;
    const {view: emptyView} = await shown(empty);
    deepStrictEqual(
      [before, chosen, emptyView.shownContainerId()],
      [held.held.containerId, OTHER, undefined],
    );
  });

  it('F-0903 AC-19 (c165-shown-held-part): a window that holds a connection and has chosen nothing shows its own container, and the id says so', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    deepStrictEqual(view.shownContainerId(), scene.held.containerId);
  });

  /** The rows of the sections of `provider`, each with its description and its depth, and the title the section was given. */
  async function treeOf(
    scene: Scene,
    provider: DetailsProvider,
  ): Promise<{title: string | undefined; rows: string[]}> {
    async function below(
      parents: readonly DetailsRow[],
      depth: number,
    ): Promise<string[]> {
      const lines: string[] = [];
      for (const parent of parents) {
        lines.push(`${String(depth)} ${parent.label}: ${parent.description}`);
        lines.push(
          ...(await below(await provider.getChildren(parent), depth + 1)),
        );
      }
      return lines;
    }
    return {
      title: scene.titles.at(-1),
      rows: await below(await provider.getChildren(undefined), 1),
    };
  }

  it('F-0903 AC-19 (c165-shown-held-attached): a window attached to the container, which has no folder of its own, shows the title, Attributes and Mounts that the window of its dev container shows, read from the container by its id', async () => {
    const own = sceneOf();
    own.held = connectionOf(own);
    const attached = sceneOf();
    attached.held = {
      ...connectionOf(attached),
      hostPath: '',
      remoteWorkspaceFolder: '',
      configFile: '',
    };
    const {provider: ownProvider} = await shown(own);
    const {provider: attachedProvider} = await shown(attached);
    const ownTree = await treeOf(own, ownProvider);
    const attachedTree = await treeOf(attached, attachedProvider);
    deepStrictEqual(
      [
        attachedTree,
        attached.runs.filter(run => run.includes('inspect')),
        ownTree.rows.some(line => line.startsWith('1 Mounts')),
      ],
      [ownTree, [['inspect', '--type', 'container', CONTAINER]], true],
    );
  });

  it('F-0902 AC-28: Show Details again on the same row leaves the one tree, reads it again and focuses again', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    const first = await labelsOf(provider);
    await view.showContainer(OTHER, 'My App');
    deepStrictEqual(
      [await labelsOf(provider), scene.titles.at(-1), scene.focused],
      [first, 'My App', 2],
    );
  });

  it('F-0902 6.8: a Refresh keeps the choice, and a later Show Details replaces it', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    await view.refresh();
    const refreshed = [scene.runs.at(-1)?.at(-1), scene.titles.at(-1)];
    await view.showContainer('c3c3c3c3c3c3', 'Other App');
    deepStrictEqual(
      [refreshed, scene.runs.at(-1)?.at(-1), scene.titles.at(-1)],
      [[OTHER, 'My App'], 'c3c3c3c3c3c3', 'Other App'],
    );
  });

  it('F-0902 6.8: a connection made or given back ends the choice, and the view shows what the window holds', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    connect(scene, connectionOf(scene));
    await settled();
    const held = [scene.runs.at(-1)?.at(-1), scene.titles.at(-1)];
    connect(scene, undefined);
    await settled();
    deepStrictEqual(
      [held, scene.contexts.at(-1), scene.titles.at(-1)],
      [[CONTAINER, 'c33w'], [SHOW_KEY, false], undefined],
    );
  });

  /** The timers of the view that end a choice. */
  function choiceTimers(scene: Scene) {
    return scene.timers.filter(
      timer => timer.milliseconds === CHOICE_MILLISECONDS,
    );
  }

  it('F-0903 AC-28, BR-10: in a window that holds a connection a choice goes back to the window’s own container after ten seconds, and a new choice restarts the wait', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    const first = choiceTimers(scene);
    await view.showContainer(OTHER, 'My App');
    const second = choiceTimers(scene);
    const before = scene.runs.length;
    second[0]?.callback();
    await settled();
    deepStrictEqual(
      [
        first.length,
        second.length,
        second[0] === first[0],
        scene.runs.slice(before),
        scene.titles.at(-1),
      ],
      [1, 1, false, [['inspect', '--type', 'container', CONTAINER]], 'c33w'],
    );
  });

  it('F-0903 AC-23, BR-10: in a window that holds no connection a choice has no wait and stays', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    deepStrictEqual(
      [choiceTimers(scene).length, scene.titles.at(-1)],
      [0, 'My App'],
    );
  });

  it('F-0903 BR-10: a connection that changes, or the view disposed, ends the wait of a choice', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    connect(scene, connectionOf(scene));
    await settled();
    const afterChange = choiceTimers(scene).length;
    await view.showContainer(OTHER, 'My App');
    view.dispose();
    deepStrictEqual([afterChange, choiceTimers(scene).length], [0, 0]);
  });

  it('F-0903 AC-26, 7.E7: a view the user collapsed is not given the focus, still shows the new container when it is expanded, and one never reported hidden is revealed', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'First');
    const revealed = scene.focused;
    scene.visibility[0]?.(true);
    scene.visibility[0]?.(false);
    await view.showContainer('c3c3c3c3c3c3', 'Second');
    const collapsed = [scene.focused, scene.titles.at(-1)];
    scene.visibility[0]?.(true);
    await settled();
    await view.showContainer(OTHER, 'Third');
    deepStrictEqual(
      [
        revealed,
        collapsed,
        scene.focused,
        (await labelsOf(provider)).slice(0, 1),
      ],
      [1, [1, 'Second'], 2, ['Attributes']],
    );
  });

  it('F-0903 AC-26: a view that goes away with its context key, and comes back, is revealed again', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    scene.visibility[0]?.(false);
    connect(scene, undefined);
    await settled();
    await view.showContainer(OTHER, 'My App');
    deepStrictEqual(scene.focused, 1);
  });

  it('F-0903 AC-27, 7.E7: each Show Details gives the nodes ids of a new generation, and a refresh, an event or becoming visible keeps them', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    /** The ids of the nodes of the sections, as the editor is given them. */
    async function idsNow(): Promise<string[]> {
      return (await provider.getChildren(undefined)).map(
        node => provider.getTreeItem(node).id,
      );
    }
    await view.showContainer(OTHER, 'My App');
    const first = await idsNow();
    await view.refresh();
    scene.visibility[0]?.(true);
    await settled();
    const kept = await idsNow();
    await view.showContainer(OTHER, 'My App');
    const next = await idsNow();
    deepStrictEqual(
      [kept, next],
      [first, first.map(nodeId => nodeId.replace(/^1\//, '2/'))],
    );
  });

  it('F-0903 AC-9, 7.E1: a shown container that is gone keeps its rows and title when an event or becoming visible reads it, and logs no error', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    const rows = await labelsOf(provider);
    scene.answer = () => ({kind: 'ran', status: 1, stdout: '', stderr: ''});
    scene.visibility[0]?.(false);
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual(
      [
        await labelsOf(provider),
        scene.titles.at(-1),
        lines(scene).filter(line => line.startsWith('error')),
      ],
      [rows, 'My App', []],
    );
  });

  it('F-0903 AC-29, 7.E1, BR-6: a Refresh of a shown container that is gone shows zero rows under the view’s own name, joined by a second Refresh, and the rows stay empty for an event', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    scene.answer = () => ({kind: 'ran', status: 1, stdout: '', stderr: ''});
    const before = scene.runs.length;
    await Promise.all([view.refresh(), view.refresh()]);
    const refreshed = [
      scene.runs.length - before,
      await labelsOf(provider),
      scene.titles.at(-1),
    ];
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual(
      [refreshed, await labelsOf(provider), scene.titles.at(-1)],
      [[1, [], undefined], [], undefined],
    );
  });

  it('F-0903 AC-29, BR-6: a Refresh made while the read of another Refresh is running joins it, and one inspect gives the zero rows', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    await view.showContainer(OTHER, 'My App');
    const hold = pendingOf<EngineRunOutcome>();
    scene.answer = () => hold.promise;
    const before = scene.runs.length;
    const first = view.refresh();
    await settled();
    const second = view.refresh();
    hold.resolve({kind: 'ran', status: 1, stdout: '', stderr: ''});
    await Promise.all([first, second]);
    deepStrictEqual(
      [
        scene.runs.length - before,
        await labelsOf(provider),
        scene.titles.at(-1),
      ],
      [1, [], undefined],
    );
  });

  it('F-0903 AC-29, BR-6: a Refresh made while another read is running waits for it, then reads once more as its own answer', async () => {
    const scene = sceneOf();
    const {view, hold} = await shownThenHeld(scene);
    const before = scene.runs.length;
    scene.visibility[0]?.(true);
    await settled();
    const refreshing = view.refresh();
    await settled();
    const waiting = scene.runs.length - before;
    hold.resolve({kind: 'ran', status: 0, stdout: RECORDED, stderr: ''});
    await refreshing;
    deepStrictEqual([waiting, scene.runs.length - before], [1, 2]);
  });

  it('F-0903 7.E1: a Show Details of a container that cannot be read shows zero rows under the row’s label, and the next event keeps that', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    scene.answer = () => ({kind: 'ran', status: 1, stdout: '', stderr: ''});
    await view.showContainer(OTHER, 'Gone');
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual(
      [await labelsOf(provider), scene.titles.at(-1)],
      [[], 'Gone'],
    );
  });

  it('F-0902 6.8: a choice made once core has registered the view is shown', async () => {
    const scene = sceneOf();
    const view = showDetailsWhenRegistered(portsOf(scene));
    await settled();
    await view.showContainer(OTHER, 'My App');
    view.dispose();
    deepStrictEqual(scene.titles.at(-1), 'My App');
  });

  it('F-0902 6.8: a choice made before core has registered the view has nothing to show it in, and the handle goes on', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showDetailsWhenRegistered(portsOf(scene));
    await view.showContainer(OTHER, 'My App');
    view.dispose();
    deepStrictEqual([scene.runs, scene.focused], [[], 0]);
  });

  it('F-0903 AC-8: a connection made, replaced or given back reads again, and the key follows', async () => {
    const scene = sceneOf();
    const {provider} = await shown(scene);
    connect(scene, connectionOf(scene));
    await settled();
    const shownLabels = await labelsOf(provider);
    connect(scene, undefined);
    await settled();
    deepStrictEqual(
      [
        shownLabels.length > 0,
        await labelsOf(provider),
        scene.contexts,
        scene.titles,
      ],
      [
        true,
        [],
        [
          [SHOW_KEY, false],
          [SHOW_KEY, true],
          [SHOW_KEY, false],
        ],
        [undefined, 'c33w', undefined],
      ],
    );
  });

  it('F-0903 BR-6: becoming visible reads, and becoming hidden does not', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    await shown(scene);
    const before = scene.runs.length;
    scene.visibility[0]?.(false);
    await settled();
    const hidden = scene.runs.length - before;
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual([hidden, scene.runs.length - before], [0, 1]);
  });

  it('F-0903: a read that is running is joined, so two refreshes make one inspect', async () => {
    const scene = sceneOf();
    const {view, hold} = await shownThenHeld(scene);
    const before = scene.runs.length;
    const first = view.refresh();
    const second = view.refresh();
    hold.resolve({kind: 'ran', status: 0, stdout: RECORDED, stderr: ''});
    await Promise.all([first, second]);
    deepStrictEqual(scene.runs.length - before, 1);
  });

  it('F-0903 BR-6: the tree that was shown stays until the next one is ready', async () => {
    const scene = sceneOf();
    const {view, provider, hold} = await shownThenHeld(scene);
    const reading = view.refresh();
    await settled();
    const during = await labelsOf(provider);
    hold.resolve({kind: 'ran', status: 1, stdout: '', stderr: ''});
    await reading;
    deepStrictEqual([during.length > 0, await labelsOf(provider)], [true, []]);
  });

  it('F-0903: a context key that cannot be set is logged, and the view goes on', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    scene.contextFailure = new Error('no context');
    await shown(scene);
    deepStrictEqual(lines(scene), [
      'error: the Details view could not be updated: no context',
    ]);
  });

  it('F-0903: a failure that is not an error is logged as text', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
    scene.answer = () => Promise.reject('plain');
    await shown(scene);
    deepStrictEqual(lines(scene), [
      'error: the Details view could not be updated: plain',
    ]);
  });

  it('F-0903: disposing stops the reads, gives back the view and the listeners, and aborts a read that is running', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    const {view} = await shown(scene);
    view.dispose();
    view.dispose();
    const before = scene.runs.length;
    for (const listener of [...scene.heldListeners]) {
      listener();
    }
    deepStrictEqual(
      [
        scene.disposed,
        scene.runs.length - before,
        scene.signals.every(signal => signal.aborted),
      ],
      [['held', 'visibility', 'view'], 0, true],
    );
  });

  it('F-0903: a read that ends after the view was disposed changes nothing', async () => {
    const scene = sceneOf();
    const {view, hold} = await shownThenHeld(scene);
    const reading = view.refresh();
    await settled();
    view.dispose();
    hold.resolve({kind: 'ran', status: 0, stdout: RECORDED, stderr: ''});
    await reading;
    deepStrictEqual([scene.titles, scene.changes], [['c33w'], 1]);
  });

  it('#1001: the view starts the shared events process while it is visible, an event reads the container again, and hiding the view ends the process', async () => {
    const scene = sceneOf();
    scene.held = connectionOf(scene);
    await shown(scene);
    scene.visibility[0]?.(true);
    await settled();
    const started = scene.docker.processes.length;
    const before = scene.runs.length;
    scene.docker.processes[0]?.print('{"Type":"container","Action":"die"}\n');
    await settled();
    scene.timers.at(-1)?.callback();
    await settled();
    const reread = scene.runs.length - before;
    scene.visibility[0]?.(false);
    deepStrictEqual(
      [started, reread, scene.docker.processes[0]?.killed],
      [1, 1, true],
    );
  });

  it('F-0903 3.3: a row’s item has its id, its text, its viewItem, and expands when it has rows under it', () => {
    const leaf: DetailsRow = {
      id: 'attributes/image',
      label: 'Image',
      description: 'debian:12',
      viewItem: 'image',
      children: [],
    };
    const section: DetailsRow = {
      id: 'attributes',
      label: 'Attributes',
      description: '',
      viewItem: undefined,
      children: [leaf],
    };
    deepStrictEqual(
      [detailsSpecOf(leaf), detailsSpecOf(section)],
      [
        {
          id: 'attributes/image',
          label: 'Image',
          description: 'debian:12',
          tooltip: undefined,
          contextValue: 'image',
          expanded: false,
          icon: undefined,
        },
        {
          id: 'attributes',
          label: 'Attributes',
          description: undefined,
          tooltip: undefined,
          contextValue: undefined,
          expanded: true,
          icon: undefined,
        },
      ],
    );
  });
});
