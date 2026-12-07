import {deepStrictEqual, notDeepStrictEqual} from 'node:assert';
import {
  type Contributions,
  type InventoryFixture,
  inventoryFidelity,
  nlsKey,
} from './inventory-compare.ts';

/** An inventory of one setting, one command with an icon, two menu entries and the remote help. */
const INVENTORY: InventoryFixture = {
  settings: [
    {
      key: 'x.size',
      type: 'number',
      default: 5,
      scope: 'application',
      description: 'The size.',
    },
    {key: 'x.gone', type: 'string', declared: false, description: 'Absent.'},
  ],
  commands: [
    {
      id: 'x.go',
      title: 'Go',
      category: 'X',
      enablement: null,
      icon: '$(plus)',
    },
  ],
  menus: [
    {menu: 'commandPalette', command: 'x.go', when: 'a'},
    {menu: 'view/title', command: 'x.go', group: 'navigation', when: 'b'},
  ],
  remoteHelp: {remoteName: ['x']},
};

/** The strings of the manifest below. */
const STRINGS: Record<string, unknown> = {
  'size.description': 'The size.',
  'go.title': 'Go',
  'category.x': 'X',
};

/** A manifest that holds exactly what the inventory says. */
function matching(): Contributions {
  return {
    commands: [
      {
        command: 'x.go',
        title: '%go.title%',
        category: '%category.x%',
        icon: '$(plus)',
      },
    ],
    configuration: {
      properties: {
        'x.size': {
          type: 'number',
          default: 5,
          scope: 'application',
          description: '%size.description%',
        },
      },
    },
    menus: {
      'view/title': [{command: 'x.go', group: 'navigation', when: 'b'}],
      commandPalette: [{command: 'x.go', when: 'a'}],
    },
    remoteHelp: {remoteName: ['x']},
  };
}

/** What the fidelity of `contributes` against the inventory is, as the row compares it. */
function fidelity(
  contributes: Contributions,
  inventory: InventoryFixture = INVENTORY,
) {
  return inventoryFidelity({contributes, strings: STRINGS, inventory});
}

describe('inventory-compare', () => {
  it('a manifest that holds what the inventory says compares equal, whatever the order of its menus and wherever a string is a key', () => {
    const {actual, expected} = fidelity(matching());
    deepStrictEqual(actual, expected);
  });

  it('a setting that is not declared is left out, and one that is declared but missing differs', () => {
    const missing = matching();
    delete missing.configuration?.properties?.['x.size'];
    const {actual, expected} = fidelity(missing);
    notDeepStrictEqual(actual, expected);
  });

  it('each of a changed default, a changed text, a changed category, a missing icon, a changed clause, a changed group and a changed remote help differs', () => {
    const changes: Array<(contributes: Contributions) => void> = [
      contributes => {
        const property = contributes.configuration?.properties?.['x.size'];
        if (property !== undefined) {
          property.default = 6;
        }
      },
      contributes => {
        const [command] = contributes.commands ?? [];
        if (command !== undefined) {
          command.title = 'Other';
        }
      },
      contributes => {
        const [command] = contributes.commands ?? [];
        if (command !== undefined) {
          command.category = 'Y';
        }
      },
      contributes => {
        const [command] = contributes.commands ?? [];
        if (command !== undefined) {
          delete command.icon;
        }
      },
      contributes => {
        const [entry] = contributes.menus?.commandPalette ?? [];
        if (entry !== undefined) {
          entry.when = 'c';
        }
      },
      contributes => {
        const [entry] = contributes.menus?.['view/title'] ?? [];
        if (entry !== undefined) {
          entry.group = 'other';
        }
      },
      contributes => {
        contributes.remoteHelp = {remoteName: ['y']};
      },
    ];
    deepStrictEqual(
      changes.map(change => {
        const contributes = matching();
        change(contributes);
        const {actual, expected} = fidelity(contributes);
        return JSON.stringify(actual) === JSON.stringify(expected);
      }),
      changes.map(() => false),
    );
  });

  /** The fidelity of a manifest whose `x.size` has its own items schema, against an inventory that gives it prose items. */
  function withProseItems(invented: boolean) {
    const contributes = matching();
    const schema = contributes.configuration?.properties?.['x.size'];
    if (schema !== undefined) {
      schema.items = {type: 'string', pattern: '^[a-z]+$'};
    }
    return fidelity(contributes, {
      ...INVENTORY,
      settings: INVENTORY.settings.map(setting =>
        setting.key === 'x.size'
          ? {
              ...setting,
              ...(invented ? {invented: true} : {}),
              items: 'string (a lower-case host name)',
            }
          : setting,
      ),
    });
  }

  it('an invented entry is compared by its type, default, scope and deprecation, so the inventory’s prose items pass against our schema', () => {
    const {actual, expected} = withProseItems(true);
    deepStrictEqual(actual, expected);
  });

  it('an entry that is not invented is compared whole, so another items schema still differs', () => {
    const {actual, expected} = withProseItems(false);
    notDeepStrictEqual(actual, expected);
  });

  it('an invented entry still differs by its default, its scope and its deprecation', () => {
    const changes: Array<(schema: Record<string, unknown>) => void> = [
      schema => {
        schema.default = 6;
      },
      schema => {
        schema.scope = 'window';
      },
      schema => {
        schema.deprecationMessage = 'Gone.';
      },
    ];
    deepStrictEqual(
      changes.map(change => {
        const contributes = matching();
        const schema = contributes.configuration?.properties?.['x.size'];
        if (schema !== undefined) {
          change(schema);
        }
        const {actual, expected} = fidelity(contributes, {
          ...INVENTORY,
          settings: INVENTORY.settings.map(setting =>
            setting.key === 'x.size' ? {...setting, invented: true} : setting,
          ),
        });
        return JSON.stringify(actual) === JSON.stringify(expected);
      }),
      changes.map(() => false),
    );
  });

  it('a changed type differs, for an entry that is invented and for one that is not, and a one-element type array is its single type', () => {
    function sameWith(invented: boolean, type: unknown): boolean {
      const contributes = matching();
      const schema = contributes.configuration?.properties?.['x.size'];
      if (schema !== undefined) {
        schema.type = type;
      }
      const {actual, expected} = fidelity(contributes, {
        ...INVENTORY,
        settings: INVENTORY.settings.map(setting =>
          setting.key === 'x.size' ? {...setting, invented} : setting,
        ),
      });
      return JSON.stringify(actual) === JSON.stringify(expected);
    }
    deepStrictEqual(
      [
        sameWith(false, 'string'),
        sameWith(true, 'string'),
        sameWith(false, ['number']),
        sameWith(true, ['number']),
        sameWith(false, 'number'),
      ],
      [false, false, true, true, true],
    );
  });

  it('a string that is a %key% reads its English text, and one that is not a key is its own', () => {
    deepStrictEqual(
      [nlsKey('%size.description%'), nlsKey('plain'), nlsKey('%a b%')],
      ['size.description', null, null],
    );
  });
});
