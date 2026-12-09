import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  clearEarlierRows,
  openFolderWindow,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  closeWindow,
  devContainerFolder,
  inWindow,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  activeSideBar,
  extensionCard,
  extensionsViewSections,
  statusItem,
  titleActions,
  notificationCentre,
  welcomeLink,
  welcomeLinks,
  welcomeLinkTargets,
  welcomeText,
} from '../windows/renderer.ts';
import {
  docker,
  dockerWrapper,
  rowsWhen,
  VIEW,
} from '../windows/dev-containers-view.ts';
import {skipUntilEngineFakes} from '../windows/platform-forms.ts';
import {readStateDatabase} from '../windows/state-database.ts';

/** The manifest of Dev Containers, whose default strings the card shows. */
const PACKAGE = path.join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'packages',
  'remote-containers',
);

/** The start of the welcome text of a view whose Docker connection is unreachable. */
const DOCKER_WELCOME_START =
  'Get started with containers by installing Docker or by visiting the help view.';

/** The links of that welcome text, each as its words and its target (F-0901 7.E1). */
const DOCKER_WELCOME_TARGETS = [
  ['installing Docker', 'command:remote-containers.installDocker'],
  ['help view', 'command:~remote.helpPanel.focus'],
  ['Refresh', 'command:remote-containers.explorerTargetsRefresh'],
];

/** How long a re-check of Docker may take to change the view, in milliseconds (F-0901 7.E1). */
const RECHECK_MILLISECONDS = 3_000;

/** The start of the notification F-0402 shows in a local window whose folder holds a configuration; it is not the view's. */
const REOPEN_NOTIFICATION =
  'Folder contains a Dev Container configuration file.';

/** What the view of window `name` shows while Docker is unreachable: its title actions, the words, links and cloning clause of its welcome text, and the notifications that are not F-0402's. */
async function dockerWelcomeFacts(name: string): Promise<unknown[]> {
  const words = await welcomeText(name, VIEW);
  return [
    await titleActions(name, VIEW),
    words?.replace(/\s+/g, ' ').trim(),
    await welcomeLinks(name, VIEW),
    /clon/i.test(words ?? ''),
    (await notificationCentre(name)).filter(
      text => !text.startsWith(REOPEN_NOTIFICATION),
    ),
  ];
}

/** An empty folder of the run, for a window that has no dev container configuration. */
function plainFolder(): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c57-plain');
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** The default string `key` of the package's manifest. */
function defaultString(key: string): string {
  const strings = JSON.parse(
    readFileSync(path.join(PACKAGE, 'package.nls.json'), 'utf8'),
  ) as Record<string, string>;
  return strings[key] ?? '';
}

/** The keys that every state database of the launch's profile and workspaces holds. */
function storedKeys(): string[] {
  const user = path.join(variable('HARNESS_USER_DATA'), 'User');
  const workspaces = path.join(user, 'workspaceStorage');
  const files = [
    path.join(user, 'globalStorage', 'state.vscdb'),
    ...(existsSync(workspaces)
      ? readdirSync(workspaces).map(folder =>
          path.join(workspaces, folder, 'state.vscdb'),
        )
      : []),
  ].filter(file => existsSync(file));
  return files.flatMap(file =>
    readStateDatabase(file, database =>
      (
        database.prepare('SELECT key FROM ItemTable').all() as Array<{
          key: string;
        }>
      ).map(each => each.key),
    ),
  );
}

