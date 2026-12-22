import {QUERY_TIMEOUT_MILLISECONDS} from '../../src/engine/query-deadline.ts';
import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {HeldConnection} from '../../src/connect/connector.ts';
import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';
import {sharedContainerEvents} from '../../src/explorer/targets-events.ts';
import {
  engineOfWindow,
  showTargets,
  showTargetsWhenRegistered,
  specOf,
  type TargetsNode,
  type TargetsProvider,
  type TargetsView,
  type TargetsViewPorts,
} from '../../src/explorer/targets-view.ts';
import {views} from '../../src/identifiers.generated.ts';
import {
  REGISTRATION_POLL_MILLISECONDS,
  REGISTRATION_POLLS,
} from '../../src/explorer/when-registered.ts';
import type {QuestionOutcome} from '../../src/engine/ssh-questions.ts';
import type {TargetRow} from '../../src/explorer/targets-model.ts';
import {fakeEngine, type FakeEngine} from './fake-engine.ts';
import {fakeTreeView} from './fake-tree-view.ts';
import {pendingOf, settled} from './pending.ts';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {whenHolds} from './when-clause.ts';

const CLOCK = Date.parse('2026-10-14T12:00:00Z');
const FOLDER = '/w/proj';
const OWN_ID = 'a1a1a1a1a1a1';
const OTHER = 'b2b2b2b2b2b2';
const THIRD = 'c3c3c3c3c3c3';

/** A container the fake `docker inspect` reports. */
interface FakeContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  labels: Record<string, string> | null;
  /** The bind mounts the container has. */
  mounts?: ReadonlyArray<{source: string; destination: string}>;
}

function containerOf(
  containerId: string,
  labels: Record<string, string> | null = null,
  state = 'running',
): FakeContainer {
  return {
    id: containerId,
    name: `name-${containerId}`,
    image: `image-${containerId}`,
    state,
    labels,
  };
}

/** What the fake `docker inspect` prints for the containers. */
function inspectJson(containers: readonly FakeContainer[]): string {
  return JSON.stringify(
    containers.map(each => ({
      ['Id']: each.id,
      Name: `/${each.name}`,
      Created: '2026-10-14T10:00:00.000000000Z',
      Config: {Image: each.image, Labels: each.labels},
      Mounts: (each.mounts ?? []).map(mount => ({
        Type: 'bind',
        Source: mount.source,
        Destination: mount.destination,
      })),
      State: {
        Status: each.state,
        StartedAt: '2026-10-14T10:00:05.000000000Z',
        FinishedAt: '0001-01-01T00:00:00Z',
      },
    })),
  );
}

/** What a row steers, and what the fakes recorded. */
interface Scene {
  /** How many times the view said its data had loaded. */
  loads: number;
  /** Whether the Docker host in effect is an ssh host whose name starts with a dash. */
  dashHost: boolean;
  commands: string[];
  /** What the view asked the clock for, and how many of those waits were stopped. */
  timers: Array<{milliseconds: number; callback: () => void}>;
  stopped: number;
  /** The deadlines of the view's docker calls, which are not the view's own waits. */
  deadlines: Array<{milliseconds: number; callback: () => void}>;
  commandFailure: Error | undefined;
  containers: FakeContainer[];
  /** What `docker ps` and `docker inspect` answer; a function when a row holds or changes the answer. */
  listing: (() => EngineRunOutcome | Promise<EngineRunOutcome>) | undefined;
  inspecting: (() => EngineRunOutcome | Promise<EngineRunOutcome>) | undefined;
  held: HeldConnection | undefined;
  dockerPath: unknown;
  folders: string[];
  existing: Set<string>;
  contextFailure: Error | undefined;
  /** Each run: the engine that made it, its first argument and whether its signal had aborted when it ended. */
  runs: string[];
  signals: AbortSignal[];
  engineFiles: string[];
  /** The outcome each listing was given to fill in. */
  outcomes: QuestionOutcome[];
  contexts: Array<[string, boolean]>;
  created: Array<{viewId: string; provider: TargetsProvider}>;
  visibility: Array<(visible: boolean) => void>;
  changes: number;
  disposed: string[];
  /** The fake `docker` of each engine, by its name, for the events process. */
  docker: Record<string, FakeEngine>;
  pathListeners: Array<() => void>;
  pathSubscriptions: number;
  engineListeners: Array<() => void>;
  engineSubscriptions: number;
  /** Whether the workspace is trusted, and who waits for a grant of trust. */
  trusted: boolean;
  trustListeners: Array<() => void>;
  trustSubscriptions: number;
  sink: MemorySink;
}

function sceneOf(): Scene {
  return {
    loads: 0,
    dashHost: false,
    commands: [`${views.targetsContainers}.focus`],
    timers: [],
    stopped: 0,
    deadlines: [],
    commandFailure: undefined,
    containers: [],
    listing: undefined,
    inspecting: undefined,
    held: undefined,
    dockerPath: 'docker',
    folders: [FOLDER],
    existing: new Set(),
    contextFailure: undefined,
    runs: [],
    signals: [],
    engineFiles: [],
    outcomes: [],
    contexts: [],
    created: [],
    visibility: [],
    changes: 0,
    disposed: [],
    docker: {},
    pathListeners: [],
    pathSubscriptions: 0,
    engineListeners: [],
    engineSubscriptions: 0,
    trusted: true,
    trustListeners: [],
    trustSubscriptions: 0,
    sink: new MemorySink(),
  };
}

/** A fake `docker` that records its runs under `name`. */
function engineOf(scene: Scene, name: string): EngineHost {
  return {
    run: (argv, input, options) => {
      scene.runs.push(`${name} ${String(argv[0])}`);
      scene.signals.push(options.cancellation);
      if (argv[0] === 'ps') {
        return Promise.resolve(
          scene.listing?.() ?? {
            kind: 'ran',
            status: 0,
            stdout: scene.containers.map(each => `${each.id}\n`).join(''),
            stderr: '',
          },
        );
      }
      return Promise.resolve(
        scene.inspecting?.() ?? {
          kind: 'ran',
          status: 0,
          stdout: inspectJson(scene.containers),
          stderr: '',
        },
      );
    },
    spawn: (argv, options) =>
      (scene.docker[name] ??= fakeEngine()).spawn(argv, options),
  };
}

