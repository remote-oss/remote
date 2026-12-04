/**
 * @fileoverview The activation of Remote - SSH by the other triggers (F-2001 AC-13, AC-15, AC-17, AC-20, card #3869):
 * the remote authority, the extension's place once a window is connected, a link to the extension, and the kind a user
 * forces on it. Each row opens windows of its own and reads the extension host's log of the window it opened.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  sshActivations,
  SSH_EXTENSION,
  windowWithLog,
} from '../windows/activation-support.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connected,
  connectedWithin,
  editorLogsFolder,
  extensionActive,
  inWindow,
  onHost,
  openLink,
  openWindow,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {freshHost} from '../windows/maintenance.ts';
import {
  answerDialog,
  dialogOf,
  extensionsViewSections,
  notifications,
  quickPickOf,
  waitForDialog,
} from '../windows/renderer.ts';

/** The extension's name in the Extensions view. */
const DISPLAY_NAME = 'Remote - SSH';

/** The server's extension folder on the host. */
const SERVER_EXTENSIONS = '/home/harness/.vscodium-server-insiders/extensions';

/** The editor's question before an extension handles a link. */
const EDITOR_QUESTION = "Allow 'Remote - SSH' extension to open this URI?";

/** How long the rows let a window settle, so that a late activation or a late message would have come. */
const SETTLE_MILLISECONDS = 8000;

/** A folder `name` of the launch's run, made. */
function folderOf(name: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), name);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** Waits for the settle time. */
function settled(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
}

/** The extensions the extension host whose log is `logFile` activated, in order: each with the event that did it. */
function activationsOf(logFile: string): Array<{id: string; event: string}> {
  return readFileSync(path.join(editorLogsFolder(), logFile), 'utf8')
    .split('\n')
    .flatMap(line => {
      const found =
        /_doActivateExtension ([^,\s]+),.*activationEvent: '([^']*)'/u.exec(
          line,
        );
      return found === null
        ? []
        : [{id: found[1] ?? '', event: found[2] ?? ''}];
    });
}

/** The folders and files, at any depth under `folder`, whose name carries `fragment`. */
function entriesNamed(folder: string, fragment: string): string[] {
  try {
    return readdirSync(folder, {recursive: true, encoding: 'utf8'}).filter(
      entry => path.basename(entry).includes(fragment),
    );
  } catch {
    return [];
  }
}

