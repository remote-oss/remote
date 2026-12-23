import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reopenInContainer,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  notifications,
  pressEscape,
  groupedQuickPickRows,
  quickPickFacts,
  quickPickRows,
  statusItem,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {containerLabel, engineSuffix} from '../windows/platform-forms.ts';

/** The stage texts the connect progress may show, each once after the start title (F-0408 BR-2, F-0503 AC-2). */
const TOAST_TEXTS = [
  'Connecting to Dev Container (show log)',
  'Connecting to Dev Container (show log): Installing server',
  'Connecting to Dev Container (show log): Starting server',
];

/** One window reading: the toasts on screen, the title, and the remote indicator's text. */
interface Sample {
  texts: string[];
  title: string;
  indicator: string;
}

/** The window's current sample; a reading that fails because the window is reloading throws. */
async function sampleOf(name: string): Promise<Sample> {
  return {
    texts: await notifications(name),
    title: await windowTitle(name),
    indicator: (await statusItem(name, 'status.host')).text,
  };
}

describe('F-0401 the reopen command (card containers-40)', function () {
  this.timeout(600_000);

  it('F-0401 AC-1, AC-2, F-0101 AC-5 (b1): the connect shows one "Connecting to Dev Container (show log)" toast that never doubles, and the window ends titled and labelled with the container\'s name', async () => {
    const folder = devContainerFolder('c40-reopen', {name: 'Reopen One'});
    const name = await openFolderWindow(folder);
    try {
      const samples: Sample[] = [];
      const gate = {done: false};
      const sampler = (async () => {
        while (!gate.done) {
          try {
            samples.push(await sampleOf(name));
          } catch {
            // The window is reloading; skip the sample.
          }
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      })();
      await reopenInContainer(name);
      gate.done = true;
      await sampler;
      let end: Sample | undefined;
      try {
        end = await sampleOf(name);
      } catch {
        end = undefined;
      }
      if (end !== undefined) {
        samples.push(end);
      }
      const toasts = samples.flatMap(sample =>
        sample.texts.filter(text => text.startsWith('Connecting')),
      );
      console.log(
        `containers-40 b1: the distinct toast texts: ${JSON.stringify([...new Set(toasts)])}`,
      );
      const containers = await devContainersOf(folder);
      deepStrictEqual(
        {
          seen: toasts.length > 0,
          doubled: samples.some(
            sample =>
              sample.texts.filter(text =>
                text.startsWith('Connecting to Dev Container'),
              ).length > 1,
          ),
          offStage: toasts.filter(text => !TOAST_TEXTS.includes(text)),
          title: withoutAdministratorMark(end?.title ?? ''),
          indicator: end?.indicator ?? '',
          connecting:
            end?.texts.filter(text => text.startsWith('Connecting')) ?? [],
          containers: containers.length,
        },
        {
          seen: true,
          doubled: false,
          offStage: [],
          title: `[c40-reopen [Dev Container: Reopen One${engineSuffix()}]]`,
          indicator: containerLabel('Reopen One'),
          connecting: [],
          containers: 1,
        },
      );
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });
  it("F-0101 AC-21 (c74-indicator-menu-part): the remote indicator’s pick in a dev container window has its placeholder, the items of its Dev Containers section in the criterion's order, and its first item focused", async () => {
    const folder = devContainerFolder('c74-indicator', {name: 'Indicator'});
    const name = await openFolderWindow(folder);
    try {
      await reopenInContainer(name);
      void inWindow(name, 'workbench.action.remote.showMenu').catch(
        () => undefined,
      );
      await new Promise(resolve => setTimeout(resolve, 3000));
      const facts = await quickPickFacts(name);
      const rows = await quickPickRows(name);
      const groups = await groupedQuickPickRows(name);
      await pressEscape(name);
      await closeWindow(name);
      // The group label is drawn inside the row of its group's first item.
      const section: string[] = [];
      let inSection = false;
      for (const each of groups) {
        if (each.separator) {
          inSection = each.separator === 'Dev Containers';
        }
        if (inSection) {
          section.push(each.label);
        }
      }
      deepStrictEqual(
        [facts?.placeholder, section, rows[0]?.label, rows[0]?.focused],
        [
          'Select an option to open a Remote Window',
          [
            'Open Container Configuration File',
            'Attach to Running Container...',
            'Configure Container Features...',
            'Rebuild Container',
            'Reopen Folder Locally',
          ],
          'Open Container Configuration File',
          true,
        ],
      );
    } finally {
      await removeContainers(folder);
    }
  });
});
