import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  isSuppressed,
  type NotificationRoot,
  type NotificationVariant,
  offerReopen,
  REOPEN_NOTIFICATION_KEY,
  type ReopenNotificationPorts,
  resetReopenNotification,
  workspaceKindOf,
} from '../../src/open/reopen-notification.ts';

const S426 =
  'Folder contains a Dev Container configuration file. Reopen folder to develop in a container ([learn more](https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md)).';
const S427 =
  'Workspace contains a Dev Container configuration file. Reopen workspace to develop in a container ([learn more](https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md)).';
const FOLLOW_UP_WORKSPACE =
  "Don't show again for the current workspace or for any workspace?";
const REOPEN = 'Reopen in Container';
const SUPPRESS = "Don't Show Again...";
const FOLLOW_UP = "Don't show again for the current folder or for any folder?";

/** A memento that records its writes. */
interface RecordingMemento {
  stored: unknown;
  writes: unknown[];
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

function mementoOf(stored?: unknown): RecordingMemento {
  const memento: RecordingMemento = {
    stored,
    writes: [],
    get: key => (key === REOPEN_NOTIFICATION_KEY ? memento.stored : undefined),
    update: (key, value) => {
      memento.writes.push([key, value]);
      memento.stored = value;
      return Promise.resolve();
    },
  };
  return memento;
}

/** A root of the window's workspace: its URI path is its file system path unless a row says otherwise. */
function rootOf(
  scheme: string,
  fsPath: string,
  authority = '',
): NotificationRoot {
  return {scheme, fsPath, path: fsPath, authority};
}

/** What a row steers, and what the fakes recorded. */
interface Scene {
  global: RecordingMemento;
  workspace: RecordingMemento;
  window: ReopenNotificationPorts['window'];
  configuration: 'none' | 'folder' | 'external';
  /** The kind of a root that differs from `configuration`, by path. */
  rootKinds: Record<string, 'none' | 'folder' | 'external'>;
  /** Whether each lookup was allowed to look outside the folder, in the order asked. */
  askedExternal: boolean[];
  /** What each `show` answers, in order. */
  answers: Array<string | undefined>;
  shown: Array<[string, readonly string[]]>;
  reopened: number;
  asked: string[];
  /** The roots the configuration was asked for, in order. */
  askedRoots: NotificationRoot[];
  sink: MemorySink;
}

function sceneOf(): Scene {
  return {
    global: mementoOf(),
    workspace: mementoOf(),
    window: {
      remoteName: undefined,
      workspace: 'none',
      folders: [rootOf('file', '/w/p')],
    },
    configuration: 'folder',
    rootKinds: {},
    askedExternal: [],
    answers: [],
    shown: [],
    reopened: 0,
    asked: [],
    askedRoots: [],
    sink: new MemorySink(),
  };
}

async function offered(
  scene: Scene,
  now = 1000,
  variant?: NotificationVariant,
): Promise<void> {
  await offerReopen(
    {
      window: scene.window,
      global: scene.global,
      workspace: scene.workspace,
      configurationKind: (root, external) => {
        scene.asked.push(root.fsPath);
        scene.askedRoots.push(root);
        scene.askedExternal.push(external);
        const kind = scene.rootKinds[root.fsPath] ?? scene.configuration;
        // A lookup that may not look outside the folder finds no external configuration.
        return Promise.resolve(
          kind === 'external' && !external ? 'none' : kind,
        );
      },
      show: (message, buttons) => {
        scene.shown.push([message, buttons]);
        return Promise.resolve(scene.answers.shift());
      },
      reopen: () => {
        scene.reopened += 1;
        return Promise.resolve();
      },
      now: () => now,
      translate: template => template,
      logger: createLogger(scene.sink, {minimumLevel: () => 'info'}),
    },
    variant,
  );
}

function lines(scene: Scene): string[] {
  return scene.sink.lines.map(line => `${line.level}: ${line.message}`);
}

const S368 =
  'There is a [Dev Container configuration](command:remote-containers.openDevContainerFile) available for this repository. Reopen folder to develop in a container ([learn more](https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md)).';

const S427_S368 =
  'There is a [Dev Container configuration](command:remote-containers.openDevContainerFile) available for this repository. Reopen workspace to develop in a container ([learn more](https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md)).';

describe('the reopen notification (card containers-23, F-0402)', () => {
  it('F-0402 6.2, F-0406 AC-31: a workspace file on this machine or on a host is a saved workspace, an unsaved one is untitled, and none is no workspace', () => {
    deepStrictEqual(
      [
        workspaceKindOf(undefined),
        workspaceKindOf({scheme: 'file'}),
        workspaceKindOf({scheme: 'vscode-remote'}),
        workspaceKindOf({scheme: 'untitled'}),
      ],
      ['none', 'saved', 'saved', 'untitled'],
    );
  });

  it('F-0402 AC-1, AC-10: a local folder with a configuration shows S426 with S186 and the two buttons, and no sentence or button that offers to clone it in a volume, on any host', async () => {
    const scene = sceneOf();
    await offered(scene);
    deepStrictEqual(scene.shown, [[S426, [REOPEN, SUPPRESS]]]);
  });

  it('F-0302 AC-5: the user data variant shows S368 with the same buttons, without asking the folder for a configuration', async () => {
    const scene = sceneOf();
    scene.configuration = 'none';
    await offered(scene, 1000, 'userData');
    deepStrictEqual(
      [scene.shown, scene.asked],
      [[[S368, [REOPEN, SUPPRESS]]], []],
    );
  });

  it('F-0302 BR-4: a folder with a stored configuration shows the S368 variant, whether or not its own files hold one too', async () => {
    const scene = sceneOf();
    scene.configuration = 'external';
    await offered(scene);
    deepStrictEqual(
      [scene.shown, scene.asked],
      [[[S368, [REOPEN, SUPPRESS]]], ['/w/p']],
    );
  });

  it('F-0302 AC-5: the user data variant is suppressed like the folder one', async () => {
    const scene = sceneOf();
    scene.workspace = mementoOf({suppressedAt: 500});
    await offered(scene, 1000, 'userData');
    deepStrictEqual(scene.shown, []);
  });

  it('F-0402 AC-2: Reopen in Container runs the reopen command and stores nothing', async () => {
    const scene = sceneOf();
    scene.answers = [REOPEN];
    await offered(scene);
    deepStrictEqual(
      [scene.reopened, scene.global.writes, scene.workspace.writes],
      [1, [], []],
    );
  });

  it('F-0402 AC-3: Don’t Show Again... shows the follow-up', async () => {
    const scene = sceneOf();
    scene.answers = [SUPPRESS];
    await offered(scene);
    deepStrictEqual(scene.shown[1], [
      FOLLOW_UP,
      ['Any Folder', 'Current Folder'],
    ]);
  });

  it('F-0402 AC-4: Current Folder stores the time in the workspace state', async () => {
    const scene = sceneOf();
    scene.answers = [SUPPRESS, 'Current Folder'];
    await offered(scene);
    deepStrictEqual(
      [scene.workspace.writes, scene.global.writes],
      [[[REOPEN_NOTIFICATION_KEY, {suppressedAt: 1000}]], []],
    );
  });

  it('F-0402 AC-5: Any Folder stores the time in the global state and keeps the reset time', async () => {
    const scene = sceneOf();
    scene.global = mementoOf({resetAt: 5});
    scene.answers = [SUPPRESS, 'Any Folder'];
    await offered(scene);
    deepStrictEqual(scene.global.writes, [
      [REOPEN_NOTIFICATION_KEY, {resetAt: 5, suppressedAt: 1000}],
    ]);
  });

  it('F-0402 AC-12: a dismissed notification or follow-up stores nothing', async () => {
    const dismissed = sceneOf();
    await offered(dismissed);
    const followUp = sceneOf();
    followUp.answers = [SUPPRESS, undefined];
    await offered(followUp);
    deepStrictEqual(
      [dismissed, followUp].map(scene => [
        scene.global.writes,
        scene.workspace.writes,
      ]),
      [
        [[], []],
        [[], []],
      ],
    );
  });

  it('F-0402 7.E2: a suppressed window shows nothing, by the workspace or by the global state', async () => {
    const byWorkspace = sceneOf();
    byWorkspace.workspace = mementoOf({suppressedAt: 10});
    const byGlobal = sceneOf();
    byGlobal.global = mementoOf({suppressedAt: 10});
    await offered(byWorkspace);
    await offered(byGlobal);
    deepStrictEqual([byWorkspace.shown, byGlobal.shown], [[], []]);
  });

  it('F-0402 BR-6: a reset newer than the suppression shows it again, and a suppression after the reset suppresses again', async () => {
    const reset = sceneOf();
    reset.global = mementoOf({suppressedAt: 10, resetAt: 20});
    reset.workspace = mementoOf({suppressedAt: 15});
    const again = sceneOf();
    again.global = mementoOf({resetAt: 20});
    again.workspace = mementoOf({suppressedAt: 30});
    await offered(reset);
    await offered(again);
    deepStrictEqual([reset.shown.length, again.shown.length], [1, 0]);
  });

  it('F-0402 BR-6: equal times do not suppress', () => {
    deepStrictEqual(
      isSuppressed({suppressedAt: 20, resetAt: 20}, undefined),
      false,
    );
  });

  it('F-0402 BR-6: a stored value that is not an object, or a field that is not a finite number, counts as absent', () => {
    deepStrictEqual(
      [
        isSuppressed('x', undefined),
        isSuppressed(undefined, {suppressedAt: 'soon'}),
        isSuppressed({suppressedAt: Number.NaN}, undefined),
        isSuppressed(null, null),
        isSuppressed({suppressedAt: Infinity}, undefined),
      ],
      [false, false, false, false, false],
    );
  });

  it('F-0402 7.E1: a folder without a configuration shows nothing and logs nothing', async () => {
    const scene = sceneOf();
    scene.configuration = 'none';
    await offered(scene);
    deepStrictEqual(
      [scene.shown, lines(scene), scene.asked],
      [[], [], ['/w/p']],
    );
  });

  it('F-0402 AC-13: a window of a dev container or of an attached container shows nothing, and the configuration is not looked for', async () => {
    const seen = [];
    for (const remoteName of ['dev-container', 'attached-container']) {
      const scene = sceneOf();
      scene.window = {
        remoteName,
        workspace: 'none',
        folders: [rootOf('vscode-remote', '/workspaces/p', `${remoteName}+x`)],
      };
      await offered(scene);
      seen.push([scene.shown, scene.asked]);
    }
    deepStrictEqual(seen, [
      [[], []],
      [[], []],
    ]);
  });

  it('F-0402 BR-16, AC-16: a plain remote window of an SSH host, of WSL or of a tunnel shows the notification of AC-1, over the root of the host as it is', async () => {
    const local = sceneOf();
    await offered(local);
    const seen = [];
    for (const remoteName of ['ssh-remote', 'wsl', 'tunnel']) {
      const scene = sceneOf();
      scene.window = {
        remoteName,
        workspace: 'none',
        folders: [rootOf('vscode-remote', '/home/h/p', `${remoteName}+host`)],
      };
      await offered(scene);
      seen.push([scene.shown, scene.askedRoots]);
    }
    deepStrictEqual(
      seen,
      ['ssh-remote', 'wsl', 'tunnel'].map(remoteName => [
        local.shown,
        [rootOf('vscode-remote', '/home/h/p', `${remoteName}+host`)],
      ]),
    );
  });

  it('F-0402 AC-16, F-0801 AC-13: a write to the user data store is offered in a local window and in no plain remote window, whose folder it says nothing of', async () => {
    const seen = [];
    for (const remoteName of [undefined, 'ssh-remote', 'wsl', 'tunnel']) {
      const scene = sceneOf();
      scene.window = {
        remoteName,
        workspace: 'none',
        folders: [
          remoteName === undefined
            ? rootOf('file', '/home/h/p', '')
            : rootOf('vscode-remote', '/home/h/p', `${remoteName}+host`),
        ],
      };
      await offered(scene, 1000, 'userData');
      seen.push(scene.shown.length);
    }
    deepStrictEqual(seen, [1, 0, 0, 0]);
  });

  it('F-0402 BR-10, AC-16: in a plain remote window the suppression and the choices work as in a local one', async () => {
    const scene = sceneOf();
    scene.window = {
      remoteName: 'ssh-remote',
      workspace: 'none',
      folders: [rootOf('vscode-remote', '/home/h/p', 'ssh-remote+host')],
    };
    scene.answers = [SUPPRESS, 'Current Folder'];
    await offered(scene, 5000);
    const suppressed = scene.workspace.writes.length;
    const again = sceneOf();
    again.window = scene.window;
    again.workspace = scene.workspace;
    await offered(again, 6000);
    deepStrictEqual(
      [suppressed, again.shown.length, scene.reopened],
      [1, 0, 0],
    );
  });

  it('F-0801 AC-14: in a dev container window a configuration written to the workspace is not offered for reopening', async () => {
    const scene = sceneOf();
    scene.window = {
      remoteName: 'dev-container',
      workspace: 'none',
      folders: [rootOf('vscode-remote', '/workspaces/p', 'dev-container+x')],
    };
    await offered(scene, 1000, 'folder');
    deepStrictEqual([scene.shown, scene.asked], [[], []]);
  });

  it('brief: two folders in a window with no workspace file, no folder, a folder that is not a file one, a root of another scheme and an untitled workspace of one folder show nothing', async () => {
    const windows: Array<ReopenNotificationPorts['window']> = [
      {
        remoteName: undefined,
        workspace: 'none',
        folders: [rootOf('file', '/w/p'), rootOf('file', '/w/q')],
      },
      {remoteName: undefined, workspace: 'none', folders: []},
      {
        remoteName: undefined,
        workspace: 'none',
        folders: [rootOf('memfs', '/m')],
      },
      {
        remoteName: undefined,
        workspace: 'saved',
        folders: [rootOf('file', '/w/p'), rootOf('memfs', '/m')],
      },
      {
        remoteName: undefined,
        workspace: 'untitled',
        folders: [rootOf('file', '/w/p')],
      },
    ];
    const seen = [];
    for (const window of windows) {
      const scene = sceneOf();
      scene.window = window;
      await offered(scene);
      seen.push([scene.shown.length, scene.asked.length]);
    }
    deepStrictEqual(seen, [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);
  });

  /** A scene of a window with a workspace of the given kind and roots `/w/p`, `/w/q`, as many as `count`. */
  function workspaceScene(
    workspace: 'saved' | 'untitled',
    count: number,
  ): Scene {
    const scene = sceneOf();
    scene.window = {
      remoteName: undefined,
      workspace,
      folders: ['/w/p', '/w/q']
        .slice(0, count)
        .map(fsPath => rootOf('file', fsPath)),
    };
    return scene;
  }

  it('F-0402 6.2, BR-1: a saved workspace, of one root or of two, with a root that has a configuration shows S427 with S405 and the two buttons', async () => {
    const seen = [];
    for (const count of [1, 2]) {
      const scene = workspaceScene('saved', count);
      scene.configuration = 'none';
      scene.rootKinds = {'/w/p': 'folder'};
      await offered(scene);
      seen.push([scene.shown, scene.asked]);
    }
    const expected = [[[S427, [REOPEN, SUPPRESS]]]];
    deepStrictEqual(seen, [
      [expected[0], ['/w/p']],
      [expected[0], ['/w/p', '/w/q']],
    ]);
  });

  it('F-0402 BR-1: a saved workspace of one folder whose only configuration is a stored or mirrored one shows S427 with S368, and its root is asked to look outside the folder', async () => {
    const scene = workspaceScene('saved', 1);
    scene.configuration = 'none';
    scene.rootKinds = {'/w/p': 'external'};
    await offered(scene);
    deepStrictEqual(
      [scene.shown, scene.askedExternal],
      [[[S427_S368, [REOPEN, SUPPRESS]]], [true]],
    );
  });

  /** What a workspace of two folders shows and is asked when its second folder would have an external configuration. */
  async function twoFoldersWithExternal(
    workspace: 'saved' | 'untitled',
  ): Promise<[unknown, boolean[]]> {
    const scene = workspaceScene(workspace, 2);
    scene.configuration = 'none';
    scene.rootKinds = {'/w/q': 'external'};
    await offered(scene);
    return [scene.shown, scene.askedExternal];
  }

  it('F-0302 BR-12, AC-26: a saved workspace of two folders whose only configuration would be a stored or mirrored one shows nothing, and no root is asked to look outside its folder', async () => {
    deepStrictEqual(await twoFoldersWithExternal('saved'), [
      [],
      [false, false],
    ]);
  });

  it('F-0302 BR-12: an unsaved workspace of two folders is not asked to look outside its folders either', async () => {
    deepStrictEqual(await twoFoldersWithExternal('untitled'), [
      [],
      [false, false],
    ]);
  });

  it('F-0302 AC-3: a window with one folder is asked to look outside it, and an external configuration gives S368', async () => {
    const scene = sceneOf();
    scene.configuration = 'external';
    await offered(scene);
    deepStrictEqual(scene.askedExternal, [true]);
  });

  it('F-0301 6.5 step 4: a saved workspace with no root that has a configuration shows nothing, whatever sits beside its file', async () => {
    const scene = workspaceScene('saved', 2);
    scene.configuration = 'none';
    await offered(scene);
    deepStrictEqual([scene.shown, lines(scene)], [[], []]);
  });

  it('F-0402 6.2: in a saved workspace Don’t Show Again... asks S152, Any Workspace writes the global slot and Current Workspace the workspace state', async () => {
    const global = workspaceScene('saved', 2);
    global.answers = [SUPPRESS, 'Any Workspace'];
    const current = workspaceScene('saved', 2);
    current.answers = [SUPPRESS, 'Current Workspace'];
    for (const scene of [global, current]) {
      await offered(scene);
    }
    deepStrictEqual(
      [global, current].map(scene => [
        scene.shown.map(([message, buttons]) => [message, buttons]).at(-1),
        scene.global.writes,
        scene.workspace.writes,
        lines(scene),
      ]),
      [
        [
          [FOLLOW_UP_WORKSPACE, ['Any Workspace', 'Current Workspace']],
          [[REOPEN_NOTIFICATION_KEY, {suppressedAt: 1000}]],
          [],
          ['info: the reopen notification: suppressed for any workspace'],
        ],
        [
          [FOLLOW_UP_WORKSPACE, ['Any Workspace', 'Current Workspace']],
          [],
          [[REOPEN_NOTIFICATION_KEY, {suppressedAt: 1000}]],
          ['info: the reopen notification: suppressed for this workspace'],
        ],
      ],
    );
  });

  it('F-0402 6.5 steps 2 and 3: an untitled workspace with one root of two that has a configuration shows S426 with S368, never S186 or the workspace wording', async () => {
    const scene = workspaceScene('untitled', 2);
    scene.configuration = 'none';
    scene.rootKinds = {'/w/q': 'folder'};
    await offered(scene);
    deepStrictEqual(
      [scene.shown, scene.asked],
      [[[S368, [REOPEN, SUPPRESS]]], ['/w/p', '/w/q']],
    );
  });

  it('F-0402 6.5 step 8: an untitled workspace with no root that has a configuration shows nothing', async () => {
    const scene = workspaceScene('untitled', 2);
    scene.configuration = 'none';
    await offered(scene);
    deepStrictEqual(scene.shown, []);
  });

  it('F-0402 6.5 steps 5 and 6: in an untitled workspace Don’t Show Again... asks S151, Any Folder writes the global slot and Current Folder the workspace state', async () => {
    const global = workspaceScene('untitled', 2);
    global.answers = [SUPPRESS, 'Any Folder'];
    const current = workspaceScene('untitled', 2);
    current.answers = [SUPPRESS, 'Current Folder'];
    for (const scene of [global, current]) {
      await offered(scene);
    }
    deepStrictEqual(
      [global, current].map(scene => [
        scene.shown.at(-1),
        scene.global.writes,
        scene.workspace.writes,
      ]),
      [
        [
          [FOLLOW_UP, ['Any Folder', 'Current Folder']],
          [[REOPEN_NOTIFICATION_KEY, {suppressedAt: 1000}]],
          [],
        ],
        [
          [FOLLOW_UP, ['Any Folder', 'Current Folder']],
          [],
          [[REOPEN_NOTIFICATION_KEY, {suppressedAt: 1000}]],
        ],
      ],
    );
  });

  it('F-0402 BR-15: a saved or untitled workspace is suppressed by its own state or by the global slot, and by nothing else', async () => {
    const seen = [];
    for (const workspace of ['saved', 'untitled'] as const) {
      const byWorkspace = workspaceScene(workspace, 2);
      byWorkspace.workspace = mementoOf({suppressedAt: 10});
      const byGlobal = workspaceScene(workspace, 2);
      byGlobal.global = mementoOf({suppressedAt: 10});
      const neither = workspaceScene(workspace, 2);
      for (const scene of [byWorkspace, byGlobal, neither]) {
        await offered(scene);
      }
      seen.push(
        [byWorkspace, byGlobal, neither].map(scene => scene.shown.length),
      );
    }
    deepStrictEqual(seen, [
      [0, 0, 1],
      [0, 0, 1],
    ]);
  });

  it('F-0801 AC-13: the user data variant in a saved workspace of two or more roots shows S427 with S368 and the two buttons, without asking a root for a configuration', async () => {
    const seen = [];
    for (const count of [2, 3]) {
      const scene = workspaceScene('saved', count);
      await offered(scene, 1000, 'userData');
      seen.push([scene.shown, scene.asked]);
    }
    deepStrictEqual(seen, [
      [[[S427_S368, [REOPEN, SUPPRESS]]], []],
      [[[S427_S368, [REOPEN, SUPPRESS]]], []],
    ]);
  });

  it('F-0801 AC-13: the user data variant in a saved workspace of two roots is suppressed like the workspace one, and its Don’t Show Again... asks the workspace question', async () => {
    const suppressed = workspaceScene('saved', 2);
    suppressed.workspace = mementoOf({suppressedAt: 10});
    await offered(suppressed, 1000, 'userData');
    const asking = workspaceScene('saved', 2);
    asking.answers = [SUPPRESS, undefined];
    await offered(asking, 1000, 'userData');
    deepStrictEqual(
      [suppressed.shown, asking.shown.map(([message]) => message)],
      [[], [S427_S368, FOLLOW_UP_WORKSPACE]],
    );
  });

  it('F-0801 AC-13 (no criterion): the user data variant gives a saved workspace of one root and an untitled workspace nothing', async () => {
    const saved = workspaceScene('saved', 1);
    const untitled = workspaceScene('untitled', 2);
    await offered(saved, 1000, 'userData');
    await offered(untitled, 1000, 'userData');
    deepStrictEqual(
      [saved.shown, saved.asked, untitled.shown, untitled.asked],
      [[], [], [], []],
    );
  });

  it('F-0402 AC-11: trust is not read: the module has no trust port, and a window shows the notification', async () => {
    const scene = sceneOf();
    await offered(scene);
    deepStrictEqual(scene.shown.length, 1);
  });

  it('F-0402 AC-8: the reset writes a newer reset time and deletes nothing, and over a malformed value it starts a fresh object', async () => {
    const kept = mementoOf({suppressedAt: 10});
    await resetReopenNotification(kept, 50);
    const malformed = mementoOf(7);
    await resetReopenNotification(malformed, 50);
    deepStrictEqual(
      [kept.stored, malformed.stored],
      [{suppressedAt: 10, resetAt: 50}, {resetAt: 50}],
    );
  });

  it('F-0402 AC-14: each chosen outcome logs one line, and nothing else logs', async () => {
    const reopen = sceneOf();
    reopen.answers = [REOPEN];
    const anyFolder = sceneOf();
    anyFolder.answers = [SUPPRESS, 'Any Folder'];
    const currentFolder = sceneOf();
    currentFolder.answers = [SUPPRESS, 'Current Folder'];
    const dismissed = sceneOf();
    for (const scene of [reopen, anyFolder, currentFolder, dismissed]) {
      await offered(scene);
    }
    deepStrictEqual([reopen, anyFolder, currentFolder, dismissed].map(lines), [
      ['info: the reopen notification: reopen'],
      ['info: the reopen notification: suppressed for any folder'],
      ['info: the reopen notification: suppressed for this folder'],
      [],
    ]);
  });
});
