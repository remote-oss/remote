import {deepStrictEqual} from 'node:assert';
import type {OpenOutcome, OpenTarget} from 'lib-authority';
import {createLogger, type LogLine} from 'lib-log';
import type {DistroRow, DistrosResult} from 'lib-wsl';
import {
  byDistroName,
  connectHandlers,
  type ConnectPorts,
  distroDescriptionOf,
  pickDistro,
  pickerOrder,
  type PickItem,
} from '../../src/commands/connect-commands.ts';
import {commands} from '../../src/identifiers.generated.ts';

const TEXTS = {
  placeholder: 'Select WSL distro',
  defaultDistro: 'default distro',
  wslOne: 'wsl1',
  installNew: '$(plus) Install New...',
  noDistro: 'No WSL distros found.',
  addDistro: 'Add Distro',
};

/** A row of the list: version 2 and stopped unless the row says otherwise. */
function distroRow(
  name: string,
  options: {isDefault?: boolean; version?: DistroRow['version']} = {},
): DistroRow {
  return {
    name,
    isDefault: options.isDefault ?? false,
    state: 'stopped',
    version: options.version ?? 2,
  };
}

/** What the commands did in a scene. */
interface Scene {
  ports: ConnectPorts;
  reads: Array<{includeDockerDesktop: boolean}>;
  picks: Array<{items: readonly PickItem[]; placeholder: string}>;
  notices: Array<{message: string; buttons: readonly string[]}>;
  opens: Array<[string, OpenTarget]>;
  addDistros: number;
  lines: string[];
}

/** A scene whose list read gives `listed`, whose user picks `index` and presses `button`, and whose opens give `opened`. */
function sceneOf(
  listed: DistrosResult,
  options: {
    index?: number | undefined;
    button?: string | undefined;
    opened?: OpenOutcome;
    inWslWindow?: boolean;
    answered?: Promise<string | undefined>;
    addFailure?: unknown;
  } = {},
): Scene {
  const scene: Scene = {
    reads: [],
    picks: [],
    notices: [],
    opens: [],
    addDistros: 0,
    lines: [],
    ports: undefined as unknown as ConnectPorts,
  };
  scene.ports = {
    inventory: {
      distros: readOptions => {
        scene.reads.push(readOptions);
        return Promise.resolve(listed);
      },
    },
    showQuickPick: (items, placeholder) => {
      scene.picks.push({items, placeholder});
      return Promise.resolve(options.index);
    },
    showInformation: (message, buttons) => {
      scene.notices.push({message, buttons});
      return options.answered ?? Promise.resolve(options.button);
    },
    openRemote: (authority, target) => {
      scene.opens.push([authority, target]);
      return Promise.resolve(options.opened ?? {kind: 'opened'});
    },
    addDistro: () => {
      scene.addDistros += 1;
      return options.addFailure === undefined
        ? Promise.resolve()
        : // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a store that fails with what the test chose, a string too
          Promise.reject(options.addFailure);
    },
    texts: TEXTS,
    logger: createLogger(
      {
        write: (line: LogLine) => {
          scene.lines.push(line.message);
        },
      },
      {minimumLevel: () => 'trace'},
    ),
    cancellation: new AbortController().signal,
    inWslWindow: () => options.inWslWindow ?? false,
  };
  return scene;
}