describe('the activation of Remote - SSH by the remote authority, a link and the kind forced on it (card #3869)', function () {
  this.timeout(300_000);

  it('F-2001 AC-13 (c3869-resolve): a window opened on ssh-remote+<host> activates the extension in the local extension host with onResolveRemoteAuthority:ssh-remote before any extension that activates eagerly (this profile has none, so the row pins that none activated before it), and connects', async () => {
    const {name, logFile} = await windowWithLog(async () => {
      await openWindow('harness', 'c3869-resolve');
      return 'c3869-resolve';
    });
    try {
      await connectedWithin(name, 120_000);
      const activations = activationsOf(logFile);
      const own = activations.findIndex(each => each.id === SSH_EXTENSION);
      deepStrictEqual(
        {
          event: activations[own]?.event,
          eagerBefore: activations
            .slice(0, Math.max(own, 0))
            .filter(each => each.event === '*')
            .map(each => each.id),
          connected: await connected(name),
        },
        {
          event: 'onResolveRemoteAuthority:ssh-remote',
          eagerBefore: [],
          connected: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-2001 AC-15 (c3869-local-only): in a connected window the extension runs in the local extension host, is listed under Local - Installed only and not under the host’s Installed section, and is not in the host’s extensions or its remote extension host', async () => {
    await freshHost();
    const {name, logFile} = await windowWithLog(async () => {
      await openWindow('harness', 'c3869-local-only');
      return 'c3869-local-only';
    });
    try {
      await connectedWithin(name, 180_000);
      await inWindow(name, 'workbench.view.extensions');
      await inWindow(
        name,
        'workbench.extensions.action.clearExtensionsSearchResults',
      );
      await waitFor(
        'the Extensions view to list the extension',
        async () =>
          (await extensionsViewSections(name)).some(section =>
            section.entries.includes(DISPLAY_NAME),
          ),
        30_000,
      );
      const sections = await extensionsViewSections(name);
      deepStrictEqual(
        {
          activatedLocally: sshActivations(logFile).length > 0,
          listedUnder: sections
            .filter(section => section.entries.includes(DISPLAY_NAME))
            .map(section => section.title.toLowerCase()),
          remoteSection: sections.some(section =>
            /^ssh: .* - installed$/iu.test(section.title),
          ),
          onHost: (
            await onHost(
              'sh',
              '-c',
              `ls ${SERVER_EXTENSIONS} 2>/dev/null | grep -c remote-ssh || true`,
            )
          ).trim(),
          remoteHostLog: (
            await onHost(
              'sh',
              '-c',
              "grep -rl 'remote-oss.remote-ssh' /home/harness/.vscodium-server-insiders/data/logs 2>/dev/null | wc -l",
            )
          ).trim(),
        },
        {
          activatedLocally: true,
          listedUnder: ['local - installed'],
          remoteSection: true,
          onHost: '0',
          remoteHostLog: '0',
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-2001 AC-17 (c3869-uri): a link to the extension’s id raises core’s consent dialog while the extension is inactive, activates it with onUri:<id> only after Open, and an empty path shows no further interface', async () => {
    const {name, logFile} = await windowWithLog(() =>
      openFolderWindow(folderOf('c3869-uri')),
    );
    try {
      await settled();
      const before = sshActivations(logFile);
      await openLink(name, `{scheme}://${SSH_EXTENSION}/`);
      const asked = await waitForDialog(name);
      const whileAsking = sshActivations(logFile);
      await answerDialog(name, 'Open');
      await waitFor(
        'the extension to activate by the link',
        () => sshActivations(logFile).length > 0,
        30_000,
      );
      await settled();
      deepStrictEqual(
        {
          before,
          question: asked.message,
          whileAsking,
          events: sshActivations(logFile),
          dialog: await dialogOf(name),
          notices: await notifications(name),
          quickPick: await quickPickOf(name),
        },
        {
          before: [],
          question: EDITOR_QUESTION,
          whileAsking: [],
          events: [`onUri:${SSH_EXTENSION}`],
          dialog: undefined,
          notices: [],
          quickPick: undefined,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-2001 AC-20 (c3869-workspace-kind): with remote.extensionKind forcing the extension to workspace, a window on ssh-remote+<host> does not activate it, writes nothing under its name, and stays disconnected, with core’s own notice that no remote extension resolves ssh-remote (the clause about a product.json tip naming this extension is not reachable: VSCodium’s product.json has no remoteExtensionTips, and the tip of a genuine editor names the reference’s id)', async () => {
    const userData = variable('HARNESS_USER_DATA');
    const globalStorage = path.join(userData, 'User', 'globalStorage');
    const tracesBefore = [
      ...entriesNamed(globalStorage, 'remote-ssh'),
      ...entriesNamed(editorLogsFolder(), 'remote-ssh'),
    ];
    const saved = readUserSettings();
    await userSettings({
      'remote.extensionKind': {[SSH_EXTENSION]: ['workspace']},
    });
    const settingsAfterWrite = readUserSettings();
    try {
      const {name, logFile} = await windowWithLog(async () => {
        await openWindow('harness', 'c3869-workspace-kind');
        return 'c3869-workspace-kind';
      });
      try {
        await waitFor(
          'core’s notice of a missing resolver',
          async () =>
            (await notifications(name)).some(text =>
              text.includes('No remote extension installed to resolve'),
            ),
          60_000,
        );
        await settled();
        deepStrictEqual(
          {
            events: sshActivations(logFile),
            active: await extensionActive(name, SSH_EXTENSION),
            connected: await connected(name),
            notices: await notifications(name),
            newTraces: [
              ...entriesNamed(globalStorage, 'remote-ssh'),
              ...entriesNamed(editorLogsFolder(), 'remote-ssh'),
            ].filter(entry => !tracesBefore.includes(entry)),
            settingsUnchanged: readUserSettings() === settingsAfterWrite,
          },
          {
            events: [],
            active: false,
            connected: false,
            notices: [
              'Failed to connect to the remote extension host server (Error: No remote extension installed to resolve ssh-remote.)',
            ],
            newTraces: [],
            settingsUnchanged: true,
          },
        );
      } finally {
        await closeWindow(name).catch(() => undefined);
      }
    } finally {
      restoreUserSettings(saved);
    }
  });
});
