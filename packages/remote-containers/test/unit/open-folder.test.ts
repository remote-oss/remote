import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {MemoryFiles} from 'lib-state/testing/memory-files';
import {noRecentHandoffsOn, handoffFolderOf} from './handoff-kinds.fixture.ts';
import {openFolderInContainer} from '../../src/open/open-folder.ts';
import {pendingOf, settled} from './pending.ts';
import {
  CONFIG,
  containerAuthority,
  FOLDER,
  linesOf,
  portsOf,
  reloadTargetOf,
  setup,
  type Setup,
  WRITTEN_IN_FOLDER,
  releasedByReload,
} from './reopen.fixture.ts';

/** What the dialog is asked, and what it answers. */
interface Dialog {
  starts: string[];
  answer: {scheme: string; fsPath: string} | undefined;
  /** Holds the dialog until it is released. */
  hold: Promise<void>;
  /** What each local path is: a folder, a file, or nothing when it is not listed. */
  kinds: Record<string, 'folder' | 'file'>;
  /** The modal errors shown (icon, message, detail, buttons), the picks asked and the label the user chooses, and the pages opened. */
  modals: Array<[string, string, string, string[]]>;
  picks: Array<[string, string[]]>;
  chosen: string | undefined;
  opened: string[];
}

/** The command over a setup, with a dialog that answers the folder of the setup unless a row changes it. */
function commandOf(state: Setup, authority?: string) {
  const {ports, sink} = portsOf(state);
  const dialog: Dialog = {
    starts: [],
    answer: {scheme: 'file', fsPath: FOLDER},
    hold: Promise.resolve(),
    kinds: {[FOLDER]: 'folder'},
    modals: [],
    picks: [],
    chosen: undefined,
    opened: [],
  };
  const files = new MemoryFiles();
  const handler = openFolderInContainer({
    ...ports,
    noRecentHandoffs: noRecentHandoffsOn(files, 'caller'),
    dialogs: {
      ...ports.dialogs,
      showModal: (icon, message, detail, buttons) => {
        dialog.modals.push([
          icon,
          message,
          detail,
          buttons.map(button => button.title),
        ]);
        return Promise.resolve(undefined);
      },
      openExternal: address => {
        dialog.opened.push(address);
        return Promise.resolve(undefined);
      },
    },
    kindOf: fsPath => Promise.resolve(dialog.kinds[fsPath]),
    pick: (placeholder, labels) => {
      dialog.picks.push([placeholder, [...labels]]);
      return Promise.resolve(dialog.chosen);
    },
    window: {
      ...ports.window,
      remoteAuthority: () => authority,
      homeFolder: () => '/home/u',
      isTrusted: () => state.trust === 'trusted',
    },
    pickFolder: async start => {
      dialog.starts.push(start);
      state.calls.push('pickFolder');
      await dialog.hold;
      return dialog.answer;
    },
  });
  return {handler, dialog, sink, files};
}

