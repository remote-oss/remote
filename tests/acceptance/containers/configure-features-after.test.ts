/**
 * @fileoverview What follows the write of Configure Container Features (card containers-150, part D): the rebuild prompt
 * of a window attached to a dev container, no prompt in a local window, and the version check in the log.
 */

import {execFile} from 'node:child_process';
import {deepStrictEqual} from 'node:assert';
import {promisify} from 'node:util';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  allQuickPickRows,
  answerNotification,
  clickStatusItem,
  notificationButtons,
  paletteRows,
  pressEscape,
  pressQuickPickTitleButton,
  quickPickFacts,
  toggleQuickPickRow,
} from '../windows/renderer.ts';
import {runTemplatesReady} from '../windows/run-templates.ts';
import {
  changed,
  CHANGED_START,
  clearNotifications,
  connectedWindow,
  noticesAfter,
  noticesWhen,
} from '../windows/config-watch-support.ts';
import {
  FEATURES_PLACEHOLDER,
  screenWith,
} from '../windows/authoring-support.ts';

const execFileAsync = promisify(execFile);

const COMMAND = 'remote-containers.configureContainerFeatures';
const PLAIN = 'Lab Plain';

/** The features of the configuration of `folder`, as the JSON file holds them. */
function featuresOf(folder: string): string[] {
  const file = path.join(folder, '.devcontainer', 'devcontainer.json');
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
    features?: Record<string, unknown>;
  };
  return Object.keys(parsed.features ?? {});
}

/** Runs the command in `window`, checks the Feature `PLAIN` and presses Finish. */
async function finishedWithPlain(window: string): Promise<void> {
  inWindow(window, COMMAND).catch(() => undefined);
  await screenWith(window, FEATURES_PLACEHOLDER);
  await toggleQuickPickRow(window, PLAIN);
  await pressQuickPickTitleButton(window, 'Finish');
}

/** What the run's template registry answers, or how it fails: a timed-out build names it. */
async function registryAnswer(): Promise<string> {
  try {
    const answer = await fetch(
      `http://${variable('HARNESS_TEMPLATE_REGISTRY')}/`,
    );
    return `with ${String(answer.status)} ${answer.statusText}`;
  } catch (caught) {
    return `with ${String(caught)}`;
  }
}

/** The group that the manifest gives Configure Container Features... in the remote indicator's menu. */
function configureGroup(): string | undefined {
  const manifest = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'packages',
        'remote-containers',
        'package.json',
      ),
      'utf8',
    ),
  ) as {
    contributes: {
      menus: Record<string, Array<{command: string; group: string}>>;
    };
  };
  return manifest.contributes.menus['statusBar/remoteIndicator']?.find(
    entry => entry.command === 'remote-containers.configureContainerFeatures',
  )?.group;
}

/** The entries of the dev-container window's remote indicator menu that stand in this order (F-0807 section 3.3). */
const ORDERED_ENTRIES = [
  'Open Container Configuration File',
  'Attach to Running Container...',
  'Configure Container Features...',
  'Rebuild Container',
  'Reopen Folder Locally',
];

