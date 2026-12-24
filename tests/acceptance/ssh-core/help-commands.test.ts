import {deepStrictEqual} from 'node:assert';
import {existsSync, mkdirSync, readFileSync, readdirSync} from 'node:fs';
import path from 'node:path';
import {
  appendScript,
  closeContained,
  closeWindow,
  connectedWithin,
  extensionActive,
  extensionPresent,
  inWindow,
  nextEmptyWindow,
  onHost,
  onHostAs,
  openWindow,
  recordLines,
  startInWindow,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {indicatorGroups} from '../windows/activation-support.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  activateFrameWithin,
  displayWindows,
  drive,
  windowsOf,
} from '../windows/display.ts';
import {paletteItems, runFromPalette} from '../windows/palette.ts';
import {
  resetTrustedDomains,
  trustedThrough,
} from '../windows/trusted-domains.ts';
import {
  answerDialog,
  dialogOf,
  editorGroupLabels,
  focusWindow,
  type GroupedQuickPickRow,
  harnessFocusReads,
  notifications,
  outputChannelOf,
  pageText,
  pressEscape,
  quickPickOf,
  type ShownDialog,
  statusBarText,
  waitForDialog,
} from '../windows/renderer.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The commands of the four help entries, as the extension registers them. */
const HELP_COMMANDS = {
  help: 'opensshremotes.getHelp',
  getStarted: 'opensshremotes.getStarted',
  settings: 'opensshremotes.settings',
  feedback: 'opensshremotes.provideFeedback',
} as const;

/** The extension's "Report Issue..." command: a feedback entry under AC-23's reading (athena's ruling on #5129), which the indicator menu's read names beside the help commands. */
const REPORT_ISSUE = 'opensshremotes.reportIssue';

/** The manifest of the extension under test: the help URLs the commands open, the keybindings the rows' direct invocations stand on, the command entries the palette row reads icons from, and the remote indicator menu the AC-23 row reads. */
const MANIFEST = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'packages',
      'remote-ssh',
      'package.json',
    ),
    'utf8',
  ),
) as {
  contributes: {
    remoteHelp: {documentation: string; getStarted: string; feedback: string};
    keybindings?: ReadonlyArray<{command: string}>;
    commands: Array<{
      command: string;
      title: string;
      category?: string;
      icon?: string;
    }>;
    menus?: Record<string, ReadonlyArray<{command: string}>>;
  };
};

/** The URLs of the help commands: the manifest's `remoteHelp`, which the commands open. */
const HELP_URLS = MANIFEST.contributes.remoteHelp;

/** The site every help link of the extension is on. */
const HELP_LINKS = 'https://github.com';

/** The help commands the manifest's `keybindings` names: none — a keybinding would reach a help command through the same command service as the rows' direct, parameter-free calls (athena's ruling on #5123). */
function helpCommandsNamedByKeybinding(): string[] {
  const named = MANIFEST.contributes.keybindings ?? [];
  return Object.values(HELP_COMMANDS).filter(command =>
    named.some(binding => binding.command === command),
  );
}

/** The manifest facts of `commands` that AC-1's "without icons" read holds: each command's `icon` entry, with its title and category resolved through the manifest's English strings. */
function manifestFacts(commands: readonly string[]): Array<{
  command: string;
  icon: string | undefined;
  title: string;
  category: string;
}> {
  const strings = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'packages',
        'remote-ssh',
        'package.nls.json',
      ),
      'utf8',
    ),
  ) as Record<string, string>;
  function resolved(text: string): string {
    return strings[text.slice(1, -1)] ?? text;
  }
  return commands.map(command => {
    const entry = MANIFEST.contributes.commands.find(
      each => each.command === command,
    );
    return {
      command,
      icon: entry?.icon,
      title: resolved(entry?.title ?? ''),
      category: resolved(entry?.category ?? ''),
    };
  });
}

/** The entries of a window's remote indicator menu whose labels name a help or feedback entry: AC-23's read of that menu. */
function helpIndicatorLabels(
  entries: readonly GroupedQuickPickRow[],
): string[] {
  return entries
    .map(entry => entry.label.toLowerCase())
    .filter(label =>
      /help|documentation|feedback|get started|issue/i.test(label),
    );
}