describe('Open Folder in Container', () => {
  it('F-0403 7.E3, AC-20: the engine check runs before the dialog, and a stop shows no dialog', async () => {
    const state = setup();
    state.folders = [];
    state.check = 'stopped';
    const {handler, dialog} = commandOf(state);
    await handler();
    deepStrictEqual(
      [state.calls, dialog.starts],
      [['firstCheck undefined'], []],
    );
  });

  it('F-0205 AC-2a: the engine check stops the command before the folder picker is asked', async () => {
    const state = setup();
    state.check = 'stopped';
    await commandOf(state).handler();
    deepStrictEqual(state.calls.includes('pickFolder'), false);
  });

  it('F-0201 AC-55, BR-1: a relative dockerPath is the window folder’s file, so the engine check gets the folder as its base only once the window is trusted', async () => {
    const calls = [];
    for (const trust of ['trusted', 'declined'] as const) {
      const state = setup();
      state.check = 'stopped';
      state.trust = trust;
      await commandOf(state).handler();
      calls.push(state.calls);
    }
    deepStrictEqual(calls, [
      [`firstCheck ${FOLDER}`],
      ['firstCheck undefined'],
    ]);
  });

  it('F-0403 5.0 step 2: the dialog opens at the local window’s folder, at the container’s host folder, or at home', async () => {
    const starts = [];
    for (const [change, authority] of [
      [() => undefined, undefined],
      [
        (state: Setup) => {
          state.remoteName = 'dev-container';
          state.folders = [{scheme: 'vscode-remote', fsPath: '/workspaces/p'}];
        },
        containerAuthority('/host/proj'),
      ],
      [
        (state: Setup) => {
          state.folders = [];
        },
        undefined,
      ],
      [
        (state: Setup) => {
          state.remoteName = 'dev-container';
        },
        'dev-container+7b7d',
      ],
      [
        (state: Setup) => {
          state.remoteName = 'ssh-remote';
        },
        undefined,
      ],
      [
        (state: Setup) => {
          state.folders = [{scheme: 'memfs', fsPath: '/m'}];
        },
        undefined,
      ],
      [
        (state: Setup) => {
          state.folders = [
            {scheme: 'file', fsPath: '/a'},
            {scheme: 'file', fsPath: '/b'},
          ];
        },
        undefined,
      ],
    ] as const) {
      const state = setup();
      change(state);
      const {handler, dialog} = commandOf(state, authority);
      dialog.answer = undefined;
      await handler();
      starts.push(dialog.starts);
    }
    deepStrictEqual(starts, [
      ['/w/p'],
      ['/host/proj'],
      ['/home/u'],
      ['/home/u'],
      ['/home/u'],
      ['/home/u'],
      ['/home/u'],
    ]);
  });

  it('F-0403 7.E5: a cancelled dialog does nothing and says so', async () => {
    const state = setup();
    const {handler, dialog, sink} = commandOf(state);
    dialog.answer = undefined;
    await handler();
    deepStrictEqual(
      [
        state.calls.includes('readConfiguration /w/p'),
        state.commands,
        linesOf(sink),
      ],
      [false, [], ['info: Open Folder in Container was cancelled']],
    );
  });

  it('coverage-117: a container window that names no authority opens the dialog at home, and a cancel says so', async () => {
    const state = setup();
    state.remoteName = 'dev-container';
    state.folders = [];
    const {handler, dialog, sink} = commandOf(state);
    dialog.answer = undefined;
    await handler();
    deepStrictEqual(
      [dialog.starts, state.commands, linesOf(sink)],
      [['/home/u'], [], ['info: Open Folder in Container was cancelled']],
    );
  });

  it('F-0403 6.1: a folder of another scheme does nothing', async () => {
    const state = setup();
    const {handler, dialog, sink} = commandOf(state);
    dialog.answer = {scheme: 'vscode-remote', fsPath: '/x'};
    await handler();
    deepStrictEqual(
      [state.commands, linesOf(sink)],
      [[], ['info: Open Folder in Container needs a local folder']],
    );
  });

  it('F-0403 7.E1, AC-13: picking the folder the container window shows does nothing and shows nothing', async () => {
    const state = setup();
    state.remoteName = 'dev-container';
    state.folders = [];
    const {handler, dialog, sink} = commandOf(
      state,
      containerAuthority('/w/p'),
    );
    await handler();
    deepStrictEqual(
      [
        dialog.starts,
        state.calls.includes('readConfiguration /w/p'),
        state.commands,
        state.shown,
        linesOf(sink),
      ],
      [
        ['/w/p'],
        false,
        [],
        [],
        ['info: the folder is already open in this container'],
      ],
    );
  });

  it('F-0417 BR-5 (#3440): a refused reload takes the hand-over back, and a reload that goes through takes nothing back', async () => {
    deepStrictEqual(
      await releasedByReload(async state => {
        state.folders = [];
        await commandOf(state).handler();
        await settled();
      }),
      [
        [true, 1],
        [true, 0],
      ],
    );
  });

  it('F-0403 5.1, AC-12: a configured folder reloads the window on its authority through the shared reload, with one engine query', async () => {
    const state = setup();
    state.folders = [];
    const {handler} = commandOf(state);
    await handler();
    await settled();
    const target = reloadTargetOf(state);
    deepStrictEqual(
      [
        state.calls,
        state.commands.map(each => each.command),
        state.commands[0]?.parameters[1],
        'hostPath' in target ? target.hostPath : target,
        'configFile' in target ? target.configFile.fsPath : target,
      ],
      [
        [
          'firstCheck undefined',
          'pickFolder',
          'readConfiguration /w/p',
          'pinnedEngine',
        ],
        ['vscode.openFolder'],
        {forceNewWindow: false, forceReuseWindow: true},
        '/w/p',
        CONFIG,
      ],
    );
  });

  it('F-0403 5.1: no configuration runs the wizard for the folder, and a wizard that ends without a write reloads nothing', async () => {
    const state = setup();
    state.existing = [];
    const {handler, sink} = commandOf(state);
    await handler();
    deepStrictEqual(
      [
        state.commands,
        state.calls.filter(call => call.startsWith('wizard')),
        linesOf(sink).slice(-1),
      ],
      [
        [],
        ['wizard /w/p'],
        ['info: Open Folder in Container found no configuration in /w/p'],
      ],
    );
  });

  it('F-0403 AC-10, AC-17: a written configuration is read and the window reloads on it, with no notice shown, and no trust asked first (ruling 2)', async () => {
    const state = setup();
    state.existing = [];
    state.wizard = WRITTEN_IN_FOLDER;
    state.wizardLeaves = [CONFIG];
    const {handler} = commandOf(state);
    await handler();
    deepStrictEqual(
      [
        state.commands.map(each => each.command),
        state.shown,
        state.calls.includes('ensureTrusted'),
      ],
      [['vscode.openFolder'], [], false],
    );
  });

  it('F-0403 AC-4: a configuration written to the store of user data is the one the window reloads on: the container’s configuration is that file, and the folder stays the opened one', async () => {
    const stored = path.join(
      '/store/configs/p',
      '.devcontainer',
      'devcontainer.json',
    );
    const state = setup();
    state.existing = [];
    state.wizard = {
      kind: 'written',
      files: ['.devcontainer/devcontainer.json'],
      target: '/store/configs/p',
      place: 'userData',
    };
    state.contents[stored] = '{"image":"i"}';
    const {handler} = commandOf(state);
    await handler();
    await settled();
    const target = reloadTargetOf(state);
    deepStrictEqual(
      [
        state.calls.filter(call => call.startsWith('readConfiguration')),
        'hostPath' in target ? target.hostPath : target,
        'configFile' in target ? target.configFile.fsPath : target,
      ],
      [['readConfiguration /w/p'], '/w/p', stored],
    );
  });

  it('F-0403 6.1: a dismissed picker reloads nothing', async () => {
    const state = setup();
    state.existing = [CONFIG, '/w/p/.devcontainer.json'];
    state.pick = {kind: 'dismissed'};
    const {handler} = commandOf(state);
    await handler();
    deepStrictEqual(state.commands, []);
  });

  it('F-0403: a second call while one runs does nothing, and a call after it ends runs again', async () => {
    const state = setup();
    const release = pendingOf<undefined>();
    const {handler, dialog, sink} = commandOf(state);
    dialog.hold = release.promise;
    const first = handler();
    await settled();
    await handler();
    const during = [...dialog.starts];
    release.resolve(undefined);
    await first;
    await handler();
    deepStrictEqual(
      [
        during,
        dialog.starts.length,
        linesOf(sink).filter(line => line.includes('already running')),
      ],
      [['/w/p'], 2, ['info: Open Folder in Container is already running']],
    );
  });

  it('F-0206 AC-31, AC-42, BR-17: Open Folder reads the file and not the merged configuration, shows the dialog while the calling window is unchanged, and goes on when the user continues', async () => {
    const state = setup();
    state.daemon = {cpus: 4, memory: 16 * 1024 ** 3, nvidia: false};
    state.configText = '{ "image": "x", "hostRequirements": { "cpus": 64 } }';
    const {handler} = commandOf(state);
    await handler();
    deepStrictEqual(
      [
        state.mergedReads,
        state.requirementDialogs.map(dialog => dialog[1]),
        state.commands.map(each => each.command),
      ],
      [
        [false],
        ['Docker daemon: CPUs 4, RAM 16gb\ndevcontainer.json: CPUs 64'],
        ['vscode.openFolder'],
      ],
    );
  });

  it('F-0206 AC-31, 6.2: Cancel on the dialog leaves the calling window as it was: nothing opens', async () => {
    const state = setup();
    state.daemon = {cpus: 4, memory: 16 * 1024 ** 3, nvidia: false};
    state.configText = '{ "hostRequirements": { "memory": "64gb" } }';
    state.requirementsAccepted = false;
    const {handler} = commandOf(state);
    await handler();
    deepStrictEqual([state.requirementDialogs.length, state.commands], [1, []]);
  });

  it('F-0101 AC-15: without resolvers the command calls nothing but setupAgain, before the engine check', async () => {
    const state = setup();
    state.missing = ['resolvers'];
    state.missingAfter = ['resolvers'];
    const {handler, dialog, sink} = commandOf(state);
    await handler();
    deepStrictEqual(
      [state.calls, dialog.starts, linesOf(sink)],
      [
        ['setupAgain'],
        [],
        [
          'info: Open Folder in Container needs the proposed API: resolvers; the window stays as it is',
        ],
      ],
    );
  });
});

