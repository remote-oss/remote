import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import type {OpenFileOutcome} from '../../src/config/open-configuration-file.ts';
import {
  isWorkspaceWindow,
  openWorkspaceConfiguration,
  type WorkspaceRoot,
} from '../../src/config/workspace-configuration.ts';

const LOCAL: WorkspaceRoot = {
  scheme: 'file',
  fsPath: path.resolve('/w/local'),
  path: '/w/local',
};
const OTHER: WorkspaceRoot = {
  scheme: 'file',
  fsPath: path.resolve('/w/other'),
  path: '/w/other',
};
const VIRTUAL: WorkspaceRoot = {scheme: 'memfs', fsPath: '/', path: '/'};
const SAVED = {scheme: 'file', fsPath: '/w/team.code-workspace'};
const UNSAVED = {scheme: 'untitled', fsPath: '/Untitled-1'};
const S415 =
  'You need to first save your workspace in a folder containing all its workspace folders.';
const LOCAL_CONFIG = '/w/local/.devcontainer/devcontainer.json';

interface Scene {
  /** The indexes of the virtual folders that hold `.devcontainer/devcontainer.json`. */
  virtualHolds: number[];
  /** Whether the local folders hold a configuration. */
  localHolds: boolean;
  /** The text of the workspace file. */
  workspace: string;
  /** The answer of the warning: Continue or Cancel. */
  proceed: boolean;
}

/** Opens the configuration of the workspace over `scene`; what the surfaces showed, in order, and how it ended. */
async function opened(
  folders: WorkspaceRoot[],
  workspaceFile: {scheme: string; fsPath: string},
  scene: Partial<Scene>,
): Promise<{outcome: OpenFileOutcome; seen: string[]}> {
  const seen: string[] = [];
  const outcome = await openWorkspaceConfiguration(
    {
      holdsConfiguration: index =>
        Promise.resolve((scene.virtualHolds ?? []).includes(index)),
      informModal: text => {
        seen.push(`inform ${text}`);
        return Promise.resolve();
      },
      readWorkspaceFile: () =>
        Promise.resolve({
          kind: 'text',
          text: scene.workspace ?? '{"folders":[]}',
        }),
      confirmModal: text => {
        seen.push(`confirm ${text}`);
        return Promise.resolve(scene.proceed ?? true);
      },
      openRoots: async (folder, roots, whenNone) => {
        seen.push(`roots ${folder} ${roots.join(',')}`);
        if (scene.localHolds === true) {
          seen.push(`preview ${LOCAL_CONFIG}`);
          return {kind: 'opened', file: LOCAL_CONFIG};
        }
        await whenNone();
        return {kind: 'wizard'};
      },
      wizard: (folder, roots) => {
        seen.push(`wizard ${folder} ${roots.join(',')}`);
        return Promise.resolve();
      },
      translate: template => template,
    },
    folders,
    workspaceFile,
  );
  return {outcome, seen};
}

const VIRTUAL_FIRST = JSON.stringify({
  folders: [{uri: 'memfs:/'}, {path: 'local'}],
});

