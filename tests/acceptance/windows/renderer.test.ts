import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {
  pageTitleByName,
  nextListKey,
  walkToPosition,
  type FocusedRow,
  type ListKey,
  pageTitleFor,
  pagesForState,
  pagesOfRemoteness,
  paletteCommandWhen,
  pressUntilClosed,
  withoutAdministratorMark,
  retypingOf,
  type FolderDialogReading,
  type FolderDialogWait,
} from './renderer.ts';
import {pageAmong} from './page-list.ts';

describe('pageTitleByName', () => {
  it('containers-19: a folder window finds its page by its name, with or without the remote part of the title', () => {
    deepStrictEqual(
      [
        pageTitleByName('gate-docker', ['[gate-docker]', '[]']),
        pageTitleByName('reuse-same', [
          '[reuse-same [Dev Container: Reuse]]',
          '[reuse-same-2]',
        ]),
      ],
      ['[gate-docker]', '[reuse-same [Dev Container: Reuse]]'],
    );
  });

  it('card #2635: a remote window whose label is not registered yet finds its page by its name before the authority', () => {
    deepStrictEqual(
      [
        pageTitleByName('as1', ['[as1]ssh-remote+password', '[]']),
        pageTitleByName('as1', ['[as10]ssh-remote+password', '[]']),
      ],
      ['[as1]ssh-remote+password', undefined],
    );
  });

  it('containers-19: the local window is the empty brackets', () => {
    strictEqual(pageTitleByName('local', ['[]SSH: harness', '[]']), '[]');
  });

  it('containers-19: no title, or two, that fit the name give none', () => {
    deepStrictEqual(
      [
        pageTitleByName('empty-1', ['[]', '[x1]']),
        pageTitleByName('local', ['[]', '[]']),
      ],
      [undefined, undefined],
    );
  });
});

describe('the titles of an elevated editor', () => {
  const ELEVATED = [
    '[c70-twice [Dev Container: c70-twice @ tcp://127.0.0.1:61168]] [Administrator]',
    '[c70-no-docker] [Administrator]',
    '[] [Administrator]',
  ];

  it('card #2829: the mark of an elevated editor is taken off every title, and only at its end', () => {
    deepStrictEqual(
      [
        ...ELEVATED.map(withoutAdministratorMark),
        withoutAdministratorMark('[an [Administrator] folder]'),
      ],
      [
        '[c70-twice [Dev Container: c70-twice @ tcp://127.0.0.1:61168]]',
        '[c70-no-docker]',
        '[]',
        '[an [Administrator] folder]',
      ],
    );
  });

  it('card #2829: on the titles of a Windows runner the local window is the empty brackets, and the folder windows find their pages by name', () => {
    const titles = ELEVATED.map(withoutAdministratorMark);
    deepStrictEqual(
      [
        pageTitleByName('local', titles),
        pageTitleByName('c70-no-docker', titles),
        pageTitleByName('c70-twice', titles),
      ],
      [
        '[]',
        '[c70-no-docker]',
        '[c70-twice [Dev Container: c70-twice @ tcp://127.0.0.1:61168]]',
      ],
    );
  });
});