/** The help commands the manifest's `statusBar/remoteIndicator` menu names: AC-23's read of the menu's contributions, beside the windows' rendered menus. */
function indicatorMenuHelpCommands(): string[] {
  const entries =
    MANIFEST.contributes.menus?.['statusBar/remoteIndicator'] ?? [];
  const helpCommands = [
    HELP_COMMANDS.help,
    HELP_COMMANDS.getStarted,
    HELP_COMMANDS.feedback,
    REPORT_ISSUE,
  ];
  return entries
    .map(entry => entry.command)
    .filter(command => helpCommands.includes(command));
}

/** The configurations of core's link protection a help row reads (Editor limitation #5073): no domain trusted, where core asks before a help link opens, and the help domain trusted, where it does not. */
const LINK_CONFIGURATIONS = ['default', 'trusted'] as const;

/** One of `LINK_CONFIGURATIONS`. */
type LinkConfiguration = (typeof LINK_CONFIGURATIONS)[number];

/** Whether the help domain is trusted now; a row that fails in its `default` pass leaves it untrusted for `afterEach` to restore. */
let linksTrusted = true;

/** Sets `configuration` from the run's `local` window, then forgets the URLs the browser recorded so far. */
async function configured(configuration: LinkConfiguration): Promise<void> {
  if (configuration === 'default') {
    await resetTrustedDomains('local');
  } else {
    // Trusting from the prompt opens the help link itself, and that open lands after the trust is picked: the row
    // reads the URLs its own commands open, so the setup's open is waited for before the recording is forgotten.
    const recorded = openedUrls().length;
    await trustedThrough('local', 'Remote-SSH: Help', HELP_LINKS);
    await waitFor(
      'the setup link to open',
      () => openedUrls().length > recorded,
      30_000,
    );
  }
  linksTrusted = configuration === 'trusted';
  installBrowser();
}

/** In the `default` configuration, core's prompt for a link window `name` opens, answered with Open; in `trusted`, none. */
async function answeredPrompt(
  name: string,
  configuration: LinkConfiguration,
): Promise<ShownDialog | undefined> {
  if (configuration === 'trusted') {
    return undefined;
  }
  const prompt = await waitForDialog(name, 30_000);
  await answerDialog(name, 'Open');
  return prompt;
}

/** The `@ext:` filter of "Remote-SSH: Settings": the extension and its two pack companions, in pack order. */
const SETTINGS_FILTER =
  '@ext:remote-oss.remote-ssh,remote-oss.remote-ssh-edit,remote-oss.remote-explorer';

/** What the extension holds in the window's storage folder, by name. */
function storageOf(): string[] {
  return readdirSync(
    path.join(variable('HARNESS_USER_DATA'), 'User', 'globalStorage'),
  )
    .filter(name => name !== 'state.vscdb-journal')
    .sort();
}

/** What the editor holds in the user's settings file: its text, or `none` when the file is not there. */
function userSettingsText(): string {
  const file = path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'settings.json',
  );
  return existsSync(file) ? readFileSync(file, 'utf8') : 'none';
}

