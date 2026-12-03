/**
 * @fileoverview The manifest of the Remote - SSH package (card remote-ssh-01): the top-level fields, the
 * contributions, the string tables, and the generated identifier table.
 */

import {
  deepStrictEqual,
  notDeepStrictEqual,
  partialDeepStrictEqual,
} from 'node:assert';
import {readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {SSH_HAND_OVERS} from 'lib-companion';
import {
  authorities,
  commands,
  contextKeys,
  internalCommands,
  settings,
  standDown,
} from '../../src/identifiers.generated.ts';

const PACKAGE = path.join(import.meta.dirname, '..', '..');
const DESCRIPTION =
  'Work on any machine you can reach over SSH as if the code were on your own disk.';
const EDITOR_ENGINE = '^1.125.0';

/** The standing-down key every gated when clause negates. */
const STANDING_DOWN = '!opensshremotes.standingDown';

/** The palette when of each command, the inventory's clause plus the gated key. */
const PALETTE_WHEN: Record<string, string> = {
  'opensshremotes.cleanCurrentRemoteServer':
    'remoteName =~ /^ssh-remote$/ && remoteConnectionState == connected && !opensshremotes.standingDown',
  'opensshremotes.cleanLocalServer':
    'config.remote.SSH.useLocalServer && !opensshremotes.standingDown',
  'opensshremotes.getStarted':
    '!remoteName && !virtualWorkspace && !opensshremotes.standingDown || remoteName =~ /^ssh-remote$/ && remoteConnectionState == disconnected && !opensshremotes.standingDown',
  'opensshremotes.openEmptyWindowOnCurrentHost':
    'remoteName =~ /^ssh-remote$/ && remoteConnectionState == connected && !opensshremotes.standingDown',
  'opensshremotes.openWebUI':
    'remoteName =~ /^ssh-remote$/ && remoteConnectionState == connected && config.remote.SSH.enableWebAccess && !opensshremotes.standingDown',
  'opensshremotes.provideFeedback':
    'remoteName =~ /^ssh-remote$/ && !opensshremotes.standingDown',
};

/** The manifest read by the tests. */
interface Manifest {
  name?: string;
  version?: string;
  private?: boolean;
  displayName?: string;
  publisher?: string;
  description?: string;
  license?: string;
  repository?: unknown;
  bugs?: unknown;
  keywords?: string[];
  engines?: {vscode?: string};
  extensionKind?: string[];
  capabilities?: unknown;
  main?: string;
  api?: unknown;
  enabledApiProposals?: string[];
  activationEvents?: string[];
  extensionPack?: string[];
  extensionDependencies?: unknown;
  contributes?: {
    commands?: Array<Record<string, unknown>>;
    configuration?: {
      title?: string;
      properties?: Record<string, Record<string, unknown>>;
    };
    menus?: Record<string, Array<Record<string, unknown>>>;
    resourceLabelFormatters?: Array<Record<string, unknown>>;
    remoteHelp?: Record<string, unknown>;
  };
}

/** A generated-table entry: an id plus whatever the kind carries. */
type TableEntry = {id: string} & Record<string, unknown>;

/** Whether the dependency `name` is a chat or prompt library the no-chat rule keeps out of the package. */
function chatDependency(name: string): boolean {
  return (
    [
      '@vscode/prompt-tsx',
      '@vscode/chat-extension-utils',
      'openai',
      '@azure/openai',
      '@anthropic-ai/sdk',
      'ai',
      'langchain',
    ].includes(name) ||
    ['@langchain/', '@ai-sdk/'].some(scope => name.startsWith(scope))
  );
}

/** Reads a JSON file of the package. */
function read(file: string): unknown {
  return JSON.parse(readFileSync(path.join(PACKAGE, file), 'utf8'));
}

/** The English string table. */
function englishTable(): Record<string, unknown> {
  return read('package.nls.json') as Record<string, unknown>;
}

/** The name inside a `%name%` reference, or null when the value is not a key. */
function nlsKey(value: unknown): string | null {
  return /^%[\w.]+%$/.test(String(value)) ? String(value).slice(1, -1) : null;
}

function manifest(): Manifest {
  return read('package.json') as Manifest;
}

/** Every package.nls file (the base and each locale), keyed by file name. */
function nlsTables(): Map<string, Record<string, unknown>> {
  const tables = new Map<string, Record<string, unknown>>();
  for (const file of readdirSync(PACKAGE)) {
    if (/^package\.nls(\..+)?\.json$/.test(file)) {
      tables.set(file, read(file) as Record<string, unknown>);
    }
  }
  return tables;
}

/** Every `%key%` reference of the manifest's strings, in first-occurrence order. */
function manifestKeys(): string[] {
  const found = new Map<string, string>();
  for (const match of JSON.stringify(manifest()).matchAll(/%([\w.]+)%/g)) {
    found.set(String(match[1]), match[0]);
  }
  return [...found.keys()];
}

const INVENTORY_FIXTURE = path.join(
  import.meta.dirname,
  '..',
  '..',
  'test',
  'fixtures',
  'identity-inventory.json',
);

/** A setting of the inventory fixture, the fields the fidelity row compares. */
interface InventorySetting {
  key: string;
  declared?: boolean;
  type: string | string[];
  default?: unknown;
  scope?: string;
  descriptionForm?: string;
  enum?: unknown[];
  enumDescriptions?: string[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  tags?: string[];
  items?: Record<string, unknown> | string;
  additionalProperties?: Record<string, unknown>;
  deprecationMessage?: string;
  markdownDeprecationMessage?: string;
  description: string;
  invented?: boolean;
}

/** A command of the inventory fixture. */
interface InventoryCommand {
  id: string;
  title: string;
  category: string;
  enablement?: string | null;
  icon?: string;
}

interface InventoryFixture {
  settings: InventorySetting[];
  commands: InventoryCommand[];
  menus: Array<{menu: string; command: string; group?: string; when: string}>;
  remoteHelp: Record<string, unknown>;
}

/** The inventory fixture, read once. */
function inventory(): InventoryFixture {
  const fixture = JSON.parse(
    readFileSync(INVENTORY_FIXTURE, 'utf8'),
  ) as InventoryFixture;
  return fixture;
}

/** The English text of a manifest string: the table's text of a `%key%` reference, or the string itself. */
function englishText(value: unknown): unknown {
  const key = nlsKey(value);
  return key === null ? value : englishTable()[key];
}

/** The fields of a setting schema the fidelity row compares, with a single-element type array unwrapped. */
function settingFields(
  value: Record<string, unknown>,
  typeArray?: string[],
): Record<string, unknown> {
  return {
    type:
      typeArray !== undefined
        ? typeArray.length === 1
          ? typeArray[0]
          : typeArray
        : value.type,
    default: value.default,
    scope: value.scope,
    enum: value.enum,
    enumDescriptions: value.enumDescriptions,
    minimum: value.minimum,
    maximum: value.maximum,
    pattern: value.pattern,
    tags: value.tags,
    items: value.items,
    additionalProperties: value.additionalProperties,
    deprecationMessage: englishText(value.deprecationMessage),
    markdownDeprecationMessage: englishText(value.markdownDeprecationMessage),
  };
}

/**
 * The fields the fidelity row compares of a setting: all of `fields`, or for an entry the inventory marks invented, its
 * type, default, scope and deprecation. An invented setting is our own decision, so our manifest decides the rest of its
 * schema (#3785).
 */
function comparedFields(
  fields: Record<string, unknown>,
  invented: boolean,
): Record<string, unknown> {
  return invented
    ? {
        type: fields.type,
        default: fields.default,
        scope: fields.scope,
        deprecationMessage: fields.deprecationMessage,
        markdownDeprecationMessage: fields.markdownDeprecationMessage,
      }
    : fields;
}

/** Which field holds a setting's description text. */
function descriptionForm(schema: Record<string, unknown>): string {
  return schema.markdownDescription !== undefined
    ? 'markdownDescription'
    : 'description';
}

describe('manifest (card remote-ssh-01 table)', () => {
  it('manifest top-level fields: the card values, one by one', () => {
    const fields = manifest();
    deepStrictEqual(
      {
        name: fields.name,
        publisher: fields.publisher,
        displayName: fields.displayName,
        description: fields.description,
        version: fields.version,
        private: fields.private,
        keywords: fields.keywords,
        repository: fields.repository,
        bugs: fields.bugs,
        license: fields.license,
        enginesVscode: fields.engines?.vscode,
        extensionKind: fields.extensionKind,
        capabilities: fields.capabilities,
        main: fields.main,
        apiField: Object.hasOwn(fields, 'api') ? fields.api : undefined,
      },
      {
        name: 'remote-ssh',
        publisher: 'remote-oss',
        displayName: 'Remote - SSH',
        description: '%description%',
        version: '0.1.0',
        private: true,
        keywords: ['remote development', 'remote', 'ssh'],
        repository: {
          type: 'git',
          url: 'https://github.com/remote-oss/remote.git',
          directory: 'packages/remote-ssh',
        },
        bugs: {url: 'https://github.com/remote-oss/remote/issues'},
        license: 'MIT',
        enginesVscode: EDITOR_ENGINE,
        extensionKind: ['ui'],
        capabilities: {untrustedWorkspaces: {supported: true}},
        main: './dist/extension.js',
        apiField: undefined,
      },
    );
  });

  it('F-2001 AC-19, F-2501 AC-1, F-5902 AC-24: activationEvents: the internal commands and the authority’s resolver event are present, with no wildcards or startup', () => {
    const events = manifest().activationEvents ?? [];
    partialDeepStrictEqual(events, [
      'onCommand:remote-internal.getSshFoldersHistory',
      'onCommand:remote-internal.deleteSshFolderFromHistory',
      'onCommand:remote-internal.getActiveSshRemote',
      'onCommand:remote-internal.getConfiguredHostnames',
      'onCommand:remote-internal.openRemoteSshTarget',
      'onResolveRemoteAuthority:ssh-remote',
      'onUri',
    ]);
    deepStrictEqual(
      events.filter(
        event =>
          event.includes('*') || event === 'onStartupFinished' || event === '*',
      ),
      [],
    );
  });

  it('extensionPack: the two ids; extensionDependencies absent', () => {
    const fields = manifest();
    deepStrictEqual(
      {
        extensionPack: fields.extensionPack,
        extensionDependencies: fields.extensionDependencies,
      },
      {
        extensionPack: [
          'remote-oss.remote-ssh-edit',
          'remote-oss.remote-explorer',
        ],
        extensionDependencies: undefined,
      },
    );
  });

  it('enabledApiProposals: the four, in any order', () => {
    deepStrictEqual([...(manifest().enabledApiProposals ?? [])].sort(), [
      'contribRemoteHelp',
      'resolvers',
      'terminalDataWriteEvent',
      'tunnels',
    ]);
  });

  it('F-2503.AC-2, F-5902 AC-24: commands: every category, every title a key, no enablement, no internal ids, each id once, the identifier table’s ids contributed', () => {
    const contributed = manifest().contributes?.commands ?? [];
    deepStrictEqual(
      {
        categories:
          new Set(contributed.map(command => String(command.category))).size ===
          1
            ? String(contributed[0]?.category)
            : 'mixed',
        titlesAreKeys: contributed.every(command =>
          /^%[\w.]+%$/.test(String(command.title)),
        ),
        enablements: contributed.every(
          command => command.enablement === undefined,
        ),
        idPrefixes: contributed.every(command =>
          String(command.command).startsWith('opensshremotes.'),
        ),
        internalIds: contributed.every(
          command => !String(command.command).startsWith('remote-internal.'),
        ),
        duplicateIds: contributed
          .map(command => String(command.command))

          .filter(
            (identifier, position, identifiers) =>
              identifiers.indexOf(identifier) !== position,
          ),
        contributedIds: contributed
          .map(command => String(command.command))
          .sort(),
      },
      {
        categories: 'Remote-SSH',
        titlesAreKeys: true,
        enablements: true,
        idPrefixes: true,
        internalIds: true,
        duplicateIds: [],
        contributedIds: (Object.values(commands) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
      },
    );
  });

  it('settings (card #3738): the redirect hosts are an application-scope list of host names under Remote-SSH’s own key, and Dev Containers’ key is not contributed', () => {
    const properties = manifest().contributes?.configuration?.properties ?? {};
    const own = properties['remote.SSH.serverDownloadRedirectHosts'] ?? {};
    deepStrictEqual(
      {
        type: own.type,
        scope: own.scope,
        default: own.default,
        items: own.items,
        other: 'remote.serverDownloadRedirectHosts' in properties,
      },
      {
        type: 'array',
        scope: 'application',
        default: [],
        items: {
          type: 'string',
          pattern:
            '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$',
        },
        other: false,
      },
    );
  });

  it('settings (card #3738): the redirect hosts’ pattern takes a lower-case host name and refuses an upper-case one and one that starts with "-"', () => {
    const properties = manifest().contributes?.configuration?.properties ?? {};
    const items = (properties['remote.SSH.serverDownloadRedirectHosts']
      ?.items ?? {}) as {pattern?: string};
    const pattern = new RegExp(items.pattern ?? '(?!)', 'u');
    deepStrictEqual(
      [
        'downloads.example.com',
        'Downloads.example.com',
        '-cdn.example.com',
      ].map(host => pattern.test(host)),
      [true, false, false],
    );
  });

  it('inventory fidelity (#3785): an invented entry is compared by its type, default, scope and deprecation, so its prose items pass against our schema', () => {
    const ours = {
      type: 'array',
      default: [],
      scope: 'application',
      items: {type: 'string', pattern: '^[a-z]+$'},
    };
    const listed = {...ours, items: 'string (a lower-case host name)'};
    deepStrictEqual(
      comparedFields(settingFields(listed), true),
      comparedFields(settingFields(ours), true),
    );
  });

  it('inventory fidelity (#3785): an entry that is not invented is compared whole, so another items schema still differs', () => {
    const ours = {
      type: 'array',
      default: [],
      scope: 'application',
      items: {type: 'string', pattern: '^[a-z]+$'},
    };
    const listed = {...ours, items: {type: 'string'}};
    notDeepStrictEqual(
      comparedFields(settingFields(listed), false),
      comparedFields(settingFields(ours), false),
    );
  });

  it('settings: every declared key is Remote-SSH’s and in the identifier table, the pruned key absent, the invented key a schema', () => {
    const configuration = manifest().contributes?.configuration;
    const properties = configuration?.properties ?? {};
    const invented = properties['remote.SSH.serverDownloadUrlTemplate'] ?? {};
    deepStrictEqual(
      {
        title: configuration?.title,
        prefixes: Object.keys(properties).every(settingKey =>
          settingKey.startsWith('remote.SSH.'),
        ),
        descriptionFormsAreKeys: Object.values(properties).every(schema =>
          /^%[\w.]+%$/.test(
            String(schema.markdownDescription ?? schema.description),
          ),
        ),
        prunedKeyPresent: 'remote.SSH.experimental.chat' in properties,
        invented: {
          type: invented.type,
          default: invented.default,
          scope: invented.scope,
          descriptionIsKey: /^%[\w.]+%$/.test(
            String(invented.markdownDescription ?? invented.description),
          ),
        },
        keys: Object.keys(properties).sort(),
        tableKeys: (Object.values(settings) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
      },
      {
        title: 'Remote - SSH',
        prefixes: true,
        descriptionFormsAreKeys: true,
        prunedKeyPresent: false,
        invented: {
          type: 'string',
          default: undefined,
          scope: 'application',
          descriptionIsKey: true,
        },
        keys: (Object.values(settings) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
        tableKeys: (Object.values(settings) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
      },
    );
  });

  it('F-2502 AC-13: menus: the indicator entries and the palette entries of the card, every when gated, the key nowhere else', () => {
    const contributes = manifest().contributes;
    const menus = contributes?.menus ?? {};
    const stripped = JSON.stringify({
      ...(contributes ?? {}),
      menus: {},
    });
    partialDeepStrictEqual(
      {
        menuNames: Object.keys(menus).sort(),
        indicator: (menus['statusBar/remoteIndicator'] ?? []).map(entry => [
          entry.command,
          entry.group,
          entry.when,
        ]),
        palette: (menus.commandPalette ?? []).map(entry => [
          entry.command,
          entry.when,
        ]),
        standingDownKeyOutsideMenus: stripped.includes(
          'opensshremotes.standingDown',
        ),
      },
      {
        menuNames: ['commandPalette', 'statusBar/remoteIndicator'],
        indicator: [
          [
            'opensshremotes.openEmptyWindow',
            'remote_20_ssh-remote_1general@1',
            STANDING_DOWN,
          ],
          [
            'opensshremotes.openEmptyWindowInCurrentWindow',
            'remote_20_ssh-remote_1general@2',
            STANDING_DOWN,
          ],
        ],
        palette: [
          [
            'opensshremotes.getStarted',
            PALETTE_WHEN['opensshremotes.getStarted'],
          ],
          [
            'opensshremotes.openEmptyWindowOnCurrentHost',
            PALETTE_WHEN['opensshremotes.openEmptyWindowOnCurrentHost'],
          ],
          [
            'opensshremotes.provideFeedback',
            PALETTE_WHEN['opensshremotes.provideFeedback'],
          ],
          [
            'opensshremotes.cleanCurrentRemoteServer',
            PALETTE_WHEN['opensshremotes.cleanCurrentRemoteServer'],
          ],
          [
            'opensshremotes.cleanLocalServer',
            PALETTE_WHEN['opensshremotes.cleanLocalServer'],
          ],
          [
            'opensshremotes.openWebUI',
            PALETTE_WHEN['opensshremotes.openWebUI'],
          ],
        ],
        standingDownKeyOutsideMenus: false,
      },
    );
    deepStrictEqual(
      Object.values(menus)
        .flat()
        .filter(entry => !String(entry.when).includes(STANDING_DOWN)),
      [],
    );
  });

  it('F-2502 AC-1: resourceLabelFormatters: the one entry, exact', () => {
    deepStrictEqual(manifest().contributes?.resourceLabelFormatters, [
      {
        scheme: 'vscode-remote',
        authority: 'ssh-remote+*',
        formatting: {
          label: '${path}',
          separator: '/',
          tildify: true,
          workspaceSuffix: 'SSH',
        },
      },
    ]);
  });

  it('remoteHelp: the flat object with remoteName and the four urls', () => {
    deepStrictEqual(manifest().contributes?.remoteHelp, {
      remoteName: ['ssh-remote'],
      getStarted:
        'https://github.com/remote-oss/remote/blob/main/docs/remote-ssh/getting-started.md',
      documentation:
        'https://github.com/remote-oss/remote/tree/main/docs/remote-ssh',
      feedback: 'https://github.com/remote-oss/remote/issues/new/choose',
      issues:
        'https://github.com/remote-oss/remote/issues?q=is%3Aissue%20label%3Aext%3Aremote-ssh',
    });
  });

  it('nls: every value is a string, the description is the English text, and every key of the table is used by the manifest', () => {
    const tables = nlsTables();
    const base = tables.get('package.nls.json') ?? {};
    const manifestKeySet = new Set(manifestKeys());
    deepStrictEqual(
      {
        valuesAreStrings: [...tables].every(([, table]) =>
          Object.values(table).every(value => typeof value === 'string'),
        ),
        description: base.description,
        manifestReferencesEveryKey: Object.keys(base).every(settingKey =>
          manifestKeySet.has(settingKey),
        ),
      },
      {
        valuesAreStrings: true,
        description: DESCRIPTION,
        manifestReferencesEveryKey: true,
      },
    );
  });

  it('forbidden words: none in an nls value, the card list without session', () => {
    const forbidden = [
      'reference',
      'Microsoft',
      'ms-vscode',
      'clean-room',
      'reimplement',
      'spec',
      'worker',
      'lab',
    ];
    const offenders = [...nlsTables()].flatMap(([file, table]) =>
      Object.entries(table).flatMap(([entryKey, value]) => {
        const hits = forbidden.filter(word =>
          new RegExp(`\\b${word}\\b`, 'i').test(String(value)),
        );
        if (/\b[FRD]-\d/.test(String(value))) {
          hits.push('id-pattern');
        }
        return hits.map(word => `${file} ${entryKey}: ${word}`);
      }),
    );
    deepStrictEqual(offenders, []);
  });

  it('identifiers.json: the card fields', () => {
    const declared = read('identifiers.json') as {
      source: string;
      standsDownFor: string;
      standingDownKey: string;
      namespaces: Record<string, string[]>;
      contextKeys: Array<{id: string; setter: string}>;
      infoLineCommands: unknown[];
      runtimeCommands: Array<{id: string; purpose: string}>;
      internal: Array<{id: string; role: string; kind: string}>;
      invented: Array<{id: string; kind: string; spec: string; date: string}>;
      settingPairs: unknown[];
      ungated: unknown[];
      locales: string[];
    };
    // The date of each invented row is the date of this PR; the ids, kinds and specs are the contract.
    const declaredWithDatesProjected = {
      ...declared,
      invented: declared.invented.map(inventedRow => ({
        id: inventedRow.id,
        kind: inventedRow.kind,
        spec: inventedRow.spec,
      })),
    };
    deepStrictEqual(declaredWithDatesProjected, {
      source: 'remote-oss/remote-ssh#78 (F-3901)',
      standsDownFor: 'ms-vscode-remote.remote-ssh',
      standingDownKey: 'opensshremotes.standingDown',
      namespaces: {
        commands: ['opensshremotes.'],
        settings: ['remote.SSH.'],
        contextKeys: ['opensshremotes.'],
        internalCommands: ['remote-internal.'],
      },
      contextKeys: [{id: 'opensshremotes.standingDown', setter: 'extension'}],
      infoLineCommands: [],
      internal: [
        {
          id: 'remote-internal.getSshFoldersHistory',
          role: 'served',
          kind: 'query',
        },
        {
          id: 'remote-internal.deleteSshFolderFromHistory',
          role: 'served',
          kind: 'change',
        },
        {
          id: 'remote-internal.getActiveSshRemote',
          role: 'served',
          kind: 'query',
        },
        {
          id: 'remote-internal.getConfiguredHostnames',
          role: 'served',
          kind: 'query',
        },
        {
          id: 'remote-internal.openRemoteSshTarget',
          role: 'served',
          kind: 'change',
        },
        {id: 'remote-internal.setActiveFolders', role: 'called', kind: 'push'},
        {id: 'remote-internal.sshHostsChanged', role: 'called', kind: 'push'},
        {id: 'remote-oss.gate.claim', role: 'called', kind: 'query'},
      ],
      invented: [
        {
          id: 'remote.SSH.serverDownloadUrlTemplate',
          kind: 'settings',
          spec: 'F-2403',
        },
        {
          id: 'opensshremotes.standingDown',
          kind: 'contextKeys',
          spec: 'F-2001',
        },
        {
          id: 'remote-internal.sshHostsChanged',
          kind: 'internalCommands',
          spec: 'F-2203',
        },
      ],
      runtimeCommands: [
        {
          id: 'opensshremotes.showDetails',
          purpose:
            'the "(details)" link of the connect progress, which reveals the connection\'s log',
        },
      ],
      settingPairs: [],
      ungated: [],
      locales: [
        'cs',
        'de',
        'es',
        'fr',
        'it',
        'ja',
        'ko',
        'pl',
        'pt-br',
        'qps-ploc',
        'ru',
        'tr',
        'zh-cn',
        'zh-tw',
      ],
    });
  });

  it('inventory fidelity: every setting, command, menu and remoteHelp matches the inventory', () => {
    const {settings, commands, menus, remoteHelp} = inventory();
    const nlsTable = nlsTables().get('package.nls.json') ?? {};
    const properties = manifest().contributes?.configuration?.properties ?? {};
    const menuEntries = Object.entries(
      manifest().contributes?.menus ?? {},
    ).flatMap(([menu, entries]) =>
      entries.map(entry => ({
        menu,
        command: String(entry.command),
        entry,
      })),
    );
    deepStrictEqual(
      {
        settings: settings
          .filter(settingRow => settingRow.declared !== false)
          .map(settingRow => {
            const schema = properties[settingRow.key] ?? {};
            const descriptionKey = nlsKey(schema[descriptionForm(schema)]);
            return {
              key: settingRow.key,
              fields: comparedFields(
                settingFields(schema, settingRow.type as string[]),
                settingRow.invented === true,
              ),
              form: descriptionForm(schema),
              formIsKey: descriptionKey !== null,
              nlsValue:
                descriptionKey === null ? null : englishTable()[descriptionKey],
            };
          }),
        commands: commands.map(commandRow => {
          const entry = (manifest().contributes?.commands ?? []).find(
            command => String(command.command) === commandRow.id,
          );
          const titleKey = String(entry?.title).replace(/^%|%/g, '');
          const title =
            typeof nlsTable[titleKey] === 'string' ? nlsTable[titleKey] : '';
          return {
            id: commandRow.id,
            title,
            category: String(entry?.category),
            enablement: entry?.enablement ?? null,
            icon: entry?.icon ?? null,
          };
        }),
        menus: menuEntries.map(menuRow => ({
          menu: menuRow.menu,
          command: menuRow.command,
          group: menuRow.entry.group,
          when: menuRow.entry.when,
        })),
        remoteHelp: manifest().contributes?.remoteHelp,
      },
      {
        settings: settings
          .filter(settingRow => settingRow.declared !== false)
          .map(settingRow => ({
            key: settingRow.key,
            fields: comparedFields(
              settingFields(
                settingRow as unknown as Record<string, unknown>,
                settingRow.type as string[],
              ),
              settingRow.invented === true,
            ),
            form:
              settingRow.descriptionForm === 'markdownDescription'
                ? 'markdownDescription'
                : 'description',
            formIsKey: true,
            nlsValue: settingRow.description,
          })),
        commands: commands.map(commandRow => ({
          id: commandRow.id,
          title: commandRow.title,
          category: commandRow.category,
          enablement: commandRow.enablement ?? null,
          icon: commandRow.icon ?? null,
        })),
        menus: menus.map(menuRow => ({
          menu: menuRow.menu,
          command: menuRow.command,
          group: menuRow.group,
          when: menuRow.when,
        })),
        remoteHelp,
      },
    );
  });

  it('the generated table: the ids of the manifest, the keys, the authority and the stand-down', () => {
    const manifestCommands = (manifest().contributes?.commands ?? []).map(
      command => String(command.command),
    );
    const manifestSettings = Object.keys(
      manifest().contributes?.configuration?.properties ?? {},
    );
    deepStrictEqual(
      {
        commandIds: (Object.values(commands) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
        settingIds: (Object.values(settings) as TableEntry[])
          .map(entry => entry.id)
          .sort(),
        contextKey: contextKeys.standingDown as unknown,
        authority: authorities.sshRemote,
        internalCount: Object.keys(internalCommands).length,
        standDown,
      },
      {
        commandIds: [...manifestCommands].sort(),
        settingIds: [...manifestSettings].sort(),
        contextKey: {id: 'opensshremotes.standingDown', setter: 'extension'},
        authority: 'ssh-remote',
        internalCount: 8,
        standDown: {
          standsDownFor: 'ms-vscode-remote.remote-ssh',
          contextKey: 'opensshremotes.standingDown',
        },
      },
    );
  });
});

describe('the manifest rows of slices 1 and 2', () => {
  /** The manifest and its default strings. */
  const manifest = JSON.parse(
    readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'),
  ) as {
    extensionKind: string[];
    engines: {vscode: string};
    capabilities: Record<string, unknown>;
    activationEvents: string[];
    contributes: {
      configuration: {
        title: string;
        properties: Record<string, Record<string, unknown>>;
      };
      commands: Array<{
        command: string;
        title: string;
        category: string;
        icon?: unknown;
        enablement?: string;
      }>;
      menus: Record<
        string,
        Array<{command: string; group?: string; when?: string}>
      >;
      keybindings?: Array<{command: string}>;
    };
  };
  const strings = JSON.parse(
    readFileSync(path.join(PACKAGE, 'package.nls.json'), 'utf8'),
  ) as Record<string, string>;
  const {properties} = manifest.contributes.configuration;

  /** The default text of a manifest value `%key%`. */
  function resolved(value: unknown): string | undefined {
    return typeof value === 'string' ? strings[value.slice(1, -1)] : undefined;
  }

  /** The menus that name `command`, and the keybindings that run it. */
  function placesOf(command: string): string[] {
    return [
      ...Object.entries(manifest.contributes.menus)
        .filter(([, entries]) =>
          entries.some(entry => entry.command === command),
        )
        .map(([menu]) => menu),
      ...(manifest.contributes.keybindings ?? [])
        .filter(binding => binding.command === command)
        .map(() => 'keybinding'),
    ];
  }

  /** The remote-indicator entries of the Remote-SSH section, as [command, group, when]. */
  function indicatorEntries(): Array<
    [string, string | undefined, string | undefined]
  > {
    const section = (
      manifest.contributes.menus['statusBar/remoteIndicator'] ?? []
    ).filter(entry => entry.group?.startsWith('remote_20_ssh-remote'));
    const entries: Array<[string, string | undefined, string | undefined]> = [];
    for (const entry of section) {
      entries.push([entry.command, entry.group, entry.when]);
    }
    return entries;
  }

  it('F-2001 AC-19 (ruling-d102-floor): extensionKind ui, untrusted workspaces supported, no virtual-workspace limit, no * or onStartupFinished, and the engines floor of ADR-0007, which is below the criterion’s 1.133.0 (BR-1, BR-2, BR-7)', () => {
    deepStrictEqual(
      [
        manifest.engines.vscode,
        manifest.extensionKind,
        manifest.capabilities.untrustedWorkspaces,
        'virtualWorkspaces' in manifest.capabilities,
        manifest.activationEvents.filter(
          event => event === '*' || event === 'onStartupFinished',
        ),
      ],
      [EDITOR_ENGINE, ['ui'], {supported: true}, false, []],
    );
  });

  it('F-2102 AC-1: remote.SSH.useLocalServer is a boolean, true by default, application scope, with the description of 3.2', () => {
    const setting = properties['remote.SSH.useLocalServer'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.markdownDescription),
      ],
      [
        'boolean',
        true,
        'application',
        'Enables a mode for connecting using a single connection shared between windows and across window reloads. This makes it faster to open new windows and reduces the number of times a password needs to be entered.',
      ],
    );
  });

  it('F-2102 AC-32: the Kill command is in no menu but the palette, and has no keybinding', () => {
    deepStrictEqual(placesOf('opensshremotes.cleanLocalServer'), [
      'commandPalette',
    ]);
  });

  it('F-2201 AC-30: remote.SSH.configFile has the description of 3.2, an empty default and application scope', () => {
    const setting = properties['remote.SSH.configFile'];
    deepStrictEqual(
      [resolved(setting?.description), setting?.default, setting?.scope],
      [
        'The absolute file path to a custom SSH config file.',
        '',
        'application',
      ],
    );
  });

  it('F-2206 AC-30: remotePlatform and windowsRemotes have the texts, deprecation message and values of 3.2', () => {
    const platform = properties['remote.SSH.remotePlatform'];
    const windows = properties['remote.SSH.windowsRemotes'];
    deepStrictEqual(
      [
        resolved(platform?.markdownDescription),
        (platform?.additionalProperties as {enum?: string[]} | undefined)?.enum,
        resolved(windows?.markdownDescription),
        resolved(windows?.deprecationMessage),
      ],
      [
        "A map of the remote hostname to the platform for that remote. The hostname may include a star '*' to wildcard match. Valid values: `linux`, `macOS`, `windows`. Note - this setting will soon be required when `#remote.SSH.useLocalServer#` is disabled, so it is currently being autopopulated for successful connections, but is not currently used.",
        ['macOS', 'windows', 'linux'],
        '**Deprecated**: Enables experimental support for connecting to Windows remotes. Add the names of windows remotes to this list.',
        'Deprecated: Please use `#remote.SSH.remotePlatorm#` instead',
      ],
    );
  });

  /** The two deprecation messages: where each is in the manifest, and its English text, as the reference spells it. */
  const DEPRECATION_MESSAGES = [
    {
      setting: 'remote.SSH.windowsRemotes',
      field: 'deprecationMessage',
      key: 'setting.windowsRemotes.deprecationMessage',
      text: 'Deprecated: Please use `#remote.SSH.remotePlatorm#` instead',
    },
    {
      setting: 'remote.SSH.allowLocalServerDownload',
      field: 'markdownDeprecationMessage',
      key: 'setting.allowLocalServerDownload.deprecationMessage',
      text: 'Deprecated, please use `#remote.SSH.localServerDownload#`',
    },
  ] as const;

  it('F-2002 AC-14 (card #2961, ruling-2880-windowsremotes-deprecation): the deprecation message of windowsRemotes is a key of the string table whose English text keeps the reference’s own misspelling remotePlatorm, letter for letter', () => {
    const message = properties['remote.SSH.windowsRemotes']?.deprecationMessage;
    deepStrictEqual(
      [
        message,
        resolved(message),
        strings['setting.windowsRemotes.deprecationMessage'],
      ],
      [
        '%setting.windowsRemotes.deprecationMessage%',
        'Deprecated: Please use `#remote.SSH.remotePlatorm#` instead',
        'Deprecated: Please use `#remote.SSH.remotePlatorm#` instead',
      ],
    );
  });

  it('F-2002 AC-14, AC-6 (card #2961): each deprecation message is a key of the string table, and a non-English table gives no other text than the English, so the message falls back to it in every language', () => {
    const rows = DEPRECATION_MESSAGES.map(each => {
      const schema: Record<string, unknown> = properties[each.setting] ?? {};
      const fallbacks = [...nlsTables()]
        .filter(([file]) => file !== 'package.nls.json')
        .map(([file, table]) => [
          file,
          (table[each.key] as string | undefined) ?? strings[each.key],
        ]);
      return [
        schema[each.field],
        strings[each.key],
        fallbacks
          .filter(([, text]) => text !== each.text)
          .map(([file]) => file),
      ];
    });
    deepStrictEqual(
      rows,
      DEPRECATION_MESSAGES.map(each => [`%${each.key}%`, each.text, []]),
    );
  });

  it('F-2410 AC-33: Kill Local Connection Server For Host... is in the palette on the useLocalServer key and the stand-down key alone, so the server on a socket does not hide it', () => {
    deepStrictEqual(
      manifest.contributes.menus.commandPalette?.find(
        entry => entry.command === 'opensshremotes.cleanLocalServer',
      )?.when,
      'config.remote.SSH.useLocalServer && !opensshremotes.standingDown',
    );
  });

  it('F-2301 AC-1: "Remote-SSH: Connect to Host..." is in the palette unconditionally and has no keybinding', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.openEmptyWindow',
    );
    deepStrictEqual(
      [
        command?.category,
        resolved(command?.title),
        manifest.contributes.menus.commandPalette?.filter(
          entry => entry.command === 'opensshremotes.openEmptyWindow',
        ),
        manifest.contributes.keybindings?.filter(
          binding => binding.command === 'opensshremotes.openEmptyWindow',
        ) ?? [],
      ],
      ['Remote-SSH', 'Connect to Host...', [], []],
    );
  });

  it('F-2509 AC-1: Open Web UI is in the palette only in a connected SSH window with the key on and the family is not standing down, in no other menu and with no keybinding', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.openWebUI',
    );
    deepStrictEqual(
      [
        command?.category,
        resolved(command?.title),
        manifest.contributes.menus.commandPalette?.filter(
          entry => entry.command === 'opensshremotes.openWebUI',
        ),
        placesOf('opensshremotes.openWebUI'),
      ],
      [
        'Remote-SSH',
        'Open Web UI',
        [
          {
            command: 'opensshremotes.openWebUI',
            when: 'remoteName =~ /^ssh-remote$/ && remoteConnectionState == connected && config.remote.SSH.enableWebAccess && !opensshremotes.standingDown',
          },
        ],
        ['commandPalette'],
      ],
    );
  });

  it('F-2509 AC-14: the key is contributed by no configuration', () => {
    deepStrictEqual(
      Object.keys(properties).includes('remote.SSH.enableWebAccess'),
      false,
    );
  });

  it('F-2204 AC-1: Add New SSH Host... is in no menu, so no when-clause hides it from the palette, and has no keybinding', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.addNewSshHost',
    );
    deepStrictEqual(
      [
        placesOf('opensshremotes.addNewSshHost'),
        command?.category,
        resolved(command?.title),
      ],
      [[], 'Remote-SSH', 'Add New SSH Host...'],
    );
  });

  it('F-2302 AC-2, AC-34: the Remote-SSH section of the indicator menu is Connect to Host... then Connect Current Window to Host..., without icons', () => {
    deepStrictEqual(
      [
        indicatorEntries().map(entry => [entry[0], entry[1]]),
        ...(
          [
            'opensshremotes.openEmptyWindow',
            'opensshremotes.openEmptyWindowInCurrentWindow',
          ] as const
        ).map(
          commandId =>
            manifest.contributes.commands.find(
              entry => entry.command === commandId,
            )?.icon,
        ),
      ],
      [
        [
          ['opensshremotes.openEmptyWindow', 'remote_20_ssh-remote_1general@1'],
          [
            'opensshremotes.openEmptyWindowInCurrentWindow',
            'remote_20_ssh-remote_1general@2',
          ],
        ],
        undefined,
        undefined,
      ],
    );
  });

  it("F-2302 AC-3: the two entries are shown whatever the connection's state", () => {
    deepStrictEqual(
      indicatorEntries().map(entry => entry[2]),
      ['!opensshremotes.standingDown', '!opensshremotes.standingDown'],
    );
  });

  it('F-2303 AC-3: New Window on Active Host is in no indicator menu', () => {
    deepStrictEqual(placesOf('opensshremotes.openEmptyWindowOnCurrentHost'), [
      'commandPalette',
    ]);
  });

  it("F-2411 AC-1: Kill on Host is in every palette, Kill Current only in a connected SSH window's", () => {
    deepStrictEqual(
      [
        placesOf('opensshremotes.cleanRemoteServer'),
        manifest.contributes.menus.commandPalette
          ?.filter(
            entry =>
              entry.command === 'opensshremotes.cleanCurrentRemoteServer',
          )
          .map(entry => entry.when),
      ],
      [
        [],
        [
          'remoteName =~ /^ssh-remote$/ && remoteConnectionState == connected && !opensshremotes.standingDown',
        ],
      ],
    );
  });

  it('F-2412 AC-1: Uninstall VS Code Server from Host... is in the palette of every window', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.cleanDevBox',
    );
    deepStrictEqual(
      [placesOf('opensshremotes.cleanDevBox'), resolved(command?.title)],
      [[], 'Uninstall VS Code Server from Host...'],
    );
  });

  it('F-2605 AC-18: the clear command is in the palette of local and remote windows whatever the chat key says: it has no enablement and no menu entry that could hide it, and the chat setting is not declared', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.clearAllSessionHints',
    );
    deepStrictEqual(
      [
        placesOf('opensshremotes.clearAllSessionHints'),
        command?.category,
        resolved(command?.title),
        command?.enablement,
        'remote.SSH.experimental.chat' in properties,
      ],
      [
        [],
        'Remote-SSH',
        'Clear previous session metadata (used for enhanced error reporting)',
        undefined,
        false,
      ],
    );
  });

  it('F-2605 AC-1: enhancedSessionLogs is a boolean setting, true by default, of application scope, tagged experimental, with its description', () => {
    const schema =
      properties['remote.SSH.experimental.enhancedSessionLogs'] ?? {};
    deepStrictEqual(
      [
        schema.type,
        schema.default,
        schema.scope,
        schema.tags,
        resolved(schema.markdownDescription),
      ],
      [
        'boolean',
        true,
        'application',
        ['experimental'],
        'Generates a summarized table of issues detected from the previous session.',
      ],
    );
  });

  it('F-2606 AC-15: the manifest holds no chat participant, no experimental.chat setting and no chat or prompt dependency, and the clear command has no enablement', () => {
    const rawManifest = JSON.parse(
      readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      contributes: {
        chatParticipants?: unknown;
        commands?: Array<Record<string, unknown>>;
        configuration: {properties: Record<string, unknown>};
      };
    };
    const clear = rawManifest.contributes.commands?.find(
      entry => entry.command === 'opensshremotes.clearAllSessionHints',
    );
    deepStrictEqual(
      [
        rawManifest.contributes.chatParticipants,
        rawManifest.contributes.configuration.properties[
          'remote.SSH.experimental.chat'
        ],
        Object.keys(rawManifest.dependencies ?? {}).filter(chatDependency),
        clear === undefined,
        clear?.enablement,
      ],
      [undefined, undefined, [], false, undefined],
    );
  });

  it('F-2606.AC-26: the manifest contributes no chat participant and bundles no chat or prompt library', () => {
    const rawManifest = JSON.parse(
      readFileSync(path.join(PACKAGE, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      contributes?: {chatParticipants?: unknown};
    };
    deepStrictEqual(
      [
        rawManifest.contributes?.chatParticipants,
        Object.keys(rawManifest.dependencies ?? {}).filter(chatDependency),
      ],
      [undefined, []],
    );
  });

  it('F-2302 AC-1: Connect Current Window to Host... is in the palette unconditionally and has no keybinding', () => {
    const command = manifest.contributes.commands.find(
      entry =>
        entry.command === 'opensshremotes.openEmptyWindowInCurrentWindow',
    );
    deepStrictEqual(
      [
        command?.category,
        resolved(command?.title),
        manifest.contributes.menus.commandPalette?.filter(
          entry =>
            entry.command === 'opensshremotes.openEmptyWindowInCurrentWindow',
        ),
        manifest.contributes.keybindings?.filter(
          binding =>
            binding.command === 'opensshremotes.openEmptyWindowInCurrentWindow',
        ) ?? [],
      ],
      ['Remote-SSH', 'Connect Current Window to Host...', [], []],
    );
  });

  it('F-2102 AC-2, AC-3, AC-23: the Kill command is in the palette exactly while remote.SSH.useLocalServer is true, in Restricted Mode too', () => {
    const command = manifest.contributes.commands.find(
      entry => entry.command === 'opensshremotes.cleanLocalServer',
    );
    deepStrictEqual(
      [
        command?.category,
        resolved(command?.title),
        manifest.contributes.menus.commandPalette
          ?.filter(entry => entry.command === 'opensshremotes.cleanLocalServer')
          .map(entry => entry.when),
        manifest.capabilities.untrustedWorkspaces,
      ],
      [
        'Remote-SSH',
        'Kill Local Connection Server For Host...',
        ['config.remote.SSH.useLocalServer && !opensshremotes.standingDown'],
        {supported: true},
      ],
    );
  });

  it("F-2501 AC-28: a disconnected window's remote indicator offers Connect to Host... and then Connect Current Window to Host..., as every window that is not standing down", () => {
    deepStrictEqual(
      manifest.contributes.menus['statusBar/remoteIndicator']?.map(entry => {
        const command = manifest.contributes.commands.find(
          declared => declared.command === entry.command,
        );
        return [
          entry.command,
          entry.group,
          entry.when,
          command?.category,
          resolved(command?.title),
        ];
      }),
      [
        [
          'opensshremotes.openEmptyWindow',
          'remote_20_ssh-remote_1general@1',
          '!opensshremotes.standingDown',
          'Remote-SSH',
          'Connect to Host...',
        ],
        [
          'opensshremotes.openEmptyWindowInCurrentWindow',
          'remote_20_ssh-remote_1general@2',
          '!opensshremotes.standingDown',
          'Remote-SSH',
          'Connect Current Window to Host...',
        ],
      ],
    );
  });

  it('F-2403 AC-18: remote.SSH.useCurlAndWgetConfigurationFiles is a boolean, false by default, application scope, with the description of 3.2', () => {
    const setting = properties['remote.SSH.useCurlAndWgetConfigurationFiles'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.markdownDescription),
      ],
      [
        'boolean',
        false,
        'application',
        "Respect configuration from remote environment's 'curlrc' and 'wgetrc' files (placed in their respective default locations).  Enabling this setting may be useful in certain cases (i.e: proxy configuration) but can interfere with this extension's operation. Setting may be ignored on platforms that do not support the necessary flags (i.e: busybox).",
      ],
    );
  });

  it('F-5102.BR-12: the identifier table contributes the two commands the explorer hands over to', () => {
    deepStrictEqual(
      [commands.openConfigFile.id, commands.addNewSshHost.id],
      [SSH_HAND_OVERS.openConfigFile, SSH_HAND_OVERS.addNewSshHost],
    );
  });
  it('F-2104 AC-1: remote.SSH.enableDynamicForwarding is a boolean, true by default, application scope, with the description of 3.2', () => {
    const setting = properties['remote.SSH.enableDynamicForwarding'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.description),
      ],
      [
        'boolean',
        true,
        'application',
        'Whether to use SSH dynamic forwarding to allow setting up new port tunnels over an existing SSH connection. When this is used, a password only needs to be entered once for each remote window.',
      ],
    );
  });

  it('F-2104 AC-2: remote.SSH.preferredLocalPortRange is an empty string, application scope, with the markdown description of 3.2, and a pattern core checks with its own message', () => {
    const setting = properties['remote.SSH.preferredLocalPortRange'];
    const pattern = new RegExp(String(setting?.pattern));
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.markdownDescription),
        setting?.pattern,
        'patternErrorMessage' in (setting ?? {}),
        pattern.test('abc'),
        pattern.test('41090-41080'),
      ],
      [
        'string',
        '',
        'application',
        "A range of **local** ports preferred to utilize for the SSH tunnel connection. If no free port is found in range, an error will be thrown. Valid ranges of the form `number-number` such as `4000-5000`; it's expected the first number will be lower than the next.",
        '^\\d+-\\d+$|^$',
        false,
        false,
        true,
      ],
    );
  });

  it('F-2106 AC-11: remote.SSH.permitPtyAllocation is a boolean, false by default, application scope (so no Remote or Workspace value), with the description of 3.2', () => {
    const setting = properties['remote.SSH.permitPtyAllocation'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.markdownDescription),
      ],
      [
        'boolean',
        false,
        'application',
        "Permits the system to allocate a pseudo-terminal for the SSH connection (by omitting the '-T' SSH connection flag). This setting is disabled by default and may be enabled to support specific use-cases.",
      ],
    );
  });

  it('F-2308 AC-1: remote.SSH.showLoginTerminal is a boolean, false by default, application scope, with the description of 3.2', () => {
    const setting = properties['remote.SSH.showLoginTerminal'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.description),
      ],
      [
        'boolean',
        false,
        'application',
        'Always reveal the SSH login terminal.',
      ],
    );
  });

  it('F-2312 AC-1, AC-33: remote.SSH.enableX11Forwarding is a boolean, true by default, application scope (so no Remote value), with the description of 3.2', () => {
    const setting = properties['remote.SSH.enableX11Forwarding'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.markdownDescription),
      ],
      [
        'boolean',
        true,
        'application',
        "Enable fixing the remote environment so that the SSH config option `ForwardX11` will take effect as expected from VS Code's remote extension host.",
      ],
    );
  });

  it('F-2405 AC-19: remote.SSH.localServerDownload has the description, values and value texts of 3.2, auto by default, and the old key points to it', () => {
    const setting = properties['remote.SSH.localServerDownload'];
    const values = (setting?.enum ?? []) as string[];
    const texts = (setting?.enumDescriptions ?? []) as unknown[];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        setting?.scope,
        resolved(setting?.description),
        // The value texts are literal in the manifest, not keys of the string table.
        values.map((value, index) => [value, texts[index]]),
        [...values].sort(),
        resolved(
          properties['remote.SSH.allowLocalServerDownload']
            ?.markdownDeprecationMessage,
        ),
      ],
      [
        'string',
        'auto',
        'application',
        'Whether the extension can download the VS Code Server on the client and transfer it to the host with scp, instead of downloading it on the host.',
        [
          [
            'auto',
            'The server will first be downloaded on the host, and if that fails, will fall back to downloading locally',
          ],
          [
            'always',
            'The server will only be downloaded locally and transferred to the host',
          ],
          ['off', 'The server will only be downloaded on the host'],
        ],
        ['always', 'auto', 'off'],
        'Deprecated, please use `#remote.SSH.localServerDownload#`',
      ],
    );
  });

  it('F-2410 AC-1: remote.SSH.remoteServerListenOnSocket is a boolean, false by default, with no scope (so not for all profiles), with the markdown description of 3.2', () => {
    const setting = properties['remote.SSH.remoteServerListenOnSocket'];
    deepStrictEqual(
      [
        setting?.type,
        setting?.default,
        'scope' in (setting ?? {}),
        resolved(setting?.markdownDescription),
      ],
      [
        'boolean',
        false,
        false,
        'When true, the remote VS Code server will listen on a socket path instead of opening a port. Only valid for Linux and macOS remotes. After toggling this setting, run the command "Kill VS Code Server on Host..." for it to take effect. Requires OpenSSH 6.7+. Disables the "local server" connection multiplexing mode. Requires `AllowStreamLocalForwarding` to be enabled for the SSH server.',
      ],
    );
  });

  it('F-2507 AC-1: remote.SSH.defaultForwardedPorts is an array of objects with a required remotePort, empty by default, with no scope, under Remote - SSH, with the description of 3.2', () => {
    const setting = properties['remote.SSH.defaultForwardedPorts'];
    const items = setting?.items as
      {type?: string; required?: string[]} | undefined;
    deepStrictEqual(
      [
        manifest.contributes.configuration.title,
        setting?.type,
        setting?.default,
        'scope' in (setting ?? {}),
        items?.type,
        items?.required,
        resolved(setting?.description),
      ],
      [
        'Remote - SSH',
        'array',
        [],
        false,
        'object',
        ['remotePort'],
        'A list of ports to forward when the connection is established.',
      ],
    );
  });
});