function portsOf(scene: Scene): TargetsViewPorts {
  const ports: Omit<TargetsViewPorts, 'events'> = {
    platform: 'linux',
    loaded: () => {
      scene.loads += 1;
    },
    dashHost: () => Promise.resolve(scene.dashHost),
    editor: {
      commandIds: () =>
        scene.commandFailure === undefined
          ? Promise.resolve(scene.commands)
          : Promise.reject(scene.commandFailure),
      setContext: (key, value) => {
        scene.contexts.push([key, value]);
        return scene.contextFailure === undefined
          ? Promise.resolve(undefined)
          : Promise.reject(scene.contextFailure);
      },
      createTreeView: (viewId, provider) => {
        scene.created.push({viewId, provider});
        const subscription = provider.onDidChangeTreeData(() => {
          scene.changes += 1;
        });
        return fakeTreeView(scene, 'view', () => {
          subscription.dispose();
        });
      },
    },
    held: () => scene.held,
    dockerPath: () => scene.dockerPath,
    folders: () => scene.folders,
    folderHistory: () => Promise.resolve({}),
    engineFor: file => {
      scene.engineFiles.push(file);
      return engineOf(scene, 'setting');
    },
    engineObservedFor: (file, trigger, outcome) => {
      scene.engineFiles.push(file);
      scene.outcomes.push(outcome);
      return engineOf(scene, trigger === 'user' ? 'setting' : 'background');
    },
    exists: file => Promise.resolve(scene.existing.has(file)),
    now: () => CLOCK,
    trusted: () => scene.trusted,
    onTrustGranted: listener => {
      scene.trustListeners.push(listener);
      scene.trustSubscriptions += 1;
      return {
        dispose: () => {
          scene.trustSubscriptions -= 1;
        },
      };
    },
    onEngineChange: listener => {
      scene.engineListeners.push(listener);
      scene.engineSubscriptions += 1;
      return {
        dispose: () => {
          scene.engineSubscriptions -= 1;
        },
      };
    },
    onDockerPathChange: listener => {
      scene.pathListeners.push(listener);
      scene.pathSubscriptions += 1;
      return {
        dispose: () => {
          scene.pathSubscriptions -= 1;
        },
      };
    },
    setTimer: (milliseconds, callback) => {
      if (milliseconds === QUERY_TIMEOUT_MILLISECONDS) {
        scene.deadlines.push({milliseconds, callback});
        return () => undefined;
      }
      scene.timers.push({milliseconds, callback});
      return () => {
        scene.stopped += 1;
      };
    },
    translate: template => template,
    logger: createLogger(scene.sink, {minimumLevel: () => 'info'}),
  };
  return {
    ...ports,
    events: sharedContainerEvents({
      engine: () => engineOfWindow(ports, scene.held),
      setTimer: ports.setTimer,
      logger: ports.logger,
    }),
  };
}

/** A view of a dev container window, shown and read once, with the reads it made forgotten. */
async function shownInDevContainer(
  scene: Scene,
): Promise<{provider: TargetsProvider}> {
  scene.containers = [containerOf(OWN_ID)];
  scene.held = connectionOf(scene, OWN_ID);
  const {provider} = await shown(scene);
  await provider.getChildren(undefined);
  scene.visibility[0]?.(true);
  await settled();
  scene.runs.length = 0;
  return {provider};
}

/** The view shown over the scene; it fails when the editor had no view to make. */
async function shown(
  scene: Scene,
): Promise<{view: TargetsView; provider: TargetsProvider}> {
  const view = await showTargets(portsOf(scene));
  const provider = scene.created[0]?.provider;
  if (view === undefined || provider === undefined) {
    throw new Error('no view was shown');
  }
  return {view, provider};
}

/** The ids of the nodes. */
function idsOf(nodes: readonly TargetsNode[]): string[] {
  return nodes.map(node => node.id);
}

/** The rows of every group of the tree the provider shows. */
async function rowsOf(provider: TargetsProvider): Promise<TargetRow[]> {
  const groups = await provider.getChildren(undefined);
  const rows = await Promise.all(
    groups.map(group => provider.getChildren(group)),
  );
  return rows.flat() as TargetRow[];
}

/** The tokens of a row's `viewItem`. */
function tokensOf(target: TargetRow | undefined): string[] {
  return (target?.viewItem ?? '').split(' ').filter(token => token !== '');
}

function connectionOf(scene: Scene, containerId: string): HeldConnection {
  return {
    containerId,
    hostPath: FOLDER,
    remoteWorkspaceFolder: '/workspaces/proj',
    engine: engineOf(scene, 'held'),
    shell: engineOf(scene, 'held'),
    dockerPath: 'docker',
    engineHost: 'local',
    remoteUser: 'vscode',
    configFile: `${FOLDER}/.devcontainer/devcontainer.json`,
    created: false,
  };
}

function lines(scene: Scene): string[] {
  return scene.sink.lines.map(line => `${line.level}: ${line.message}`);
}

function groupOf(label: string): TargetsNode {
  return {id: 'devContainers', label, rows: []};
}

function rowOf(overrides: Partial<TargetRow>): TargetRow {
  return {
    id: 'row',
    label: 'Label',
    description: 'name',
    tooltip: 'Label (name) Running',
    icon: 'vmRunning',
    viewItem: 'container dev running',
    children: [],
    ...overrides,
  };
}

/** The view over a scene with one container, shown once and read once. */
async function populated(scene: Scene) {
  scene.containers = [containerOf(OTHER)];
  const {view, provider} = await shown(scene);
  await provider.getChildren(undefined);
  return {view, provider};
}

/** The same view, made visible, so that its events process runs. */
async function populatedAndVisible(scene: Scene) {
  const {view, provider} = await populated(scene);
  scene.visibility[0]?.(true);
  await settled();
  return {view, provider};
}

/** The view over a scene with one container, shown once, and then with its next listing held until the row settles it. */
async function populatedThenHeld(scene: Scene) {
  scene.containers = [containerOf(OTHER)];
  const {view, provider} = await shown(scene);
  await provider.getChildren(undefined);
  const hold = pendingOf<EngineRunOutcome>();
  scene.listing = () => hold.promise;
  return {view, provider, hold};
}

/** The configuration file of the Compose dev container the rows of AC-38 show. */
const COMPOSE_CONFIGURATION = '/f/proj/.devcontainer/devcontainer.json';

/** The package's own manifest, whose menus say which actions a row offers. */
const MANIFEST = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, '..', '..', 'package.json'),
    'utf8',
  ),
) as {
  contributes: {
    commands: Array<{command: string; title: string}>;
    menus: Record<
      string,
      Array<{command: string; group?: string; when?: string}>
    >;
  };
};

const ENGLISH = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, '..', '..', 'package.nls.json'),
    'utf8',
  ),
) as Record<string, string>;

/** The two actions of a folder that is not open: it opens in the current window or in a new one. */
const OPEN_ACTIONS = [
  'Open in Container in Current Window',
  'Open in Container in New Window',
];

/** A Docker Compose dev container of the folder `/f/proj`, which mounts it at `/workspaces/proj`. */
function composeContainerOf(containerId: string): FakeContainer {
  return {
    ...containerOf(containerId, {
      'devcontainer.local_folder': '/f/proj',
      'com.docker.compose.project': 'proj_devcontainer',
    }),
    mounts: [{source: '/f/proj', destination: '/workspaces/proj'}],
  };
}

/** The rows under the first container row of the first group of `provider`. */
async function childRowsOf(
  provider: TargetsProvider,
): Promise<readonly TargetsNode[]> {
  const [group] = await provider.getChildren(undefined);
  const [parent] = group === undefined ? [] : await provider.getChildren(group);
  return parent === undefined ? [] : provider.getChildren(parent);
}

