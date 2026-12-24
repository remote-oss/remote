import {deepStrictEqual} from 'node:assert';
import type {OpenOutcome, OpenTarget} from 'lib-authority';
import type {
  DistroRow,
  DistrosResult,
  SetDefaultResult,
  UnregisterResult,
} from 'lib-wsl';
import {distroRow, loggerInto} from './connect-fixtures.ts';
import {
  createTargetsView,
  type DistroNode,
  type TargetsView,
} from '../../src/targets/targets-view.ts';

/** What a scene's view did. */
interface Scene {
  view: TargetsView;
  reads: Array<{includeDockerDesktop: boolean}>;
  writes: string[];
  questions: Array<[string, string]>;
  opens: Array<[string, OpenTarget]>;
  lines: string[];
  changes: number;
}

/** A scene whose list read gives each of `lists` in turn (the last again), in a window of `window`. */
function sceneOf(
  lists: readonly DistrosResult[],
  options: {
    window?: {remoteName?: string; authority?: string};
    confirm?: boolean;
    setDefault?: SetDefaultResult;
    unregister?: UnregisterResult;
    opened?: OpenOutcome;
  } = {},
): Scene {
  const scene: Scene = {
    view: undefined as unknown as TargetsView,
    reads: [],
    writes: [],
    questions: [],
    opens: [],
    lines: [],
    changes: 0,
  };
  scene.view = createTargetsView({
    inventory: {
      distros: readOptions => {
        scene.reads.push(readOptions);
        const index = Math.min(scene.reads.length, lists.length) - 1;
        return Promise.resolve(lists[index] ?? {kind: 'noDistro'});
      },
      setDefault: name => {
        scene.writes.push(`setDefault ${name}`);
        return Promise.resolve(options.setDefault ?? {kind: 'done'});
      },
      unregister: name => {
        scene.writes.push(`unregister ${name}`);
        return Promise.resolve(options.unregister ?? {kind: 'done'});
      },
    },
    windowOf: () => ({
      remoteName: options.window?.remoteName,
      authority: options.window?.authority,
    }),
    confirmDelete: (question, button) => {
      scene.questions.push([question, button]);
      return Promise.resolve(options.confirm ?? true);
    },
    openRemote: (authority, target) => {
      scene.opens.push([authority, target]);
      return Promise.resolve(options.opened ?? {kind: 'opened'});
    },
    texts: {
      defaultDistro: 'default distro',
      wslOne: 'wsl1',
      connected: 'Connected',
      notConnected: 'Not Connected',
      deleteQuestion: name => `delete \`${name}\`?`,
      deleteButton: 'Delete',
    },
    logger: loggerInto(scene.lines),
    cancellation: new AbortController().signal,
  });
  scene.view.onDidChange(() => {
    scene.changes += 1;
  });
  return scene;
}

/** A list result of `rows`. */
function rows(...entries: DistroRow[]): DistrosResult {
  return {kind: 'rows', rows: entries};
}

/** The first node of the view, by registered name. */
async function nodeOf(
  scene: Scene,
  registeredName: string,
): Promise<DistroNode> {
  const found = (await scene.view.children()).find(
    entry => entry.registeredName === registeredName,
  );
  if (found === undefined) {
    throw new Error(`no row ${registeredName}`);
  }
  return found;
}

/** The state each row of the view shows. */
async function statesOf(scene: Scene): Promise<string[][]> {
  return (await scene.view.children()).map(entry => [
    entry.registeredName,
    entry.icon,
    entry.contextValue,
    entry.tooltip,
  ]);
}

