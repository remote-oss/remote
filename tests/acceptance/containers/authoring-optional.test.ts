import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  isOpen,
  windowNames,
  containersLog,
  containersLogStampedSince,
  inWindow,
  startInWindow,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {activations} from '../windows/folder-windows.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {backLabel, skipOffWindowsClient} from '../windows/platform-forms.ts';
import {
  acceptQuickPick,
  dialogOf,
  focusForPalette,
  editorTabs,
  notificationCentre,
  pageText,
  pressEscape,
  pressQuickPickBack,
  pressQuickPickBackKey,
  pressQuickPickOk,
  pressQuickPickTitleButton,
  quickPickChecks,
  quickPickChrome,
  quickPickFacts,
  quickPickFooter,
  quickPickOf,
  quickPickRows,
  detailedQuickPickRows,
  toggleQuickPickRow,
  typeInFocus,
  typeInQuickPick,
  waitForQuickPick,
  centreFacts,
} from '../windows/renderer.ts';
import {
  BOOLEAN_SCREEN,
  chooseUserData,
  chooseWorkspace,
  CONFIGURATION,
  filesIn,
  FEATURES_PLACEHOLDER,
  labId,
  screenWith,
  startCommand,
  startedWith,
  STRING_SCREENS,
  storeRoot,
  takenThrough,
  withWindow,
  writtenToStore,
} from '../windows/authoring-support.ts';
import {dockerObjects} from './resolve-support.ts';

/** The windows that are open now. */
function openWindows(): string[] {
  return windowNames().filter(isOpen).sort();
}

const OPTIONAL_PLACEHOLDER = 'Include the following optional files/directories';

const NOTICE_START = 'Folder contains a Dev Container configuration file.';

const BASE = '.devcontainer/devcontainer.json';

const ALL_OPTIONAL = ['alpha.txt', 'docs/a.md', 'docs/sub/b.md', 'zeta.txt'];

/** The optional screen's rows, as the template names them. */
const ROW_LABELS = ['alpha.txt', 'docs/*', 'zeta.txt'];

const STORED_MARKER = '.devcontainer/.devcontainer-internal.json';

const STORED_NOTICE_START =
  'There is a Dev Container configuration available for this repository.';

/** Runs the wizard on the options-lab template, takes every option screen, and confirms Select Features with Finish. */
async function toOptionalScreen(window: string): Promise<void> {
  await startedWith(window, 'options-lab');
  await takenThrough(window, STRING_SCREENS);
  await screenWith(window, BOOLEAN_SCREEN);
  await pressQuickPickOk(window);
  await screenWith(window, FEATURES_PLACEHOLDER);
  await pressQuickPickTitleButton(window, 'Finish');
  await screenWith(window, OPTIONAL_PLACEHOLDER);
}

/** Waits until the wizard has ended, which its notification shows, and gives the files it wrote. */
async function writtenFiles(window: string, folder: string): Promise<string[]> {
  await waitFor(
    'the reopen notification',
    async () =>
      (await notificationCentre(window)).some(text =>
        text.startsWith(NOTICE_START),
      ),
    60_000,
  );
  return filesIn(folder);
}

/** The accessible label of the Lab Plain row: its name, its owner and its description. */
const LAB_PLAIN_LABEL =
  "Lab Plain, remote-oss-run, The acceptance run's own Feature with no options.";

