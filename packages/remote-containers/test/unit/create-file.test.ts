import {deepStrictEqual} from 'node:assert';
import type {WizardOutcome} from '../../src/authoring/wizard-stages.ts';
import {
  addConfiguration,
  createDevContainerFile,
  type CreateFilePorts,
} from '../../src/authoring/create-file.ts';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {linesOf} from './reopen.fixture.ts';

const WRITTEN: WizardOutcome = {
  kind: 'written',
  files: ['README.md', '.devcontainer/devcontainer.json'],
  target: '/w/p',
  place: 'workspace',
};

interface Scene {
  calls: string[];
  ports: CreateFilePorts;
  sink: MemorySink;
}

/** The command's ports over fakes: the modal answers `answer`, the wizard ends with `outcome`. */
function sceneOf(
  outcome: WizardOutcome,
  answer: string | null = null,
  folders: Array<{scheme: string; fsPath: string; path?: string}> = [
    {scheme: 'file', fsPath: '/w/p'},
  ],
  remoteName?: string,
  workspaceFile?: {scheme: string; fsPath: string},
  workspaceText = '{"folders": [{"path": "one"}, {"path": "two"}]}',
  confirmAnswer = true,
): Scene {
  const calls: string[] = [];
  const sink = new MemorySink();
  return {
    calls,
    sink,
    ports: {
      window: {
        folders: () =>
          folders.map(folder => ({path: folder.fsPath, ...folder})),
        remoteName: () => remoteName,
        workspaceFile: () => workspaceFile,
      },
      informModal: text => {
        calls.push(`inform ${text}`);
        return Promise.resolve();
      },
      showModal: (message, buttons) => {
        calls.push(`modal ${message} ${buttons.join('|')}`);
        return Promise.resolve(answer ?? undefined);
      },
      openFolder: () => {
        calls.push('openFolder');
        return Promise.resolve();
      },
      wizard: (folder, roots) => {
        calls.push(
          roots.length === 0
            ? `wizard ${folder}`
            : `wizard ${folder} roots ${roots.join(',')}`,
        );
        return Promise.resolve(outcome);
      },
      openPreview: file => {
        calls.push(`preview ${file}`);
        return Promise.resolve();
      },
      offerReopen: variant => {
        calls.push(`offerReopen ${variant}`);
      },
      readWorkspaceFile: file => {
        calls.push(`read ${file}`);
        return Promise.resolve({kind: 'text', text: workspaceText});
      },
      confirmModal: text => {
        calls.push(`confirm ${text}`);
        return Promise.resolve(confirmAnswer);
      },
      translate: template => template,
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    },
  };
}

