import {deepStrictEqual} from 'node:assert';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';

/** A contribution entry that may carry a `when` clause. */
interface Gated {
  readonly command?: string;
  readonly group?: string;
  readonly when?: string;
}

interface Command {
  readonly command: string;
  readonly title: string;
  readonly category: string;
}

interface Configuration {
  readonly title: string;
  readonly properties: Record<string, unknown>;
}

interface Contributes {
  readonly commands: readonly Command[];
  readonly configuration: Configuration;
  readonly menus: Record<string, readonly Gated[]>;
  readonly viewsWelcome?: unknown;
  readonly webOpener?: unknown;
}

interface Manifest {
  readonly name: string;
  readonly publisher: string;
  readonly displayName: string;
  readonly description: string;
  readonly version: string;
  readonly icon: string;
  readonly galleryBanner?: {readonly color: string; readonly theme: string};
  readonly license: string;
  readonly repository?: string | {readonly url: string};
  readonly bugs?: string | {readonly url: string};
  readonly homepage?: string;
  readonly engines: {readonly vscode: string};
  readonly categories: readonly string[];
  readonly main: string;
  readonly l10n: string;
  readonly extensionKind: readonly string[];
  readonly capabilities: unknown;
  readonly enabledApiProposals: readonly string[];
  readonly extensionPack?: readonly string[];
  readonly extensionDependencies?: readonly string[];
  readonly activationEvents: readonly string[];
  readonly browser?: string;
  readonly aiKey?: string;
  readonly contributes: Contributes;
}

const ROOT = path.join(import.meta.dirname, '..', '..');

/** A JSON file of the package, as text. */
function textOf(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8');
}

const MANIFEST = JSON.parse(textOf('package.json')) as Manifest;
const ENGLISH_TEXTS = JSON.parse(textOf('package.nls.json')) as Readonly<
  Record<string, string>
>;

/** The text a `%key%` reference reads in English. */
function english(reference: string): string | undefined {
  return ENGLISH_TEXTS[reference.replace(/^%|%$/gu, '')];
}

/** Every file of the package's source, as text. */
function sourceTexts(): string[] {
  const sourceFolder = path.join(ROOT, 'src');
  const names = readdirSync(sourceFolder, {recursive: true}).map(String);
  return names
    .filter(name => name.endsWith('.ts'))
    .map(name => readFileSync(path.join(sourceFolder, name), 'utf8'));
}

