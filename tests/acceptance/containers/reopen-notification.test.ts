import {deepStrictEqual} from 'node:assert';
import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  containersLogSince,
  devContainerFolder,
  inWindow,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerNotification,
  clearNotification,
  dialogOf,
  notificationButtons,
  notificationCentre,
  notificationLinks,
  pressDelete,
  quickPickFacts,
  toastFacts,
  windowTitle,
} from '../windows/renderer.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {reopenChoices} from '../windows/reopen-choices.ts';
import {connectingOf, sampling} from '../windows/sampling.ts';
import {
  docker,
  NOTICE_START,
  noDaemonDocker,
  showsNotice,
} from './resolve-support.ts';

/** The notification's message as the window shows it, the link as its words (F-0402 S426 with S186). */
const NOTICE =
  'Folder contains a Dev Container configuration file. Reopen folder to develop in a container (learn more).';

/** The title of the progress notification that replaces the offer when it is accepted. */
const CONNECTING = 'Connecting to Dev Container (show log)';

/** How many of the stored choices hold the time of a choice not to be asked. */
function suppressedIn(choices: ReadonlyArray<{suppressedAt?: number}>): number {
  return choices.filter(choice => typeof choice.suppressedAt === 'number')
    .length;
}

/** The page the link opens: the extension's introduction. */
const INTRODUCTION =
  'https://github.com/remote-oss/remote/blob/main/packages/remote-containers/README.md';

const FOLLOW_UP = "Don't show again for the current folder or for any folder?";

const CONFIGURATION = '{"image": "alpine"}';

/** A folder named `label` in the run's folder that holds `files` (path to text), made empty first. */
function folderWith(label: string, files: Record<string, string>): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  for (const [relative, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, relative)), {recursive: true});
    writeFileSync(path.join(folder, relative), text);
  }
  return folder;
}

/** The containers the engine lists for `folder`, running or not. */
async function containersOf(folder: string): Promise<string> {
  return docker(
    'ps',
    '-a',
    '-q',
    '--filter',
    `label=devcontainer.local_folder=${folder}`,
  );
}

/** A `docker` program for `dev.containers.dockerPath` that waits `seconds` before it runs the real one; its path. */
function slowDocker(seconds: number): string {
  const wrapper = path.join(variable('HARNESS_RUN_FOLDER'), 'docker-slow');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nsleep ${String(seconds)}\nexec ${execFileSync('sh', ['-c', 'command -v docker']).toString().trim()} "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  return wrapper;
}

