import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  type Contributions,
  type InventoryFixture,
  inventoryFidelity,
} from '../../../../tools/inventory-compare.ts';

/** A contribution entry that may carry a `when` clause. */
interface Gated {
  readonly command?: string;
  readonly id?: string;
  readonly when?: string;
  readonly group?: string;
}

interface Manifest {
  readonly publisher: string;
  readonly name: string;
  readonly extensionKind: readonly string[];
  readonly engines: {readonly vscode: string};
  readonly activationEvents: readonly string[];
  readonly enabledApiProposals: readonly string[];
  readonly capabilities: unknown;
  readonly main: string;
  readonly browser: string;
  readonly extensionPack?: unknown;
  readonly extensionDependencies?: unknown;
  readonly contributes: {
    readonly commands: ReadonlyArray<{
      command: string;
      title: string;
      category: string;
    }>;
    readonly configuration: {
      readonly title: string;
      readonly properties: Readonly<Record<string, unknown>>;
    };
    readonly views: Readonly<Record<string, readonly Gated[]>>;
    readonly menus: Readonly<Record<string, readonly Gated[]>>;
    readonly keybindings: readonly Gated[];
    readonly viewsWelcome?: unknown;
    readonly resourceLabelFormatters: ReadonlyArray<{
      readonly formatting: {readonly workspaceSuffix: string};
    }>;
  };
}

const ROOT = path.join(import.meta.dirname, '..', '..');
const TEXT = readFileSync(path.join(ROOT, 'package.json'), 'utf8');
const MANIFEST = JSON.parse(TEXT) as Manifest;
const ENGLISH_TEXTS = JSON.parse(
  readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'),
) as Readonly<Record<string, string | {readonly message: string}>>;

/** Every gated entry of the manifest: menus, views, key bindings. */
function gatedEntries(): Gated[] {
  const {menus, views, keybindings} = MANIFEST.contributes;
  return [
    ...Object.values(menus).flat(),
    ...Object.values(views).flat(),
    ...keybindings,
  ];
}

/** The `when` clause of a command's entry in the remote indicator's menu. */
function entry(command: string): string | undefined {
  return MANIFEST.contributes.menus['statusBar/remoteIndicator']?.find(
    each => each.command === command,
  )?.when;
}

/** A setting of the manifest, as far as the rows below read it. */
interface Setting {
  readonly type?: string;
  readonly default?: unknown;
  readonly description?: string;
  readonly deprecationMessage?: string;
  readonly deprecationMessageShowInSettings?: boolean;
}

/** The setting of the manifest under `key`. */
function setting(key: string): Setting {
  return MANIFEST.contributes.configuration.properties[key] as Setting;
}

/** The text a setting's `%key%` reference reads in English: its description or, when it has one, its deprecation message. */
function settingText(key: string, field: 'description' | 'deprecationMessage') {
  return english(setting(key)[field] ?? '');
}

/** The text a `%key%` reference reads in English. */
function english(reference: string): string | undefined {
  const entry = ENGLISH_TEXTS[reference.replace(/^%|%$/gu, '')];
  return typeof entry === 'string' ? entry : entry?.message;
}