/** Waits `milliseconds`, for what a window does after a command that nothing tells the end of. */
async function settle(milliseconds: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** The failing new window's entries: the dialog, then the pick of actions, both dismissed. */
function failureEntries(window: string) {
  return [
    {
      surface: 'failureDialog',
      match: 'Could not establish connection',
      answer: 'dismiss',
      window,
    },
    {
      surface: 'mitigationPick',
      match: 'Pick an action',
      answer: 'dismiss',
      window,
    },
  ] as const;
}

/** The programs a host would open a URL with; each records its arguments on the host when run. */
const HOST_OPENERS = [
  'xdg-open',
  'sensible-browser',
  'x-www-browser',
  'www-browser',
];

/** Where the host's recording openers write what they were asked to open. */
const HOST_OPENS = '/tmp/c2486-host-opens';

/** The window kinds the help rows read: an empty window, a local folder window, a connected and a disconnected SSH window. */
type HelpWindowKind = 'empty' | 'folder' | 'ssh' | 'disconnected';

/** Opens a window of `kind` for the pass `label` and gives its name. */
async function helpWindow(
  kind: HelpWindowKind,
  label: string,
): Promise<string> {
  if (kind === 'empty') {
    return nextEmptyWindow(() =>
      inWindow('local', 'workbench.action.newWindow'),
    );
  }
  if (kind === 'folder') {
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), label);
    mkdirSync(runDir, {recursive: true});
    return openFolderWindow(runDir);
  }
  if (kind === 'ssh') {
    await openWindow('harness', label);
    await connectedWithin(label, 120_000);
    return label;
  }
  appendScript(failureEntries(label));
  await openWindow('refused', label);
  await waitFor(
    'the dismissed failure',
    () => recordLines('mitigationPick', label).length > 0,
    120_000,
  );
  return label;
}