describe('Open Container Configuration File over a workspace (F-0812 card #4295, BR-8)', () => {
  it('F-0812 AC-31 (c4295-workspace-virtual-part): a virtual folder that holds the configuration ends the command with nothing shown, though a local folder holds one too', async () => {
    const {outcome, seen} = await opened([VIRTUAL, LOCAL], UNSAVED, {
      virtualHolds: [0],
      localHolds: true,
    });
    deepStrictEqual([outcome, seen], [{kind: 'silent'}, []]);
  });

  it('F-0812 AC-36 (c4295-workspace-saved-virtual-part): a saved workspace whose virtual folder holds the configuration shows nothing either', async () => {
    const {outcome, seen} = await opened([VIRTUAL, LOCAL], SAVED, {
      virtualHolds: [0],
      workspace: VIRTUAL_FIRST,
    });
    deepStrictEqual([outcome, seen], [{kind: 'silent'}, []]);
  });

  it('F-0812 AC-27 (c4295-workspace-untitled-part): an unsaved workspace with a virtual folder and no configuration is told to be saved, and nothing else is shown', async () => {
    const {outcome, seen} = await opened([VIRTUAL, LOCAL], UNSAVED, {});
    deepStrictEqual(
      [outcome, seen],
      [
        {kind: 'refused'},
        [`roots ${LOCAL.fsPath} ${LOCAL.fsPath}`, `inform ${S415}`],
      ],
    );
  });

  it('F-0812 AC-28 (c4295-workspace-untitled-local-part): an unsaved workspace of local folders and no configuration gets the same dialog and no wizard', async () => {
    const {outcome, seen} = await opened([LOCAL, OTHER], UNSAVED, {});
    deepStrictEqual(
      [outcome, seen],
      [
        {kind: 'refused'},
        [
          `roots ${LOCAL.fsPath} ${LOCAL.fsPath},${OTHER.fsPath}`,
          `inform ${S415}`,
        ],
      ],
    );
  });

  it('F-0812 AC-30 (c4295-workspace-local-part): a local folder’s configuration opens with no dialog when no virtual folder holds one', async () => {
    const {outcome, seen} = await opened([LOCAL, VIRTUAL], UNSAVED, {
      localHolds: true,
    });
    deepStrictEqual(
      [outcome, seen],
      [
        {kind: 'opened', file: LOCAL_CONFIG},
        [`roots ${LOCAL.fsPath} ${LOCAL.fsPath}`, `preview ${LOCAL_CONFIG}`],
      ],
    );
  });

  it('F-0812 AC-35 (c4295-workspace-saved-warning-part): a saved workspace with a virtual folder and no configuration gets the warning with the virtual folder named, and Cancel ends the command with no wizard', async () => {
    const {outcome, seen} = await opened([VIRTUAL, LOCAL], SAVED, {
      workspace: VIRTUAL_FIRST,
      proceed: false,
    });
    deepStrictEqual(
      [outcome, seen],
      [
        {kind: 'declined'},
        [
          `roots /w ${LOCAL.fsPath}`,
          "confirm The workspace could fail to open in a container: Workspace contains folder 'memfs:/' not on the local file system.",
        ],
      ],
    );
  });

  it('F-0812 AC-35 (c4295-workspace-saved-continue-part): Continue goes on to the wizard at the folder of the workspace file, for the local roots', async () => {
    const {outcome} = await opened([VIRTUAL, LOCAL], SAVED, {
      workspace: VIRTUAL_FIRST,
    });
    deepStrictEqual(outcome, {kind: 'wizard'});
  });

  it('F-0812 AC-35 (c4295-workspace-saved-wizard-part): the wizard runs at the folder of the workspace file with the local roots, after the warning', async () => {
    const {seen} = await opened([VIRTUAL, LOCAL], SAVED, {
      workspace: VIRTUAL_FIRST,
    });
    deepStrictEqual(seen.slice(-1), [`wizard /w ${LOCAL.fsPath}`]);
  });

  it('F-0812 AC-37 (c4295-workspace-removed-part): once the virtual folder is out of the workspace file, the wizard runs with no warning', async () => {
    const {seen} = await opened([LOCAL, OTHER], SAVED, {
      workspace: JSON.stringify({
        folders: [{path: 'local'}, {path: 'other'}],
      }),
    });
    deepStrictEqual(seen, [
      `roots /w ${LOCAL.fsPath},${OTHER.fsPath}`,
      `wizard /w ${LOCAL.fsPath},${OTHER.fsPath}`,
    ]);
  });

  it('F-0812 AC-37 (c4295-workspace-saved-mixed-part): a saved mixed workspace with a configuration only in its local folder opens it with no dialog', async () => {
    const {outcome} = await opened([VIRTUAL, LOCAL], SAVED, {
      workspace: VIRTUAL_FIRST,
      localHolds: true,
    });
    deepStrictEqual(outcome, {kind: 'opened', file: LOCAL_CONFIG});
  });

  it('F-0812 AC-27 (c4295-workspace-all-virtual-part): a workspace of virtual folders only, with no configuration, is told to be saved with no folder to read', async () => {
    const {outcome, seen} = await opened(
      [VIRTUAL, {...VIRTUAL, path: '/b'}],
      UNSAVED,
      {},
    );
    deepStrictEqual([outcome, seen], [{kind: 'refused'}, [`inform ${S415}`]]);
  });
});

describe('The window a workspace is read in (F-0812 card #4295, BR-8)', () => {
  it('F-0812 AC-27 (c4295-workspace-window-part): several folders of this machine or virtual ones, and a saved workspace of one folder, are a workspace; one folder, an unsaved workspace of one folder and a host’s folders are not', () => {
    const host: WorkspaceRoot = {
      scheme: 'vscode-remote',
      fsPath: '/h',
      path: '/h',
    };
    deepStrictEqual(
      [
        isWorkspaceWindow([LOCAL, OTHER], undefined),
        isWorkspaceWindow([LOCAL, VIRTUAL], UNSAVED),
        isWorkspaceWindow([LOCAL], undefined),
        isWorkspaceWindow([LOCAL], SAVED),
        isWorkspaceWindow([LOCAL], UNSAVED),
        isWorkspaceWindow([host, {...host, path: '/i'}], undefined),
      ],
      [true, true, false, true, false, false],
    );
  });
});
