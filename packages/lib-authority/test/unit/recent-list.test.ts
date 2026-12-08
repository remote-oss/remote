import {deepStrictEqual} from 'node:assert';
import {recentListOf, type RecentListEditor} from '../../src/index.ts';
import {parsedAddress} from '../../src/testing/recent-list-fake.ts';

/** An editor whose commands answer `answer`, or reject with `failure`, and are recorded. */
function editing(answer: unknown, failure?: Error) {
  const commands: Array<[string, unknown[]]> = [];
  const editor: RecentListEditor = {
    commands: {
      executeCommand: (command, ...parameters) => {
        commands.push([command, parameters]);
        return failure === undefined
          ? Promise.resolve(answer)
          : Promise.reject(failure);
      },
    },
    // eslint-disable-next-line id-length -- the editor's API names its URI helper Uri
    Uri: {parse: parsedAddress},
  };
  return {list: recentListOf(editor), commands};
}

describe('the editor’s recent list', () => {
  it('reads each folder and workspace of the workspaces array, and nothing of the files, with its parsed address, its label and the editor’s order', async () => {
    const {list, commands} = editing({
      workspaces: [
        {
          folderUri: parsedAddress(
            'vscode-remote://dev-container+7b7d/work%20space',
          ),
          label: '~/work space [Dev Container]',
        },
        {
          workspace: {
            configPath: parsedAddress('file:///home/al/a%2Fb.code-workspace'),
          },
        },
        {folderUri: parsedAddress('file:///home/al/plain')},
      ],
      files: [
        {fileUri: parsedAddress('file:///home/al/notes.txt')},
        {folderUri: parsedAddress('file:///only/in/files')},
      ],
    });
    deepStrictEqual(
      [await list.entries(), commands],
      [
        [
          {
            kind: 'folder',
            uri: 'vscode-remote://dev-container+7b7d/work%20space',
            scheme: 'vscode-remote',
            authority: 'dev-container+7b7d',
            path: '/work space',
            label: '~/work space [Dev Container]',
          },
          {
            kind: 'workspace',
            uri: 'file:///home/al/a%2Fb.code-workspace',
            scheme: 'file',
            authority: '',
            path: '/home/al/a/b.code-workspace',
            label: undefined,
          },
          {
            kind: 'folder',
            uri: 'file:///home/al/plain',
            scheme: 'file',
            authority: '',
            path: '/home/al/plain',
            label: undefined,
          },
        ],
        [['_workbench.getRecentlyOpened', []]],
      ],
    );
  });

  it('skips an item that has neither a folder address nor a workspace address', async () => {
    const {list} = editing({
      workspaces: [
        {label: 'neither'},
        {folderUri: parsedAddress('file:///kept')},
      ],
    });
    deepStrictEqual(
      (await list.entries()).map(entry => entry.uri),
      ['file:///kept'],
    );
  });

  it('adds an entry through the editor’s command with its address parsed and the other fields passed on', async () => {
    const {list, commands} = editing(undefined);
    await list.addEntry({
      type: 'workspace',
      uri: 'vscode-remote://wsl+Ubuntu/w.code-workspace',
      remoteAuthority: 'wsl+Ubuntu',
      label: 'w [WSL: Ubuntu]',
    });
    deepStrictEqual(JSON.parse(JSON.stringify(commands)), [
      [
        '_workbench.addToRecentlyOpened',
        [
          {
            type: 'workspace',
            uri: {
              scheme: 'vscode-remote',
              authority: 'wsl+Ubuntu',
              path: '/w.code-workspace',
            },
            remoteAuthority: 'wsl+Ubuntu',
            label: 'w [WSL: Ubuntu]',
          },
        ],
      ],
    ]);
  });

  it('removes an entry through the editor’s public command with its address parsed', async () => {
    const {list, commands} = editing(undefined);
    await list.remove('vscode-remote://wsl+Ubuntu/w');
    deepStrictEqual(
      commands.map(([command, parameters]) => [
        command,
        parameters.map(String),
      ]),
      [['vscode.removeFromRecentlyOpened', ['vscode-remote://wsl+Ubuntu/w']]],
    );
  });

  it('rejects each method when the editor’s command rejects', async () => {
    const {list} = editing(undefined, new Error('no command'));
    const outcomes = await Promise.allSettled([
      list.entries(),
      list.addEntry({
        type: 'folder',
        uri: 'file:///w',
        remoteAuthority: 'a',
        label: 'w',
      }),
      list.remove('file:///w'),
    ]);
    deepStrictEqual(
      outcomes.map(outcome =>
        outcome.status === 'rejected' ? String(outcome.reason) : 'resolved',
      ),
      ['Error: no command', 'Error: no command', 'Error: no command'],
    );
  });
});