describe('pageTitleFor', () => {
  it('coverage-25a: a folder window finds its page by the folder name in brackets', () => {
    strictEqual(
      pageTitleFor({folders: ['/x/k1'], remoteName: 'ssh-remote'}, [
        '[k1 [SSH: harness]]SSH: harness',
        '[k10]',
      ]),
      '[k1 [SSH: harness]]SSH: harness',
    );
  });

  it('coverage-25a: a folder-less local window finds its page at the empty brackets', () => {
    strictEqual(
      pageTitleFor({folders: [], remoteName: null}, ['[]', '[]SSH: harness']),
      '[]',
    );
  });

  it('coverage-25a: a folder-less remote window finds its page at the brackets with the remote name', () => {
    strictEqual(
      pageTitleFor({folders: [], remoteName: 'ssh-remote'}, [
        '[]',
        '[]SSH: harness',
      ]),
      '[]SSH: harness',
    );
  });

  it('coverage-25a: two titles that both fit fail, naming both', () => {
    throws(
      () =>
        pageTitleFor({folders: [], remoteName: 'ssh-remote'}, [
          '[]SSH: a',
          '[]SSH: b',
        ]),
      {message: 'two pages match the window\'s state: ["[]SSH: a","[]SSH: b"]'},
    );
  });

  it('coverage-25a: a percent-encoded folder name matches its decoded title', () => {
    strictEqual(
      pageTitleFor(
        {
          folders: ['file:///home/harness/my%20folder'],
          remoteName: null,
        },
        ['[my folder]', '[other]'],
      ),
      '[my folder]',
    );
  });

  it('coverage-25a: a folder name with a stray percent is kept as it is', () => {
    strictEqual(
      pageTitleFor({folders: ['file:///home/harness/100%'], remoteName: null}, [
        '[100%]',
        '[other]',
      ]),
      '[100%]',
    );
  });

  it('coverage-25a: no title that fits gives none', () => {
    deepStrictEqual(
      pageTitleFor({folders: [], remoteName: null}, ['[smoke]']),
      undefined,
    );
  });

  it('containers-40 harness: a workspace window finds its page by the workspace name, not by its folder', () => {
    deepStrictEqual(
      [
        pageTitleFor(
          {
            folders: ['file:///run/ws/app'],
            remoteName: null,
            workspaceFile: 'file:///run/ws/team.code-workspace',
          },
          ['[app]', '[team (Workspace)]'],
        ),
        pageTitleFor(
          {
            folders: ['file:///run/ws/app'],
            remoteName: 'dev-container',
            workspaceFile: 'file:///run/ws/team.code-workspace',
          },
          ['[team (Workspace) [Dev Container: Team]]', '[team-2 (Workspace)]'],
        ),
      ],
      ['[team (Workspace)]', '[team (Workspace) [Dev Container: Team]]'],
    );
  });

  it('containers-40 harness: an unsaved workspace is Untitled (Workspace), and a decoded file name is matched', () => {
    deepStrictEqual(
      [
        pageTitleFor(
          {
            folders: ['file:///run/a'],
            remoteName: null,
            workspaceFile: 'untitled:Untitled-1',
          },
          ['[a]', '[Untitled (Workspace)]'],
        ),
        pageTitleFor(
          {
            folders: ['file:///run/a'],
            remoteName: null,
            workspaceFile: 'file:///run/my%20team.code-workspace',
          },
          ['[my team (Workspace)]'],
        ),
      ],
      ['[Untitled (Workspace)]', '[my team (Workspace)]'],
    );
  });

  it('coverage-25e harness: a remote window of an unsaved workspace is its title followed by the remote name, and a local one is not', () => {
    deepStrictEqual(
      [
        pageTitleFor(
          {
            folders: ['vscode-remote://ssh-remote%2Bharness/a'],
            remoteName: 'ssh-remote',
            workspaceFile: 'untitled:Untitled-1',
          },
          ['[]', '[Untitled (Workspace)]SSH: harness'],
        ),
        pageTitleFor(
          {
            folders: ['file:///run/a'],
            remoteName: null,
            workspaceFile: 'untitled:Untitled-1',
          },
          ['[Untitled (Workspace)]SSH: harness'],
        ),
      ],
      ['[Untitled (Workspace)]SSH: harness', undefined],
    );
  });

  it('containers-40 harness: a folder window with a null workspace file matches by its folder as before', () => {
    strictEqual(
      pageTitleFor(
        {folders: ['/x/k1'], remoteName: null, workspaceFile: null},
        ['[k1]', '[k1 (Workspace)]'],
      ),
      '[k1]',
    );
  });
});

