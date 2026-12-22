import {deepStrictEqual, throws} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  needsIdentifiers,
  readDeclared,
  readManifest,
  readPackageSources,
} from './identifier-sources.ts';
import {syntheticSources} from './identifier-fixtures.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

describe('identifier-sources', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('identifier-sources');
  });

  afterEach(() => {
    workspace.remove();
  });

  function manifestOf(content: unknown): ReturnType<typeof readManifest> {
    workspace.write('package.json', content);
    return readManifest(path.join(workspace.root, 'package.json'), 'manifest');
  }

  function declaredOf(content: unknown): ReturnType<typeof readDeclared> {
    workspace.write('identifiers.json', content);
    return readDeclared(
      path.join(workspace.root, 'identifiers.json'),
      'declared',
    );
  }

  describe('manifest', () => {
    it('reads a manifest without contributions as empty', () => {
      deepStrictEqual(manifestOf({name: 'empty'}), syntheticSources().manifest);
    });

    it('marks a command hidden from the palette by when false', () => {
      const manifest = manifestOf({
        contributes: {
          commands: [
            {command: 'remote-x.shown', title: 'Shown'},
            {command: 'remote-x.hidden', title: 'Hidden'},
          ],
          menus: {
            commandPalette: [{command: 'remote-x.hidden', when: 'false'}],
          },
        },
      });
      deepStrictEqual(manifest.commands, [
        {id: 'remote-x.shown', title: 'Shown', palette: true},
        {id: 'remote-x.hidden', title: 'Hidden', palette: false},
      ]);
    });

    it('reads settings from one configuration object with the default scope', () => {
      const manifest = manifestOf({
        contributes: {
          configuration: {
            properties: {
              'remote.X.first': {scope: 'machine'},
              'remote.X.second': {},
            },
          },
        },
      });
      deepStrictEqual(manifest.settings, [
        {id: 'remote.X.first', scope: 'machine'},
        {id: 'remote.X.second', scope: 'window'},
      ]);
    });

    it('reads settings from a configuration array, skipping a section without properties', () => {
      const manifest = manifestOf({
        contributes: {
          configuration: [
            {title: 'Empty'},
            {properties: {'remote.X.third': {scope: 'application'}}},
          ],
        },
      });
      deepStrictEqual(manifest.settings, [
        {id: 'remote.X.third', scope: 'application'},
      ]);
    });

    it('reads views of every container', () => {
      const manifest = manifestOf({
        contributes: {
          views: {
            remote: [{id: 'remote-x.targets'}],
            explorer: [{id: 'remote-x.files'}],
          },
        },
      });
      deepStrictEqual(manifest.views, ['remote-x.targets', 'remote-x.files']);
    });

    it('reads authorities from activation events and deduplicates languages', () => {
      const manifest = manifestOf({
        activationEvents: [
          'onResolveRemoteAuthority:ssh-remote',
          'onCommand:remote-x.open',
        ],
        contributes: {
          languages: [{id: 'ssh_config'}, {id: 'ssh_config'}],
        },
      });
      deepStrictEqual(
        [manifest.authorities, manifest.languages, manifest.activationEvents],
        [
          ['ssh-remote'],
          ['ssh_config'],
          ['onResolveRemoteAuthority:ssh-remote', 'onCommand:remote-x.open'],
        ],
      );
    });

    it('reads menu, submenu, welcome and edit-session entries', () => {
      const manifest = manifestOf({
        contributes: {
          menus: {
            'view/title': [
              {command: 'remote-x.refresh', when: 'view == remote-x.targets'},
              {submenu: 'remote-x.more'},
            ],
          },
          viewsWelcome: [{view: 'remote-x.targets', when: 'true'}],
          continueEditSession: [{command: 'remote-x.continue'}],
        },
      });
      deepStrictEqual(manifest.menuEntries, [
        {
          menu: 'view/title',
          item: 'remote-x.refresh',
          when: 'view == remote-x.targets',
        },
        {menu: 'view/title', item: 'remote-x.more'},
        {menu: 'viewsWelcome', item: 'remote-x.targets', when: 'true'},
        {menu: 'continueEditSession', item: 'remote-x.continue'},
      ]);
    });

    it('wsl-07: reads the keybindings, views, walkthroughs and walkthrough steps, each with its when', () => {
      const manifest = manifestOf({
        contributes: {
          keybindings: [{command: 'remote-x.open', key: 'ctrl+o', when: 'a'}],
          views: {
            explorer: [
              {id: 'remote-x.targets', when: 'b'},
              {id: 'remote-x.bare'},
            ],
          },
          walkthroughs: [
            {
              id: 'remote-x.start',
              when: 'c',
              steps: [{id: 'remote-x.first', when: 'd'}],
            },
            {id: 'remote-x.empty'},
          ],
        },
      });
      deepStrictEqual(manifest.contributionEntries, [
        {menu: 'keybindings', item: 'remote-x.open', when: 'a'},
        {menu: 'views.explorer', item: 'remote-x.targets', when: 'b'},
        {menu: 'views.explorer', item: 'remote-x.bare'},
        {menu: 'walkthroughs', item: 'remote-x.start', when: 'c'},
        {menu: 'walkthroughs.steps', item: 'remote-x.first', when: 'd'},
        {menu: 'walkthroughs', item: 'remote-x.empty'},
      ]);
    });

    it('connect-31: reads the proposals the manifest enables, in its order', () => {
      deepStrictEqual(
        manifestOf({enabledApiProposals: ['tunnels', 'resolvers']})
          .enabledApiProposals,
        ['tunnels', 'resolvers'],
      );
    });

    it('connect-31: a manifest without proposals enables none', () => {
      deepStrictEqual(manifestOf({}).enabledApiProposals, []);
    });

    it('connect-31: the generated table of remote-ssh carries the proposals of its package.json', () => {
      const proposals = (
        JSON.parse(
          readFileSync(
            path.join(
              REPOSITORY_ROOT,
              'packages',
              'remote-ssh',
              'package.json',
            ),
            'utf8',
          ),
        ) as {enabledApiProposals: string[]}
      ).enabledApiProposals;
      const generated = readFileSync(
        path.join(
          REPOSITORY_ROOT,
          'packages',
          'remote-ssh',
          'src',
          'identifiers.generated.ts',
        ),
        'utf8',
      );
      const listed = /enabledApiProposals = \[([^\]]*)\]/.exec(generated)?.[1];
      deepStrictEqual(
        [...(listed ?? '').matchAll(/'([^']+)'/g)].map(match => match[1]),
        proposals,
      );
    });

    it('collects every %key% reference once, at any depth', () => {
      const manifest = manifestOf({
        description: '%description%',
        displayName: 'Plain',
        contributes: {
          commands: [
            {command: 'remote-x.open', title: '%open%', category: '%cat%'},
            {command: 'remote-x.close', title: '%open%'},
          ],
        },
        keywords: ['%keyword%', 'plain'],
      });
      deepStrictEqual(manifest.stringReferences, [
        'description',
        'open',
        'cat',
        'keyword',
      ]);
    });

    it('fails on a command without a string title, naming the place', () => {
      throws(
        () => manifestOf({contributes: {commands: [{command: 'remote-x.a'}]}}),
        {message: 'manifest.contributes.commands[0].title must be a string'},
      );
    });

    it('fails on commands that are not an array', () => {
      throws(() => manifestOf({contributes: {commands: {}}}), {
        message: 'manifest.contributes.commands must be an array',
      });
    });

    it('fails on views that are not an object', () => {
      throws(() => manifestOf({contributes: {views: []}}), {
        message: 'manifest.contributes.views must be an object',
      });
    });

    it('fails on a file that is not JSON', () => {
      workspace.write('package.json', '{');
      throws(
        () =>
          readManifest(path.join(workspace.root, 'package.json'), 'manifest'),
        /^Error: manifest is not valid JSON: /,
      );
    });
  });

  describe('identifiers.json', () => {
    it('defaults every optional field', () => {
      deepStrictEqual(declaredOf({source: 'x#1', standsDownFor: 'ms.x'}), {
        source: 'x#1',
        standsDownFor: 'ms.x',
        namespaces: {},
        contextKeys: [],
        infoLineCommands: [],
        unregisteredCommands: [],
        internal: [],
        runtimeCommands: [],
        invented: [],
        settingPairs: [],
        ungated: [],
      });
    });

    it('reads every field', () => {
      const content = {
        source: 'remote-oss/remote-x#1 (F-0001)',
        standsDownFor: 'ms.x',
        standingDownKey: 'remote-x.standingDown',
        namespaces: {commands: ['remote-x.'], contextKeys: ['remote-x.']},
        contextKeys: [{id: 'remote-x.connected', setter: 'extension'}],
        infoLineCommands: ['remote-x.open'],
        unregisteredCommands: ['remote-x.cloneFromViewlet'],
        internal: [{id: 'remote-internal.get', role: 'served', kind: 'query'}],
        runtimeCommands: [{id: 'opensshremotes.showDetails', purpose: 'p'}],
        invented: [
          {
            id: 'remote-x.standingDown',
            kind: 'contextKeys',
            spec: 'F-0001',
            date: '2026-10-06',
          },
        ],
        settingPairs: [
          {current: 'dev.x.path', legacy: 'remote.x.path', winner: 'legacy'},
        ],
        ungated: [{menu: 'commandPalette', item: 'remote-x.open', reason: 'r'}],
        gateAlsoKinds: true,
        locales: ['de', 'fr'],
      };
      deepStrictEqual(declaredOf(content), content);
    });

    it('reads an explicit activates flag of true and false back', () => {
      deepStrictEqual(
        declaredOf({
          source: 'x#1',
          standsDownFor: 'r',
          internal: [
            {
              id: 'remote-internal.a',
              role: 'served',
              kind: 'query',
              activates: true,
            },
            {
              id: 'remote-internal.b',
              role: 'served',
              kind: 'push',
              activates: false,
            },
          ],
        }).internal,
        [
          {
            id: 'remote-internal.a',
            role: 'served',
            kind: 'query',
            activates: true,
          },
          {
            id: 'remote-internal.b',
            role: 'served',
            kind: 'push',
            activates: false,
          },
        ],
      );
    });

    it('keeps an absent activates flag absent, not defaulted', () => {
      deepStrictEqual(
        declaredOf({
          source: 'x#1',
          standsDownFor: 'r',
          internal: [
            {id: 'remote-internal.get', role: 'served', kind: 'query'},
          ],
        }).internal,
        [{id: 'remote-internal.get', role: 'served', kind: 'query'}],
      );
    });

    it('fails on an internal command with a non-boolean activates', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            internal: [
              {id: 'i', role: 'served', kind: 'push', activates: 'no'},
            ],
          }),
        {message: 'declared.internal[0].activates must be a boolean'},
      );
    });

    it('fails on an unknown top-level field', () => {
      throws(() => declaredOf({source: 'x', standsDownFor: 'r', extra: 1}), {
        message: 'declared has unknown fields: extra',
      });
    });

    it('wsl-07: reads a coreAndExtension context key', () => {
      deepStrictEqual(
        declaredOf({
          source: 'x#1',
          standsDownFor: 'r',
          contextKeys: [{id: 'remote-x.installed', setter: 'coreAndExtension'}],
        }).contextKeys,
        [{id: 'remote-x.installed', setter: 'coreAndExtension'}],
      );
    });

    it('#2494: reads a settingModule beside the setter', () => {
      deepStrictEqual(
        declaredOf({
          source: 'x#1',
          standsDownFor: 'r',
          contextKeys: [
            {
              id: 'remote-x.installed',
              setter: 'coreAndExtension',
              settingModule: 'src/outer-context.ts',
            },
          ],
        }).contextKeys,
        [
          {
            id: 'remote-x.installed',
            setter: 'coreAndExtension',
            settingModule: 'src/outer-context.ts',
          },
        ],
      );
    });

    it('wsl-07: fails on a gateAlsoKinds that is not a boolean', () => {
      throws(
        () =>
          declaredOf({source: 'x#1', standsDownFor: 'r', gateAlsoKinds: 'yes'}),
        {message: 'declared.gateAlsoKinds must be a boolean'},
      );
    });

    it('reads a pseudoLocalized flag of true and false back', () => {
      deepStrictEqual(
        [
          declaredOf({
            source: 'x#1',
            standsDownFor: 'r',
            pseudoLocalized: true,
          }).pseudoLocalized,
          declaredOf({
            source: 'x#1',
            standsDownFor: 'r',
            pseudoLocalized: false,
          }).pseudoLocalized,
        ],
        [true, false],
      );
    });

    it('fails on a pseudoLocalized that is not a boolean', () => {
      throws(
        () =>
          declaredOf({
            source: 'x#1',
            standsDownFor: 'r',
            pseudoLocalized: 'yes',
          }),
        {message: 'declared.pseudoLocalized must be a boolean'},
      );
    });

    it('fails on an unknown field of an entry', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            contextKeys: [{id: 'k', setter: 'core', note: 'n'}],
          }),
        {message: 'declared.contextKeys[0] has unknown fields: note'},
      );
    });

    it('fails on an unknown field of a runtime command', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            runtimeCommands: [{id: 'i', purpose: 'p', note: 'n'}],
          }),
        {message: 'declared.runtimeCommands[0] has unknown fields: note'},
      );
    });

    it('fails on a runtime command without a purpose', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            runtimeCommands: [{id: 'i', purpose: ''}],
          }),
        {
          message:
            'declared.runtimeCommands[0].purpose must be a non-empty string',
        },
      );
    });

    it('fails on an unknown namespace kind', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            namespaces: {menus: []},
          }),
        {message: 'declared.namespaces has unknown fields: menus'},
      );
    });

    it('fails on a value outside its allowed set', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            internal: [{id: 'i', role: 'owned', kind: 'query'}],
          }),
        {message: 'declared.internal[0].role must be one of served, called'},
      );
    });

    it('fails on an empty source', () => {
      throws(() => declaredOf({source: ' ', standsDownFor: 'r'}), {
        message: 'declared.source must be a non-empty string',
      });
    });

    it('fails on an exemption without a reason (stand-down gating, ungated)', () => {
      throws(
        () =>
          declaredOf({
            source: 'x',
            standsDownFor: 'r',
            ungated: [{menu: 'commandPalette', item: 'remote-x.a', reason: ''}],
          }),
        {message: 'declared.ungated[0].reason must be a non-empty string'},
      );
    });

    it('fails on a missing standsDownFor', () => {
      throws(() => declaredOf({source: 'x'}), {
        message: 'declared.standsDownFor must be a string',
      });
    });

    it('fails on a file that is not an object', () => {
      throws(() => declaredOf([]), {message: 'declared must be an object'});
    });
  });

  describe('packages', () => {
    it('reads a package without identifiers.json', () => {
      workspace.writeManifest('remote-x');
      const sources = readPackageSources(workspace.root, 'remote-x');
      deepStrictEqual(
        [sources.folder, sources.declared],
        ['remote-x', undefined],
      );
    });

    it('reads a package with identifiers.json', () => {
      workspace.writeManifest('remote-x');
      workspace.write('packages/remote-x/identifiers.json', {
        source: 'x#1',
        standsDownFor: 'ms.x',
      });
      deepStrictEqual(
        readPackageSources(workspace.root, 'remote-x').declared?.standsDownFor,
        'ms.x',
      );
    });

    it('names the package file in a shape error', () => {
      workspace.writeManifest('remote-x');
      workspace.write('packages/remote-x/identifiers.json', {source: 'x'});
      throws(() => readPackageSources(workspace.root, 'remote-x'), {
        message:
          'packages/remote-x/identifiers.json.standsDownFor must be a string',
      });
    });

    it('asks identifiers of an extension with src/, not of one without, of a library or of a service', () => {
      workspace.write('packages/with/src/extension.ts', '');
      workspace.writeManifest('without');
      workspace.write('packages/lib-x/src/channel.ts', '');
      workspace.write('packages/tunnel-relay/src/main.ts', '');
      deepStrictEqual(
        [
          needsIdentifiers(path.join(workspace.root, 'packages/with')),
          needsIdentifiers(path.join(workspace.root, 'packages/without')),
          needsIdentifiers(path.join(workspace.root, 'packages/lib-x')),
          needsIdentifiers(path.join(workspace.root, 'packages/tunnel-relay')),
        ],
        [true, false, false, false],
      );
    });
  });
});