describe('the WSL manifest (wsl.package)', () => {
  it('declares the identity, the floor, the kind, the capabilities, the two entries and the four activation events', () => {
    deepStrictEqual(
      {
        id: `${MANIFEST.publisher}.${MANIFEST.name}`,
        extensionKind: MANIFEST.extensionKind,
        engines: MANIFEST.engines.vscode,
        capabilities: MANIFEST.capabilities,
        main: MANIFEST.main,
        browser: MANIFEST.browser,
        activationEvents: MANIFEST.activationEvents,
      },
      {
        id: 'remote-oss.remote-wsl',
        extensionKind: ['ui'],
        engines: '^1.125.0',
        capabilities: {
          virtualWorkspaces: true,
          untrustedWorkspaces: {supported: true},
        },
        main: './dist/extension.js',
        browser: './dist/web/extension.js',
        activationEvents: [
          'onStartupFinished',
          'onResolveRemoteAuthority:wsl',
          'onCommand:remote-wsl.newWindow',
          'onCommand:remote-wsl.newWindowForDistro',
        ],
      },
    );
  });

  it('enables exactly the three proposals and never telemetry, and bundles or depends on no other extension', () => {
    deepStrictEqual(
      {
        proposals: [...MANIFEST.enabledApiProposals].sort(),
        pack: MANIFEST.extensionPack,
        dependencies: MANIFEST.extensionDependencies,
      },
      {
        proposals: ['contribRemoteHelp', 'contribViewsRemote', 'resolvers'],
        pack: undefined,
        dependencies: undefined,
      },
    );
  });

  it("names no other publisher's extension anywhere", () => {
    deepStrictEqual(/"ms-vscode(-remote)?\./u.test(TEXT), false);
  });

  it('contributes the 23 commands, all under WSL but Reveal in File Explorer under File, and the nine settings under the title WSL', () => {
    const {commands, configuration} = MANIFEST.contributes;
    deepStrictEqual(
      {
        commands: commands.length,
        categories: commands
          .map(each => `${each.command} ${String(english(each.category))}`)
          .filter(each => !each.endsWith(' WSL')),
        title: configuration.title,
        settings: Object.keys(configuration.properties).sort(),
      },
      {
        commands: 23,
        categories: ['remote-wsl.revealInExplorer File'],
        title: 'WSL',
        settings: [
          'remote.WSL.debug',
          'remote.WSL.downloadInBackground',
          'remote.WSL.experimental.scriptLessStartup',
          'remote.WSL.fileWatcher.polling',
          'remote.WSL.fileWatcher.pollingInterval',
          'remote.WSL.serverDownloadUrlTemplate',
          'remote.WSL.useShellEnvironment',
          'remote.WSL1.connectionMethod',
          'remote.WSL2.connectionMethod',
        ],
      },
    );
  });

  it('gates every menu item, view and key binding: the condition in parentheses then the stand-down key, the bare key, or hidden', () => {
    const gate = /^\(.+\) && !wsl\.standingDown$|^!wsl\.standingDown$|^false$/u;
    deepStrictEqual(
      gatedEntries()
        .filter(each => !gate.test(each.when ?? ''))
        .map(each => `${each.command ?? each.id ?? '?'}: ${each.when ?? ''}`),
      [],
    );
  });

  it('shows Show Log in the palette everywhere and in the remote indicator only in a WSL window', () => {
    const {menus} = MANIFEST.contributes;
    function showLog(menu: string): string | undefined {
      return menus[menu]?.find(each => each.command === 'remote-wsl.showLog')
        ?.when;
    }
    deepStrictEqual(
      [showLog('commandPalette'), showLog('statusBar/remoteIndicator')],
      ['!wsl.standingDown', '(remoteName == wsl) && !wsl.standingDown'],
    );
  });

  it('F-6002 AC-3 (c5655-indicator-group-manifest-part): in a WSL window the remote indicator lists Connect to WSL, then Connect to WSL using Distro..., then Show Log, by the groups of their entries, and no entry of the first two is hidden there', () => {
    const entries =
      MANIFEST.contributes.menus['statusBar/remoteIndicator'] ?? [];
    /** The place of the entry whose command is `command`: its group's name, then its number. */
    function placeOf(command: string): [string, number] {
      const group = entries.find(each => each.command === command)?.group ?? '';
      const [name = '', number = ''] = group.split('@');
      return [name, Number(number)];
    }
    const places = [
      'remote-wsl.connect',
      'remote-wsl.connectUsingDistro',
      'remote-wsl.showLog',
    ].map(placeOf);
    deepStrictEqual(
      {
        ordered: [...places].sort(
          (left, right) =>
            left[0].localeCompare(right[0]) || left[1] - right[1],
        ),
        hiddenInAWslWindow: [
          entry('remote-wsl.connect'),
          entry('remote-wsl.connectUsingDistro'),
        ].map(when => when?.includes('remoteName') === true),
      },
      {ordered: places, hiddenInAWslWindow: [false, false]},
    );
  });

  it('F-6101 AC-13, F-6202 AC-18: on a machine without WSL the remote indicator offers Connect to WSL, which a Windows desktop shows, and not the commands that need a distro, which need the WSL feature', () => {
    deepStrictEqual(
      [
        entry('remote-wsl.connect'),
        entry('remote-wsl.connectUsingDistro'),
        entry('remote-wsl.connectUsingDistroInNewWindow'),
      ],
      [
        '(((isWindows && !isWeb) || wslFeatureInstalled) && !wsl.openInNewWindow) && !wsl.standingDown',
        '((wslFeatureInstalled || wslFeatureInstalled) && !wsl.openInNewWindow) && !wsl.standingDown',
        '(wslFeatureInstalled && wsl.openInNewWindow) && !wsl.standingDown',
      ],
    );
  });

  it('declares no view-welcome content yet', () => {
    deepStrictEqual(MANIFEST.contributes.viewsWelcome, undefined);
  });

  it('inventory fidelity (F-7901 C-1): every setting, command, menu and remoteHelp matches the inventory, but for the palette clauses of the entries that are never shown', () => {
    const inventory = JSON.parse(
      readFileSync(
        path.join(ROOT, 'test', 'fixtures', 'identity-inventory.json'),
        'utf8',
      ),
    ) as InventoryFixture;
    // The reference's clause `(false) && !<gated key>` of a hidden palette entry is `false` here: nothing it is joined
    // with can make it true, so it carries no stand-down term. Every other clause is the inventory's, byte for byte.
    function writtenHere(menu: {
      menu: string;
      command: string;
      when: string;
    }): string {
      return menu.menu === 'commandPalette' &&
        menu.when === '(false) && !wsl.standingDown'
        ? 'false'
        : menu.when;
    }
    const differing = inventory.menus.filter(
      menu => writtenHere(menu) !== menu.when,
    );
    const {actual, expected} = inventoryFidelity({
      contributes: MANIFEST.contributes as unknown as Contributions,
      strings: ENGLISH_TEXTS,
      inventory: {
        ...inventory,
        menus: inventory.menus.map(menu => ({
          ...menu,
          when: writtenHere(menu),
        })),
      },
    });
    // The reference gives the two deprecated connection-method settings an empty description. An empty text cannot be a
    // string-table entry, so each is the literal empty string here and its description is not a key.
    const emptyDescriptions = [
      'remote.WSL1.connectionMethod',
      'remote.WSL2.connectionMethod',
    ];
    const settingsExpected = (
      expected as {
        settings: Array<{key: string; formIsKey: boolean; nlsValue: unknown}>;
      }
    ).settings;
    for (const setting of settingsExpected) {
      if (emptyDescriptions.includes(setting.key)) {
        setting.formIsKey = false;
        setting.nlsValue = null;
      }
    }
    deepStrictEqual(
      [actual, differing.map(menu => menu.command).sort()],
      [
        expected,
        [
          'remote-wsl.explorer.addDistro',
          'remote-wsl.explorer.connectInCurrentWindow',
          'remote-wsl.explorer.connectInNewWindow',
          'remote-wsl.explorer.deleteDistro',
          'remote-wsl.explorer.openDistroInCurrentWindow',
          'remote-wsl.explorer.openDistroInNewWindow',
          'remote-wsl.explorer.refresh',
          'remote-wsl.explorer.removeFolder',
          'remote-wsl.explorer.setDefaultDistro',
          'remote-wsl.getStarted',
          'remote-wsl.reopenFromRecommendation',
        ],
      ],
    );
  });

  it('F-6203 AC-3 (c5245-open-folder-manifest): the command remote-wsl.openFolder is titled "Open Folder in WSL..." under the category WSL, and its palette entry carries the reference’s clause whole, gated by the stand-down key (F-6001 AC-43)', () => {
    const {commands, menus} = MANIFEST.contributes;
    const command = commands.find(
      each => each.command === 'remote-wsl.openFolder',
    );
    deepStrictEqual(
      {
        title: english(command?.title ?? ''),
        category: english(command?.category ?? ''),
        when: menus.commandPalette
          ?.filter(each => each.command === 'remote-wsl.openFolder')
          .map(each => each.when),
      },
      {
        title: 'Open Folder in WSL...',
        category: 'WSL',
        when: ['(isWindows && !isWeb) && !wsl.standingDown'],
      },
    );
  });

  it('F-6304 AC-1 (c5245-script-less-setting-part): remote.WSL.experimental.scriptLessStartup is a boolean, unchecked by default, with the experimental description', () => {
    deepStrictEqual(
      {
        type: setting('remote.WSL.experimental.scriptLessStartup').type,
        default: setting('remote.WSL.experimental.scriptLessStartup').default,
        description: settingText(
          'remote.WSL.experimental.scriptLessStartup',
          'description',
        ),
      },
      {
        type: 'boolean',
        default: false,
        description:
          'If set, the WSL extension will not use a script to start the server in WSL. This is an experimental feature to allow running in distros that have interop disabled.',
      },
    );
  });

  it('F-6304 AC-2 (c5245-connection-method-hidden-part): neither connectionMethod key has a default, and both are deprecated without being shown in the Settings editor, which hides a deprecated setting until it has a value', () => {
    const keys = [
      'remote.WSL1.connectionMethod',
      'remote.WSL2.connectionMethod',
    ];
    deepStrictEqual(
      keys.map(key => ({
        type: setting(key).type,
        default: setting(key).default,
        description: setting(key).description,
        deprecated: setting(key).deprecationMessage !== undefined,
        shownInSettings: setting(key).deprecationMessageShowInSettings,
      })),
      keys.map(() => ({
        type: 'string',
        default: undefined,
        description: '',
        deprecated: true,
        shownInSettings: undefined,
      })),
    );
  });

  it('F-6304 AC-3 (c5245-connection-method-deprecation-part): each connectionMethod key carries its own deprecation message, the WSL2 text with its double space', () => {
    deepStrictEqual(
      [
        settingText('remote.WSL1.connectionMethod', 'deprecationMessage'),
        settingText('remote.WSL2.connectionMethod', 'deprecationMessage'),
      ],
      [
        "No longer used, 'wsl.exe' is now always used to forward the connection to WSL.",
        "No longer used, 'wsl.exe' is  now always used to forward the connection to WSL.",
      ],
    );
  });

  it('F-6301 AC-1 (c5245-download-in-background-setting-part): remote.WSL.downloadInBackground is a boolean, on by default, with the background-download description', () => {
    deepStrictEqual(
      {
        type: setting('remote.WSL.downloadInBackground').type,
        default: setting('remote.WSL.downloadInBackground').default,
        description: settingText(
          'remote.WSL.downloadInBackground',
          'description',
        ),
      },
      {
        type: 'boolean',
        default: true,
        description:
          'If set, the WSL extension will download the latest server build in the background. It does this for all WSL platforms that were used in the last 2 weeks.',
      },
    );
  });

  it('F-6601 AC-1 (c5245-file-watcher-settings-part): the two remote.WSL.fileWatcher settings are a boolean unchecked by default and a number defaulting to 5000, with their descriptions as the Settings editor renders them (a line break and a space render alike, remote-wsl#37 §3.2)', () => {
    function rendered(
      key: string,
      field: 'description' | 'markdownDescription',
    ) {
      const reference = MANIFEST.contributes.configuration.properties[key] as {
        description?: string;
        markdownDescription?: string;
      };
      return english(reference[field] ?? '')?.replace(/\s+/gu, ' ');
    }
    deepStrictEqual(
      {
        polling: {
          type: setting('remote.WSL.fileWatcher.polling').type,
          default: setting('remote.WSL.fileWatcher.polling').default,
          text: rendered('remote.WSL.fileWatcher.polling', 'description'),
        },
        interval: {
          type: setting('remote.WSL.fileWatcher.pollingInterval').type,
          default: setting('remote.WSL.fileWatcher.pollingInterval').default,
          text: rendered(
            'remote.WSL.fileWatcher.pollingInterval',
            'markdownDescription',
          ),
        },
      },
      {
        polling: {
          type: 'boolean',
          default: false,
          text: 'If set, polling is used for file watching inside WSL1. Polling can be CPU intensive but fixes the WSL1 issue that folders can not be renamed when watched. This option requires restart to take effect.',
        },
        interval: {
          type: 'number',
          default: 5000,
          text: 'The file watcher polling interval in ms used inside WSL1 distros if `#remote.WSL.fileWatcher.polling#` is set. This option requires restart to take effect.',
        },
      },
    );
  });

  it('F-6205 AC-15: the manifest contributes one static wsl+* formatter with label ${path}, separator /, tildify and the suffix WSL', () => {
    const [formatter] = MANIFEST.contributes.resourceLabelFormatters;
    const suffix = formatter?.formatting.workspaceSuffix ?? '';
    deepStrictEqual(
      [MANIFEST.contributes.resourceLabelFormatters, english(suffix)],
      [
        [
          {
            scheme: 'vscode-remote',
            authority: 'wsl+*',
            formatting: {
              label: '${path}',
              separator: '/',
              tildify: true,
              workspaceSuffix: '%indicator.workspaceSuffix%',
            },
          },
        ],
        'WSL',
      ],
    );
  });
});