describe('pageAmong', () => {
  function pageOf(pageId: string, title = '[]') {
    return {id: pageId, type: 'page', title};
  }
  function alwaysOpen(): boolean {
    return true;
  }

  it('tooling-64: a window finds its remembered page among pages that have its title', () => {
    deepStrictEqual(
      pageAmong(
        [pageOf('p1'), pageOf('p2')],
        'local',
        new Map([['local', 'p2']]),
        alwaysOpen,
      ),
      pageOf('p2'),
    );
  });

  it('tooling-64: of two pages with one title, a window with no page of its own gets the one another open window did not remember', () => {
    deepStrictEqual(
      pageAmong(
        [pageOf('p1'), pageOf('p2')],
        'empty-1',
        new Map([['local', 'p1']]),
        alwaysOpen,
      ),
      pageOf('p2'),
    );
  });

  it('tooling-64: of three, the pages of two other open windows are left out', () => {
    deepStrictEqual(
      pageAmong(
        [pageOf('p1'), pageOf('p2'), pageOf('p3')],
        'empty-2',
        new Map([
          ['local', 'p1'],
          ['empty-1', 'p2'],
        ]),
        alwaysOpen,
      ),
      pageOf('p3'),
    );
  });

  it('tooling-64: the page of a window that is closed no longer rules a page out, so two stay ambiguous', () => {
    deepStrictEqual(
      pageAmong(
        [pageOf('p1'), pageOf('p2')],
        'empty-1',
        new Map([['local', 'p1']]),
        () => false,
      ),
      undefined,
    );
  });

  it('tooling-64: two pages that nothing was remembered for stay ambiguous', () => {
    deepStrictEqual(
      pageAmong([pageOf('p1'), pageOf('p2')], 'local', new Map(), alwaysOpen),
      undefined,
    );
  });

  it('tooling-64: the one page that fits is the window’s, even when another window remembered it', () => {
    deepStrictEqual(
      pageAmong(
        [pageOf('p1')],
        'empty-1',
        new Map([['local', 'p1']]),
        alwaysOpen,
      ),
      pageOf('p1'),
    );
  });

  it('tooling-64: no page that fits gives none', () => {
    deepStrictEqual(pageAmong([], 'local', new Map(), alwaysOpen), undefined);
  });
});

describe('pressUntilClosed', () => {
  /** A dialog that closes once it has been read `readsToClose` times, and the key presses it saw. */
  function dialog(readsToClose: number, values: string[] = []) {
    const state = {reads: 0, presses: 0, pauses: 0};
    return {
      state,
      press: () => {
        state.presses += 1;
        return Promise.resolve();
      },
      read: (): Promise<FolderDialogReading> => {
        state.reads += 1;
        return Promise.resolve({
          open: state.reads < readsToClose,
          value: values[state.reads - 1] ?? '/work',
          rows: ['..', 'one'],
        });
      },
      pause: () => {
        state.pauses += 1;
        return Promise.resolve();
      },
    };
  }

  it('tooling-85: a dialog that closes after the first press gets no second', async () => {
    const shown = dialog(3);
    await pressUntilClosed(shown.press, shown.read, 3, shown.pause);
    strictEqual(shown.state.presses, 1);
  });

  it('tooling-85: a dialog still open after the wait gets the key again, and a close then ends it', async () => {
    const shown = dialog(13);
    await pressUntilClosed(shown.press, shown.read, 3, shown.pause);
    strictEqual(shown.state.presses, 2);
  });

  /** What a run of {@link pressUntilClosed} did: the presses made and the message it failed with, if it did. */
  async function outcomeOf(shown: ReturnType<typeof dialog>, retries: number) {
    const failure = await pressUntilClosed(
      shown.press,
      shown.read,
      retries,
      shown.pause,
    ).then(
      () => undefined,
      (caught: unknown) => (caught as Error).message,
    );
    return {presses: shown.state.presses, failure};
  }

  it('tooling-85: a dialog that never closes gets the key four times and then fails naming its value and rows', async () => {
    deepStrictEqual(await outcomeOf(dialog(Infinity), 3), {
      presses: 4,
      failure:
        'the folder dialog is still open after 4 waits: it reads "/work" and lists ["..","one"]',
    });
  });

  it('tooling-85: one retry is the escape key’s whole allowance', async () => {
    deepStrictEqual((await outcomeOf(dialog(Infinity), 1)).presses, 2);
  });

  it('tooling-85: a dialog whose value changed after the press is only waited for', async () => {
    const changed = dialog(Infinity, [
      '/work',
      ...Array<string>(11).fill('/work/inner'),
    ]);
    deepStrictEqual((await outcomeOf(changed, 1)).presses, 1);
  });
});

describe('pagesOfRemoteness', () => {
  const LOCAL = {id: 'p1', type: 'page', title: '[proj]'};
  const REMOTE = {
    id: 'p2',
    type: 'page',
    title: '[proj [Dev Container: Proj]]',
  };

  it('tooling-91: of a local and a connected window on one folder, a local window keeps the page without a remote part', () => {
    deepStrictEqual(pagesOfRemoteness([LOCAL, REMOTE], false), [LOCAL]);
  });

  it('tooling-91: of a local and a connected window on one folder, a remote window keeps the page with a remote part', () => {
    deepStrictEqual(pagesOfRemoteness([LOCAL, REMOTE], true), [REMOTE]);
  });
});