describe('Optional Files/Directories in the wizard (card containers-90)', function () {
  this.timeout(600_000);

  it('F-0805 AC-1, AC-2, F-0802 AC-8 (screen): after Select Features comes the screen with its title and placeholder, a count of 0 Selected, no focused item, Back as its one title button and OK, and the entries as the template names them, in its order, with nothing besides the label', async () => {
    await withWindow('o90-screen', {}, async window => {
      await toOptionalScreen(window);
      await waitFor(
        'the rows to be drawn',
        async () => {
          const drawn = await detailedQuickPickRows(window);
          return drawn.length === 3 && drawn.every(each => each.detail === '');
        },
        15_000,
      );
      const rows = await detailedQuickPickRows(window);
      deepStrictEqual(
        [
          await quickPickFacts(window),
          await quickPickChrome(window),
          await quickPickFooter(window),
          rows.map(each => [
            each.label,
            each.description,
            each.detail,
            each.icons,
            each.focused,
          ]),
        ],
        [
          {
            title: 'Optional Files/Directories',
            placeholder: OPTIONAL_PLACEHOLDER,
            titleButtons: [backLabel()],
            multiSelect: true,
          },
          {counter: '0 Selected', okShown: true},
          ['OK'],
          [
            ['zeta.txt', '', '', [], false],
            ['docs/*', '', '', [], false],
            ['alpha.txt', '', '', [], false],
          ],
        ],
      );
    });
  });

  it('F-0805 AC-3 (counter): toggling one item and then a second reads 1 Selected and then 2 Selected, with the items otherwise as they were', async () => {
    await withWindow('o90-counter', {}, async window => {
      await toOptionalScreen(window);
      const seen = [];
      for (const label of ['zeta.txt', 'alpha.txt']) {
        await toggleQuickPickRow(window, label);
        await new Promise(resolve => setTimeout(resolve, 500));
        seen.push([
          (await quickPickChrome(window)).counter,
          (await detailedQuickPickRows(window)).map(each => each.label),
        ]);
      }
      deepStrictEqual(seen, [
        ['1 Selected', ['zeta.txt', 'docs/*', 'alpha.txt']],
        ['2 Selected', ['zeta.txt', 'docs/*', 'alpha.txt']],
      ]);
    });
  });

  it('F-0805 AC-4 (one-checked): alpha.txt checked and OK writes it and the base configuration, not docs/ or zeta.txt, ends the wizard with no further screen, opens devcontainer.json in a preview of the same window and shows the reopen notification', async () => {
    await withWindow('o90-one', {}, async (window, folder) => {
      await toOptionalScreen(window);
      await toggleQuickPickRow(window, 'alpha.txt');
      const windows = openWindows();
      const before = activations(window);
      await pressQuickPickOk(window);
      const files = await writtenFiles(window, folder);
      const notices = (await centreFacts(window)).filter(each =>
        each.message.startsWith(NOTICE_START),
      );
      deepStrictEqual(
        [
          files,
          notices.map(each => [each.message, each.severity]),
          (await editorTabs(window)).find(each => each.label === 'devcontainer')
            ?.preview,
          await quickPickOf(window),
          await dialogOf(window),
          openWindows(),
          activations(window),
        ],
        [
          [BASE, 'alpha.txt'].sort(),
          [
            [
              `${NOTICE_START} Reopen folder to develop in a container (learn more).`,
              'info',
            ],
          ],
          true,
          undefined,
          undefined,
          windows,
          before,
        ],
      );
    });
  });

  it('F-0805 AC-5 (none-checked): OK with nothing checked writes only the base configuration, shows no error, and the reopen notification still shows', async () => {
    await withWindow('o90-none', {}, async (window, folder) => {
      await toOptionalScreen(window);
      await pressQuickPickOk(window);
      deepStrictEqual(
        [await writtenFiles(window, folder), await dialogOf(window)],
        [[BASE], undefined],
      );
    });
  });

  it('F-0805 AC-6 (boilerplate): with every entry checked, README.md, NOTES.md and devcontainer-template.json are not written', async () => {
    await withWindow('o90-boilerplate', {}, async (window, folder) => {
      await toOptionalScreen(window);
      for (const label of ROW_LABELS) {
        await toggleQuickPickRow(window, label);
      }
      await pressQuickPickOk(window);
      deepStrictEqual(
        await writtenFiles(window, folder),
        [BASE, ...ALL_OPTIONAL].sort(),
      );
    });
  });

  it('F-0805 AC-6 (boilerplate-user-data): the user data branch with every entry checked writes the slot without the template’s boilerplate files, beside its marker, with the workspace untouched and the stored reopen notice', async () => {
    await withWindow('o90-boilerplate-store', {}, async (window, folder) => {
      await startCommand(window);
      await chooseUserData(window);
      await typeInQuickPick(window, labId('options-lab'));
      await new Promise(resolve => setTimeout(resolve, 1500));
      await acceptQuickPick(window);
      await takenThrough(window, STRING_SCREENS);
      await screenWith(window, BOOLEAN_SCREEN);
      await pressQuickPickOk(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await pressQuickPickTitleButton(window, 'Finish');
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      for (const label of ROW_LABELS) {
        await toggleQuickPickRow(window, label);
      }
      await pressQuickPickOk(window);
      const slot = path.join(storeRoot(), 'o90-boilerplate-store');
      await writtenToStore(window, path.join(slot, CONFIGURATION));
      deepStrictEqual(
        [
          filesIn(slot),
          filesIn(folder),
          (await notificationCentre(window)).filter(text =>
            text.startsWith(STORED_NOTICE_START),
          ),
        ],
        [
          [STORED_MARKER, CONFIGURATION, ...ALL_OPTIONAL].sort(),
          [],
          [
            `${STORED_NOTICE_START} Reopen folder to develop in a container (learn more).`,
          ],
        ],
      );
    });
  });

  it('F-0805 AC-20 (c6043-user-data-windows): on a Windows folder the user data branch writes the slot under globalStorage’s configs folder, and the marker’s rootFolder is the folder’s path with a lower-case drive and backslashes', async function () {
    skipOffWindowsClient(this);
    await withWindow('o90-windows-store', {}, async (window, folder) => {
      await startCommand(window);
      await chooseUserData(window);
      await typeInQuickPick(window, labId('options-lab'));
      await new Promise(resolve => setTimeout(resolve, 1500));
      await acceptQuickPick(window);
      await takenThrough(window, STRING_SCREENS);
      await screenWith(window, BOOLEAN_SCREEN);
      await pressQuickPickOk(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await pressQuickPickTitleButton(window, 'Finish');
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      await toggleQuickPickRow(window, 'alpha.txt');
      await pressQuickPickOk(window);
      const slot = path.join(storeRoot(), 'o90-windows-store');
      await writtenToStore(window, path.join(slot, CONFIGURATION));
      const marker = readFileSync(path.join(slot, STORED_MARKER), 'utf8');
      const configs = [
        variable('HARNESS_USER_DATA'),
        'User',
        'globalStorage',
        'remote-oss.remote-containers',
        'configs',
      ].join(path.sep);
      deepStrictEqual(
        {
          slotUnderStore: slot.startsWith(`${configs}${path.sep}`),
          files: filesIn(slot),
          rootFolder: (
            JSON.parse(marker.split('\n')[1] ?? '{}') as {
              rootFolder?: string;
            }
          ).rootFolder,
        },
        {
          slotUnderStore: true,
          files: [STORED_MARKER, CONFIGURATION, 'alpha.txt'].sort(),
          rootFolder: editorFolderOf(folder),
        },
      );
    });
  });

  it('F-0805 AC-9, AC-18 (back): Back by its button and by Ctrl+Alt+- opens Select Features again with its checks intact and writes nothing, and the screen is fresh when reached again', async () => {
    await withWindow('o90-back', {}, async (window, folder) => {
      await startedWith(window, 'options-lab');
      await takenThrough(window, STRING_SCREENS);
      await screenWith(window, BOOLEAN_SCREEN);
      await pressQuickPickOk(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await toggleQuickPickRow(window, 'Lab Plain');
      const before = await dockerObjects();
      const seen = [];
      for (const method of ['button', 'keys'] as const) {
        await pressQuickPickTitleButton(window, 'Finish');
        await screenWith(window, OPTIONAL_PLACEHOLDER);
        await toggleQuickPickRow(window, 'alpha.txt');
        if (method === 'button') {
          await pressQuickPickBack(window);
        } else {
          await pressQuickPickBackKey(window);
        }
        await screenWith(window, FEATURES_PLACEHOLDER);
        await typeInQuickPick(window, 'Lab Plain');
        await new Promise(resolve => setTimeout(resolve, 700));
        seen.push((await quickPickChecks(window)).filter(each => each.checked));
        await pressQuickPickTitleButton(window, 'Finish');
        await screenWith(window, OPTIONAL_PLACEHOLDER);
        seen.push((await quickPickChrome(window)).counter);
        await pressQuickPickBack(window);
        await screenWith(window, FEATURES_PLACEHOLDER);
      }
      deepStrictEqual(
        [seen, filesIn(folder), (await dockerObjects()) === before],
        [
          [
            [{label: LAB_PLAIN_LABEL, checked: true}],
            '0 Selected',
            [{label: LAB_PLAIN_LABEL, checked: true}],
            '0 Selected',
          ],
          [],
          true,
        ],
      );
    });
  });

  it('F-0805 AC-9 (back-no-options): with a template without an options stage, Back returns to Select Features with its checks intact, nothing is written, and the stage is fresh when reached again', async () => {
    await withWindow('o90-back-no-options', {}, async (window, folder) => {
      await startedWith(window, 'paths-bare-lab');
      await screenWith(window, FEATURES_PLACEHOLDER);
      await toggleQuickPickRow(window, 'Lab Plain');
      const before = await dockerObjects();
      await pressQuickPickTitleButton(window, 'Finish');
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      await toggleQuickPickRow(window, 'delta.txt');
      await pressQuickPickBack(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await typeInQuickPick(window, 'Lab Plain');
      await new Promise(resolve => setTimeout(resolve, 700));
      const checks = (await quickPickChecks(window)).filter(
        each => each.checked,
      );
      await pressQuickPickTitleButton(window, 'Finish');
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      const counter = (await quickPickChrome(window)).counter;
      deepStrictEqual(
        [checks, counter, filesIn(folder), (await dockerObjects()) === before],
        [[{label: LAB_PLAIN_LABEL, checked: true}], '0 Selected', [], true],
      );
    });
  });

  it('F-0805 AC-10, F-0801 AC-42 (escape-all): Escape on the screen does not cancel: every entry and the base configuration are written, and the reopen notification shows', async () => {
    const toggled: ReadonlyArray<readonly string[]> = [
      [],
      ['alpha.txt'],
      [...ROW_LABELS],
    ];
    for (const [index, entries] of toggled.entries()) {
      await withWindow(
        `o90-escape-${String(index)}`,
        {},
        async (window, folder) => {
          await toOptionalScreen(window);
          for (const entry of entries) {
            await toggleQuickPickRow(window, entry);
          }
          await pressEscape(window);
          deepStrictEqual(
            await writtenFiles(window, folder),
            [BASE, ...ALL_OPTIONAL].sort(),
          );
        },
      );
    }
  });

  it('F-0805 AC-10 (escape-user-data): Escape in the user data branch does not cancel: every entry and the base configuration are written to the slot beside its marker, the workspace stays empty, and the stored reopen notice appears', async () => {
    await withWindow('o90-escape-store', {}, async (window, folder) => {
      await startCommand(window);
      await chooseUserData(window);
      await typeInQuickPick(window, labId('options-lab'));
      await new Promise(resolve => setTimeout(resolve, 1500));
      await acceptQuickPick(window);
      await takenThrough(window, STRING_SCREENS);
      await screenWith(window, BOOLEAN_SCREEN);
      await pressQuickPickOk(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await pressQuickPickTitleButton(window, 'Finish');
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      await toggleQuickPickRow(window, 'alpha.txt');
      await pressEscape(window);
      const slot = path.join(storeRoot(), 'o90-escape-store');
      await writtenToStore(window, path.join(slot, CONFIGURATION));
      deepStrictEqual(
        [
          filesIn(slot),
          filesIn(folder),
          (await notificationCentre(window)).filter(text =>
            text.startsWith(STORED_NOTICE_START),
          ),
        ],
        [
          [STORED_MARKER, CONFIGURATION, ...ALL_OPTIONAL].sort(),
          [],
          [
            `${STORED_NOTICE_START} Reopen folder to develop in a container (learn more).`,
          ],
        ],
      );
    });
  });

  it('F-0805 AC-11, F-0802 AC-8 (no-paths): a template with options and no optional file shows no such screen, and the wizard completes after Select Features', async () => {
    await withWindow('o90-paths-free', {}, async (window, folder) => {
      await startedWith(window, 'paths-free-lab');
      await takenThrough(window, ['Size:']);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await pressQuickPickTitleButton(window, 'Finish');
      deepStrictEqual(await writtenFiles(window, folder), [BASE]);
    });
  });

  it('F-0805 AC-12 (no-metadata): a custom id whose published artifact carries no template metadata shows no optional files stage and logs a warning about the missing metadata, and the apply goes on with every file', async () => {
    await withWindow('o90-no-metadata', {}, async (window, folder) => {
      const mark = containersLog().length;
      await startCommand(window);
      await chooseWorkspace(window);
      const templateId = `${variable('HARNESS_TEMPLATE_REGISTRY')}/remote-oss-run/custom/no-metadata-lab`;
      await typeInQuickPick(window, templateId);
      await new Promise(resolve => setTimeout(resolve, 1500));
      await acceptQuickPick(window);
      await takenThrough(window, [FEATURES_PLACEHOLDER]);
      const files = await writtenFiles(window, folder);
      deepStrictEqual(
        [
          files,
          await quickPickOf(window),
          await dialogOf(window),
          containersLogStampedSince(mark)
            .filter(line => line.toLowerCase().includes('metadata'))
            .map(line => [
              line.slice(line.indexOf('[') + 1, line.indexOf('] ')),
              line.slice(line.indexOf('] ') + 2),
            ]),
        ],
        [
          [BASE, 'extra/kept.txt'].sort(),
          undefined,
          undefined,
          [
            [
              'warn',
              `the template ${templateId} has no metadata, so every optional file is included`,
            ],
          ],
        ],
      );
    });
  });

  it('F-0805 AC-13 (enter): Enter on the screen confirms it with the current selection and no confirmation prompt', async () => {
    await withWindow('o90-enter', {}, async (window, folder) => {
      await toOptionalScreen(window);
      await toggleQuickPickRow(window, 'zeta.txt');
      await acceptQuickPick(window);
      await new Promise(resolve => setTimeout(resolve, 1000));
      const asked = await dialogOf(window);
      deepStrictEqual(
        [await writtenFiles(window, folder), asked],
        [[BASE, 'zeta.txt'].sort(), undefined],
      );
    });
  });

  it('F-0805 AC-15 (palette-escape): opening the Command Palette over the screen and closing it with Escape does not cancel the wizard: the palette is observed open over the stage, and every entry is written and devcontainer.json opens in a preview', async () => {
    await withWindow('o90-palette', {}, async (window, folder) => {
      await toOptionalScreen(window);
      await focusForPalette(window);
      await startInWindow(window, 'workbench.action.showCommands');
      await waitForQuickPick(window);
      const palette = await quickPickFacts(window);
      const shown = await quickPickOf(window);
      await pressEscape(window);
      const files = await writtenFiles(window, folder);
      deepStrictEqual(
        [
          palette?.placeholder,
          shown !== undefined,
          files,
          (await editorTabs(window)).find(each => each.label === 'devcontainer')
            ?.preview,
        ],
        [
          'Type the name of a command to run.',
          true,
          [BASE, ...ALL_OPTIONAL].sort(),
          true,
        ],
      );
    });
  });

  it('F-0805 AC-16 (focus-moved): moving the focus into an editor (a new untitled file) and typing into it leaves the screen open with its selection, and OK afterwards finishes with that selection', async () => {
    await withWindow('o90-focus', {}, async (window, folder) => {
      await toOptionalScreen(window);
      await toggleQuickPickRow(window, 'alpha.txt');
      await inWindow(window, 'workbench.action.files.newUntitledFile');
      await new Promise(resolve => setTimeout(resolve, 2000));
      await typeInFocus(window, 'notes');
      await new Promise(resolve => setTimeout(resolve, 1000));
      const stillOpen = [
        (await quickPickOf(window))?.placeholder,
        (await quickPickChrome(window)).counter,
        (await quickPickRows(window)).length,
        (await pageText(window)).includes('notes'),
      ];
      await pressQuickPickOk(window);
      deepStrictEqual(
        [stillOpen, await writtenFiles(window, folder)],
        [
          [OPTIONAL_PLACEHOLDER, '1 Selected', 3, true],
          [BASE, 'alpha.txt'].sort(),
        ],
      );
    });
  });

  it('F-0805 AC-17 (filter): a checked item the filter hides is written on Enter, and with a filter that shows some items and none checked, Enter excludes every entry', async () => {
    const seen: Array<[string[], string]> = [];
    const written: string[][] = [];
    for (const [name, checked] of [
      ['o90-filter-hidden', true],
      ['o90-filter-none', false],
    ] as const) {
      await withWindow(name, {}, async (window, folder) => {
        await toOptionalScreen(window);
        if (checked) {
          await toggleQuickPickRow(window, 'alpha.txt');
        }
        await typeInQuickPick(window, checked ? 'docs' : 'zeta');
        await new Promise(resolve => setTimeout(resolve, 1000));
        seen.push([
          (await detailedQuickPickRows(window)).map(each => each.label),
          (await quickPickChrome(window)).counter,
        ]);
        await acceptQuickPick(window);
        written.push(await writtenFiles(window, folder));
      });
    }
    deepStrictEqual(
      [seen, written],
      [
        [
          [['docs/*'], '1 Selected'],
          [['zeta.txt'], '0 Selected'],
        ],
        [[BASE, 'alpha.txt'].sort(), [BASE]],
      ],
    );
  });

  it('F-0805 AC-21 (enter-escape): after Select Features was confirmed with Enter, one Escape on the screen finishes the wizard with every entry', async () => {
    await withWindow('o90-escape-enter', {}, async (window, folder) => {
      await startedWith(window, 'options-lab');
      await takenThrough(window, STRING_SCREENS);
      await screenWith(window, BOOLEAN_SCREEN);
      await pressQuickPickOk(window);
      await screenWith(window, FEATURES_PLACEHOLDER);
      await acceptQuickPick(window);
      await screenWith(window, OPTIONAL_PLACEHOLDER);
      const counter = (await quickPickChrome(window)).counter;
      await pressEscape(window);
      deepStrictEqual(
        [counter, await writtenFiles(window, folder)],
        ['0 Selected', [BASE, ...ALL_OPTIONAL].sort()],
      );
    });
  });
});
