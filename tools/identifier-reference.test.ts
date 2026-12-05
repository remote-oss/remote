import {deepStrictEqual, throws} from 'node:assert';
import path from 'node:path';
import {
  catalogueFiles,
  referenceIdentifiers,
  REFERENCE_KINDS,
  type ReferenceIdentifiers,
} from './identifier-reference.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** The empty reference, as a plain object the tests can compare. */
function emptyAsObject(): Record<string, string[]> {
  const empty: Record<string, string[]> = {};
  for (const kind of REFERENCE_KINDS) {
    empty[kind] = [];
  }
  return empty;
}

/** A reference's sets as sorted arrays, for the tests to compare. */
function asArrays(reference: ReferenceIdentifiers): Record<string, string[]> {
  const listed: Record<string, string[]> = {};
  for (const kind of REFERENCE_KINDS) {
    listed[kind] = [...reference[kind]].sort();
  }
  return listed;
}

describe('identifier-reference', () => {
  let workspace: TemporaryWorkspace;

  function writeCatalogue(
    folder: string,
    number: string,
    cards: unknown,
  ): void {
    workspace.write(
      `docs/architecture/catalogue/${folder}-${number}.json`,
      cards,
    );
  }

  function writeInventory(folder: string, inventory: unknown): void {
    workspace.write(
      `packages/${folder}/test/fixtures/identity-inventory.json`,
      inventory,
    );
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('identifier-reference');
  });

  afterEach(() => {
    workspace.remove();
  });

  it('is empty for a package that has no catalogue and no inventory', () => {
    deepStrictEqual(
      asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
      emptyAsObject(),
    );
  });

  describe('catalogueFiles', () => {
    it('lists the package files in order, not another package that shares the prefix', () => {
      writeCatalogue('remote-ssh', '25', []);
      writeCatalogue('remote-ssh', '23', []);
      writeCatalogue('remote-ssh-edit', '20', []);
      writeCatalogue('remote-x', '1', []);
      deepStrictEqual(
        catalogueFiles(workspace.root, 'remote-ssh').map(file =>
          path.basename(file),
        ),
        ['remote-ssh-23.json', 'remote-ssh-25.json'],
      );
    });
  });

  describe('the catalogue surfaces', () => {
    it('joins the surfaces of every card of every file', () => {
      writeCatalogue('remote-x', '01', [
        {surfaces: {commands: ['remote-x.open'], settings: ['remote.x.one']}},
        {surfaces: {commands: ['remote-x.save'], views: ['remote-x.view']}},
      ]);
      writeCatalogue('remote-x', '02', [
        {surfaces: {authorities: ['remote-x-authority']}},
      ]);
      deepStrictEqual(
        asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
        {
          ...emptyAsObject(),
          commands: ['remote-x.open', 'remote-x.save'],
          settings: ['remote.x.one'],
          views: ['remote-x.view'],
          authorities: ['remote-x-authority'],
        },
      );
    });

    it('keeps out the surfaces that are prose, like menus and other', () => {
      writeCatalogue('remote-x', '01', [
        {
          surfaces: {
            commands: ['remote-x.open'],
            menus: ['commandPalette: remote-x.open'],
            other: 'activation events: onStartupFinished',
            contextKeys: ['remote-x:state'],
          },
        },
      ]);
      deepStrictEqual(
        asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
        {...emptyAsObject(), commands: ['remote-x.open']},
      );
    });

    it('passes a card without surfaces', () => {
      writeCatalogue('remote-x', '01', [{id: 'F-0001', title: 'no surfaces'}]);
      deepStrictEqual(
        asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
        emptyAsObject(),
      );
    });

    it('names the file of a catalogue that is not a card array', () => {
      writeCatalogue('remote-x', '01', {id: 'F-0001'});
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          'docs/architecture/catalogue/remote-x-01.json: the catalogue must list its cards as an array',
      });
    });

    it('names the file of a card that is not an object', () => {
      writeCatalogue('remote-x', '01', ['a card']);
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          'docs/architecture/catalogue/remote-x-01.json: a catalogue card must be an object',
      });
    });

    it('names the file of surfaces that are not an object', () => {
      writeCatalogue('remote-x', '01', [{surfaces: ['remote-x.open']}]);
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          "docs/architecture/catalogue/remote-x-01.json: a card's surfaces must be an object",
      });
    });

    it('names the file of a surfaces list that is not an array of ids', () => {
      writeCatalogue('remote-x', '01', [
        {surfaces: {commands: 'remote-x.open'}},
      ]);
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          "docs/architecture/catalogue/remote-x-01.json: a card's commands surfaces must be an array of ids",
      });
    });

    it('names the file of an id that is not a string', () => {
      writeCatalogue('remote-x', '01', [{surfaces: {commands: [42]}}]);
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          "docs/architecture/catalogue/remote-x-01.json: a card's commands surfaces must be an array of ids",
      });
    });

    it('names the file of a catalogue that is not json', () => {
      workspace.write('docs/architecture/catalogue/remote-x-01.json', '{');
      throws(
        () => referenceIdentifiers(workspace.root, 'remote-x'),
        /docs\/architecture\/catalogue\/remote-x-01\.json: /,
      );
    });
  });

  describe('the published inventory', () => {
    it('joins the command ids and the setting keys, not the other lists', () => {
      writeInventory('remote-x', {
        settings: [
          {key: 'remote.x.one', type: 'boolean'},
          {key: 'remote.x.two', type: 'string'},
        ],
        commands: [
          {
            id: 'remote-x.open',
            title: 'Open',
            category: 'X',
            palette: 'always',
          },
        ],
        menus: [{menu: 'commandPalette', command: 'remote-x.open', when: ''}],
        contextKeys: {own: [], read: []},
      });
      deepStrictEqual(
        asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
        {
          ...emptyAsObject(),
          commands: ['remote-x.open'],
          settings: ['remote.x.one', 'remote.x.two'],
        },
      );
    });

    it('passes an inventory without the lists the reference needs', () => {
      writeInventory('remote-x', {remoteHelp: {remoteName: 'x'}});
      deepStrictEqual(
        asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
        emptyAsObject(),
      );
    });

    it('names the file of an inventory that is not an object', () => {
      writeInventory('remote-x', []);
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          'packages/remote-x/test/fixtures/identity-inventory.json: the inventory must be an object',
      });
    });

    it('names the file of commands that are not an array', () => {
      writeInventory('remote-x', {commands: 'remote-x.open'});
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          "packages/remote-x/test/fixtures/identity-inventory.json: the inventory's commands must be an array",
      });
    });

    it('names the file of a command entry without its id', () => {
      writeInventory('remote-x', {commands: [{title: 'Open'}]});
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          'packages/remote-x/test/fixtures/identity-inventory.json: an inventory commands entry must name its id',
      });
    });

    it('names the file of a setting entry without its key', () => {
      writeInventory('remote-x', {settings: [{type: 'boolean'}]});
      throws(() => referenceIdentifiers(workspace.root, 'remote-x'), {
        message:
          'packages/remote-x/test/fixtures/identity-inventory.json: an inventory settings entry must name its key',
      });
    });

    it('names the file of an inventory that is not json', () => {
      workspace.write(
        'packages/remote-x/test/fixtures/identity-inventory.json',
        '{',
      );
      throws(
        () => referenceIdentifiers(workspace.root, 'remote-x'),
        /packages\/remote-x\/test\/fixtures\/identity-inventory\.json: /,
      );
    });
  });

  it('joins the catalogue and the inventory of one package', () => {
    writeCatalogue('remote-x', '01', [
      {surfaces: {commands: ['remote-x.catalogue']}},
    ]);
    writeInventory('remote-x', {
      commands: [{id: 'remote-x.inventory'}],
    });
    writeInventory('remote-y', {commands: [{id: 'remote-y.other'}]});
    deepStrictEqual(
      asArrays(referenceIdentifiers(workspace.root, 'remote-x')),
      {
        ...emptyAsObject(),
        commands: ['remote-x.catalogue', 'remote-x.inventory'],
      },
    );
  });
});