describe('pagesForState', () => {
  const pages = [
    {id: 'p1', type: 'page', title: '[]'},
    {id: 'p2', type: 'page', title: '[] [SSH: harness]'},
    {id: 'p3', type: 'page', title: '[]'},
  ];

  it('card coverage-98: a folder-less window on a remote has the page whose title carries the remote', () => {
    deepStrictEqual(
      pagesForState(pages, {folders: [], remoteName: 'ssh-remote'}).map(
        page => page.id,
      ),
      ['p2'],
    );
  });

  it('card coverage-98: a folder-less window that has the remote but not its title yet has the pages titled with the empty brackets', () => {
    deepStrictEqual(
      pagesForState(
        pages.filter(page => page.id !== 'p2'),
        {
          folders: [],
          remoteName: 'ssh-remote',
        },
      ).map(page => page.id),
      ['p1', 'p3'],
    );
  });

  it('card coverage-98: a window with a folder is not given the empty-bracket pages', () => {
    deepStrictEqual(
      pagesForState(pages, {
        folders: ['file:///work/a'],
        remoteName: 'ssh-remote',
      }),
      [],
    );
  });

  it('card coverage-98: a local folder-less window has the pages titled with the empty brackets', () => {
    deepStrictEqual(
      pagesForState(pages, {folders: [], remoteName: null}).map(
        page => page.id,
      ),
      ['p1', 'p3'],
    );
  });
});

describe('nextListKey', () => {
  it('tooling-122: the last row is reached by End, the first by Home from below the first, and a long distance by a page key', () => {
    deepStrictEqual(
      [
        nextListKey(0, 2000, 2000, 20),
        nextListKey(1500, 1, 2000, 20),
        nextListKey(1, 1000, 2000, 20),
        nextListKey(1500, 1000, 2000, 20),
      ],
      ['End', 'Home', 'PageDown', 'PageUp'],
    );
  });

  it('tooling-122: the last few rows are reached by single steps, and from the group above the first row the first is one step down', () => {
    deepStrictEqual(
      [
        nextListKey(985, 1000, 2000, 20),
        nextListKey(1010, 1000, 2000, 20),
        nextListKey(0, 1, 2000, 20),
      ],
      ['ArrowDown', 'ArrowUp', 'ArrowDown'],
    );
  });
});

describe('walkToPosition', () => {
  function portsOf(next: (key: ListKey | undefined) => FocusedRow): {
    presses: ListKey[];
    ports: Parameters<typeof walkToPosition>[0];
  } {
    const presses: ListKey[] = [];
    let last: ListKey | undefined;
    return {
      presses,
      ports: {
        read: () => Promise.resolve(next(last)),
        press: key => {
          last = key;
          presses.push(key);
          return Promise.resolve();
        },
        pause: () => Promise.resolve(),
      },
    };
  }

  it('tooling-122: a page whose focus never moves fails within the bound set on entering the set, not by running on', async () => {
    const stuck = portsOf(() => ({
      label: 'mt-5',
      position: 5,
      size: 2000,
      level: 2,
      rendered: 20,
    }));
    let message = '';
    await walkToPosition(stuck.ports, 1000, 2).catch((caught: unknown) => {
      message = String(caught);
    });
    deepStrictEqual(
      [
        stuck.presses.length <= Math.ceil(2000 / 20) + 20 + 1,
        message.includes('did not reach position 1000'),
        message.includes('"mt-5" at 5 of 2000'),
      ],
      [true, true, true],
    );
  });

  it('tooling-122: a list that moves one row per key arrives, through the group row above the set', async () => {
    let focused = 0;
    const moving = portsOf(key => {
      if (key === 'ArrowDown') {
        focused += 1;
      }
      return focused === 0
        ? {label: '', position: 0, size: 0, level: null, rendered: 20}
        : focused === 1
          ? {label: 'SSH', position: 1, size: 1, level: 1, rendered: 20}
          : {
              label: `mt-${String(focused - 1)}`,
              position: focused - 1,
              size: 2000,
              level: 2,
              rendered: 20,
            };
    });
    deepStrictEqual(await walkToPosition(moving.ports, 2, 2), {
      label: 'mt-2',
      position: 2,
      size: 2000,
    });
  });
});