/** Lets a notice's answer, which the command does not wait for, reach its button. */
async function answered(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

/** The handlers of `scene`, available everywhere. */
function handlersOf(scene: Scene): ReturnType<typeof connectHandlers> {
  return connectHandlers(() => true, scene.ports);
}

const SEVERAL: DistrosResult = {
  kind: 'rows',
  rows: [
    distroRow('Ubuntu'),
    distroRow('legacy', {version: 1}),
    distroRow('Debian', {isDefault: true}),
    distroRow('alpine'),
  ],
};

describe('D12 the distro picker (brief-wsl-picker §1)', () => {
  it('F-6202 AC-4: the default distro first, then the others by their lower-cased code units, ties by the registered code units', () => {
    const names = [
      'Ubuntu_x',
      'Ubuntu2',
      'ubuntu-22.04',
      'Ubuntu.2',
      'debian',
      'Ubuntu-x',
      'Ubuntu',
      'Alpine',
      'Ubuntu-20.04',
    ];
    deepStrictEqual(
      [
        pickerOrder(names.map(name => distroRow(name))).map(
          entry => entry.name,
        ),
        pickerOrder([
          distroRow('b'),
          distroRow('Z', {isDefault: true}),
          distroRow('a'),
        ]).map(entry => entry.name),
        pickerOrder([distroRow('ubuntu'), distroRow('Ubuntu')]).map(
          entry => entry.name,
        ),
      ],
      [
        [
          'Alpine',
          'debian',
          'Ubuntu',
          'Ubuntu-20.04',
          'ubuntu-22.04',
          'Ubuntu-x',
          'Ubuntu.2',
          'Ubuntu2',
          'Ubuntu_x',
        ],
        ['Z', 'a', 'b'],
        ['Ubuntu', 'ubuntu'],
      ],
    );
  });

  it('F-6202 AC-3, AC-5: the items are the names, the default described as the default distro, a WSL 1 distro as wsl1, and Install New... last, under the placeholder', async () => {
    const scene = sceneOf(SEVERAL);
    await pickDistro(
      (SEVERAL as {rows: readonly DistroRow[]}).rows,
      scene.ports,
    );
    deepStrictEqual(scene.picks, [
      {
        placeholder: 'Select WSL distro',
        items: [
          {label: 'Debian', description: 'default distro'},
          {label: 'alpine'},
          {label: 'legacy', description: 'wsl1'},
          {label: 'Ubuntu'},
          {label: '$(plus) Install New...'},
        ],
      },
    ]);
  });

  it('F-6202 AC-5: a WSL 1 default is described as the default distro only', async () => {
    const scene = sceneOf(SEVERAL);
    await pickDistro(
      [distroRow('Old', {isDefault: true, version: 1})],
      scene.ports,
    );
    deepStrictEqual(scene.picks[0]?.items[0], {
      label: 'Old',
      description: 'default distro',
    });
  });

  it('a name with icon syntax shows the icon escaped and its brackets as typed, and the pick gives the name as registered', async () => {
    const scene = sceneOf(SEVERAL, {index: 0});
    const outcome = await pickDistro([distroRow('$(x)[y]')], scene.ports);
    deepStrictEqual(
      [scene.picks[0]?.items[0]?.label, outcome],
      ['\\$(x)[y]', {kind: 'picked', registeredName: '$(x)[y]'}],
    );
  });

  it('F-6202 AC-13: Install New... gives installNew, and Escape gives cancelled', async () => {
    const rows = [distroRow('Debian', {isDefault: true})];
    deepStrictEqual(
      [
        await pickDistro(rows, sceneOf(SEVERAL, {index: 1}).ports),
        await pickDistro(rows, sceneOf(SEVERAL).ports),
      ],
      [{kind: 'installNew'}, {kind: 'cancelled'}],
    );
  });
});

describe('D12 the four connect commands (brief-wsl-picker §2)', () => {
  it('F-6202 AC-10, AC-11: Connect to WSL opens the default distro with no picker, in this window or a new one, with no path', async () => {
    const scene = sceneOf(SEVERAL);
    const handlers = handlersOf(scene);
    await handlers.connect.execute();
    await handlers.remoteWslConnectInNewWindow.execute();
    deepStrictEqual(
      [scene.opens, scene.picks.length, scene.notices.length, scene.reads],
      [
        [
          ['wsl+Debian', 'current'],
          ['wsl+Debian', 'new'],
        ],
        0,
        0,
        [{includeDockerDesktop: false}, {includeDockerDesktop: false}],
      ],
    );
  });

  it('F-6202 AC-8, AC-9: Connect using Distro opens the picked distro, in this window or a new one', async () => {
    const scene = sceneOf(SEVERAL, {index: 3});
    const handlers = handlersOf(scene);
    await handlers.connectUsingDistro.execute();
    await handlers.connectUsingDistroInNewWindow.execute();
    deepStrictEqual(scene.opens, [
      ['wsl+Ubuntu', 'current'],
      ['wsl+Ubuntu', 'new'],
    ]);
  });

  it('F-6202 AC-24: a pick in a WSL window reloads this window onto the picked distro, its own included, and opens no other', async () => {
    const other = sceneOf(SEVERAL, {index: 3, inWslWindow: true});
    const own = sceneOf(SEVERAL, {index: 0, inWslWindow: true});
    await handlersOf(other).connectUsingDistro.execute();
    await handlersOf(own).connectUsingDistro.execute();
    deepStrictEqual(
      [other.opens, own.opens],
      [[['wsl+Ubuntu', 'current']], [['wsl+Debian', 'current']]],
    );
  });

  it('F-6202 AC-25: Connect to WSL in a WSL window shows the picker, the default first, and opens nothing until a pick', async () => {
    const waiting = sceneOf(SEVERAL, {inWslWindow: true});
    const picked = sceneOf(SEVERAL, {index: 1, inWslWindow: true});
    await handlersOf(waiting).connect.execute();
    await handlersOf(picked).connect.execute();
    deepStrictEqual(
      [
        waiting.picks[0]?.items[0],
        waiting.opens,
        picked.opens,
        picked.picks.length,
      ],
      [
        {label: 'Debian', description: 'default distro'},
        [],
        [['wsl+alpine', 'current']],
        1,
      ],
    );
  });

  it('F-6202 AC-7: every run reads the list again', async () => {
    const scene = sceneOf(SEVERAL);
    const handlers = handlersOf(scene);
    await handlers.connectUsingDistro.execute();
    await handlers.connectUsingDistro.execute();
    deepStrictEqual([scene.reads.length, scene.picks.length], [2, 2]);
  });

  it('F-6202 AC-13: Escape in the picker opens nothing and shows nothing', async () => {
    const scene = sceneOf(SEVERAL);
    await handlersOf(scene).connectUsingDistroInNewWindow.execute();
    deepStrictEqual(
      [scene.opens, scene.notices, scene.addDistros],
      [[], [], 0],
    );
  });

  it('F-6102 AC-20: Install New... runs the add-a-distro flow and opens nothing', async () => {
    const scene = sceneOf(SEVERAL, {index: 4});
    await handlersOf(scene).connectUsingDistro.execute();
    deepStrictEqual([scene.addDistros, scene.opens], [1, []]);
  });

  it('F-6202 AC-19, F-6102 AC-13: Connect using Distro with no distro shows the notice without a button and no picker', async () => {
    const scene = sceneOf({kind: 'noDistro'});
    await handlersOf(scene).connectUsingDistro.execute();
    deepStrictEqual(
      [scene.notices, scene.picks.length, scene.opens, scene.lines],
      [
        [{message: 'No WSL distros found.', buttons: []}],
        0,
        [],
        ['reading the WSL distro list', 'the WSL distro list holds no distro'],
      ],
    );
  });

  it('F-6102 AC-11, AC-12: Connect to WSL with no distro shows the notice with Add Distro, which runs the add-a-distro flow', async () => {
    const pressed = sceneOf({kind: 'noDistro'}, {button: 'Add Distro'});
    const dismissed = sceneOf({kind: 'noDistro'});
    await handlersOf(pressed).connect.execute();
    await handlersOf(dismissed).remoteWslConnectInNewWindow.execute();
    await answered();
    deepStrictEqual(
      [
        pressed.notices,
        pressed.addDistros,
        dismissed.addDistros,
        pressed.opens,
      ],
      [[{message: 'No WSL distros found.', buttons: ['Add Distro']}], 1, 0, []],
    );
  });

  it('the command ends once the no-distro notice shows, before it is answered, and a button whose flow fails writes one line', async () => {
    const waiting = sceneOf(
      {kind: 'noDistro'},
      {answered: new Promise<string | undefined>(() => undefined)},
    );
    const failing = sceneOf(
      {kind: 'noDistro'},
      {button: 'Add Distro', addFailure: new Error('no store')},
    );
    const thrown = sceneOf(
      {kind: 'noDistro'},
      {button: 'Add Distro', addFailure: 'closed'},
    );
    await handlersOf(waiting).connect.execute();
    await handlersOf(failing).connect.execute();
    await handlersOf(thrown).connect.execute();
    await answered();
    deepStrictEqual(
      [waiting.notices.length, failing.lines.at(-1), thrown.lines.at(-1)],
      [
        1,
        "the no-distro notice's button failed: no store",
        "the no-distro notice's button failed: closed",
      ],
    );
  });

  it('a list that cannot be read, by the process or by WSL, writes one line and shows and opens nothing', async () => {
    const failed = sceneOf({
      kind: 'failed',
      failure: {kind: 'spawnFailed', detail: 'no wsl.exe'},
    });
    const refused = sceneOf({kind: 'listFailed', status: 5, detail: 'denied'});
    await handlersOf(failed).connect.execute();
    await handlersOf(refused).connectUsingDistro.execute();
    deepStrictEqual(
      [
        failed.lines,
        refused.lines,
        [...failed.notices, ...refused.notices, ...refused.picks],
        [...failed.opens, ...refused.opens],
      ],
      [
        [
          'reading the WSL distro list',
          'the WSL distro list could not be read: no wsl.exe',
        ],
        [
          'reading the WSL distro list',
          'the WSL distro list could not be read: denied',
        ],
        [],
        [],
      ],
    );
  });

  it('a list that marks no default distro gives Connect to WSL one line and no window', async () => {
    const scene = sceneOf({kind: 'rows', rows: [distroRow('Ubuntu')]});
    await handlersOf(scene).connect.execute();
    deepStrictEqual(
      [scene.opens, scene.lines.at(-1)],
      [[], 'the WSL distro list marks no default distro'],
    );
  });

  it('a picked name WSL would not accept opens nothing and writes one line', async () => {
    const scene = sceneOf(
      {kind: 'rows', rows: [distroRow('bad@name', {isDefault: true})]},
      {index: 0},
    );
    await handlersOf(scene).connectUsingDistro.execute();
    deepStrictEqual(
      [scene.opens, scene.lines.at(-1)],
      [
        [],
        'the distro name "bad@name" is not one WSL accepts, so no window opens',
      ],
    );
  });

  it('an open the editor refuses writes one line', async () => {
    const scene = sceneOf(SEVERAL, {
      opened: {kind: 'rejected', reason: 'no resolver'},
    });
    await handlersOf(scene).connect.execute();
    deepStrictEqual(
      scene.lines.at(-1),
      'the window for Debian did not open: no resolver',
    );
  });

  it('each handler is available exactly where the window says', () => {
    const onWindows = connectHandlers(() => true, sceneOf(SEVERAL).ports);
    const elsewhere = connectHandlers(() => false, sceneOf(SEVERAL).ports);
    deepStrictEqual(
      [
        Object.values(onWindows).map(handler => handler.isAvailable?.()),
        Object.values(elsewhere).map(handler => handler.isAvailable?.()),
      ],
      [
        [true, true, true, true],
        [false, false, false, false],
      ],
    );
  });

  it('the new-window connect lands on the manifest id remote-wsl.connectInNewWindow', () => {
    deepStrictEqual(
      commands.remoteWslConnectInNewWindow.id,
      'remote-wsl.connectInNewWindow',
    );
  });
});

describe('the order and descriptions the WSL Targets view shares with the picker (brief-wsl-targets-and-interop §2.1)', () => {
  it('F-6202 BR-2: byDistroName sorts by the lower-cased code units, ties by the names as registered, and moves no default first', () => {
    deepStrictEqual(
      [
        distroRow('b'),
        distroRow('Z', {isDefault: true}),
        distroRow('a'),
        distroRow('ubuntu'),
        distroRow('Ubuntu'),
      ]
        .sort(byDistroName)
        .map(entry => entry.name),
      ['a', 'b', 'Ubuntu', 'ubuntu', 'Z'],
    );
  });

  it('F-6202 BR-2: distroDescriptionOf gives default distro, else wsl1 for WSL 1, else none, and default wins over WSL 1', () => {
    deepStrictEqual(
      [
        distroRow('d', {isDefault: true, version: 1}),
        distroRow('one', {version: 1}),
        distroRow('two'),
      ].map(entry => distroDescriptionOf(entry, TEXTS)),
      ['default distro', 'wsl1', undefined],
    );
  });
});