describe('the manifest beside core’s agent hosts (card #2500, F-2008 AC-11, BR-1)', () => {
  const CORE_COMMANDS =
    /^(workbench\.action\.sessions\.|workbench\.action\.chat\.forgetSSHHostKey$|sessions\.remoteAgentHost\.add$)/;
  const CORE_SETTINGS =
    /^(chat\.remoteAgentHost|chat\.sshRemoteAgentHostCommand|chat\.agentHost\.)/;

  it('F-2008 AC-11 (c2500-ids): no contributed command id is one of core’s agent-host ids and no configuration key is under core’s agent-host settings', () => {
    const contributes = manifest().contributes;
    deepStrictEqual(
      {
        commands: (contributes?.commands ?? [])
          .map(entry => String(entry.command))
          .filter(identifier => CORE_COMMANDS.test(identifier)),
        settings: Object.keys(
          contributes?.configuration?.properties ?? {},
        ).filter(key => CORE_SETTINGS.test(key)),
      },
      {commands: [], settings: []},
    );
  });
});

describe('the setting of the external askpass (card #2596, F-2309 AC-1)', () => {
  it('F-2309 AC-1 (c2596-setting): remote.SSH.externalSSH_ASKPASS is a boolean, false by default, of application scope with no tags, and its markdown description is the exact text of the specification', () => {
    const property =
      manifest().contributes?.configuration?.properties?.[
        'remote.SSH.externalSSH_ASKPASS'
      ];
    const key = nlsKey(property?.markdownDescription);
    deepStrictEqual(
      {
        type: property?.type,
        default: property?.default,
        scope: property?.scope,
        tags: property?.tags,
        plainDescription: property?.description,
        markdown: key === null ? undefined : englishTable()[key],
      },
      {
        type: 'boolean',
        default: false,
        scope: 'application',
        tags: undefined,
        plainDescription: undefined,
        markdown:
          "**Experimental:** In local server mode (enabled with `#remote.SSH.useLocalServer#`) Remote - SSH uses SSH_ASKPASS to set VS Code as the application to handle authentication requests; this makes prompts for input show up inside VS Code. However, if you have an external application to handle authentication, such as an YubiKey, you may want to set SSH_ASKPASS to your application instead. If you enable this setting then Remote - SSH won't override your existing SSH_ASKPASS value if one exists.",
      },
    );
  });
});

describe('the setting of the reconnection grace time (card #2651, F-2413 AC-1)', () => {
  it('F-2413 AC-1 (c2651-setting): remote.SSH.reconnectionGraceTime is a number or null, null by default, of application scope with a minimum of 1, and its markdown description is the exact text of the specification', () => {
    const property = manifest().contributes?.configuration?.properties?.[
      'remote.SSH.reconnectionGraceTime'
    ] as
      (Record<string, unknown> & {markdownDescription?: unknown}) | undefined;
    const key = nlsKey(property?.markdownDescription);
    deepStrictEqual(
      {
        type: property?.type,
        default: property?.default,
        scope: property?.scope,
        minimum: property?.minimum,
        plainDescription: property?.description,
        markdown: key === null ? undefined : englishTable()[key],
      },
      {
        type: ['number', 'null'],
        default: null,
        scope: 'application',
        minimum: 1,
        plainDescription: undefined,
        markdown:
          'The grace time in **seconds** to wait before terminating the remote server when the client disconnects. Leave empty to use VS Code defaults. The remote VS Code server must be restarted for this setting to take effect.  _Currently supports only linux remotes._',
      },
    );
  });
});