describe('the Add Dev Container Configuration Files command (card containers-80)', () => {
  it('F-0801 AC-4: after a write the configuration opens in a preview and the reopen notification is offered', async () => {
    const scene = sceneOf(WRITTEN);
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'wizard /w/p',
      'preview /w/p/.devcontainer/devcontainer.json',
      'offerReopen folder',
    ]);
  });

  it('F-0801 AC-4 (c3709-preview-win): a Windows folder’s configuration opens in the preview at its backslash path', async () => {
    const scene = sceneOf({
      ...WRITTEN,
      files: ['.devcontainer/devcontainer.json'],
      target: 'C:\\work\\p',
    });
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'wizard /w/p',
      'preview C:\\work\\p\\.devcontainer\\devcontainer.json',
      'offerReopen folder',
    ]);
  });

  it('F-0302 AC-9 (c5521-backslash): a configuration the copy reports with a backslash, as a Windows host writes the path, opens in the preview, and a file whose name only ends like it does not', async () => {
    const found = sceneOf({
      ...WRITTEN,
      files: ['.devcontainer\\devcontainer.json'],
      target: 'C:\\work\\p',
    });
    await createDevContainerFile(found.ports)();
    const other = sceneOf({
      ...WRITTEN,
      files: ['.devcontainer\\my-devcontainer.json'],
      target: 'C:\\work\\p',
    });
    await createDevContainerFile(other.ports)();
    deepStrictEqual(
      [found.calls, other.calls],
      [
        [
          'wizard /w/p',
          'preview C:\\work\\p\\.devcontainer\\devcontainer.json',
          'offerReopen folder',
        ],
        ['wizard /w/p', 'offerReopen folder'],
      ],
    );
  });

  it('F-0302 AC-5: a write to the store opens the stored configuration and offers the user data variant', async () => {
    const scene = sceneOf({
      ...WRITTEN,
      target: '/store/configs/p',
      place: 'userData',
    });
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'wizard /w/p',
      'preview /store/configs/p/.devcontainer/devcontainer.json',
      'offerReopen userData',
    ]);
  });

  it('F-0302 AC-34: a stored configuration the user asked to see opens in a preview, and nothing is offered', async () => {
    const scene = sceneOf({
      kind: 'openStored',
      file: '/store/configs/p/.devcontainer/devcontainer.json',
    });
    await addConfiguration(scene.ports, '/w/p', []);
    deepStrictEqual(scene.calls, [
      'wizard /w/p',
      'preview /store/configs/p/.devcontainer/devcontainer.json',
    ]);
  });

  it('F-0302 AC-10: a copy that kept the stored configuration opens no file and offers the user data variant', async () => {
    const scene = sceneOf({
      kind: 'written',
      files: [],
      target: '/store/configs/p',
      place: 'userData',
    });
    await addConfiguration(scene.ports, '/w/p', []);
    deepStrictEqual(scene.calls, ['wizard /w/p', 'offerReopen userData']);
  });

  it('F-0801 AC-4: a write with no configuration file among its paths only offers the notification', async () => {
    const scene = sceneOf({...WRITTEN, files: ['README.md']});
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, ['wizard /w/p', 'offerReopen folder']);
  });

  async function body(outcome: WizardOutcome) {
    const scene = sceneOf(outcome);
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, ['wizard /w/p']);
  }

  it('F-0801 AC-3: a wizard that ended cancelled opens nothing and offers nothing', async () => {
    await body({kind: 'cancelled'});
  });

  it('F-0801 AC-36: a wizard that ended failed opens nothing and offers nothing', async () => {
    await body({kind: 'failed', detail: 'x'});
  });

  it('F-0801 AC-2: with no folder open the modal S263 offers Open Folder, which runs core’s command', async () => {
    const scene = sceneOf(WRITTEN, 'Open Folder', []);
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'modal Open a folder to create the configuration files in first. Open Folder',
      'openFolder',
    ]);
  });

  it('F-0801 AC-15: Cancel on the modal does nothing more', async () => {
    const scene = sceneOf(WRITTEN, null, []);
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls.length, 1);
  });

  it('F-0801 6.8, AC-7: a saved multi-root workspace runs the wizard for its file’s folder, with its local roots', async () => {
    const scene = sceneOf(
      WRITTEN,
      null,
      [
        {scheme: 'file', fsPath: '/w/one'},
        {scheme: 'file', fsPath: '/w/two'},
      ],
      undefined,
      {scheme: 'file', fsPath: '/w/team.code-workspace'},
    );
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'read /w/team.code-workspace',
      'wizard /w roots /w/one,/w/two',
      'preview /w/p/.devcontainer/devcontainer.json',
      'offerReopen folder',
    ]);
  });

  it('F-0404 AC-13, AC-23, F-0801 AC-25, 7.E7: an untitled workspace, of several on-disk folders, of one virtual folder or of one dev-container folder, gets the save-first modal and nothing more', async () => {
    const seen: Array<[string[], number]> = [];
    for (const [folders, remoteName] of [
      [
        [
          {scheme: 'file', fsPath: '/a'},
          {scheme: 'file', fsPath: '/b'},
        ],
        undefined,
      ],
      [[{scheme: 'vscode-vfs', fsPath: '/a'}], undefined],
      [
        [{scheme: 'vscode-remote', fsPath: '/x/p', path: '/p'}],
        'dev-container',
      ],
    ] as const) {
      const scene = sceneOf(WRITTEN, null, [...folders], remoteName, {
        scheme: 'untitled',
        fsPath: '/u/workspace.json',
      });
      await createDevContainerFile(scene.ports)();
      seen.push([scene.calls, linesOf(scene.sink).length]);
    }
    const refused: [string[], number] = [
      [
        'inform You need to first save your workspace in a folder containing all its workspace folders.',
      ],
      0,
    ];
    deepStrictEqual(seen, [refused, refused, refused]);
  });

  it('F-0404 AC-31: a saved workspace with a virtual first folder gets S363 with S408 from the command, in either folder order, and Cancel runs nothing', async () => {
    const seen: Array<[string[], number]> = [];
    for (const [folders, text] of [
      [
        [
          {scheme: 'memfs', fsPath: '/'},
          {scheme: 'file', fsPath: '/w/two'},
        ],
        '{"folders": [{"uri": "memfs:/"}, {"path": "two"}]}',
      ],
      [
        [
          {scheme: 'file', fsPath: '/w/two'},
          {scheme: 'memfs', fsPath: '/'},
        ],
        '{"folders": [{"path": "two"}, {"uri": "memfs:/"}]}',
      ],
    ] as const) {
      const scene = sceneOf(
        WRITTEN,
        null,
        [...folders],
        undefined,
        {scheme: 'file', fsPath: '/w/team.code-workspace'},
        text,
        false,
      );
      await createDevContainerFile(scene.ports)();
      seen.push([scene.calls, linesOf(scene.sink).length]);
    }
    const stopped: [string[], number] = [
      [
        'read /w/team.code-workspace',
        "confirm The workspace could fail to open in a container: Workspace contains folder 'memfs:/' not on the local file system.",
      ],
      0,
    ];
    deepStrictEqual(seen, [stopped, stopped]);
  });

  it('F-0404 AC-31: Continue on the dialog goes on to the location pick, with the local roots', async () => {
    const scene = sceneOf(
      WRITTEN,
      null,
      [
        {scheme: 'memfs', fsPath: '/'},
        {scheme: 'file', fsPath: '/w/two'},
      ],
      undefined,
      {scheme: 'file', fsPath: '/w/team.code-workspace'},
      '{"folders": [{"uri": "memfs:/"}, {"path": "two"}]}',
    );
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, [
      'read /w/team.code-workspace',
      "confirm The workspace could fail to open in a container: Workspace contains folder 'memfs:/' not on the local file system.",
      'wizard /w roots /w/two',
      'preview /w/p/.devcontainer/devcontainer.json',
      'offerReopen folder',
    ]);
  });

  it('F-0801 AC-14: a dev container window runs the wizard with its folder’s path in the container', async () => {
    const scene = sceneOf(
      WRITTEN,
      null,
      [
        {
          scheme: 'vscode-remote',
          fsPath: '/x/workspaces/p',
          path: '/workspaces/p',
        },
      ],
      'dev-container',
    );
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls[0], 'wizard /workspaces/p');
  });

  it('F-0801 AC-14: a vscode-remote folder of another kind of remote does nothing', async () => {
    const scene = sceneOf(
      WRITTEN,
      null,
      [{scheme: 'vscode-remote', fsPath: '/a', path: '/a'}],
      'ssh-remote',
    );
    await createDevContainerFile(scene.ports)();
    deepStrictEqual(scene.calls, []);
  });

  it('F-0801 BR-1: a call made while another runs returns at once', async () => {
    const scene = sceneOf(WRITTEN);
    const releases: Array<(outcome: WizardOutcome) => void> = [];
    scene.ports.wizard = () =>
      new Promise(resolve => {
        releases.push(resolve);
      });
    const handler = createDevContainerFile(scene.ports);
    const first = handler();
    await handler();
    releases[0]?.(WRITTEN);
    await first;
    deepStrictEqual(
      linesOf(scene.sink).filter(line => line.includes('already running'))
        .length,
      1,
    );
  });

  it('F-0301 7.E2: the continuation runs the wizard for the folder it is given, and gives the outcome', async () => {
    const scene = sceneOf(WRITTEN);
    deepStrictEqual(await addConfiguration(scene.ports, '/w/q', []), WRITTEN);
  });
});