/** The titles of the actions the manifest offers on `node`: the inline ones and the menu's, each in the manifest's order. */
function actionsOfItem(
  provider: TargetsProvider,
  node: TargetsNode,
): {inline: string[]; menu: string[]} {
  const keys = {
    view: views.targetsContainers,
    viewItem: provider.getTreeItem(node).contextValue ?? '',
    canReopenLocally: true,
  };
  function titleOf(command: string): string {
    const title = MANIFEST.contributes.commands.find(
      entry => entry.command === command,
    )?.title;
    return title === undefined
      ? 'Close Workspace'
      : (ENGLISH[title.replaceAll('%', '')] ?? title);
  }
  function titlesOf(inline: boolean): string[] {
    return (MANIFEST.contributes.menus['view/item/context'] ?? [])
      .filter(
        entry =>
          (entry.group?.startsWith('inline@') === true) === inline &&
          whenHolds(entry.when ?? 'true', keys),
      )
      .map(entry => titleOf(entry.command));
  }
  return {inline: titlesOf(true), menu: titlesOf(false)};
}

describe('the engine the views of a window read with', () => {
  it('#3776: a window holding a container reads with its connection’s engine, and a pod window, whose engine is kubectl, reads with the local engine as a window holding none', async () => {
    const containerScene = sceneOf();
    await engineOfWindow(
      portsOf(containerScene),
      connectionOf(containerScene, OWN_ID),
    )?.run(
      ['ps'],
      {kind: 'none'},
      {cancellation: new AbortController().signal},
    );
    const podScene = sceneOf();
    await engineOfWindow(portsOf(podScene), {
      ...connectionOf(podScene, OWN_ID),
      podWindow: true,
    })?.run(
      ['ps'],
      {kind: 'none'},
      {cancellation: new AbortController().signal},
    );
    deepStrictEqual(
      [containerScene.runs, podScene.runs, podScene.engineFiles],
      [['held ps'], ['setting ps'], ['docker']],
    );
  });
});

/** The view over one container whose first listing hangs until it is cancelled and whose later listings wait for `hold`. */
async function supersededScene() {
  const scene = sceneOf();
  scene.containers = [containerOf(OTHER)];
  const {view, provider} = await shown(scene);
  const before = idsOf(await provider.getChildren(undefined));
  const hold = pendingOf<EngineRunOutcome>();
  let hung: AbortSignal | undefined;
  scene.listing = () => {
    if (hung !== undefined) {
      return hold.promise;
    }
    hung = scene.signals.at(-1);
    return new Promise(resolve => {
      hung?.addEventListener('abort', () => {
        resolve({kind: 'ran', status: undefined, stdout: '', stderr: ''});
      });
    });
  };
  scene.runs.length = 0;
  return {
    view,
    provider,
    before,
    hung: () => hung,
    listed: () => scene.runs.filter(run => run.endsWith(' ps')).length,
    changePath: () => {
      scene.dockerPath = 'other-docker';
      scene.pathListeners.forEach(listener => {
        listener();
      });
    },
    release: () => {
      hold.resolve({kind: 'ran', status: 0, stdout: `${OTHER}\n`, stderr: ''});
    },
  };
}