describe('the reopen notification (card containers-23, F-0402)', function () {
  this.timeout(600_000);

  it('F-0402 AC-1, AC-2, F-0101 AC-3, F-0301 AC-18 (reading-1808-own-link): a folder with a configuration shows the notification with its link and buttons, and Reopen in Container reconnects the window to its container', async () => {
    const folder = devContainerFolder('notice-shown', {name: 'Notice'});
    const name = await openFolderWindow(folder);
    await showsNotice(name);
    const shown = (await notificationCentre(name)).filter(text =>
      text.startsWith(NOTICE_START),
    );
    const links = await notificationLinks(name, NOTICE_START);
    const buttons = await notificationButtons(name, NOTICE_START);
    const facts = (await toastFacts(name)).filter(each =>
      each.message.startsWith(NOTICE_START),
    );
    const started = await containersOf(folder);
    const windowsBefore = windowNames();
    const sampler = sampling(name);
    await answerNotification(name, NOTICE_START, 'Reopen in Container');
    await connectedToContainer(name);
    const samples = await sampler.stop();
    const state = await windowState(name);
    deepStrictEqual(
      {
        shown,
        links,
        buttons,
        chrome: facts.map(each => [
          each.source,
          each.severity,
          each.buttons.map(button => button.primary),
        ]),
        started,
        remoteName: state.remoteName,
        inContainer: state.folders.some(entry =>
          decodeURIComponent(entry).endsWith('/workspaces/notice-shown'),
        ),
        progress: connectingOf(samples).some(
          toast => toast.message === CONNECTING,
        ),
        noticeGone: (await notificationCentre(name)).some(text =>
          text.startsWith(NOTICE_START),
        ),
        title: await windowTitle(name),
        windows: windowNames(),
      },
      {
        shown: [NOTICE],
        links: [{text: 'learn more', href: INTRODUCTION}],
        buttons: ['Reopen in Container', "Don't Show Again..."],
        chrome: [['Source: Dev Containers', 'info', [true, false]]],
        started: '',
        remoteName: 'dev-container',
        inContainer: true,
        progress: true,
        noticeGone: false,
        title: '[notice-shown [Dev Container: Notice]]',
        windows: windowsBefore,
      },
    );
    await closeWindow(name);
  });

  it('F-0402 AC-3, F-0301 AC-21 (n3): Don’t Show Again... asks for the scope, with Any Folder and Current Folder', async () => {
    const name = await openFolderWindow(
      devContainerFolder('notice-current', {name: 'Notice Current'}),
    );
    await showsNotice(name);
    await answerNotification(name, NOTICE_START, "Don't Show Again...");
    const buttons = await notificationButtons(name, FOLLOW_UP);
    const centre = await notificationCentre(name);
    const followUp = (await toastFacts(name)).filter(each =>
      each.message.startsWith(FOLLOW_UP),
    );
    const offered = {
      followUp: centre.includes(FOLLOW_UP),
      replaced: centre.some(text => text.startsWith(NOTICE_START)),
      buttons,
      chrome: followUp.map(each => [
        each.severity,
        each.buttons.map(button => button.primary),
      ]),
    };
    const before = reopenChoices();
    await answerNotification(name, FOLLOW_UP, 'Current Folder');
    await waitFor(
      'the choice in the folder’s workspace storage',
      () =>
        Promise.resolve(
          suppressedIn(reopenChoices().workspaces) >
            suppressedIn(before.workspaces),
        ),
      60_000,
    );
    const after = reopenChoices();
    deepStrictEqual(
      {
        offered,
        workspaces:
          suppressedIn(after.workspaces) - suppressedIn(before.workspaces),
        global: after.global?.suppressedAt === before.global?.suppressedAt,
        gone: (await notificationCentre(name)).some(
          text => text.startsWith(NOTICE_START) || text.startsWith(FOLLOW_UP),
        ),
      },
      {
        offered: {
          followUp: true,
          replaced: false,
          buttons: ['Any Folder', 'Current Folder'],
          chrome: [['info', [true, false]]],
        },
        workspaces: 1,
        global: true,
        gone: false,
      },
    );
    await closeWindow(name);
  });

  it('F-0402 AC-4, F-0301 AC-21, F-0501 AC-16 (n4): Current Folder keeps the notification away from that folder only, even in a new window, and creates no container', async () => {
    const current = devContainerFolder('notice-current');
    const again = await openFolderWindow(current);
    const againShown = await showsNotice(again);
    await closeWindow(again);
    const other = await openFolderWindow(devContainerFolder('notice-other'));
    const otherShown = await showsNotice(other);
    await closeWindow(other);
    deepStrictEqual(
      [againShown, otherShown, await containersOf(current)],
      [false, true, ''],
    );
  });

  it('F-0402 AC-9, F-0301 AC-6 (n5): a folder with no configuration shows no notification and no error', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'notice-none');
    mkdirSync(folder, {recursive: true});
    const mark = containersLog().length;
    const name = await openFolderWindow(folder);
    const shown = await showsNotice(name);
    const dialog = await dialogOf(name);
    const centre = await notificationCentre(name);
    const initialisation = containersLogSince(mark).map(line =>
      line.startsWith('Dev Containers ') ? 'banner' : line,
    );
    await closeWindow(name);
    deepStrictEqual(
      [shown, dialog, centre, initialisation],
      [
        false,
        undefined,
        [],
        [
          'banner',
          'Initializing configuration support...',
          'Internal initialization of dev container support package...',
        ],
      ],
    );
  });

  it('F-0402 AC-5, AC-8, F-0301 AC-17 (n6): Any Folder stores the time of the choice in the global storage and keeps the notification away from every folder, and the reset command runs silently, stores its own time and keeps the choice, and brings it back', async () => {
    const first = await openFolderWindow(
      devContainerFolder('notice-any', {name: 'Notice Any'}),
    );
    try {
      await showsNotice(first);
      await answerNotification(first, NOTICE_START, "Don't Show Again...");
      await answerNotification(first, FOLLOW_UP, 'Any Folder');
      await waitFor(
        'the choice in the global storage',
        () =>
          Promise.resolve(
            typeof reopenChoices().global?.suppressedAt === 'number',
          ),
        60_000,
      );
      const stored = reopenChoices().global;
      const gone = (await notificationCentre(first)).some(
        text => text.startsWith(NOTICE_START) || text.startsWith(FOLLOW_UP),
      );
      const second = await openFolderWindow(
        devContainerFolder('notice-other2'),
      );
      const suppressed = await showsNotice(second);
      await closeWindow(second);
      await inWindow(
        first,
        'remote-containers.showReopenInContainerNotificationReset',
      );
      await waitFor(
        'the time of the reset in the global storage',
        () =>
          Promise.resolve(typeof reopenChoices().global?.resetAt === 'number'),
        60_000,
      );
      const afterReset = reopenChoices().global;
      const silent = [await dialogOf(first), await notificationCentre(first)];
      const third = await openFolderWindow(devContainerFolder('notice-other2'));
      const back = await showsNotice(third);
      await closeWindow(third);
      deepStrictEqual(
        {
          storedTime: typeof stored?.suppressedAt,
          gone,
          suppressed,
          resetTime: typeof afterReset?.resetAt,
          choiceKept: afterReset?.suppressedAt === stored?.suppressedAt,
          silent,
          back,
        },
        {
          storedTime: 'number',
          gone: false,
          suppressed: false,
          resetTime: 'number',
          choiceKept: true,
          silent: [undefined, []],
          back: true,
        },
      );
    } finally {
      await inWindow(
        first,
        'remote-containers.showReopenInContainerNotificationReset',
      );
      await closeWindow(first);
    }
  });

  it('F-0402 AC-12 (n12-dismiss): dismissing the notification by its close button or the Delete key, and its follow-up by its close button, persists nothing, and the next open of the folder shows the main notification again', async () => {
    const folder = devContainerFolder('notice-dismiss', {
      name: 'Notice Dismiss',
    });
    const before = reopenChoices();
    const shown: boolean[] = [];
    const first = await openFolderWindow(folder);
    shown.push(await showsNotice(first));
    await clearNotification(first, NOTICE_START);
    await closeWindow(first);
    const second = await openFolderWindow(folder);
    shown.push(await showsNotice(second));
    await inWindow(second, 'notifications.focusToasts');
    await pressDelete(second);
    await closeWindow(second);
    const third = await openFolderWindow(folder);
    shown.push(await showsNotice(third));
    await answerNotification(third, NOTICE_START, "Don't Show Again...");
    await clearNotification(third, FOLLOW_UP);
    await closeWindow(third);
    const fourth = await openFolderWindow(folder);
    shown.push(await showsNotice(fourth));
    await closeWindow(fourth);
    const after = reopenChoices();
    deepStrictEqual(
      {
        shown,
        workspaces:
          suppressedIn(after.workspaces) - suppressedIn(before.workspaces),
        global: after.global?.suppressedAt === before.global?.suppressedAt,
      },
      {shown: [true, true, true, true], workspaces: 0, global: true},
    );
  });

  it('F-0101 AC-19 (reading-1808-own-link): a configuration one subfolder deep shows the notification, one two levels deep shows none', async () => {
    const shallow = await openFolderWindow(
      folderWith('notice-sub', {
        '.devcontainer/a/devcontainer.json': CONFIGURATION,
      }),
    );
    const shallowShown = await showsNotice(shallow);
    const shallowStarted = await containersOf(
      path.join(variable('HARNESS_RUN_FOLDER'), 'notice-sub'),
    );
    await closeWindow(shallow);
    const deep = await openFolderWindow(
      folderWith('notice-deep', {
        '.devcontainer/a/b/devcontainer.json': CONFIGURATION,
      }),
    );
    const deepShown = await showsNotice(deep);
    await closeWindow(deep);
    deepStrictEqual(
      [shallowShown, shallowStarted, deepShown],
      [true, '', false],
    );
  });

  it('F-0301 AC-29 (n9-removed): the notification of a configuration that has since been removed opens the wizard when Reopen in Container is pressed, and starts no connection', async () => {
    const folder = folderWith('notice-removed', {
      '.devcontainer/devcontainer.json': CONFIGURATION,
    });
    const name = await openFolderWindow(folder);
    try {
      await showsNotice(name);
      rmSync(path.join(folder, '.devcontainer'), {recursive: true});
      await answerNotification(name, NOTICE_START, 'Reopen in Container');
      await waitFor(
        'the wizard',
        async () =>
          (await quickPickFacts(name))?.title ===
          'Add Dev Container Configuration Files',
        30_000,
      );
      deepStrictEqual(
        [(await windowState(name)).remoteName, await containersOf(folder)],
        [null, ''],
      );
    } finally {
      await closeWindow(name);
    }
  });

  it('F-0101 AC-20 (ruling-1808-no-docker-wait): a Docker CLI that answers after 12 s, a missing CLI and a daemon that is not there each leave the notification to appear within 5 s of the window, with no Docker error', async () => {
    const times: number[] = [];
    const errors: unknown[] = [];
    try {
      for (const [label, dockerPath] of [
        ['slow', slowDocker(12)],
        ['missing', '/nonexistent/docker'],
        ['nodaemon', noDaemonDocker()],
      ] as const) {
        await setUserSetting('dev.containers.dockerPath', dockerPath);
        const name = await openFolderWindow(
          folderWith(`notice-${label}`, {
            '.devcontainer/devcontainer.json': CONFIGURATION,
          }),
        );
        const began = Date.now();
        await showsNotice(name, 60_000);
        times.push(Date.now() - began);
        errors.push(await dialogOf(name));
        await closeWindow(name);
      }
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
    deepStrictEqual(
      [times.map(each => each < 5000), errors],
      [
        [true, true, true],
        [undefined, undefined, undefined],
      ],
    );
  });
});
