import {deepStrictEqual} from 'node:assert';
import {
  openWorkspaceInContainer,
  startFolderOf,
} from '../../src/open/open-workspace.ts';
import {settled} from './pending.ts';
import {
  containerAuthority,
  linesOf,
  portsOf,
  reloadTargetOf,
  setup,
  type Setup,
} from './reopen.fixture.ts';

/** The file the dialog answers unless a row changes it. */
const TEAM_FILE = {scheme: 'file', fsPath: '/w/p/team.code-workspace'};

/** The command over a setup; `answer` is what its file dialog gives, and `starts` the folders it was opened at. */
function commandOf(
  state: Setup,
  options: {
    authority?: string;
    answer?: {scheme: string; fsPath: string} | undefined;
  } = {},
) {
  const {ports, sink} = portsOf(state);
  const starts: string[] = [];
  const answer = 'answer' in options ? options.answer : TEAM_FILE;
  const handler = openWorkspaceInContainer({
    ...ports,
    window: {
      ...ports.window,
      remoteAuthority: () => options.authority,
      homeFolder: () => '/home/u',
    },
    pickWorkspaceFile: start => {
      starts.push(start);
      state.calls.push('pickWorkspaceFile');
      return Promise.resolve(answer);
    },
  });
  return {handler, starts, sink};
}

describe('the starting folder of Open Workspace in Container (card #3256)', () => {
  /** A window as the rule reads it. */
  function windowOf(
    remoteName: string | undefined,
    folders: Array<{scheme: string; fsPath: string}>,
    authority?: string,
  ) {
    return {
      remoteName: () => remoteName,
      remoteAuthority: () => authority,
      folders: () => folders,
      homeFolder: () => '/home/u',
    };
  }

  it('F-0404 BR-9, AC-32 (c3256-start-folder): the first folder with a host path, and the local home when there is none, the folder lives only in a volume, or the window is on another remote', () => {
    deepStrictEqual(
      [
        startFolderOf(
          windowOf(undefined, [
            {scheme: 'file', fsPath: '/w/a'},
            {scheme: 'file', fsPath: '/w/b'},
          ]),
        ),
        startFolderOf(
          windowOf(undefined, [
            {scheme: 'vscode-vfs', fsPath: '/v'},
            {scheme: 'file', fsPath: '/w/b'},
          ]),
        ),
        startFolderOf(windowOf(undefined, [])),
        startFolderOf(
          windowOf(
            'dev-container',
            [{scheme: 'vscode-remote', fsPath: '/workspaces/p'}],
            containerAuthority('/host/proj'),
          ),
        ),
        startFolderOf(
          windowOf(
            'dev-container',
            [{scheme: 'vscode-remote', fsPath: '/workspaces/p'}],
            'dev-container+7b7d',
          ),
        ),
        startFolderOf(windowOf('dev-container', [], undefined)),
        startFolderOf(
          windowOf('ssh-remote', [{scheme: 'file', fsPath: '/w/a'}]),
        ),
      ],
      [
        '/w/a',
        '/w/b',
        '/home/u',
        '/host/proj',
        '/home/u',
        '/home/u',
        '/home/u',
      ],
    );
  });
});