describe('the Dev Containers view (card containers-30)', () => {
  it('F-0201 AC-20 (c4896-view-deadline): a docker ps that never exits is cancelled when the 60 s deadline of the engine check is up, and the view says the containers could not be listed', async () => {
    const scene = sceneOf();
    scene.listing = () =>
      new Promise(resolve => {
        scene.signals.at(-1)?.addEventListener('abort', () => {
          resolve({kind: 'ran', status: undefined, stdout: '', stderr: ''});
        });
      });
    const {provider} = await shown(scene);
    const listing = provider.getChildren(undefined);
    await settled();
    scene.deadlines[0]?.callback();
    await listing;
    deepStrictEqual(
      [
        scene.deadlines.length,
        scene.signals.some(each => each.aborted),
        lines(scene),
      ],
      [
        1,
        true,
        ['info: the containers could not be listed: exit status undefined'],
      ],
    );
  });

  it('F-0901 6.21, F-0201 AC-20 (c4962-path-supersedes): a change of dockerPath ends the listing that hangs on the old program and lists again at once, and the new tree is read within 5 s', async () => {
    const scene = await supersededScene();
    const hungRefresh = scene.view.refresh();
    await settled();
    scene.changePath();
    scene.release();
    const read = await Promise.race([
      hungRefresh.then(async () => scene.provider.getChildren(undefined)),
      new Promise<'late'>(resolve => {
        setTimeout(() => {
          resolve('late');
        }, 5000);
      }),
    ]);
    await settled();
    deepStrictEqual(
      [
        scene.hung()?.aborted,
        scene.listed(),
        read === 'late' ? read : idsOf(read),
      ],
      [true, 2, scene.before],
    );
  });

  it('F-0201 AC-20 (c4962-joins-new): the end of the superseded listing leaves the new listing running, and a refresh that comes during it follows it with one read of its own, since only a read the user started may ask a question', async () => {
    const scene = await supersededScene();
    const superseded = scene.view.refresh();
    await settled();
    scene.changePath();
    await superseded;
    await settled();
    const joined = scene.view.refresh();
    await settled();
    scene.release();
    await joined;
    await settled();
    deepStrictEqual(scene.listed(), 3);
  });

  it('F-0201 AC-20 (c4962-no-reread): a change that comes after the supersession makes the new listing read once more, and the superseded one does not read again', async () => {
    const scene = await supersededScene();
    const superseded = scene.view.refresh();
    await settled();
    scene.changePath();
    const changed = scene.view.changed();
    await superseded;
    await settled();
    const afterSuperseded = scene.listed();
    scene.release();
    await changed;
    await settled();
    deepStrictEqual([afterSuperseded, scene.listed()], [2, 3]);
  });

  it('F-0201 AC-20 (c4962-flag-reset): a change that was flagged while the superseded listing ran does not make the new listing read twice', async () => {
    const scene = await supersededScene();
    const superseded = scene.view.refresh();
    await settled();
    const changed = scene.view.changed();
    scene.changePath();
    await settled();
    scene.release();
    await Promise.all([superseded, changed]);
    await settled();
    deepStrictEqual(scene.listed(), 2);
  });

  it('F-0906 7.E1: a view that core registers after the package activated is shown on the next look, once, and then no look is made', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    const first = [
      scene.created.length,
      scene.timers.map(each => each.milliseconds),
    ];
    scene.commands = [`${views.targetsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    await view.refresh();
    deepStrictEqual(
      [first, scene.created.length, scene.timers.length, lines(scene)],
      [[0, [REGISTRATION_POLL_MILLISECONDS]], 1, 1, []],
    );
  });

  it('F-0906 AC-16: a view that is never registered is looked for at each poll, then given up with one log line', async () => {
    const scene = sceneOf();
    scene.commands = [];
    showTargetsWhenRegistered(portsOf(scene));
    for (let poll = 0; poll < REGISTRATION_POLLS; poll += 1) {
      await settled();
      scene.timers.at(-1)?.callback();
    }
    await settled();
    deepStrictEqual(
      [scene.timers.length, scene.created.length, lines(scene)],
      [
        REGISTRATION_POLLS,
        0,
        ['info: the Dev Containers view is not registered, so it is not shown'],
      ],
    );
  });

  it('F-0906 7.E1: disposing while the view is awaited stops the wait, and nothing is shown after', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    view.dispose();
    scene.commands = [`${views.targetsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    deepStrictEqual([scene.stopped, scene.created.length], [1, 0]);
  });

  it('F-0906 7.E1: disposing while a look is in flight leaves the view it finds disposed', async () => {
    const scene = sceneOf();
    const view = showTargetsWhenRegistered(portsOf(scene));
    view.dispose();
    await settled();
    deepStrictEqual(scene.disposed, ['visibility', 'view']);
  });

  it('F-0906 7.E1: a view that is registered at once is shown with no wait, refreshed through the handle, and disposed with it', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    await view.refresh();
    view.dispose();
    deepStrictEqual(
      [scene.timers.length, scene.runs, scene.disposed],
      [0, ['setting ps', 'setting inspect'], ['visibility', 'view']],
    );
  });

  it('F-0708 BR-1: the view says its data has loaded once, after the first load, and not again on later loads', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    const before = scene.loads;
    await view.refresh();
    const first = scene.loads;
    await view.refresh();
    view.dispose();
    deepStrictEqual([before, first, scene.loads], [0, 1, 1]);
  });

  it('F-0906 7.E1: disposing after the view is shown disposes it, and a Refresh before it is shown does nothing', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    await view.refresh();
    scene.commands = [`${views.targetsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    view.dispose();
    deepStrictEqual([scene.runs, scene.disposed], [[], ['visibility', 'view']]);
  });

  it('F-0906 7.E1: a look that fails is logged at error, and the first look too', async () => {
    const scene = sceneOf();
    scene.commandFailure = new Error('no commands');
    showTargetsWhenRegistered(portsOf(scene));
    await settled();
    deepStrictEqual(lines(scene), [
      'error: the Dev Containers view could not be shown: no commands',
    ]);
  });

  it('F-0906 7.E1: a later look that fails is logged by its text when it is not an error', async () => {
    const scene = sceneOf();
    scene.commands = [];
    showTargetsWhenRegistered(portsOf(scene));
    await settled();
    scene.commandFailure = 'plain' as unknown as Error;
    scene.timers[0]?.callback();
    await settled();
    deepStrictEqual(lines(scene), [
      'error: the Dev Containers view could not be shown: plain',
    ]);
  });

  it('F-0901 §16, 6.7: the events process runs only while the view is visible: started on visible, ended on hidden, and ended on dispose', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const {view, provider} = await shown(scene);
    await provider.getChildren(undefined);
    const hidden = scene.docker.setting?.processes.length ?? 0;
    scene.visibility[0]?.(true);
    await settled();
    const started = scene.docker.setting?.processes.map(each => each.argv[0]);
    scene.visibility[0]?.(false);
    await settled();
    const ended = scene.docker.setting?.processes.map(each => each.killed);
    scene.visibility[0]?.(true);
    await settled();
    view.dispose();
    await settled();
    deepStrictEqual(
      [
        hidden,
        started,
        ended,
        scene.docker.setting?.processes.map(each => each.killed),
      ],
      [0, ['events'], [true], [true, true]],
    );
  });

  it('F-0901 §16, 6.7: a view disposed while a rebuild runs does not start the events process when the rebuild ends', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const {view} = await populatedAndVisible(scene);
    const hold = pendingOf<EngineRunOutcome>();
    scene.listing = () => hold.promise;
    const refreshing = view.refresh();
    await settled();
    view.dispose();
    hold.resolve({kind: 'ran', status: 0, stdout: '', stderr: ''});
    await refreshing;
    await settled();
    deepStrictEqual(
      scene.docker.setting?.processes.map(each => each.killed),
      [true],
    );
  });

  it('F-0901 §16, AC-56: a Docker event rebuilds the tree once, after the quiet moment, with one change and no Refresh', async () => {
    const scene = sceneOf();
    const {provider} = await populatedAndVisible(scene);
    scene.containers = [containerOf(OTHER), containerOf(THIRD)];
    scene.docker.setting?.processes[0]?.print(
      '{"Type":"container","Action":"start"}\n',
    );
    await settled();
    const before = idsOf(await rowsOf(provider)).sort();
    scene.timers.at(-1)?.callback();
    await settled();
    deepStrictEqual(
      [before, idsOf(await rowsOf(provider)).sort(), scene.changes],
      [[OTHER], [OTHER, THIRD], 2],
    );
  });

  it('F-0901 AC-40: with the view shown and visible nothing asks the clock for a rebuild: no timer is set without an event', async () => {
    const scene = sceneOf();
    await populatedAndVisible(scene);
    deepStrictEqual(scene.timers.length, 0);
  });

  it('F-0901 §16: a program that is not named gives no events process while the view is visible', async () => {
    const scene = sceneOf();
    scene.dockerPath = 'bin/docker';
    scene.folders = [];
    const {provider} = await shown(scene);
    scene.visibility[0]?.(true);
    await provider.getChildren(undefined);
    await settled();
    deepStrictEqual(Object.keys(scene.docker), []);
  });

  it('F-0901 6.21, AC-44: in a local window a dockerPath change ends the events process and rebuilds with the new program, which gives the Docker welcome when it is missing, and no process', async () => {
    const scene = sceneOf();
    const {provider} = await populatedAndVisible(scene);
    scene.dockerPath = 'bin/docker';
    scene.folders = [];
    scene.pathListeners[0]?.();
    await settled();
    deepStrictEqual(
      [
        scene.docker.setting?.processes.map(each => each.killed),
        await provider.getChildren(undefined),
        scene.contexts.slice(-4),
      ],
      [
        [true],
        [],
        [
          ['remote-containers:needsDockerStartOrInstall', true],
          ['remote-containers:needsSSHCredentials', false],
          ['remote-containers:noContainersWithFolder', false],
          ['remote-containers:noContainersWithoutFolder', false],
        ],
      ],
    );
  });

  it('F-0205 AC-12a, AC-10: with an ssh host that starts with a dash the view lists nothing, shows the Docker welcome and starts no Docker process', async () => {
    const scene = sceneOf();
    scene.dashHost = true;
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    await view.refresh();
    deepStrictEqual(
      [Object.keys(scene.docker), scene.runs, scene.contexts.slice(-4)],
      [
        [],
        [],
        [
          ['remote-containers:needsDockerStartOrInstall', true],
          ['remote-containers:needsSSHCredentials', false],
          ['remote-containers:noContainersWithFolder', false],
          ['remote-containers:noContainersWithoutFolder', false],
        ],
      ],
    );
    view.dispose();
  });

  it('F-0901 6.21: in a local window a dockerPath change to a program that starts restarts the events process on the new engine', async () => {
    const scene = sceneOf();
    await populatedAndVisible(scene);
    scene.dockerPath = '/other/docker';
    scene.pathListeners[0]?.();
    await settled();
    deepStrictEqual(
      [
        [...new Set(scene.engineFiles)],
        scene.docker.setting?.processes.length,
        scene.docker.setting?.processes.map(each => each.killed),
      ],
      [['docker', '/other/docker'], 2, [true, false]],
    );
  });

  it('F-0901 6.21: a dockerPath change while the view is hidden rebuilds and starts no process', async () => {
    const scene = sceneOf();
    await populated(scene);
    scene.runs.length = 0;
    scene.pathListeners[0]?.();
    await settled();
    deepStrictEqual(
      [scene.runs, Object.keys(scene.docker)],
      [['background ps', 'background inspect'], []],
    );
  });

  it('F-0901 6.21 step 4, AC-45: in a dev container window a dockerPath change changes nothing: no rebuild, the events process stays on the held engine, and a container created afterwards still appears', async () => {
    const scene = sceneOf();
    const {provider} = await shownInDevContainer(scene);
    scene.dockerPath = '/changed/docker';
    scene.pathListeners[0]?.();
    await settled();
    const unchanged = [
      [...scene.runs],
      scene.docker.held?.processes.map(each => each.killed),
    ];
    scene.containers = [containerOf(OWN_ID), containerOf(OTHER)];
    scene.docker.held?.processes[0]?.print('{"Type":"container"}\n');
    await settled();
    scene.timers.at(-1)?.callback();
    await settled();
    deepStrictEqual(
      [
        unchanged,
        scene.docker.held?.processes.length,
        scene.runs,
        scene.engineFiles,
        idsOf(await rowsOf(provider)).sort(),
      ],
      [
        [[], [false]],
        1,
        ['held ps', 'held inspect'],
        [],
        [OWN_ID, OTHER].sort(),
      ],
    );
  });

  it('F-0201 AC-55, BR-1: untrusted, a relative dockerPath names no program: no engine is made, nothing is listed and the Docker welcome shows', async () => {
    const scene = sceneOf();
    scene.dockerPath = 'tools/dk';
    scene.trusted = false;
    const {provider} = await shown(scene);
    deepStrictEqual(
      [
        await provider.getChildren(undefined),
        scene.engineFiles,
        scene.runs,
        scene.contexts.slice(-4),
      ],
      [
        [],
        [],
        [],
        [
          ['remote-containers:needsDockerStartOrInstall', true],
          ['remote-containers:needsSSHCredentials', false],
          ['remote-containers:noContainersWithFolder', false],
          ['remote-containers:noContainersWithoutFolder', false],
        ],
      ],
    );
  });

  it('F-0201 AC-55, BR-1: untrusted, a bare name and an absolute path still name their programs, and a trusted window resolves a relative one against its folder', async () => {
    const engines = [];
    for (const [value, trusted] of [
      ['docker', false],
      ['/opt/docker', false],
      ['tools/dk', true],
    ] as const) {
      const scene = sceneOf();
      scene.dockerPath = value;
      scene.trusted = trusted;
      const {provider} = await shown(scene);
      await provider.getChildren(undefined);
      engines.push(scene.engineFiles);
    }
    deepStrictEqual(engines, [
      ['docker'],
      ['/opt/docker'],
      ['/w/proj/tools/dk'],
    ]);
  });

  it('F-0201 AC-55, BR-1: a grant of trust reads the list again with the folder’s file, and a window that holds a connection changes nothing', async () => {
    const scene = sceneOf();
    scene.dockerPath = 'tools/dk';
    scene.trusted = false;
    scene.containers = [containerOf(OTHER)];
    const {provider} = await shown(scene);
    const before = idsOf(await rowsOf(provider));
    scene.trusted = true;
    scene.trustListeners[0]?.();
    await settled();
    const held = sceneOf();
    held.held = connectionOf(held, OWN_ID);
    held.trusted = false;
    await shown(held);
    held.runs.length = 0;
    held.trustListeners[0]?.();
    await settled();
    deepStrictEqual(
      [before, idsOf(await rowsOf(provider)), scene.engineFiles, held.runs],
      [[], [OTHER], ['/w/proj/tools/dk'], []],
    );
  });

  it('F-0201 AC-55: the trust subscription ends with the view', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    const subscribed = scene.trustSubscriptions;
    view.dispose();
    deepStrictEqual([subscribed, scene.trustSubscriptions], [1, 0]);
  });

  it('F-0205 AC-39, BR-17: a shown view listens for a change of the engine once, a hidden one not at all, and the listening ends with the view', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    const beforeShown = scene.engineSubscriptions;
    scene.visibility[0]?.(true);
    scene.visibility[0]?.(true);
    const whileShown = scene.engineSubscriptions;
    scene.visibility[0]?.(false);
    const whileHidden = scene.engineSubscriptions;
    scene.visibility[0]?.(true);
    const shownAgain = scene.engineSubscriptions;
    view.dispose();
    deepStrictEqual(
      [
        beforeShown,
        whileShown,
        whileHidden,
        shownAgain,
        scene.engineSubscriptions,
      ],
      [0, 1, 0, 1, 0],
    );
  });

  it('F-0205 AC-39, BR-17: in a local window a change of the engine ends the events process, reads the containers again and restarts the events', async () => {
    const scene = sceneOf();
    await populatedAndVisible(scene);
    scene.runs.length = 0;
    scene.engineListeners[0]?.();
    await settled();
    deepStrictEqual(
      [scene.runs, scene.docker.setting?.processes.map(each => each.killed)],
      [
        ['background ps', 'background inspect'],
        [true, false],
      ],
    );
  });

  it('F-0205 AC-26, AC-47, AC-55: what the user started (the view shown, a Refresh) reads with the engine that may ask a question, and what the window started (a change of the engine, of the Docker program or of the trust, a Docker event) reads with the one that may not', async () => {
    const scene = sceneOf();
    const {view} = await populatedAndVisible(scene);
    async function read(start: () => unknown): Promise<string[]> {
      scene.runs.length = 0;
      await start();
      await settled();
      return scene.runs.filter(run => run.endsWith(' ps'));
    }
    const shownAgain = await read(() => {
      scene.visibility[0]?.(false);
      scene.visibility[0]?.(true);
    });
    const refreshed = await read(() => view.refresh());
    const engineChanged = await read(() => scene.engineListeners[0]?.());
    const pathChanged = await read(() => scene.pathListeners[0]?.());
    const trustGranted = await read(() => scene.trustListeners[0]?.());
    const event = await read(() => {
      scene.docker.setting?.processes
        .at(-1)
        ?.print('{"Type":"container","Action":"start"}\n');
      scene.timers.at(-1)?.callback();
    });
    deepStrictEqual(
      [shownAgain, refreshed, engineChanged, pathChanged, trustGranted, event],
      [
        ['setting ps'],
        ['setting ps'],
        ['background ps'],
        ['background ps'],
        ['background ps'],
        ['background ps'],
      ],
    );
  });

  it('F-0205 AC-11, AC-19, AC-26, AC-47, BR-20: a failed listing shows the generic welcome after a box was answered or dismissed, the credentials welcome after the window’s own listing was refused or a remembered answer failed again, and a user’s listing that meets a remembered decline leaves what the view showed', async () => {
    const scene = sceneOf();
    const {view, provider} = await shown(scene);
    scene.visibility[0]?.(true);
    function failingWith(flags: Partial<QuestionOutcome>): void {
      scene.listing = () => {
        Object.assign(scene.outcomes.at(-1) ?? {}, flags);
        return {kind: 'ran', status: 1, stdout: '', stderr: 'denied'};
      };
    }
    function welcomeNow(): string | undefined {
      return scene.contexts.slice(-4).find(([, value]) => value)?.[0];
    }
    async function after(
      flags: Partial<QuestionOutcome>,
      start: () => unknown,
    ): Promise<string | undefined> {
      failingWith(flags);
      await start();
      await settled();
      return welcomeNow();
    }
    const seen = [
      await after({boxClosed: true}, () => provider.getChildren(undefined)),
      await after({declinedApplied: true, refused: true}, () => view.refresh()),
      await after({refused: true}, () => scene.engineListeners[0]?.()),
      await after({declinedApplied: true, refused: true}, () => view.refresh()),
      await after({replayed: true}, () => view.refresh()),
      await after({boxClosed: true}, () => view.refresh()),
    ];
    deepStrictEqual(seen, [
      'remote-containers:needsDockerStartOrInstall',
      'remote-containers:needsDockerStartOrInstall',
      'remote-containers:needsSSHCredentials',
      'remote-containers:needsSSHCredentials',
      'remote-containers:needsSSHCredentials',
      'remote-containers:needsDockerStartOrInstall',
    ]);
  });

  it('F-0205 BR-17, BR-19: in a dev container window a change of the engine changes nothing: no read and the events process stays', async () => {
    const scene = sceneOf();
    await shownInDevContainer(scene);
    scene.engineListeners[0]?.();
    await settled();
    deepStrictEqual(
      [scene.runs, scene.docker.held?.processes.map(each => each.killed)],
      [[], [false]],
    );
  });

  it('F-0901 6.21: the dockerPath subscription ends with the view', async () => {
    const scene = sceneOf();
    const {view} = await shown(scene);
    const subscribed = scene.pathSubscriptions;
    view.dispose();
    deepStrictEqual([subscribed, scene.pathSubscriptions], [1, 0]);
  });

  it('F-0901 AC-6 (c3769-tooltip): a row’s tooltip is shown as a markdown text of the same words, and a header has none', () => {
    deepStrictEqual(
      [
        specOf(rowOf({})).tooltipAsText,
        specOf(groupOf('Group x')).tooltipAsText,
      ],
      [true, undefined],
    );
  });

  it('F-0901 AC-27, 6.11: a row with lines gives them as its tooltip, and a row without gives its string', () => {
    const lines = [
      {icon: 'vm', text: 'Label (name)'},
      {icon: 'vm', text: 'Connected'},
    ] as const;
    deepStrictEqual(
      [specOf(rowOf({tooltipLines: lines})).tooltip, specOf(rowOf({})).tooltip],
      [lines, 'Label (name) Running'],
    );
  });

  it('F-0901 3.3, BR-13: a header is expanded and bare, and a row carries its id, texts and token string, and is expanded only with children under it', () => {
    const child = rowOf({id: 'child'});
    deepStrictEqual(
      [
        specOf(groupOf('Group x')),
        specOf(rowOf({})),
        specOf(rowOf({children: [child]})).expanded,
      ],
      [
        {
          id: 'devContainers',
          label: 'Group x',
          description: undefined,
          tooltip: undefined,
          contextValue: undefined,
          expanded: true,
          icon: undefined,
        },
        {
          id: 'row',
          label: 'Label',
          description: 'name',
          tooltip: 'Label (name) Running',
          tooltipAsText: true,
          contextValue: 'container dev running',
          expanded: false,
          icon: {kind: 'theme', id: 'vm-running'},
        },
        true,
      ],
    );
  });

  it('F-0901 BR-4: the window own row has the package icon vm-active, and the other states have the codicons vm-running, vm and vm-outline', () => {
    deepStrictEqual(
      (['vmActive', 'vmRunning', 'vm', 'vmOutline'] as const).map(
        icon => specOf(rowOf({icon})).icon,
      ),
      [
        {kind: 'resource', file: 'vm-active.svg'},
        {kind: 'theme', id: 'vm-running'},
        {kind: 'theme', id: 'vm'},
        {kind: 'theme', id: 'vm-outline'},
      ],
    );
  });

  it('F-0901 AC-38, AC-13 (c165-recent-icon-part): the folder row that is not the window’s own, a recent folder of an attached container or the folder of a Compose dev container, has the package icon folder.svg, and the package icon folder-active.svg while it is the window’s own', () => {
    deepStrictEqual(
      (['folder', 'folderActive'] as const).map(
        icon => specOf(rowOf({icon})).icon,
      ),
      [
        {kind: 'resource', file: 'folder.svg'},
        {kind: 'resource', file: 'folder-active.svg'},
      ],
    );
  });

  it('F-0901 AC-38, AC-13, BR-8 (c165-recent-icon-compose): the folder row of a Compose dev container, from a window that holds nothing, has the icon folder.svg, its label as its tooltip and the two open actions inline and in its menu, and no Close Workspace, Reopen or Remove Recent Folder', async () => {
    const scene = sceneOf();
    scene.containers = [composeContainerOf(OTHER)];
    scene.existing = new Set([COMPOSE_CONFIGURATION]);
    const {provider} = await shown(scene);
    const children = await childRowsOf(provider);
    const [child] = children;
    deepStrictEqual(
      [
        children.length,
        child === undefined ? undefined : provider.getTreeItem(child),
        child === undefined ? undefined : actionsOfItem(provider, child),
      ],
      [
        1,
        {
          id: `${OTHER}/folder`,
          label: 'proj',
          description: '/workspaces/proj',
          tooltip: 'proj',
          tooltipAsText: true,
          contextValue: 'folder openFolder',
          expanded: false,
          icon: {kind: 'resource', file: 'folder.svg'},
        },
        {
          inline: OPEN_ACTIONS,
          menu: OPEN_ACTIONS,
        },
      ],
    );
  });

  it('F-0901 AC-38, BR-8 (c165-active-icon-compose): from the window of the container the folder row has the icon folder-active.svg, the tooltip Active Folder with its label, no inline action and the menu Close Workspace and Reopen Folder Locally', async () => {
    const scene = sceneOf();
    scene.containers = [composeContainerOf(OWN_ID)];
    scene.existing = new Set([COMPOSE_CONFIGURATION]);
    scene.held = connectionOf(scene, OWN_ID);
    const {provider} = await shown(scene);
    const children = await childRowsOf(provider);
    const [child] = children;
    const item = child === undefined ? undefined : provider.getTreeItem(child);
    deepStrictEqual(
      [
        children.length,
        item?.icon,
        item?.tooltip,
        item?.contextValue,
        child === undefined ? undefined : actionsOfItem(provider, child),
      ],
      [
        1,
        {kind: 'resource', file: 'folder-active.svg'},
        'Active Folder proj',
        'folder own activeFolder',
        {inline: [], menu: ['Close Workspace', 'Reopen Folder Locally']},
      ],
    );
  });

  it('F-0906 AC-16, 7.E1: without the focus command no tree view is made and nothing is read', async () => {
    const scene = sceneOf();
    scene.commands = ['workbench.action.reloadWindow'];
    const view = await showTargets(portsOf(scene));
    deepStrictEqual(
      [view, scene.created, scene.runs, scene.contexts, lines(scene)],
      [undefined, [], [], [], []],
    );
  });

  it('F-0901 BR-13: the tree view is made for targetsContainers; the first request reads the engine once, and the groups and rows come from the model with their ids', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER), containerOf(THIRD)];
    const {provider} = await shown(scene);
    const first = await provider.getChildren(undefined);
    const second = await provider.getChildren(undefined);
    deepStrictEqual(
      [
        scene.created.map(each => each.viewId),
        scene.runs,
        idsOf(first),
        idsOf(second),
        idsOf(await rowsOf(provider)).sort(),
      ],
      [
        ['targetsContainers'],
        ['setting ps', 'setting inspect'],
        ['otherContainers'],
        ['otherContainers'],
        [OTHER, THIRD],
      ],
    );
  });

  it('F-0901 6.1: a row has nothing under it in 0.4', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const {provider} = await shown(scene);
    const [target] = await rowsOf(provider);
    deepStrictEqual(await provider.getChildren(target), []);
  });

  it('F-0901 AC-15, BR-12, AC-56: a Refresh builds the next tree and fires one change; the first population fires none', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    const {view, provider} = await shown(scene);
    await provider.getChildren(undefined);
    const afterFirst = scene.changes;
    scene.containers = [containerOf(OTHER), containerOf(THIRD)];
    await view.refresh();
    deepStrictEqual(
      [afterFirst, scene.changes, idsOf(await rowsOf(provider)).sort()],
      [0, 1, [OTHER, THIRD]],
    );
  });

  it('F-0901 BR-12: while a read runs, the previous tree is what a request gets, never an empty one, and the new tree replaces it when the read ends', async () => {
    const scene = sceneOf();
    const {view, provider, hold} = await populatedThenHeld(scene);
    const refreshing = view.refresh();
    await settled();
    const during = idsOf(await rowsOf(provider));
    hold.resolve({kind: 'ran', status: 0, stdout: `${THIRD}\n`, stderr: ''});
    scene.containers = [containerOf(THIRD)];
    scene.listing = undefined;
    await refreshing;
    deepStrictEqual(
      [during, idsOf(await rowsOf(provider))],
      [[OTHER], [THIRD]],
    );
  });

  it('F-0901 BR-12: two Refreshes during one read make one read', async () => {
    const scene = sceneOf();
    const {view, hold} = await populatedThenHeld(scene);
    scene.runs.length = 0;
    const refreshes = Promise.all([view.refresh(), view.refresh()]);
    await settled();
    hold.resolve({kind: 'ran', status: 0, stdout: `${OTHER}\n`, stderr: ''});
    await refreshes;
    deepStrictEqual(scene.runs, ['setting ps', 'setting inspect']);
  });

  it('F-0901 AC-13 (c165-changed-registered-part): a change before core registers the view reads nothing, and once it is registered the change reads the list again', async () => {
    const scene = sceneOf();
    scene.commands = [];
    const view = showTargetsWhenRegistered(portsOf(scene));
    await settled();
    await view.changed();
    const before = [...scene.runs];
    scene.commands = [`${views.targetsContainers}.focus`];
    scene.timers[0]?.callback();
    await settled();
    scene.runs.length = 0;
    await view.changed();
    view.dispose();
    deepStrictEqual([before, scene.runs], [[], ['background ps']]);
  });

  it('F-0901 AC-13 (c165-changed-part): a change during a read makes another read follow it, which two refreshes do not, and without a read it is one read', async () => {
    const scene = sceneOf();
    const {view, hold} = await populatedThenHeld(scene);
    scene.runs.length = 0;
    const during = Promise.all([view.refresh(), view.changed()]);
    await settled();
    hold.resolve({kind: 'ran', status: 0, stdout: `${OTHER}\n`, stderr: ''});
    await during;
    const afterChange = [...scene.runs];
    scene.runs.length = 0;
    await view.changed();
    deepStrictEqual(
      [afterChange, scene.runs],
      [
        ['setting ps', 'setting inspect', 'setting ps', 'setting inspect'],
        ['background ps', 'background inspect'],
      ],
    );
  });

  it('F-0901 7.E1: each welcome key is set for its welcome, and no key for a tree with containers', async () => {
    const seen: unknown[] = [];
    const cases: Array<(scene: Scene) => void> = [
      scene => {
        scene.listing = () => ({kind: 'failed', detail: 'spawn docker ENOENT'});
      },
      scene => {
        scene.containers = [];
      },
      scene => {
        scene.containers = [];
        scene.folders = [];
      },
      scene => {
        scene.containers = [containerOf(OTHER)];
      },
    ];
    for (const steer of cases) {
      const scene = sceneOf();
      steer(scene);
      const {provider} = await shown(scene);
      await provider.getChildren(undefined);
      seen.push(scene.contexts);
    }
    deepStrictEqual(seen, [
      [
        ['remote-containers:needsDockerStartOrInstall', true],
        ['remote-containers:needsSSHCredentials', false],
        ['remote-containers:noContainersWithFolder', false],
        ['remote-containers:noContainersWithoutFolder', false],
      ],
      [
        ['remote-containers:needsDockerStartOrInstall', false],
        ['remote-containers:needsSSHCredentials', false],
        ['remote-containers:noContainersWithFolder', true],
        ['remote-containers:noContainersWithoutFolder', false],
      ],
      [
        ['remote-containers:needsDockerStartOrInstall', false],
        ['remote-containers:needsSSHCredentials', false],
        ['remote-containers:noContainersWithFolder', false],
        ['remote-containers:noContainersWithoutFolder', true],
      ],
      [
        ['remote-containers:needsDockerStartOrInstall', false],
        ['remote-containers:needsSSHCredentials', false],
        ['remote-containers:noContainersWithFolder', false],
        ['remote-containers:noContainersWithoutFolder', false],
      ],
    ]);
  });

  it('F-0901 7.E1: an engine that cannot be listed, in each way, shows no group and sets the Docker welcome, with the reason in the log', async () => {
    const outcomes: Array<(scene: Scene) => void> = [
      scene => {
        scene.listing = () => ({kind: 'failed', detail: 'spawn docker ENOENT'});
      },
      scene => {
        scene.listing = () => ({
          kind: 'ran',
          status: 1,
          stdout: '',
          stderr: 'Cannot connect',
        });
      },
      scene => {
        scene.containers = [containerOf(OTHER)];
        scene.inspecting = () => ({kind: 'failed', detail: 'killed'});
      },
      scene => {
        scene.containers = [containerOf(OTHER)];
        scene.inspecting = () => ({
          kind: 'ran',
          status: 0,
          stdout: 'not json',
          stderr: '',
        });
      },
      scene => {
        scene.dockerPath = 'bin/docker';
        scene.folders = [];
      },
    ];
    const seen: unknown[] = [];
    for (const steer of outcomes) {
      const scene = sceneOf();
      steer(scene);
      const {provider} = await shown(scene);
      seen.push([
        await provider.getChildren(undefined),
        scene.contexts[0],
        lines(scene),
      ]);
    }
    deepStrictEqual(seen, [
      [
        [],
        ['remote-containers:needsDockerStartOrInstall', true],
        ['info: the containers could not be listed: spawn docker ENOENT'],
      ],
      [
        [],
        ['remote-containers:needsDockerStartOrInstall', true],
        ['info: the containers could not be listed: exit status 1'],
      ],
      [
        [],
        ['remote-containers:needsDockerStartOrInstall', true],
        ['info: the containers could not be listed: killed'],
      ],
      [
        [],
        ['remote-containers:needsDockerStartOrInstall', true],
        [
          'info: the containers could not be listed: the engine answered with something that is not a list',
        ],
      ],
      [
        [],
        ['remote-containers:needsDockerStartOrInstall', true],
        [
          'info: the containers could not be listed: no Docker program is named',
        ],
      ],
    ]);
  });

  it('F-0901 BR-12: a container that went between the list and the inspect leaves the others listed, since docker inspect still prints them', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OTHER)];
    scene.inspecting = () => ({
      kind: 'ran',
      status: 1,
      stdout: inspectJson([containerOf(OTHER)]),
      stderr: 'Error: No such container: gone',
    });
    const {provider} = await shown(scene);
    deepStrictEqual(idsOf(await rowsOf(provider)), [OTHER]);
  });

  it('F-0901 6.21: the engine is the one the setting names now, made for the program, with a relative path against the first folder', async () => {
    const scene = sceneOf();
    scene.dockerPath = 'bin/docker';
    const {provider} = await shown(scene);
    await provider.getChildren(undefined);
    deepStrictEqual(scene.engineFiles, ['/w/proj/bin/docker']);
  });

  it('F-0901 6.21 step 4, AC-45: in a dev container window the held connection engine reads the list, also after dockerPath names another program', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OWN_ID)];
    scene.held = connectionOf(scene, OWN_ID);
    scene.dockerPath = '/changed/docker';
    const {provider} = await shown(scene);
    await provider.getChildren(undefined);
    deepStrictEqual(
      [scene.runs, scene.engineFiles],
      [['held ps', 'held inspect'], []],
    );
  });

  it('F-0901 AC-4: the window own container is the row of the held connection, with the vm-active icon', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OWN_ID), containerOf(OTHER)];
    scene.held = connectionOf(scene, OWN_ID);
    const {provider} = await shown(scene);
    const rows = await rowsOf(provider);
    const own = rows.find(entry => entry.id === OWN_ID);
    const other = rows.find(entry => entry.id === OTHER);
    deepStrictEqual(
      [
        tokensOf(own).includes('own'),
        tokensOf(other).includes('own'),
        own === undefined ? undefined : specOf(own).icon,
      ],
      [true, false, {kind: 'resource', file: 'vm-active.svg'}],
    );
  });

  it('#3776, F-0903 AC-37: a pod window lists the local engine’s containers as an unconnected window does, with none marked as its own, even one whose id is the pod’s', async () => {
    const scene = sceneOf();
    scene.containers = [containerOf(OWN_ID), containerOf(OTHER)];
    scene.held = {...connectionOf(scene, OWN_ID), podWindow: true};
    const {provider} = await shown(scene);
    const rows = await rowsOf(provider);
    deepStrictEqual(
      [
        scene.runs[0],
        rows.map(entry => entry.id).sort(),
        rows.filter(entry => tokensOf(entry).includes('own')).length,
      ],
      ['setting ps', [OTHER, OWN_ID].sort(), 0],
    );
  });

  it('F-0901 AC-30, AC-31, AC-42, AC-43, BR-11: the configuration token of a dev container follows the file the label names, else the default files of its folder, and a repository one has no file to miss', async () => {
    const scene = sceneOf();
    scene.containers = [
      containerOf('d1', {'devcontainer.local_folder': '/f/none'}),
      containerOf('d2', {'devcontainer.local_folder': '/f/root'}),
      containerOf('d3', {
        'devcontainer.local_folder': '/f/named',
        'devcontainer.config_file': '/f/named/.devcontainer/other.json',
      }),
      containerOf('d4', {
        'devcontainer.local_folder': '/f/missing',
        'devcontainer.config_file': '/f/missing/.devcontainer/gone.json',
      }),
      containerOf('d5', {'devcontainer.local_folder': '/f/main'}),
      containerOf('d6', {'vsch.local.repository': 'https://example.test/r'}),
      containerOf('d7'),
    ];
    scene.existing = new Set([
      '/f/root/.devcontainer.json',
      '/f/named/.devcontainer/other.json',
      '/f/missing/.devcontainer/devcontainer.json',
      '/f/main/.devcontainer/devcontainer.json',
    ]);
    const {provider} = await shown(scene);
    const rows = await rowsOf(provider);
    deepStrictEqual(
      rows
        .filter(entry => tokensOf(entry).includes('configuration'))
        .map(entry => entry.id)
        .sort(),
      ['d2', 'd3', 'd5', 'd6'],
    );
  });

  it('F-0901 6.7: becoming visible rebuilds the tree, hiding does not', async () => {
    const scene = sceneOf();
    await populated(scene);
    scene.runs.length = 0;
    scene.visibility[0]?.(false);
    await settled();
    const hidden = [...scene.runs];
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual(
      [hidden, scene.runs, scene.changes],
      [[], ['setting ps', 'setting inspect'], 1],
    );
  });

  it('F-0901 6.7: a rebuild that fails when the view becomes visible is logged at error, and is not unhandled', async () => {
    const scene = sceneOf();
    const {provider} = await shown(scene);
    await provider.getChildren(undefined);
    scene.contextFailure = new Error('no context');
    scene.visibility[0]?.(true);
    await settled();
    deepStrictEqual(
      lines(scene).filter(line => line.startsWith('error')),
      ['error: the Dev Containers view could not be rebuilt: no context'],
    );
  });

  it('F-0901 6.7: a rejection that is not an error is logged by its text', async () => {
    const scene = sceneOf();
    const {provider} = await shown(scene);
    await provider.getChildren(undefined);
    const failing = pendingOf<EngineRunOutcome>();
    scene.listing = () => failing.promise;
    scene.visibility[0]?.(true);
    failing.reject('plain');
    await settled();
    deepStrictEqual(
      lines(scene).filter(line => line.startsWith('error')),
      ['error: the Dev Containers view could not be rebuilt: plain'],
    );
  });

  it('F-0906 7.E1: disposing ends the visibility subscription and the tree view once, aborts a read that runs, and sets no key afterwards', async () => {
    const scene = sceneOf();
    const {view, hold} = await populatedThenHeld(scene);
    scene.contexts.length = 0;
    const refreshing = view.refresh();
    await settled();
    view.dispose();
    view.dispose();
    hold.resolve({kind: 'failed', detail: 'aborted'});
    await refreshing;
    deepStrictEqual(
      [
        scene.disposed,
        scene.signals.at(-1)?.aborted,
        scene.contexts,
        scene.changes,
      ],
      [['visibility', 'view'], true, [], 0],
    );
  });
});