describe('the Remote - Tunnels manifest (tunnels.package)', () => {
  it('declares the identity, the floor, the kind, the capabilities and the entries', () => {
    deepStrictEqual(
      {
        id: `${MANIFEST.publisher}.${MANIFEST.name}`,
        displayName: MANIFEST.displayName,
        description: english(MANIFEST.description),
        version: MANIFEST.version,
        icon: MANIFEST.icon,
        banner: MANIFEST.galleryBanner,
        categories: MANIFEST.categories,
        license: MANIFEST.license,
        repository: MANIFEST.repository,
        bugs: MANIFEST.bugs,
        homepage: MANIFEST.homepage,
        engines: MANIFEST.engines.vscode,
        main: MANIFEST.main,
        l10n: MANIFEST.l10n,
        extensionKind: MANIFEST.extensionKind,
        capabilities: MANIFEST.capabilities,
      },
      {
        id: 'remote-oss.remote-server',
        displayName: 'Remote - Tunnels',
        description:
          "Connect to a machine through a tunnel of the project's relay.",
        version: '0.0.0',
        icon: 'icon.png',
        banner: {color: '#4A5868', theme: 'dark'},
        categories: ['Other'],
        license: 'MIT',
        repository: 'https://github.com/remote-oss/remote-server',
        bugs: 'https://github.com/remote-oss/remote-server/issues',
        homepage: undefined,
        engines: '^1.125.0',
        main: './dist/extension.js',
        l10n: './l10n',
        extensionKind: ['ui'],
        capabilities: {untrustedWorkspaces: {supported: true}},
      },
    );
  });

  it('declares exactly the ten activation events, in order', () => {
    deepStrictEqual(MANIFEST.activationEvents, [
      'onResolveRemoteAuthority:tunnel',
      'onCommand:remote-tunnels.isConnectedToRemote',
      'onCommand:remote-tunnels.connectNewWindowToTunnel',
      'onCommand:remote-tunnels.internal.isAuthenticated',
      'onCommand:remote-tunnels.internal.getTunnelsList',
      'onCommand:remote-tunnels.internal.getActiveRemote',
      'onCommand:remote-tunnels.internal.getFoldersHistory',
      'onCommand:remote-tunnels.internal.connectToRemote',
      'onCommand:remote-tunnels.internal.deleteFolderFromHistory',
      'onCommand:remote-tunnels.internal.unregisterTunnel',
    ]);
  });

  it('F-5902 AC-33: the nine companion ids are activation events, and none is a contributed command or in any menu', () => {
    const nine = [
      'remote-tunnels.isConnectedToRemote',
      'remote-tunnels.connectNewWindowToTunnel',
      'remote-tunnels.internal.isAuthenticated',
      'remote-tunnels.internal.getTunnelsList',
      'remote-tunnels.internal.getActiveRemote',
      'remote-tunnels.internal.getFoldersHistory',
      'remote-tunnels.internal.connectToRemote',
      'remote-tunnels.internal.deleteFolderFromHistory',
      'remote-tunnels.internal.unregisterTunnel',
    ];
    const menuCommands = Object.values(MANIFEST.contributes.menus)
      .flat()
      .map(entry => entry.command);
    deepStrictEqual(
      {
        events: nine.map(companion =>
          MANIFEST.activationEvents.includes(`onCommand:${companion}`),
        ),
        commands: nine.filter(companion =>
          MANIFEST.contributes.commands.some(
            entry => entry.command === companion,
          ),
        ),
        menus: nine.filter(companion => menuCommands.includes(companion)),
      },
      {events: nine.map(() => true), commands: [], menus: []},
    );
  });

  it("enables exactly the resolvers proposal, packs the family's Remote Explorer and names no other extension", () => {
    deepStrictEqual(
      {
        proposals: MANIFEST.enabledApiProposals,
        pack: MANIFEST.extensionPack,
        dependencies: MANIFEST.extensionDependencies,
      },
      {
        proposals: ['resolvers'],
        pack: ['remote-oss.remote-explorer'],
        dependencies: undefined,
      },
    );
  });

  it('contributes the seven commands, each under the category Remote-Tunnels with its kept title, and the three settings under the title Remote - Tunnels', () => {
    const {commands, configuration} = MANIFEST.contributes;
    deepStrictEqual(
      {
        commands: commands.map(each => [
          each.command,
          english(each.category),
          english(each.title),
        ]),
        title: english(configuration.title),
        settings: Object.keys(configuration.properties).sort(),
      },
      {
        commands: [
          [
            'remote-tunnels.connectCurrentWindowToTunnel',
            'Remote-Tunnels',
            'Connect to Tunnel...',
          ],
          [
            'remote-tunnels.getStarted',
            'Remote-Tunnels',
            'Get Started with Tunnels',
          ],
          ['remote-tunnels.reportIssue', 'Remote-Tunnels', 'Report Issue...'],
          ['remote-tunnels.settings', 'Remote-Tunnels', 'Settings'],
          [
            'remote-tunnels.openOnDesktop',
            'Remote-Tunnels',
            'Continue Working in VS Code Desktop',
          ],
          [
            'remote-tunnels.showUsageLimits',
            'Remote-Tunnels',
            'Show Usage Limits',
          ],
          [
            'remote-tunnels.signIntoTunnelWithDifferentAccount',
            'Remote-Tunnels',
            'Sign in to Tunnel with a Different Account',
          ],
        ],
        title: 'Remote - Tunnels',
        settings: [
          'remote.tunnels.alwaysUpdateCLI',
          'remote.tunnels.defaultExtensions',
          'remote.tunnels.tunnelCredentialCommand',
        ],
      },
    );
  });

  it("keeps the three settings' schemas: the array with its default and machine scope, the enum with application scope, the empty one", () => {
    const {properties} = MANIFEST.contributes.configuration;
    deepStrictEqual(
      {
        defaultExtensions: properties['remote.tunnels.defaultExtensions'],
        alwaysUpdateCLI: properties['remote.tunnels.alwaysUpdateCLI'],
        credential: properties['remote.tunnels.tunnelCredentialCommand'],
      },
      {
        defaultExtensions: {
          description: '%settings.defaultExtensions.description%',
          type: 'array',
          items: {type: 'string'},
          default: [],
          scope: 'machine',
        },
        alwaysUpdateCLI: {
          description: '%settings.alwaysUpdateCLI.description%',
          enum: [true, false, 'never'],
          scope: 'application',
        },
        credential: {},
      },
    );
  });

  it('gates every menu entry with the stand-down key, conjoined to its clause or bare', () => {
    const gate =
      /^(.+) && !remote-tunnels\.standingDown$|^!remote-tunnels\.standingDown$/u;
    const entries = Object.values(MANIFEST.contributes.menus).flat();
    deepStrictEqual(
      entries
        .filter(each => !gate.test(each.when ?? ''))
        .map(each => `${each.command ?? ''}: ${each.when ?? ''}`),
      [],
    );
  });

  it('shows the two palette entries and the two remote indicator entries with their kept clauses, groups and menus', () => {
    const {menus} = MANIFEST.contributes;
    function entry(menu: string, command: string): Gated | undefined {
      return menus[menu]?.find(each => each.command === command);
    }
    deepStrictEqual(
      {
        paletteConnect: entry(
          'commandPalette',
          'remote-tunnels.connectCurrentWindowToTunnel',
        ),
        paletteDesktop: entry('commandPalette', 'remote-tunnels.openOnDesktop'),
        barConnect: entry(
          'statusBar/remoteIndicator',
          'remote-tunnels.connectCurrentWindowToTunnel',
        ),
        barDesktop: entry(
          'statusBar/remoteIndicator',
          'remote-tunnels.openOnDesktop',
        ),
        menus: Object.keys(menus).sort(),
      },
      {
        paletteConnect: {
          command: 'remote-tunnels.connectCurrentWindowToTunnel',
          when: '!remote-tunnels.standingDown',
        },
        paletteDesktop: {
          command: 'remote-tunnels.openOnDesktop',
          when: 'remoteName == tunnel && isWeb && workspaceFolderCount != 0 && !remote-tunnels.standingDown',
        },
        barConnect: {
          command: 'remote-tunnels.connectCurrentWindowToTunnel',
          group: 'remote_10_tunnel_0_local@1',
          when: '!remote-tunnels.standingDown',
        },
        barDesktop: {
          command: 'remote-tunnels.openOnDesktop',
          group: 'remote_10_tunnel_0_remote@1',
          when: 'remoteName == tunnel && isWeb && workspaceFolderCount != 0 && !remote-tunnels.standingDown',
        },
        menus: ['commandPalette', 'statusBar/remoteIndicator'],
      },
    );
  });

  it('declares no web entry, no welcome, no telemetry surface and no other publisher in the manifest or the source', () => {
    deepStrictEqual(
      {
        browser: MANIFEST.browser,
        aiKey: MANIFEST.aiKey,
        webOpener: MANIFEST.contributes.webOpener,
        viewsWelcome: MANIFEST.contributes.viewsWelcome,
        microsoftId: /"ms-vscode(-remote)?\./u.test(textOf('package.json')),
        telemetryDependency: Object.values(
          (
            JSON.parse(textOf('package.json')) as {
              dependencies?: Record<string, string>;
            }
          ).dependencies ?? {},
        ).some(name => name.toLowerCase().includes('telemetry')),
        telemetrySource: sourceTexts().some(text =>
          text.includes('createTelemetryLogger'),
        ),
        telemetryFile: existsSync(path.join(ROOT, 'telemetry.json')),
      },
      {
        browser: undefined,
        aiKey: undefined,
        webOpener: undefined,
        viewsWelcome: undefined,
        microsoftId: false,
        telemetryDependency: false,
        telemetrySource: false,
        telemetryFile: false,
      },
    );
  });
});