/** The options the editor's open command was given. */
function openedWith(state: Setup): unknown {
  return state.commands.map(each => each.parameters[1]);
}

describe('Open Folder in Container with arguments (card #5718, F-0109 6.7)', () => {
  const NOT_A_FOLDER = '/w/bad';

  it('F-0109 AC-31, BR-8: a folder given as an editor URI or as an object with a path skips the folder dialog and opens that folder', async () => {
    const rows = [];
    for (const given of [
      {scheme: 'file', fsPath: FOLDER, path: FOLDER},
      {path: FOLDER},
    ]) {
      const state = setup();
      const {handler, dialog} = commandOf(state);
      dialog.answer = undefined;
      await handler(given);
      await settled();
      rows.push([
        dialog.starts,
        state.calls.includes(`readConfiguration ${FOLDER}`),
      ]);
    }
    deepStrictEqual(rows, [
      [[], true],
      [[], true],
    ]);
  });

  it('F-0109 AC-31: forceNewWindow opens a new window and leaves this one, forceReuseWindow reuses it and wins when both are true, and none asks the window of today', async () => {
    const rows = [];
    for (const options of [
      {forceNewWindow: true},
      {forceReuseWindow: true},
      {forceNewWindow: true, forceReuseWindow: true},
      {},
    ]) {
      const state = setup();
      const {handler, dialog} = commandOf(state);
      dialog.answer = undefined;
      await handler({path: FOLDER}, options);
      await settled();
      rows.push(openedWith(state));
    }
    deepStrictEqual(rows, [
      [{forceNewWindow: true, forceReuseWindow: false}],
      [{forceNewWindow: false, forceReuseWindow: true}],
      [{forceNewWindow: false, forceReuseWindow: true}],
      [{forceNewWindow: false, forceReuseWindow: true}],
    ]);
  });

  it('F-0109 AC-31: noRecentEntry, in either shape, is passed to the open and leaves the hand-off for the container’s payload before it; no option does neither', async () => {
    const rows = [];
    for (const [given, options] of [
      [{path: FOLDER}, {noRecentEntry: true}],
      [{path: FOLDER, noRecentEntry: true}, undefined],
      [{path: FOLDER}, undefined],
    ] as const) {
      const state = setup();
      const {handler, dialog, files} = commandOf(state);
      dialog.answer = undefined;
      await handler(given, options);
      await settled();
      rows.push([
        files.names(handoffFolderOf('no-recent-entry')).length,
        state.commands.map(each => each.parameters[1]),
      ]);
    }
    deepStrictEqual(rows, [
      [
        1,
        [{forceNewWindow: false, forceReuseWindow: true, noRecentEntry: true}],
      ],
      [
        1,
        [{forceNewWindow: false, forceReuseWindow: true, noRecentEntry: true}],
      ],
      [0, [{forceNewWindow: false, forceReuseWindow: true}]],
    ]);
  });

  it('F-0109 AC-31: a hand-off that cannot be left is logged and the folder still opens', async () => {
    const state = setup();
    const {handler, dialog, files, sink} = commandOf(state);
    dialog.answer = undefined;
    files.failWrites = true;
    await handler({path: FOLDER}, {noRecentEntry: true});
    await settled();
    deepStrictEqual(
      [
        state.commands.length,
        linesOf(sink).filter(line => line.startsWith('warn: the hand-off')),
      ],
      [
        1,
        [
          'warn: the hand-off of an open with no recent entry could not be stored: the disk is full',
        ],
      ],
    );
  });

  it('F-0109 AC-31: forceNewWindow on the folder this container window already shows opens it in a new window', async () => {
    const state = setup();
    state.remoteName = 'dev-container';
    state.folders = [];
    const {handler} = commandOf(state, containerAuthority('/w/p'));
    await handler({path: '/w/p'}, {forceNewWindow: true});
    await settled();
    deepStrictEqual(openedWith(state), [
      {forceNewWindow: true, forceReuseWindow: false},
    ]);
  });

  it('F-0109 AC-36, BR-10: a path that names a file or a missing folder ends in the generic error with OK, then the pick with Open Documentation, and nothing is read or opened', async () => {
    const rows = [];
    for (const kind of ['file', undefined] as const) {
      const state = setup();
      const {handler, dialog} = commandOf(state);
      if (kind !== undefined) {
        dialog.kinds[NOT_A_FOLDER] = kind;
      }
      dialog.chosen = 'Open Documentation';
      await handler({path: NOT_A_FOLDER});
      rows.push([
        dialog.modals,
        dialog.picks,
        dialog.opened.length,
        state.commands,
        state.calls.filter(call => call.includes(NOT_A_FOLDER)),
        state.calls.includes('ensureTrusted'),
      ]);
    }
    const shown = [
      [['error', '', 'An error occurred setting up the container.', ['OK']]],
      [['Pick an action to help resolve the problem.', ['Open Documentation']]],
      1,
      [],
      [],
      false,
    ];
    deepStrictEqual(rows, [shown, shown]);
  });

  it('F-0109 AC-36: a pick that is dismissed opens no page', async () => {
    const state = setup();
    const {handler, dialog} = commandOf(state);
    await handler({path: NOT_A_FOLDER});
    deepStrictEqual([dialog.picks.length, dialog.opened], [1, []]);
  });

  it('F-0109 AC-36: a folder of another scheme given by the call does nothing, with no dialog', async () => {
    const state = setup();
    const {handler, dialog, sink} = commandOf(state);
    await handler({scheme: 'vscode-remote', fsPath: NOT_A_FOLDER});
    deepStrictEqual(
      [dialog.modals, state.commands, linesOf(sink)],
      [[], [], ['info: Open Folder in Container needs a local folder']],
    );
  });
});

