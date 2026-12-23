import {deepStrictEqual} from 'node:assert';
import {createLogger, type Logger, type LogLine} from 'lib-log';
import type {CatalogueResult} from 'lib-wsl';
import {
  addDistro,
  type AddDistroPorts,
  STORE_LINK,
  type InstallPickItem,
} from '../../src/commands/add-distro.ts';

const TEXTS = {
  placeholder: 'Select the WSL distro to install',
  browseStore: '$(globe) Browse Store...',
  terminalName: 'WSL',
};

const STORE: InstallPickItem = {
  kind: 'store',
  label: '$(globe) Browse Store...',
};

/** A logger whose every message is added to `lines`. */
function loggerInto(lines: string[]): Logger {
  const sink = {
    write(line: LogLine): void {
      lines.push(line.message);
    },
  };
  return createLogger(sink, {minimumLevel: () => 'trace'});
}

/** What the flow did in a scene: the picker it opened, the terminals it made and what they were told, the links, the log. */
interface Scene {
  ports: AddDistroPorts;
  opened: Array<{placeholder: string; items: readonly InstallPickItem[]}>;
  terminals: string[][];
  links: string[];
  lines: string[];
  catalogueCalls: number;
}

/** A scene whose catalogue is `catalogue` and whose user picks the item `choose` selects from the list (or dismisses). */
function sceneOf(
  catalogue: CatalogueResult | Error | string,
  choose: (items: readonly InstallPickItem[]) => InstallPickItem | undefined,
): Scene {
  const scene: Scene = {
    opened: [],
    terminals: [],
    links: [],
    lines: [],
    catalogueCalls: 0,
    ports: undefined as unknown as AddDistroPorts,
  };
  scene.ports = {
    catalogue: () => {
      scene.catalogueCalls += 1;
      if (catalogue instanceof Error || typeof catalogue === 'string') {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a rejection that is no Error is what the row reads
        return Promise.reject(catalogue);
      }
      return Promise.resolve(catalogue);
    },
    pick: async (placeholder, items) => {
      const shown = await items;
      scene.opened.push({placeholder, items: shown});
      return choose(shown);
    },
    createTerminal: name => {
      const made = [`create ${name}`];
      scene.terminals.push(made);
      return {
        show: () => {
          made.push('show');
        },
        sendText: text => {
          made.push(`send ${text}`);
        },
      };
    },
    openExternal: link => {
      scene.links.push(link);
      return Promise.resolve(true);
    },
    cancellation: new AbortController().signal,
    logger: loggerInto(scene.lines),
    texts: TEXTS,
  };
  return scene;
}

const ROWS: CatalogueResult = {
  kind: 'rows',
  rows: [
    {name: 'Ubuntu', friendlyName: 'Ubuntu'},
    {name: 'archlinux', friendlyName: 'Arch Linux'},
    {name: 'Debian', friendlyName: 'Debian GNU/Linux'},
  ],
};

/** The item of `items` whose label is `label`. */
function labelled(label: string) {
  return (items: readonly InstallPickItem[]): InstallPickItem | undefined =>
    items.find(each => each.label === label);
}