describe('Open Workspace in Container (card #3256)', () => {
  it('F-0404 7.E9, AC-26, AC-29 (c3256-gate-first): the engine check runs before the file dialog, and a stop shows no dialog', async () => {
    const state = setup();
    state.check = 'stopped';
    const {handler, starts} = commandOf(state);
    await handler();
    deepStrictEqual(
      [state.calls, starts, state.commands],
      [['firstCheck undefined'], [], []],
    );
  });

  it('F-0101 AC-15, F-0404 5.0 (c3256-open-gate): without the proposals the command calls nothing but setupAgain, before the engine check and the dialog', async () => {
    const state = setup();
    state.missing = ['resolvers'];
    state.missingAfter = ['resolvers'];
    const {handler, starts} = commandOf(state);
    await handler();
    deepStrictEqual(
      [state.calls, starts, state.commands],
      [['setupAgain'], [], []],
    );
  });

  it('F-0404 3.1 (c3256-not-admitted): a window the manifest does not offer the command in does nothing, and says so, before any engine check', async () => {
    const state = setup();
    state.remoteName = 'ssh-remote';
    const {handler, starts, sink} = commandOf(state);
    await handler();
    deepStrictEqual(
      [state.calls, starts, state.commands, linesOf(sink)],
      [
        [],
        [],
        [],
        ['info: Open Workspace in Container does nothing in this window'],
      ],
    );
  });

  it('F-0404 5.0 step 2, AC-1, AC-15 (c3256-dialog-start): the dialog opens at the window’s first host folder, also when the open workspace is the file that would be picked', async () => {
    const state = setup();
    state.workspaceFile = {scheme: 'file', fsPath: '/w/p/team.code-workspace'};
    state.folders = [{scheme: 'file', fsPath: '/w/p/a'}];
    const {handler, starts} = commandOf(state, {answer: undefined});
    await handler();
    deepStrictEqual(starts, ['/w/p/a']);
  });

  it('F-0404 7.E8, 6.1 (c3256-no-pick): a dialog that gives no file, or a file of another scheme, does nothing and says why', async () => {
    const seen = [];
    for (const answer of [
      undefined,
      {scheme: 'vscode-remote', fsPath: '/x/a.code-workspace'},
    ]) {
      const state = setup();
      const {handler, sink} = commandOf(state, {answer});
      await handler();
      seen.push([
        state.commands,
        state.confirms,
        state.calls.includes('readConfiguration /w/p'),
        linesOf(sink),
      ]);
    }
    deepStrictEqual(seen, [
      [[], [], false, ['info: Open Workspace in Container was cancelled']],
      [
        [],
        [],
        false,
        ['info: Open Workspace in Container needs a local workspace file'],
      ],
    ]);
  });

  it('F-0404 5.0 step 3-4, AC-2 (c3256-reload): a valid workspace file reloads the window on the file’s folder with the file inside the mount, after the check and the dialog, with no validation dialog', async () => {
    const state = setup();
    state.folders = [];
    await commandOf(state).handler();
    await settled();
    const target = reloadTargetOf(state);
    const [reload] = state.commands;
    deepStrictEqual(
      {
        order: state.calls,
        confirms: state.confirms,
        command: reload?.command,
        options: reload?.parameters[1],
        workspaceFile: (reload?.parameters[0] as {path: string}).path,
        hostPath: 'hostPath' in target ? target.hostPath : target,
      },
      {
        order: [
          'firstCheck undefined',
          'pickWorkspaceFile',
          'readConfiguration /w/p',
          'pinnedEngine',
        ],
        confirms: [],
        command: 'vscode.openFolder',
        options: {forceNewWindow: false, forceReuseWindow: true},
        workspaceFile: '/workspaces/p/team.code-workspace',
        hostPath: '/w/p',
      },
    );
  });

  it('F-0404 BR-3, 7.E1 (c3256-validate-first): a folder list with a problem is shown before anything is read or opened; Cancel leaves the window as it was and Continue goes on', async () => {
    const seen = [];
    for (const continueAnswer of [false, true]) {
      const state = setup();
      state.workspaceRead = {
        kind: 'text',
        text: '{"folders": [{"path": "/abs"}]}',
      };
      state.continueAnswer = continueAnswer;
      await commandOf(state).handler();
      await settled();
      seen.push([
        state.confirms.length,
        state.calls.includes('readConfiguration /w/p'),
        state.commands.map(each => each.command),
      ]);
    }
    deepStrictEqual(seen, [
      [1, false, []],
      [1, true, ['vscode.openFolder']],
    ]);
  });

  it('F-0404 6.5, AC-20 (c3256-no-configuration): a shared root with no configuration runs the wizard for it, and a wizard that ends without a write reloads nothing', async () => {
    const state = setup();
    state.existing = [];
    const {handler, sink} = commandOf(state);
    await handler();
    deepStrictEqual(
      {
        reloads: state.commands.length,
        wizards: state.calls.filter(call => call.startsWith('wizard')),
        last: linesOf(sink).at(-1),
      },
      {
        reloads: 0,
        wizards: ['wizard /w/p'],
        last: 'info: Open Workspace in Container found no configuration in /w/p',
      },
    );
  });

  it('F-0404 6.9, AC-14, AC-34 (c3256-untitled-window): an untitled workspace window gets the file dialog like any other and no S415 from this command', async () => {
    const state = setup();
    state.workspaceFile = {scheme: 'untitled', fsPath: '/Untitled-1'};
    state.folders = [
      {scheme: 'file', fsPath: '/w/a'},
      {scheme: 'file', fsPath: '/w/b'},
    ];
    const {handler, starts} = commandOf(state);
    await handler();
    await settled();
    deepStrictEqual(
      {
        starts,
        modals: state.modals,
        opened: state.commands.map(each => each.command),
      },
      {starts: ['/w/a'], modals: [], opened: ['vscode.openFolder']},
    );
  });
});