describe('the WSL Targets view: the rows', () => {
  it('F-6501 AC-4, AC-5 (order): by the lower-cased name in code units, ties by the registered name, and the default keeps its place', async () => {
    const scene = sceneOf([
      rows(
        distroRow('Ubuntu'),
        distroRow('debian', {isDefault: true}),
        distroRow('Alpine'),
        distroRow('alpine'),
        distroRow('Zed'),
      ),
    ]);
    deepStrictEqual(
      (await scene.view.children()).map(entry => entry.registeredName),
      ['Alpine', 'alpine', 'debian', 'Ubuntu', 'Zed'],
    );
  });

  it('F-6501 AC-9 (docker-desktop): the read leaves the Docker Desktop distros to D2’s filter', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))]);
    await scene.view.children();
    deepStrictEqual(scene.reads, [{includeDockerDesktop: false}]);
  });

  it('F-6501 AC-3 (item): each row has a stable id, a label, the picker’s description and a vm icon', async () => {
    const scene = sceneOf([
      rows(
        distroRow('Debian', {isDefault: true, version: 1}),
        distroRow('Old', {version: 1}),
        distroRow('Ubuntu'),
      ),
    ]);
    deepStrictEqual(
      (await scene.view.children()).map(entry => [
        entry.id,
        entry.label,
        entry.description,
        entry.icon,
        entry.contextValue,
      ]),
      [
        ['distro:Debian', 'Debian', 'default distro', 'vm', 'inactiveDistro'],
        ['distro:Old', 'Old', 'wsl1', 'vm', 'inactiveDistro'],
        ['distro:Ubuntu', 'Ubuntu', undefined, 'vm', 'inactiveDistro'],
      ],
    );
  });

  it('F-6501 AC-6 (tooltip): the name, the WSL version and Not Connected, with no version when it is unknown, and the name without controls', async () => {
    const scene = sceneOf([
      rows(
        distroRow('Debian'),
        distroRow('Old', {version: 1}),
        distroRow('Odd', {version: 'unknown'}),
        distroRow('Tab\tbed'),
      ),
    ]);
    deepStrictEqual(
      (await scene.view.children()).map(entry => [entry.label, entry.tooltip]),
      [
        ['Debian', 'Debian (WSL 2) Not Connected'],
        ['Odd', 'Odd Not Connected'],
        ['Old', 'Old (WSL 1) Not Connected'],
        ['Tabbed', 'Tabbed (WSL 2) Not Connected'],
      ],
    );
  });

  it('F-6501 AC-7, AC-8 (connected): only a wsl window whose authority names the row has vm-active, activeDistro and Connected', async () => {
    const lists = [rows(distroRow('Debian'), distroRow('Ubuntu'))];
    const inside = sceneOf(lists, {
      window: {remoteName: 'wsl', authority: 'wsl+ubuntu'},
    });
    const local = sceneOf(lists);
    const other = sceneOf(lists, {
      window: {remoteName: 'ssh-remote', authority: 'wsl+Ubuntu'},
    });
    deepStrictEqual(
      [await statesOf(inside), await statesOf(local), await statesOf(other)],
      [
        [
          ['Debian', 'vm', 'inactiveDistro', 'Debian (WSL 2) Not Connected'],
          ['Ubuntu', 'vm-active', 'activeDistro', 'Ubuntu (WSL 2) Connected'],
        ],
        [
          ['Debian', 'vm', 'inactiveDistro', 'Debian (WSL 2) Not Connected'],
          ['Ubuntu', 'vm', 'inactiveDistro', 'Ubuntu (WSL 2) Not Connected'],
        ],
        [
          ['Debian', 'vm', 'inactiveDistro', 'Debian (WSL 2) Not Connected'],
          ['Ubuntu', 'vm', 'inactiveDistro', 'Ubuntu (WSL 2) Not Connected'],
        ],
      ],
    );
  });
});

describe('the WSL Targets view: the connected row and its listener', () => {
  it('F-6501 AC-7 (unmatched): an authority that no row matches marks no row connected', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))], {
      window: {remoteName: 'wsl', authority: 'wsl+Nope'},
    });
    deepStrictEqual(
      (await scene.view.children()).map(entry => entry.contextValue),
      ['inactiveDistro'],
    );
  });

  it('F-6501 AC-17 (listener): a listener that was disposed hears no change', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))]);
    let heard = 0;
    const subscription = scene.view.onDidChange(() => {
      heard += 1;
    });
    await scene.view.refresh();
    subscription.dispose();
    await scene.view.refresh();
    deepStrictEqual([heard, scene.changes], [1, 2]);
  });
});

describe('the WSL Targets view: when the list is read', () => {
  it('F-6501 AC-12, AC-17 (reads): once on the first request, never by itself, again on Refresh, which tells the tree', async () => {
    const scene = sceneOf([
      rows(distroRow('Debian')),
      rows(distroRow('Debian'), distroRow('Ubuntu')),
    ]);
    const first = await scene.view.children();
    const second = await scene.view.children();
    const beforeRefresh = [scene.reads.length, scene.changes];
    await scene.view.refresh();
    deepStrictEqual(
      [
        first.length,
        second.length,
        beforeRefresh,
        scene.reads.length,
        scene.changes,
        (await scene.view.children()).length,
      ],
      [1, 1, [1, 0], 2, 1, 2],
    );
  });

  it('F-6501 AC-13 (failure): a read that fails leaves an empty tree and one log line, and no distro is an empty tree with none', async () => {
    const failed = sceneOf([
      {
        kind: 'failed',
        failure: {kind: 'wslMissing', detail: 'wsl.exe is missing'},
      },
    ]);
    const empty = sceneOf([{kind: 'noDistro'}]);
    deepStrictEqual(
      [
        await failed.view.children(),
        failed.lines.filter(line => line.includes('could not be read')),
        await empty.view.children(),
        empty.lines.filter(line => line.includes('could not be read')),
      ],
      [
        [],
        ['the WSL distro list could not be read: wsl.exe is missing'],
        [],
        [],
      ],
    );
  });

  it('F-6501 AC-17 (concurrent): two requests that meet share one read', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))]);
    await Promise.all([scene.view.children(), scene.view.refresh()]);
    deepStrictEqual(scene.reads.length, 1);
  });
});