describe('the Remote Explorer view’s own surfaces (card coverage-57)', function () {
  this.timeout(600_000);

  beforeEach(clearEarlierRows);

  // This row must run before any row that selects an option of the Switch Remote dropdown, which stores the key.
  it('F-0906 AC-1 (fresh-window): a fresh local window on a folder opens on the Explorer, with the status bar host item empty and no remote.explorerType key in the profile or the workspace storage', async () => {
    const name = await openFolderWindow(
      devContainerFolder('c57-fresh', {name: 'Fresh'}),
    );
    try {
      await waitFor(
        'the side bar',
        async () => (await activeSideBar(name)) !== '',
        30_000,
      );
      const host = await statusItem(name, 'status.host');
      deepStrictEqual(
        [
          (await activeSideBar(name)).replace(/ \(.*\)$/, ''),
          host.text,
          host.ariaLabel,
          storedKeys().includes('remote.explorerType'),
        ],
        ['Explorer', '', 'remote', false],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-0101 AC-4 (extension-card): in an empty window, a plain folder and a configuration folder the Extensions card of Dev Containers shows its own name, publisher and description, its own icon and not the Microsoft one, and an activation time', async () => {
    const windows = [
      'local',
      await openFolderWindow(plainFolder()),
      await openFolderWindow(
        devContainerFolder('c57-card-config', {name: 'Card Config'}),
      ),
    ];
    const cards: unknown[] = [];
    try {
      for (const window of windows) {
        await inWindow(window, 'workbench.view.extensions');
        await waitFor(
          'the card of Dev Containers',
          async () =>
            (await extensionsViewSections(window)).some(section =>
              section.entries.includes('Dev Containers'),
            ),
          30_000,
        );
        const card = await extensionCard(window, 'Dev Containers');
        cards.push({
          name: card.name,
          publisher: card.publisher,
          description: card.description,
          microsoftIcon: /microsoft|ms-vscode/i.test(card.iconSource),
          ownIcon: /\/remote-oss\.remote-containers-[^/]+\/icon\.png$/.test(
            card.iconSource,
          ),
          badge: /^\d+\s*ms$/.test(card.badge ?? ''),
        });
      }
    } finally {
      for (const window of windows.slice(1)) {
        await closeWindow(window);
      }
    }
    deepStrictEqual(
      cards,
      windows.map(() => ({
        name: 'Dev Containers',
        publisher: 'remote-oss',
        description: defaultString('description'),
        microsoftIcon: false,
        ownIcon: true,
        badge: true,
      })),
    );
  });

  it('F-0203 AC-22, F-0901 AC-16 (release-1-words): with the extension’s Docker connection unreachable the view has no title actions and shows the welcome text, whose links are installing Docker, help view and Refresh with their targets, with no cloning paragraph, and a click on Refresh re-checks and leaves the same text, with no title actions and no notification', async () => {
    await setUserSetting('dev.containers.dockerPath', '/nonexistent/docker');
    try {
      const name = await openFolderWindow(
        devContainerFolder('c57-no-docker', {name: 'No Docker'}),
      );
      try {
        await inWindow(name, 'workbench.view.remote');
        let words: string | undefined;
        await waitFor(
          'the welcome text',
          async () => {
            words = await welcomeText(name, VIEW).catch(() => undefined);
            return words !== undefined;
          },
          60_000,
        );
        await waitFor(
          'the title actions to go',
          async () => (await titleActions(name, VIEW)).length === 0,
          10_000,
        );
        const before = await dockerWelcomeFacts(name);
        const targets = await welcomeLinkTargets(name, VIEW);
        await welcomeLink(name, VIEW, 'Refresh');
        await new Promise(resolve => setTimeout(resolve, RECHECK_MILLISECONDS));
        deepStrictEqual(
          [before, targets, await dockerWelcomeFacts(name)],
          [
            [
              [],
              'Get started with containers by installing Docker or by visiting the help view. Refresh after installation and startup.',
              ['installing Docker', 'help view', 'Refresh'],
              false,
              [],
            ],
            DOCKER_WELCOME_TARGETS,
            [
              [],
              'Get started with containers by installing Docker or by visiting the help view. Refresh after installation and startup.',
              ['installing Docker', 'help view', 'Refresh'],
              false,
              [],
            ],
          ],
        );
      } finally {
        await closeWindow(name);
      }
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  });

  it('F-0901 AC-16 (release-1-words-refresh): once Docker is reachable again with no change of the dockerPath, the view stays on the Docker welcome text until Refresh is clicked, and the click brings the rows of the engine back with the title actions and no welcome text', async function () {
    skipUntilEngineFakes(this);
    const flag = path.join(variable('HARNESS_RUN_FOLDER'), 'c57-unreachable');
    const container = runScopedName('c57-refresh-c');
    await docker(
      'run',
      '-d',
      '--name',
      container,
      ...runLabelArguments(),
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      'sleep',
      '600',
    );
    writeFileSync(flag, '');
    await setUserSetting(
      'dev.containers.dockerPath',
      dockerWrapper('c57-flagged', `if [ -e "${flag}" ]; then exit 1; fi`),
    );
    try {
      const name = await openFolderWindow(
        devContainerFolder('c57-refresh', {name: 'Refresh'}),
      );
      try {
        await inWindow(name, 'workbench.view.remote');
        await waitFor(
          'the Docker welcome text',
          async () =>
            ((await welcomeText(name, VIEW).catch(() => undefined)) ?? '')
              .replace(/\s+/g, ' ')
              .startsWith(DOCKER_WELCOME_START),
          60_000,
        );
        rmSync(flag);
        await new Promise(resolve => setTimeout(resolve, RECHECK_MILLISECONDS));
        const waiting = (await welcomeText(name, VIEW))
          ?.replace(/\s+/g, ' ')
          .startsWith(DOCKER_WELCOME_START);
        await welcomeLink(name, VIEW, 'Refresh');
        const landed = (
          await rowsWhen(name, rows =>
            rows.some(each => each.description === container),
          )
        )
          .filter(each => each.description === container)
          .map(each => each.icon);
        await waitFor(
          'the title actions to return',
          async () => (await titleActions(name, VIEW)).length > 0,
          RECHECK_MILLISECONDS,
        );
        deepStrictEqual(
          [
            waiting,
            landed,
            await titleActions(name, VIEW),
            await welcomeText(name, VIEW),
          ],
          [
            true,
            ['vm-running'],
            ['Clean Up Dev Containers...', 'Refresh'],
            undefined,
          ],
        );
      } finally {
        await closeWindow(name);
      }
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      rmSync(flag, {force: true});
      await docker('rm', '-f', container).catch(() => undefined);
    }
  });
});