describe('retypingOf (card #2756)', () => {
  const PATH = '/home/harness/folder';

  /** A reading of the dialog with `value` in its input and `rows` listed. */
  function reading(value: string, rows: string[]): FolderDialogReading {
    return {open: true, value, rows};
  }

  it('card #2756: an input that does not hold the typed path gets it typed again, and the wait for a list starts over', () => {
    const wait: FolderDialogWait = {waitingSince: 100, slashed: false};
    deepStrictEqual(
      [retypingOf(PATH, reading('/home/harness/', ['..']), wait, 500), wait],
      [{text: PATH}, {waitingSince: undefined, slashed: false}],
    );
  });

  it('card #2756: the typed path with the folder’s own list is shown, with or without a closing slash in the input', () => {
    deepStrictEqual(
      [
        retypingOf(PATH, reading(PATH, ['..', 'a']), {slashed: false}, 0),
        retypingOf(PATH, reading(`${PATH}/`, ['..']), {slashed: true}, 0),
      ],
      ['shown', 'shown'],
    );
  });

  it('card #2756: the typed path held for less than two seconds with the parent’s list is waited on, not typed again', () => {
    const wait: FolderDialogWait = {slashed: false};
    deepStrictEqual(
      [
        retypingOf(PATH, reading(PATH, ['a', 'b']), wait, 1000),
        retypingOf(PATH, reading(PATH, ['a', 'b']), wait, 2999),
        wait.waitingSince,
      ],
      [undefined, undefined, 1000],
    );
  });

  it('card #2756: after two seconds it is typed again once, with a closing slash, and the input is then that path and no other', () => {
    const wait: FolderDialogWait = {slashed: false};
    const stalled = reading(PATH, ['a', 'b']);
    deepStrictEqual(
      [
        retypingOf(PATH, stalled, wait, 1000),
        retypingOf(PATH, stalled, wait, 3001),
        retypingOf(PATH, stalled, wait, 9000),
        wait.slashed,
        retypingOf(PATH, reading(`${PATH}/`, ['..']), wait, 9100),
      ],
      [undefined, {text: `${PATH}/`}, undefined, true, 'shown'],
    );
  });

  it('card #2756: a path typed with a closing slash already is never typed again with another', () => {
    const wait: FolderDialogWait = {slashed: false};
    deepStrictEqual(
      [
        retypingOf(`${PATH}/`, reading(`${PATH}/`, ['a']), wait, 0),
        retypingOf(`${PATH}/`, reading(`${PATH}/`, ['a']), wait, 60_000),
      ],
      [undefined, undefined],
    );
  });

  it('card #5087: a file’s path held for more than two seconds with the parent’s list is shown, and is never typed again with a closing slash', () => {
    const wait: FolderDialogWait = {slashed: false};
    const stalled = reading(PATH, ['a', 'b']);
    deepStrictEqual(
      [
        retypingOf(PATH, stalled, wait, 1000, true),
        retypingOf(PATH, stalled, wait, 2999, true),
        retypingOf(PATH, stalled, wait, 3001, true),
        wait.slashed,
        retypingOf(PATH, reading('/home/harness/', ['..']), wait, 3100, true),
      ],
      [undefined, undefined, 'shown', false, {text: PATH}],
    );
  });
});

describe('the keyboard before a palette command (card #2424)', () => {
  it("card #2424: a keyboard in the terminal's textarea moves to the editor group, as a user clicking the editor would", () => {
    deepStrictEqual(
      paletteCommandWhen('xterm-helper-textarea'),
      'workbench.action.focusActiveEditorGroup',
    );
  });

  it('card #2424: a keyboard anywhere else, on another xterm element, on the textarea’s class with another class beside it, or on a page with no active element, moves nowhere', () => {
    deepStrictEqual(
      [
        paletteCommandWhen(''),
        paletteCommandWhen('monaco-workbench'),
        paletteCommandWhen('quick-input-widget'),
        paletteCommandWhen('xterm-screen'),
        paletteCommandWhen('xterm-helper-textarea focused'),
      ],
      [undefined, undefined, undefined, undefined, undefined],
    );
  });
});