describe('the WSL Targets view: what a failing read or write writes', () => {
  it('F-6501 AC-13 (list refused): a list WSL refuses writes its text', async () => {
    const scene = sceneOf([
      {kind: 'listFailed', status: 1, detail: 'the list is not readable'},
    ]);
    await scene.view.children();
    deepStrictEqual(
      scene.lines.filter(line => line.includes('could not be read')),
      ['the WSL distro list could not be read: the list is not readable'],
    );
  });

  it('F-6502 AC-15 (runner, name): a write that cannot run, and a name WSL would not accept, each write one line', async () => {
    const failed = sceneOf([rows(distroRow('Debian'))], {
      setDefault: {
        kind: 'failed',
        failure: {kind: 'wslMissing', detail: 'wsl.exe is missing'},
      },
      unregister: {kind: 'invalidName'},
    });
    const node = await nodeOf(failed, 'Debian');
    await failed.view.setDefault(node);
    await failed.view.deleteDistro(node);
    deepStrictEqual(
      failed.lines.filter(line => line.includes(' failed: ')),
      [
        'setting Debian as the default distro failed: wsl.exe is missing',
        'deleting Debian failed: the name is not one WSL accepts',
      ],
    );
  });
});

describe('the WSL Targets view: the actions on a row', () => {
  it('F-6502 AC-13 (context): a string, a missing argument or a node the view did not give does nothing and writes one line each', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))]);
    await scene.view.children();
    const foreign = {id: 'distro:Debian', registeredName: 'Debian'};
    for (const argument of ['Debian', undefined, foreign]) {
      await scene.view.openInCurrentWindow(argument);
      await scene.view.openInNewWindow(argument);
      await scene.view.setDefault(argument);
      await scene.view.deleteDistro(argument);
    }
    deepStrictEqual(
      [
        scene.opens,
        scene.writes,
        scene.questions,
        scene.lines.filter(line => line.includes('ignored')).length,
      ],
      [[], [], [], 12],
    );
  });

  it('F-6502 AC-4, AC-5 (open): the row’s registered name opens a wsl+ authority in the current or a new window', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))]);
    const node = await nodeOf(scene, 'Debian');
    await scene.view.openInCurrentWindow(node);
    await scene.view.openInNewWindow(node);
    deepStrictEqual(scene.opens, [
      ['wsl+Debian', 'current'],
      ['wsl+Debian', 'new'],
    ]);
  });

  it('F-6502 AC-6, AC-7 (default): Set as Default Distro writes the name, also on the default row, then reads again with no question', async () => {
    const scene = sceneOf([
      rows(distroRow('Debian', {isDefault: true}), distroRow('Ubuntu')),
      rows(distroRow('Debian'), distroRow('Ubuntu', {isDefault: true})),
    ]);
    const debian = await nodeOf(scene, 'Debian');
    const ubuntu = await nodeOf(scene, 'Ubuntu');
    await scene.view.setDefault(debian);
    await scene.view.setDefault(ubuntu);
    deepStrictEqual(
      [
        scene.writes,
        scene.reads.length,
        scene.questions,
        (await scene.view.children()).map(entry => entry.description),
      ],
      [
        ['setDefault Debian', 'setDefault Ubuntu'],
        3,
        [],
        [undefined, 'default distro'],
      ],
    );
  });

  it('F-6502 AC-8, AC-9 (delete question): the modal asks with the name as the row shows it, and declining changes nothing', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))], {confirm: false});
    await scene.view.deleteDistro(await nodeOf(scene, 'Debian'));
    deepStrictEqual(
      [scene.questions, scene.writes, scene.reads.length],
      [[['delete `Debian`?', 'Delete']], [], 1],
    );
  });

  it('F-6502 AC-10 (delete): Delete unregisters the distro, then reads the list again and the row leaves', async () => {
    const scene = sceneOf([
      rows(distroRow('Debian'), distroRow('Ubuntu')),
      rows(distroRow('Ubuntu')),
    ]);
    await scene.view.deleteDistro(await nodeOf(scene, 'Debian'));
    deepStrictEqual(
      [
        scene.writes,
        scene.reads.length,
        (await scene.view.children()).map(entry => entry.registeredName),
      ],
      [['unregister Debian'], 2, ['Ubuntu']],
    );
  });

  it('F-6502 AC-15 (failure): a write WSL refuses writes one line with its status, shows nothing of ours and reads the list again', async () => {
    const scene = sceneOf([rows(distroRow('Debian'))], {
      unregister: {kind: 'refused', status: 1, detail: 'no such distro'},
      setDefault: {kind: 'refused', status: 2, detail: 'gone'},
    });
    const node = await nodeOf(scene, 'Debian');
    await scene.view.deleteDistro(node);
    await scene.view.setDefault(node);
    deepStrictEqual(
      [scene.lines.filter(line => line.includes('failed')), scene.reads.length],
      [
        [
          'deleting Debian failed: exit status 1: no such distro',
          'setting Debian as the default distro failed: exit status 2: gone',
        ],
        3,
      ],
    );
  });
});