describe('the help commands of Remote - SSH (card #2486)', function () {
  this.timeout(600_000);

  before(async () => {
    // One renderer call to the run's `local` window, so that an empty window opened later is not ambiguous with it.
    await statusBarText('local', 'status.host').catch(() => '');
    // The help links' domain is trusted, so core's link prompt (Editor limitation #5073) does not stand in the rows' way.
    await trustedThrough('local', 'Remote-SSH: Help', HELP_LINKS);
  });

  after(async () => {
    await resetTrustedDomains('local');
  });

  afterEach(async () => {
    if (!linksTrusted) {
      await configured('trusted');
    }
  });

  it('F-2004 AC-1 (c2486-listed): in an empty, a local folder and an SSH window, the palette lists Help and Settings, and the manifest commands of the four help entries carry no icon', async () => {
    await closeAllButLocal();
    const empty = await nextEmptyWindow(() =>
      inWindow('local', 'workbench.action.newWindow'),
    );
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-listed');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    const sshWindow = 'c2486-listed-ssh';
    try {
      await openWindow('harness', sshWindow);
      await connectedWithin(sshWindow, 120_000);
      const [emptyItems, folderItems, sshItems] = [
        await paletteItems(empty, 'Remote-SSH:'),
        await paletteItems(folder, 'Remote-SSH:'),
        await paletteItems(sshWindow, 'Remote-SSH:'),
      ];
      const facts = manifestFacts(Object.values(HELP_COMMANDS));
      deepStrictEqual(
        [
          emptyItems.includes('Remote-SSH: Help'),
          emptyItems.includes('Remote-SSH: Settings'),
          folderItems.includes('Remote-SSH: Help'),
          folderItems.includes('Remote-SSH: Settings'),
          sshItems.includes('Remote-SSH: Help'),
          sshItems.includes('Remote-SSH: Settings'),
          facts
            .filter(fact => fact.icon !== undefined)
            .map(fact => fact.command),
          facts
            .filter(fact => fact.title.includes('$('))
            .map(fact => fact.command),
          facts
            .filter(fact => fact.category.includes('$('))
            .map(fact => fact.command),
        ],
        [true, true, true, true, true, true, [], [], []],
      );
    } finally {
      await closeWindow(empty);
      await closeWindow(folder);
      await closeWindow(sshWindow);
    }
  });

  it('F-2004 AC-2 (c2486-local): in an empty and a local folder window, Get Started is listed and Provide Feedback is not', async () => {
    await closeAllButLocal();
    const empty = await nextEmptyWindow(() =>
      inWindow('local', 'workbench.action.newWindow'),
    );
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-local');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    try {
      const [emptyItems, folderItems] = [
        await paletteItems(empty, 'Remote-SSH:'),
        await paletteItems(folder, 'Remote-SSH:'),
      ];
      deepStrictEqual(
        [
          emptyItems.includes('Remote-SSH: Get Started with SSH'),
          emptyItems.includes('Remote-SSH: Provide Feedback'),
          folderItems.includes('Remote-SSH: Get Started with SSH'),
          folderItems.includes('Remote-SSH: Provide Feedback'),
        ],
        [true, false, true, false],
      );
    } finally {
      await closeWindow(empty);
      await closeWindow(folder);
    }
  });

  it('F-2004 AC-3 (c2486-connected): in a connected SSH window, Provide Feedback is listed and Get Started is not', async () => {
    const window = 'c2486-connected';
    await openWindow('harness', window);
    await connectedWithin(window, 120_000);
    const items = await paletteItems(window, 'Remote-SSH:');
    deepStrictEqual(
      [
        items.includes('Remote-SSH: Provide Feedback'),
        items.includes('Remote-SSH: Get Started with SSH'),
      ],
      [true, false],
    );
  });

  it('F-2004 AC-4 (c2486-disconnected): in a disconnected SSH window, both Get Started and Provide Feedback are listed', async () => {
    appendScript(failureEntries('c2486-down'));
    await openWindow('refused', 'c2486-down');
    await waitFor(
      'the dismissed failure',
      () => recordLines('mitigationPick', 'c2486-down').length > 0,
      120_000,
    );
    const items = await paletteItems('c2486-down', 'Remote-SSH:');
    deepStrictEqual(
      [
        items.includes('Remote-SSH: Get Started with SSH'),
        items.includes('Remote-SSH: Provide Feedback'),
        items.includes('Remote-SSH: Help'),
        items.includes('Remote-SSH: Settings'),
      ],
      [true, true, true, true],
    );
  });

  it('F-2004 AC-5 (c2486-help): in an empty, a local folder and an SSH window, Help hands the documentation URL to the browser once and shows no notification, dialog, quick pick or editor, whether core asks first (default, #5073) or the domain is trusted', async () => {
    for (const kind of ['empty', 'folder', 'ssh'] as const) {
      for (const configuration of LINK_CONFIGURATIONS) {
        await configured(configuration);
        const window = await helpWindow(
          kind,
          `c2486-help-${kind}-${configuration}`,
        );
        try {
          await settle(2_000);
          await inWindow(window, 'acceptance.agent.state');
          const before = await windowState(window);
          const beforeLabels = await editorGroupLabels(window);
          await runFromPalette(window, 'Remote-SSH: Help');
          const prompt = await answeredPrompt(window, configuration);
          await waitFor(
            'the URLs to be opened',
            () => openedUrls().length === 1,
            30_000,
          );
          await settle(3_000);
          await inWindow(window, 'acceptance.agent.state');
          const after = await windowState(window);
          const afterLabels = await editorGroupLabels(window);
          deepStrictEqual(
            [
              openedUrls(),
              [
                prompt?.message.endsWith('to open the external website?'),
                prompt?.details,
              ],
              (await notifications(window)).length,
              (await dialogOf(window)) === undefined,
              (await quickPickOf(window)) === undefined,
              JSON.stringify(after.activeTab) ===
                JSON.stringify(before.activeTab),
              JSON.stringify(afterLabels) === JSON.stringify(beforeLabels),
            ],
            [
              [HELP_URLS.documentation],
              configuration === 'default'
                ? [true, HELP_URLS.documentation]
                : [undefined, undefined],
              0,
              true,
              true,
              true,
              true,
            ],
          );
        } finally {
          await closeWindow(window);
        }
      }
    }
  });

  it('F-2004 AC-6 (c2486-getstarted): in an empty, a local folder and a disconnected SSH window, Get Started opens the getting-started URL externally and no walkthrough or editor, whether core asks first (default, #5073) or the domain is trusted', async () => {
    for (const kind of ['empty', 'folder', 'disconnected'] as const) {
      for (const configuration of LINK_CONFIGURATIONS) {
        await configured(configuration);
        const window = await helpWindow(
          kind,
          `c2486-getstarted-${kind}-${configuration}`,
        );
        try {
          // The refused connect's failure notification blocks the palette's run: dismiss it before the command, and read the tab state only after it.
          if (kind === 'disconnected') {
            await pressEscape(window);
          }
          await settle(2_000);
          await inWindow(window, 'acceptance.agent.state');
          const before = await windowState(window);
          const beforeLabels = await editorGroupLabels(window);
          await runFromPalette(window, 'Remote-SSH: Get Started with SSH');
          const prompt = await answeredPrompt(window, configuration);
          await waitFor(
            'the URLs to be opened',
            () => openedUrls().length === 1,
            30_000,
          );
          await settle(3_000);
          await inWindow(window, 'acceptance.agent.state');
          const after = await windowState(window);
          const afterLabels = await editorGroupLabels(window);
          deepStrictEqual(
            [
              JSON.stringify(after.activeTab) ===
                JSON.stringify(before.activeTab),
              !after.activeTab?.uri.startsWith('walkthrough:'),
              openedUrls(),
              [
                prompt?.message.endsWith('to open the external website?'),
                prompt?.details,
              ],
              JSON.stringify(afterLabels) === JSON.stringify(beforeLabels),
            ],
            [
              true,
              true,
              [HELP_URLS.getStarted],
              configuration === 'default'
                ? [true, HELP_URLS.getStarted]
                : [undefined, undefined],
              true,
            ],
            `the tab before was ${JSON.stringify(before.activeTab)}, after ${JSON.stringify(
              after.activeTab,
            )}; the page now reads ${JSON.stringify(
              (await pageText(window)).slice(0, 400),
            )}`,
          );
        } finally {
          await closeWindow(window);
        }
      }
    }
  });

  it('F-2004 AC-7 (c2486-feedback): in an SSH window, Provide Feedback opens the feedback URL on the client and runs no opener on the SSH host, whether core asks first (default, #5073) or the domain is trusted', async () => {
    const openerFiles = HOST_OPENERS.map(name => `/usr/local/bin/${name}`).join(
      ' ',
    );
    // The recording openers: each records its arguments on the host, so a host's silence is asserted, not inferred.
    await onHostAs(
      'root',
      'sh',
      '-c',
      `set -e
for name in ${HOST_OPENERS.join(' ')}; do
  file=/usr/local/bin/$name
  if [ -e "$file" ] || [ -L "$file" ]; then
    echo "the host already has $file; the row must not overwrite a host program" >&2
    exit 1
  fi
done
for name in ${HOST_OPENERS.join(' ')}; do
  printf '#!/bin/sh\\necho "$0 $*" >> ${HOST_OPENS}\\n' > "/usr/local/bin/$name"
  chmod 755 "/usr/local/bin/$name"
done
rm -f ${HOST_OPENS}`,
    );
    try {
      for (const configuration of LINK_CONFIGURATIONS) {
        await configured(configuration);
        const window = await helpWindow(
          'ssh',
          `c2486-feedback-${configuration}`,
        );
        try {
          await runFromPalette(window, 'Remote-SSH: Provide Feedback');
          const prompt = await answeredPrompt(window, configuration);
          await waitFor(
            'the URLs to be opened',
            () => openedUrls().length === 1,
            30_000,
          );
          await settle(3_000);
          deepStrictEqual(
            [
              openedUrls(),
              [
                prompt?.message.endsWith('to open the external website?'),
                prompt?.details,
              ],
              (await notifications(window)).length,
              (await dialogOf(window)) === undefined,
              (
                await onHost(
                  'sh',
                  '-c',
                  `cat ${HOST_OPENS} 2>/dev/null || true`,
                )
              ).trim(),
            ],
            [
              [HELP_URLS.feedback],
              configuration === 'default'
                ? [true, HELP_URLS.feedback]
                : [undefined, undefined],
              0,
              true,
              '',
            ],
          );
        } finally {
          await closeWindow(window);
        }
      }
    } finally {
      await onHostAs('root', 'sh', '-c', `rm -f ${openerFiles} ${HOST_OPENS}`);
    }
  });

  it('F-2004 AC-9 (c2486-settings-filter-part): in a local folder window, Settings opens the extension and companion filter', async () => {
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-filter');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    try {
      await inWindow(folder, HELP_COMMANDS.settings);
      await waitFor(
        'the settings filter',
        async () => (await pageText(folder)).includes(SETTINGS_FILTER),
        30_000,
      );
      deepStrictEqual((await pageText(folder)).includes(SETTINGS_FILTER), true);
    } finally {
      await closeWindow(folder);
    }
  });

  it('F-2004 AC-11 (c2486-settings-reuse-part): a Settings editor with another query is reused, its query replaced by the filter', async () => {
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-reuse');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    try {
      await inWindow(
        folder,
        'workbench.action.openSettings',
        'editor.fontSize',
      );
      await waitFor(
        'the first query',
        async () => (await pageText(folder)).includes('editor.fontSize'),
        30_000,
      );
      await inWindow(folder, HELP_COMMANDS.settings);
      await waitFor(
        'the replaced query',
        async () => (await pageText(folder)).includes(SETTINGS_FILTER),
        30_000,
      );
      const text = await pageText(folder);
      deepStrictEqual(
        [text.includes(SETTINGS_FILTER), text.includes('editor.fontSize')],
        [true, false],
      );
    } finally {
      await closeWindow(folder);
    }
  });

  it('F-2004 AC-12 (c2486-no-companion): with no Remote Explorer companion, the filter still names all three ids and the settings found are only those of the extension', async () => {
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-companion');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    try {
      // The launch installs no Remote Explorer companion; the row asserts the given with the then.
      const companion = await extensionPresent(
        folder,
        'remote-oss.remote-explorer',
      );
      await inWindow(folder, HELP_COMMANDS.settings);
      await waitFor(
        'the settings filter',
        async () => (await pageText(folder)).includes(SETTINGS_FILTER),
        30_000,
      );
      const text = await pageText(folder);
      // The results render the setting's label (its key's last segment, spaced) rather than its key, so the row reads
      // the label once the editor is in front; the label is not in the search box, so it can only be in the results.
      deepStrictEqual(
        [
          !companion,
          text.includes(SETTINGS_FILTER),
          text.includes('Connect Timeout'),
          text.includes('Remote Explorer'),
        ],
        [true, true, true, false],
        `the page held: ${JSON.stringify(text)}`,
      );
    } finally {
      await closeWindow(folder);
    }
  });

  it('F-2004 AC-16 (c2486-keybinding-part): the palette-hidden invocations write no setting or file and leave the window usable', async () => {
    const runDir = path.join(
      variable('HARNESS_RUN_FOLDER'),
      'c2486-keybinding',
    );
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    try {
      const settingsBefore = userSettingsText();
      const storageBefore = storageOf();
      await inWindow(folder, 'acceptance.agent.state');
      const state = await windowState(folder);
      // The manifest holds no keybinding, so the command is invoked directly, as the keybinding would invoke it.
      await startInWindow(folder, HELP_COMMANDS.feedback);
      await settle(3_000);
      deepStrictEqual(
        [
          userSettingsText() === settingsBefore,
          storageOf().join('\n') === storageBefore.join('\n'),
          state.remoteName === null && state.remoteAuthority === null,
          (await dialogOf(folder)) === undefined,
          (await notifications(folder)).length === 0,
        ],
        [true, true, true, true, true],
      );
    } finally {
      // The command's external open never settles in the run's editor, so the agent is busy and the close ends its host.
      await closeContained(folder, pressEscape, 30_000);
    }
  });

  it('F-2004 AC-17 (c2486-settings-disconnected): in a disconnected SSH window, Settings leaves the window usable and shows no message of the extension', async () => {
    const window = 'c2486-down-settings';
    appendScript(failureEntries(window));
    try {
      await openWindow('refused', window);
      await waitFor(
        'the dismissed failure',
        () => recordLines('mitigationPick', window).length > 0,
        120_000,
      );
      // What the window shows before the command, read first: the refused connect's own toasts and dialog,
      // which the criterion accepts (core's editor error).
      const toastsBefore = await notifications(window);
      const dialogBefore = await dialogOf(window);
      await inWindow(window, HELP_COMMANDS.settings);
      await settle(3_000);
      const items = await paletteItems(window, 'Remote-SSH:');
      // The command may add nothing: no toast it did not already show, the dialog it showed before (or none),
      // and the four commands still listed (6.1 step 1); core's own entries may join them.
      deepStrictEqual(
        [
          (await notifications(window)).every(toast =>
            toastsBefore.includes(toast),
          ),
          JSON.stringify(await dialogOf(window)) ===
            JSON.stringify(dialogBefore),
          [
            'Remote-SSH: Help',
            'Remote-SSH: Settings',
            'Remote-SSH: Get Started with SSH',
            'Remote-SSH: Provide Feedback',
          ].every(command => items.includes(command)),
        ],
        [true, true, true],
        `the toasts before: ${JSON.stringify(toastsBefore)}, the toasts after: ${JSON.stringify(await notifications(window))}, the palette found: ${JSON.stringify(items)}`,
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });

  it('F-2004 AC-19 (c2486-first-help): a first Help run activates the extension and reveals no output panel, and the documentation URL opens on that first run, whether core asks first (default, #5073) or the domain is trusted', async () => {
    for (const configuration of LINK_CONFIGURATIONS) {
      await configured(configuration);
      await closeAllButLocal();
      const empty = await nextEmptyWindow(() =>
        inWindow('local', 'workbench.action.newWindow'),
      );
      try {
        await runFromPalette(empty, 'Remote-SSH: Help');
        const prompt = await answeredPrompt(empty, configuration);
        await waitFor(
          'the activation',
          async () => await extensionActive(empty, 'remote-oss.remote-ssh'),
          30_000,
        );
        await waitFor(
          'the URLs to be opened',
          () => openedUrls().length === 1,
          30_000,
        );
        const urls = openedUrls();
        await inWindow(empty, 'acceptance.agent.state');
        const lastState = windowEvents(empty)
          .filter(each => each.event === 'state')
          .at(-1);
        deepStrictEqual(
          [
            await extensionActive(empty, 'remote-oss.remote-ssh'),
            await outputChannelOf(empty),
            lastState?.visibleOutputChannel ?? null,
            urls,
            [
              prompt?.message.endsWith('to open the external website?'),
              prompt?.details,
            ],
          ],
          [
            true,
            undefined,
            null,
            [HELP_URLS.documentation],
            configuration === 'default'
              ? [true, HELP_URLS.documentation]
              : [undefined, undefined],
          ],
          `the panel shows: ${JSON.stringify(await outputChannelOf(empty))}, the toasts: ${JSON.stringify(await notifications(empty))}`,
        );
      } finally {
        await closeWindow(empty);
      }
    }
  });

  it('F-2004 AC-21 (c2486-no-writes-part): each of the four commands writes nothing to settings, state or the global-storage folder', async () => {
    const settingsBefore = userSettingsText();
    const storageBefore = storageOf();
    for (const [name, command] of [
      ['c2486-no-writes-help', HELP_COMMANDS.help],
      ['c2486-no-writes-getstarted', HELP_COMMANDS.getStarted],
      ['c2486-no-writes-settings', HELP_COMMANDS.settings],
      ['c2486-no-writes-feedback', HELP_COMMANDS.feedback],
    ] as const) {
      const runDir = path.join(variable('HARNESS_RUN_FOLDER'), name);
      mkdirSync(runDir, {recursive: true});
      const window = await openFolderWindow(runDir);
      try {
        // A URL command's open never settles in the run's editor, so it starts and is left; the settings editor answers.
        if (command === HELP_COMMANDS.settings) {
          await inWindow(window, command);
        } else {
          await startInWindow(window, command);
        }
        await settle(3_000);
      } finally {
        await closeContained(window, pressEscape, 30_000);
      }
    }
    deepStrictEqual(
      [
        userSettingsText() === settingsBefore,
        storageOf().join('\n') === storageBefore.join('\n'),
      ],
      [true, true],
    );
  });

  it('F-2004 AC-23 (c2486-indicator): the remote indicator menus of a local folder window and a connected SSH window hold no help, documentation or feedback entry', async () => {
    const runDir = path.join(variable('HARNESS_RUN_FOLDER'), 'c2486-indicator');
    mkdirSync(runDir, {recursive: true});
    const folder = await openFolderWindow(runDir);
    const sshWindow = 'c2486-indicator-ssh';
    try {
      await openWindow('harness', sshWindow);
      await connectedWithin(sshWindow, 120_000);
      const [folderRows, sshRows] = [
        await indicatorGroups(folder),
        await indicatorGroups(sshWindow),
      ];
      deepStrictEqual(
        [
          helpIndicatorLabels(folderRows),
          helpIndicatorLabels(sshRows),
          indicatorMenuHelpCommands(),
        ],
        [[], [], []],
      );
    } finally {
      await closeWindow(folder);
      await closeWindow(sshWindow);
    }
  });

  it('F-2004 AC-25 (c2486-companion-less): with no companion, the help commands run with no notification, and each opens its URL, whether core asks first (default, #5073) or the domain is trusted', async () => {
    for (const configuration of LINK_CONFIGURATIONS) {
      await configured(configuration);
      const runDir = path.join(
        variable('HARNESS_RUN_FOLDER'),
        `c2486-companion-less-${configuration}`,
      );
      mkdirSync(runDir, {recursive: true});
      const folder = await openFolderWindow(runDir);
      try {
        // The launch installs no Remote Explorer companion; the row asserts the given with the then.
        const companion = await extensionPresent(
          folder,
          'remote-oss.remote-explorer',
        );
        await focusWindow(folder);
        // The display's windows at the row's two instants, so the row's readout says what the display held around Help:
        const before = await displayWindows();
        await runFromPalette(folder, 'Remote-SSH: Help');
        const helpPrompt = await answeredPrompt(folder, configuration);
        const after = await displayWindows();
        process.stderr.write(
          `the display's windows before Help ${windowsOf(before)}, and after Help ${windowsOf(after)}\n`,
        );
        await focusWindow(folder, {
          ...harnessFocusReads(),
          // The manager may refuse the frame while another window holds the display's focus, Help's external open or a window the display already holds: the grab raises the frame, asks the activation, and asks it again by focus. Windows has no display to grab, and the reads bring the page to front there (athena's ruling on #5197, Q8).
          ...(process.platform === 'linux'
            ? {activate: (name: string) => activateFrameWithin(name, drive)}
            : {}),
          windowInstants: () =>
            Promise.resolve([
              {label: 'before Help', windows: before},
              {label: 'after Help', windows: after},
            ]),
        });
        await runFromPalette(folder, 'Remote-SSH: Get Started with SSH');
        const getStartedPrompt = await answeredPrompt(folder, configuration);
        // The command the palette hides: invoked as the window's own command, whose open never settles in the run's editor.
        await startInWindow(folder, HELP_COMMANDS.feedback);
        const feedbackPrompt = await answeredPrompt(folder, configuration);
        await settle(3_000);
        await waitFor(
          'the URLs to be opened',
          () => openedUrls().length === 3,
          30_000,
        );
        const urls = openedUrls();
        deepStrictEqual(
          [
            !companion,
            helpCommandsNamedByKeybinding(),
            (await notifications(folder)).length === 0,
            urls,
            [
              [
                helpPrompt?.message.endsWith('to open the external website?'),
                helpPrompt?.details,
              ],
              [
                getStartedPrompt?.message.endsWith(
                  'to open the external website?',
                ),
                getStartedPrompt?.details,
              ],
              [
                feedbackPrompt?.message.endsWith(
                  'to open the external website?',
                ),
                feedbackPrompt?.details,
              ],
            ],
          ],
          [
            true,
            [],
            true,
            [HELP_URLS.documentation, HELP_URLS.getStarted, HELP_URLS.feedback],
            configuration === 'default'
              ? [
                  [true, HELP_URLS.documentation],
                  [true, HELP_URLS.getStarted],
                  [true, HELP_URLS.feedback],
                ]
              : [
                  [undefined, undefined],
                  [undefined, undefined],
                  [undefined, undefined],
                ],
          ],
        );
      } finally {
        await closeContained(folder, pressEscape, 30_000);
      }
    }
  });
});