describe('Open Folder in Container when the WSL distro of a local window cannot be had (card #2157, F-0207 7.E7, BR-17)', () => {
  const REFUSAL = `Dev Containers could not find the folder ${FOLDER} in the WSL distro "nosuch": WSL has no distro of that name.`;

  it('F-0207 AC-52: the command rejects with the failure of the window’s folder before any Docker check or folder pick', async () => {
    const state = setup();
    state.distroRefusal = REFUSAL;
    const {handler, dialog} = commandOf(state);
    const outcome = await handler().then(
      () => 'resolved',
      (caught: unknown) =>
        caught instanceof Error ? caught.message : String(caught),
    );
    deepStrictEqual(
      [outcome, state.calls, state.distroLookups, dialog.starts],
      [REFUSAL, [], [FOLDER], []],
    );
  });

  it('F-0207 BR-17: a window with no folder and a remote window look up no distro of the settings', async () => {
    const empty = setup();
    empty.folders = [];
    empty.check = 'stopped';
    const remote = setup();
    remote.remoteName = 'wsl';
    remote.folders = [{scheme: 'vscode-remote', fsPath: FOLDER, path: FOLDER}];
    remote.check = 'stopped';
    await commandOf(empty).handler();
    await commandOf(remote).handler();
    deepStrictEqual([empty.distroLookups, remote.distroLookups], [[], []]);
  });
});