describe('Add a Distro (card #5666, F-6102)', () => {
  it('AC-2, AC-3: the picker has the placeholder, one item per online row sorted by friendly name, and Browse Store last', async () => {
    const scene = sceneOf(ROWS, () => undefined);
    await addDistro(scene.ports);
    deepStrictEqual(scene.opened, [
      {
        placeholder: 'Select the WSL distro to install',
        items: [
          {kind: 'distro', label: 'Arch Linux', name: 'archlinux'},
          {kind: 'distro', label: 'Debian GNU/Linux', name: 'Debian'},
          {kind: 'distro', label: 'Ubuntu', name: 'Ubuntu'},
          STORE,
        ],
      },
    ]);
  });

  it('AC-3: a friendly name is display text: its icon-opening `$` is escaped, so it is no icon, and its brackets and parentheses show as typed', async () => {
    const scene = sceneOf(
      {
        kind: 'rows',
        rows: [{name: 'evil', friendlyName: '$(trash) Evil [x](y)'}],
      },
      () => undefined,
    );
    await addDistro(scene.ports);
    deepStrictEqual(
      scene.opened[0]?.items.map(each => each.label),
      ['\\$(trash) Evil [x](y)', '$(globe) Browse Store...'],
    );
  });

  it('AC-4: a pick of a distribution creates one terminal named WSL, shows it and types the install line with the internal name', async () => {
    const scene = sceneOf(ROWS, labelled('Arch Linux'));
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {outcome, terminals: scene.terminals, links: scene.links},
      {
        outcome: {kind: 'started', name: 'archlinux'},
        terminals: [
          ['create WSL', 'show', 'send wsl.exe --install -d archlinux'],
        ],
        links: [],
      },
    );
  });

  it('AC-5: a second pick makes a second terminal and leaves the first as it was', async () => {
    const scene = sceneOf(ROWS, labelled('Ubuntu'));
    await addDistro(scene.ports);
    await addDistro(scene.ports);
    deepStrictEqual(scene.terminals, [
      ['create WSL', 'show', 'send wsl.exe --install -d Ubuntu'],
      ['create WSL', 'show', 'send wsl.exe --install -d Ubuntu'],
    ]);
  });

  it('AC-8: Escape installs nothing, opens no terminal and no link, and answers cancelled', async () => {
    const scene = sceneOf(ROWS, () => undefined);
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {outcome, terminals: scene.terminals, links: scene.links},
      {outcome: {kind: 'cancelled'}, terminals: [], links: []},
    );
  });

  it('AC-9: Browse Store opens the Store link once and no terminal', async () => {
    const scene = sceneOf(ROWS, labelled('$(globe) Browse Store...'));
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {outcome, terminals: scene.terminals, links: scene.links},
      {
        outcome: {kind: 'store'},
        terminals: [],
        links: ['ms-windows-store://search/?query=Linux'],
      },
    );
  });

  it('AC-9: the Store link is the Store search for Linux', () => {
    deepStrictEqual(STORE_LINK, 'ms-windows-store://search/?query=Linux');
  });

  it('AC-15, 7.E4: a list that cannot be read opens the picker with Browse Store alone, writes one line, and Escape installs nothing', async () => {
    const scene = sceneOf(
      {kind: 'unavailable', detail: 'exit 1'},
      () => undefined,
    );
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {
        outcome,
        items: scene.opened[0]?.items,
        terminals: scene.terminals,
        lines: scene.lines,
      },
      {
        outcome: {kind: 'listFailed'},
        items: [STORE],
        terminals: [],
        lines: [
          'the online list of WSL distributions could not be read: exit 1',
        ],
      },
    );
  });

  it('7.E4: a catalogue call that throws is the same failure, and a list with no row is one too', async () => {
    const thrown = sceneOf(new Error('no wsl.exe'), () => undefined);
    const refused = sceneOf('refused', () => undefined);
    const empty = sceneOf({kind: 'rows', rows: []}, () => undefined);
    await addDistro(thrown.ports);
    await addDistro(refused.ports);
    await addDistro(empty.ports);
    deepStrictEqual(
      [
        thrown.opened[0]?.items,
        thrown.lines,
        refused.lines,
        empty.opened[0]?.items,
        empty.lines,
      ],
      [
        [STORE],
        ['the online list of WSL distributions could not be read: no wsl.exe'],
        ['the online list of WSL distributions could not be read: refused'],
        [STORE],
        [
          'the online list of WSL distributions could not be read: it has no distribution',
        ],
      ],
    );
  });

  it('7.E4: after a failed list, Browse Store still opens the Store', async () => {
    const scene = sceneOf(
      {kind: 'unavailable', detail: 'exit 1'},
      labelled('$(globe) Browse Store...'),
    );
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {outcome, links: scene.links},
      {outcome: {kind: 'store'}, links: [STORE_LINK]},
    );
  });

  it('BR-3: a name installCommandLine refuses installs nothing, opens no terminal and writes one line', async () => {
    const scene = sceneOf(
      {kind: 'rows', rows: [{name: '-x; calc', friendlyName: 'Bad'}]},
      labelled('Bad'),
    );
    const outcome = await addDistro(scene.ports);
    deepStrictEqual(
      {outcome, terminals: scene.terminals, lines: scene.lines},
      {
        outcome: {kind: 'cancelled'},
        terminals: [],
        lines: [
          'the install of a distribution whose name is not a valid name was refused: "-x; calc"',
        ],
      },
    );
  });

  it('AC-24, BR-7: every run reads the list again and opens a new picker, with the same placeholder', async () => {
    const scene = sceneOf(ROWS, () => undefined);
    await addDistro(scene.ports);
    await addDistro(scene.ports);
    deepStrictEqual(
      [scene.catalogueCalls, scene.opened.map(each => each.placeholder)],
      [
        2,
        [
          'Select the WSL distro to install',
          'Select the WSL distro to install',
        ],
      ],
    );
  });
});