describe('Configure Container Features: after the write (card containers-150, part D)', function () {
  this.timeout(900_000);

  it('F-0807 AC-20, AC-22 (c150-ignore): in a window attached to a dev container the write shows the rebuild notification with Rebuild and Ignore, Ignore dismisses it, the file keeps the edit and the container is the same', async () => {
    const folder = devContainerFolder('c150-ignore', {name: 'C150 Ignore'});
    const window = await connectedWindow(folder);
    try {
      const [before = ''] = await devContainersOf(folder);
      await clearNotifications(window);
      await finishedWithPlain(window);
      const shown = await noticesWhen(window, 1);
      const buttons = await notificationButtons(window, CHANGED_START);
      await answerNotification(window, CHANGED_START, 'Ignore');
      await new Promise(resolve => setTimeout(resolve, 3000));
      const [after = ''] = await devContainersOf(folder);
      deepStrictEqual(
        [
          shown,
          buttons,
          await noticesAfter(window, 0),
          featuresOf(folder).length,
          after === before,
        ],
        [[changed('devcontainer.json')], ['Rebuild', 'Ignore'], [], 1, true],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0807 AC-21 (c150-rebuild): Rebuild on that notification recreates the container in the same window and writes devcontainer-lock.json beside the configuration', async () => {
    const folder = devContainerFolder('c150-rebuild', {name: 'C150 Rebuild'});
    await runTemplatesReady();
    const window = await connectedWindow(folder);
    try {
      const [first = ''] = await devContainersOf(folder);
      await clearNotifications(window);
      await finishedWithPlain(window);
      await noticesWhen(window, 1);
      await answerNotification(window, CHANGED_START, 'Rebuild');
      try {
        await waitFor(
          'the rebuilt container',
          async () => {
            const [now] = await devContainersOf(folder);
            return now !== undefined && now !== first;
          },
          600_000,
        );
      } catch (failure) {
        throw new Error(
          `${String(failure)}; the registry answers ${await registryAnswer()} and the Dev Containers log ends ${JSON.stringify(containersLog().slice(-3))}`,
          {cause: failure},
        );
      }
      await connectedToContainer(window, 600_000);
      deepStrictEqual(
        existsSync(
          path.join(folder, '.devcontainer', 'devcontainer-lock.json'),
        ),
        true,
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0807 AC-25, AC-26 (c150-local): in a window with no container no rebuild notification shows, and the Dev Containers log records the version check of the written configuration; a Finish that changes nothing writes the file again and logs one more (5.0 step 8, #3580)', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c150-local');
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      '{"image": "x"}\n',
    );
    const window = await openFolderWindow(folder);
    try {
      const mark = containersLog().length;
      await finishedWithPlain(window);
      await waitFor(
        'the version check in the log',
        () =>
          containersLog()
            .slice(mark)
            .some(line => line.includes('the version check of')),
        120_000,
      );
      const notices = await noticesAfter(window, 5);
      const lines = containersLog()
        .slice(mark)
        .filter(line => line.includes('the version check of'));
      const quiet = containersLog().length;
      inWindow(window, COMMAND).catch(() => undefined);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await pressQuickPickTitleButton(window, 'Finish');
      function checksAfter(): string[] {
        return containersLog()
          .slice(quiet)
          .filter(line => line.includes('the version check of'));
      }
      await waitFor(
        'the version check of the second Finish in the log',
        () => checksAfter().length > 0,
        120_000,
      );
      const second = await noticesAfter(window, 5);
      deepStrictEqual(
        [notices, lines.length, checksAfter().length, second],
        [[], 1, 1, []],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});

describe('Configure Container Features: in a dev container window and with two majors (card containers-150, part E)', function () {
  this.timeout(900_000);

  it('F-0807 AC-28 (c150-majors): a configuration with two majors of the same Feature builds, and both are separate entries in the container’s metadata', async () => {
    const reference = `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/features/lab-majors`;
    const folder = devContainerFolder('c150-majors', {
      name: 'C150 Majors',
      features: {[`${reference}:1`]: {}, [`${reference}:2`]: {}},
    });
    await runTemplatesReady();
    const window = await connectedWindow(folder);
    try {
      const [container = ''] = await devContainersOf(folder);
      const {stdout: label} = await execFileAsync('docker', [
        'inspect',
        '--format',
        '{{index .Config.Labels "devcontainer.metadata"}}',
        container,
      ]);
      const {stdout: files} = await execFileAsync('docker', [
        'exec',
        container,
        'sh',
        '-c',
        'cat /usr/local/share/remote-oss-run/lab-majors-*',
      ]);
      const entries = (JSON.parse(label) as Array<{id?: string}>).filter(
        entry => entry.id?.includes('lab-majors'),
      );
      deepStrictEqual(
        [entries.map(entry => entry.id), files.trim().split('\n').sort()],
        [
          [`${reference}:1`, `${reference}:2`],
          ['1.0.0', '2.0.0'],
        ],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0807 AC-2, AC-5 (reading-1971-indicator-order-part): in a window attached to a dev container the Command Palette offers the command and the remote indicator’s menu places it at @4 of the Dev Containers entries, after Open Container Configuration File and Attach to Running Container... and before Rebuild Container and Reopen Folder Locally; the entry New Dev Container... (#1979) is not in the menu yet, so its place is not asserted', async () => {
    const folder = devContainerFolder('c150-menus', {name: 'C150 Menus'});
    const window = await connectedWindow(folder);
    try {
      const palette = await paletteRows(window, 'Configure Container Features');
      await clickStatusItem(window, 'status.host');
      await waitFor(
        'the remote indicator’s menu',
        async () => (await quickPickFacts(window)) !== undefined,
        30_000,
      );
      const shown = (await allQuickPickRows(window)).map(each => each.label);
      await pressEscape(window);
      // New Dev Container... (#1979) goes between the first two entries once it lands, so the entries are read in their
      // relative order and no absolute position is asserted.
      const menu = shown.filter(label => ORDERED_ENTRIES.includes(label));
      deepStrictEqual(
        [
          palette.includes('Dev Containers: Configure Container Features...'),
          configureGroup(),
          menu,
        ],
        [true, 'remote_30_dev-container_2_actions@4', ORDERED_ENTRIES],
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
