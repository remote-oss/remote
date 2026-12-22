import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {removeContainers, setUserSetting} from '../windows/folder-windows.ts';
import {backLabel} from '../windows/platform-forms.ts';
import {
  containersLog,
  containersLogSince,
  devContainersOf,
  dockerVolumes,
  reopenInContainer,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dockerObjects} from './resolve-support.ts';
import {
  acceptQuickPick,
  allQuickPickRows,
  chooseQuickPickRow,
  clickQuickPickRow,
  clearQuickPickInput,
  type DetailedQuickPickRow,
  detailedQuickPickRows,
  dialogOf,
  notificationCentre,
  pressEscape,
  pressQuickPickOk,
  pressQuickPickTitleButton,
  type QuickPickHighlights,
  quickPickHighlights,
  quickPickChecks,
  quickPickChrome,
  type QuickPickDetailFit,
  quickPickDetailFit,
  quickPickDetailHover,
  quickPickFacts,
  quickPickOf,
  toggleQuickPickRow,
  typeInQuickPick,
} from '../windows/renderer.ts';
import {
  chooseWorkspace,
  clearThrough,
  configurationOf,
  CONFIGURATION,
  FEATURES_PLACEHOLDER as FEATURES,
  existing,
  IMMEDIATE_MILLISECONDS,
  indexRequests,
  labId,
  startCommand,
  screenWith,
  startedWith,
  takeOptionalScreen,
  withWindow,
} from '../windows/authoring-support.ts';

const execFileAsync = promisify(execFile);

/** The labels of the Features of the run's index that its own collections publish, and the one reference Feature the rows check. */
const GIT_FEATURE = 'Git (from source)';

const LAB_OPTIONS = 'Lab Options';

/** The Feature of the run's index whose description is wider than a quick pick. */
const LONG_FEATURE = 'Adobe Community Kit';

const DOCKER_IN_DOCKER = 'Docker (Docker-in-Docker)';

/** What the frame of Select Features shows. */
const FEATURES_SCREEN = {
  title: 'Select Features',
  placeholder: FEATURES,
  titleButtons: [backLabel(), 'Finish'],
  multiSelect: true,
};

/** The labels of the rows the Select Features screen of `window` lists now. */
async function listedLabels(window: string): Promise<string[]> {
  return (await allQuickPickRows(window)).map(each => each.label);
}

/** Takes the focused row of each screen the wizard shows until the screen whose placeholder is `placeholder` comes. */
async function takenUntil(window: string, placeholder: string): Promise<void> {
  for (;;) {
    await waitFor(
      'a screen of the wizard',
      async () => (await quickPickOf(window)) !== undefined,
      60_000,
    );
    await new Promise(resolve => setTimeout(resolve, 700));
    if ((await quickPickOf(window))?.placeholder === placeholder) {
      return;
    }
    await acceptQuickPick(window);
  }
}

/** The rows, the checked ones and the counter of Select Features in a window of the run made for `name`. */
async function withWindowRows(
  name: string,
): Promise<{rows: unknown[]; checked: unknown[]; counter: string}> {
  let seen: {rows: unknown[]; checked: unknown[]; counter: string} = {
    rows: [],
    checked: [],
    counter: '',
  };
  await withWindow(name, {}, async window => {
    await startedWith(window, 'bare-lab');
    await screenWith(window, FEATURES);
    seen = {
      rows: (await detailedQuickPickRows(window)).map(each => ({
        label: each.label,
        description: each.description,
        detail: each.detail,
        icons: each.icons,
        buttons: each.buttons,
      })),
      checked: (await quickPickChecks(window)).filter(each => each.checked),
      counter: (await quickPickChrome(window)).counter,
    };
  });
  return seen;
}

describe('Select Features in the wizard (card containers-88)', function () {
  this.timeout(600_000);

  it('F-0802 AC-7, F-0803 AC-3, F-0804 AC-26 (features-after-options): after the last option screen comes Select Features, with Back and Finish in the title bar, a bottom OK and 0 Selected', async () => {
    await withWindow('f88-after', {}, async window => {
      await startedWith(window, 'paths-free-lab');
      await screenWith(window, 'Size:');
      const optionChrome = await quickPickChrome(window);
      await acceptQuickPick(window);
      await screenWith(window, FEATURES);
      deepStrictEqual(
        [
          optionChrome.okShown,
          await quickPickFacts(window),
          await quickPickChrome(window),
        ],
        [false, FEATURES_SCREEN, {counter: '0 Selected', okShown: true}],
      );
    });
  });

  it('F-0803 AC-3 (click-item): clicking an item of the last option screen commits it as Enter does, and Select Features follows', async () => {
    await withWindow('f88-click', {}, async window => {
      await startedWith(window, 'paths-free-lab');
      await screenWith(window, 'Size:');
      await clickQuickPickRow(window, 'small');
      await screenWith(window, FEATURES);
      deepStrictEqual(
        [await quickPickFacts(window), await quickPickChrome(window)],
        [FEATURES_SCREEN, {counter: '0 Selected', okShown: true}],
      );
    });
  });

  it('F-0802 AC-7, F-0803 AC-7 (bare-features): a template with no option goes straight from the pick to Select Features, with its title-bar buttons, its OK and 0 Selected', async () => {
    await withWindow('f88-bare', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      deepStrictEqual(
        [await quickPickFacts(window), await quickPickChrome(window)],
        [FEATURES_SCREEN, {counter: '0 Selected', okShown: true}],
      );
    });
  });

  it('F-0804 AC-2 (owners): a reference Feature shows devcontainers with the badge, a community Feature its owner with none, the run’s own Feature remote-oss-run with none, a Feature of a collection that is not on github.com no owner, and one of devcontainers-extra its owner with no badge, and each shows its served description as its second line and as the hover text of that line, and a Feature with none shows neither', async () => {
    const served = JSON.parse(
      readFileSync(
        path.join(
          variable('HARNESS_RUN_FOLDER'),
          'downloads',
          'templates',
          'devcontainer-index.json',
        ),
        'utf8',
      ),
    ) as {
      collections: Array<{
        features?: Array<{name?: string; description?: string}>;
      }>;
    };
    function descriptionOf(label: string): string | undefined {
      return served.collections
        .flatMap(collection => collection.features ?? [])
        .find(feature => feature.name === label)?.description;
    }
    await withWindow('f88-owners', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      /** Each Feature with the owner its row shows and whether the row has the badge. */
      const shown: Array<[string, string, boolean]> = [
        [GIT_FEATURE, 'devcontainers', true],
        ['Add Community Tool', 'remote-oss-community', false],
        [LAB_OPTIONS, 'remote-oss-run', false],
        ['Elsewhere Tool', '', false],
        ['Elsewhere Bare', '', false],
        ['Extra Tool', 'devcontainers-extra', false],
      ];
      const rows: DetailedQuickPickRow[] = [];
      const hovers: string[] = [];
      for (const [label] of shown) {
        await clearQuickPickInput(window);
        await typeInQuickPick(window, label);
        await new Promise(resolve => setTimeout(resolve, 700));
        rows.push(...(await detailedQuickPickRows(window)));
        hovers.push(await quickPickDetailHover(window, label));
      }
      deepStrictEqual(
        [
          shown.map(([label]) =>
            rows
              .filter(each => each.label === label)
              .map(each => [
                each.description,
                each.icons.includes('codicon-verified'),
              ]),
          ),
          shown.map(([label]) =>
            rows.filter(each => each.label === label).map(each => each.detail),
          ),
          hovers,
        ],
        [
          shown.map(([, owner, badge]) => [[owner, badge]]),
          shown.map(([label]) => [descriptionOf(label) ?? '']),
          shown.map(([label]) => descriptionOf(label) ?? ''),
        ],
      );
    });
  });

  it('F-0804 AC-2 (long-detail): a Feature whose description is wider than the list shows it on one second line, cut with an ellipsis where its row ends', async () => {
    await withWindow('f88-long', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      await clearQuickPickInput(window);
      await typeInQuickPick(window, LONG_FEATURE);
      let shown: QuickPickDetailFit | undefined;
      await waitFor(
        `the second line of ${LONG_FEATURE}`,
        async () => {
          shown = await quickPickDetailFit(window, LONG_FEATURE);
          return shown !== undefined;
        },
        10_000,
      );
      deepStrictEqual(shown, {
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        overflows: true,
      });
    });
  });

  it('F-0804 AC-3, AC-4, AC-30, F-0807 AC-12 (filter): typing filters by label and second-line sentence, so an owner matches nothing, a word of a label keeps its Features, a fragment of one sentence lists that Feature alone, and a reference matches nothing and adds no row', async () => {
    await withWindow('f88-filter', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      const all = await allQuickPickRows(window);
      const seen: string[][] = [];
      let marked: QuickPickHighlights[] = [];
      for (const typed of [
        'remote-oss-run',
        'Lab',
        'every shape of option',
        'ghcr.io/x/y',
      ]) {
        await clearQuickPickInput(window);
        await typeInQuickPick(window, typed);
        await new Promise(resolve => setTimeout(resolve, 1000));
        seen.push(await listedLabels(window));
        if (typed === 'every shape of option') {
          marked = await quickPickHighlights(window);
        }
      }
      // F-0804 AC-30: the fragment is highlighted in the second line of the one row, and nothing in its label.
      deepStrictEqual(
        {
          listed: seen.map(labels => labels.toSorted()),
          marked,
        },
        {
          listed: [
            [],
            all
              .filter(entry =>
                `${entry.label} ${entry.detail}`.toLowerCase().includes('lab'),
              )
              .map(entry => entry.label)
              .toSorted(),
            [LAB_OPTIONS],
            [],
          ],
          marked: [
            {
              label: LAB_OPTIONS,
              inLabel: [],
              inDetail: ['every shape of option'],
            },
          ],
        },
      );
    });
  });

  it('F-0807 AC-10, F-0804 AC-30 (second-line): a Feature with a sentence shows it on its row’s second line, which is never its owner’s login', async () => {
    await withWindow('f88-detail', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      const rows = await allQuickPickRows(window);
      function detailOf(label: string): string | undefined {
        return rows.find(entry => entry.label === label)?.detail;
      }
      deepStrictEqual(
        [
          detailOf(LAB_OPTIONS),
          detailOf('Lab Plain'),
          rows.filter(
            entry => entry.detail !== '' && entry.detail === entry.description,
          ),
        ],
        [
          "The acceptance run's own Feature with every shape of option.",
          "The acceptance run's own Feature with no options.",
          [],
        ],
      );
    });
  });

  it('F-0804 AC-5, F-0803 AC-8 (finish): checking two Features and pressing Finish writes both with no options and shows no option screen', async () => {
    await withWindow('f88-finish', {}, async (window, folder) => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      await toggleQuickPickRow(window, LAB_OPTIONS);
      await toggleQuickPickRow(window, GIT_FEATURE);
      await pressQuickPickTitleButton(window, 'Finish');
      const configuration = await configurationOf(folder);
      deepStrictEqual(
        [
          Object.values(configuration.features ?? {}),
          Object.keys(configuration.features ?? {}).map(
            key => key.split('/').slice(-1)[0],
          ),
          await quickPickOf(window),
        ],
        [[{}, {}], ['git:1', 'lab-options:1'], undefined],
      );
    });
  });

  it('F-0804 AC-17 (defaults-unchecked): dev.containers.defaultFeatures naming a Feature pre-checks nothing and marks no row: the screen lists the same rows as without the setting', async () => {
    const plain = await withWindowRows('f88-defaults-plain');
    await setUserSetting('dev.containers.defaultFeatures', {
      'ghcr.io/devcontainers/features/git:1': {},
    });
    try {
      const named = await withWindowRows('f88-defaults');
      deepStrictEqual(
        [named.checked, named.counter, named.rows],
        [[], '0 Selected', plain.rows],
      );
    } finally {
      await setUserSetting('dev.containers.defaultFeatures', undefined);
    }
  });

  it('F-0804 AC-21 (no-gate): checking a community Feature and finishing shows no owner-trust dialog', async () => {
    await withWindow('f88-community', {}, async (window, folder) => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      await toggleQuickPickRow(window, 'Add Community Tool');
      await pressQuickPickOk(window);
      await configurationOf(folder);
      deepStrictEqual(await dialogOf(window), undefined);
    });
  });

  it('F-0804 AC-24 (one-fetch): a run of the wizard asks the download host for the index once, before its first screen, the Select Features list is drawn from that download within 2 s of the accept and the screen makes no further request', async () => {
    await withWindow('f88-fetch', {}, async window => {
      const before = indexRequests();
      await startCommand(window);
      await waitFor(
        'the location pick',
        async () => (await quickPickOf(window)) !== undefined,
        180_000,
      );
      const atFirstScreen = indexRequests() - before;
      await chooseWorkspace(window);
      await typeInQuickPick(window, labId('bare-lab'));
      await new Promise(resolve => setTimeout(resolve, 1500));
      const accepted = Date.now();
      await acceptQuickPick(window);
      await waitFor(
        'Select Features drawing the catalogue',
        async () =>
          (await quickPickOf(window))?.placeholder === FEATURES &&
          (await detailedQuickPickRows(window)).length > 0,
        60_000,
      );
      const listedWithin = Date.now() - accepted < IMMEDIATE_MILLISECONDS;
      const firstRead = await allQuickPickRows(window);
      await typeInQuickPick(window, 'Lab');
      await toggleQuickPickRow(window, LAB_OPTIONS);
      await new Promise(resolve => setTimeout(resolve, 3000));
      deepStrictEqual(
        [
          atFirstScreen,
          indexRequests() - before,
          firstRead.map(each => each.label).includes(LAB_OPTIONS),
          listedWithin,
        ],
        [1, 1, true, true],
      );
    });
  });

  it('F-0804 AC-25 (collation): the community Features are listed in collation order, which is not the order of their code units', async () => {
    await withWindow('f88-order', {}, async window => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      const everything = await listedLabels(window);
      const collator = new Intl.Collator('en', {sensitivity: 'base'});
      const sorted = everything.every(
        (label, index) =>
          index === 0 ||
          collator.compare(everything[index - 1] ?? '', label) <= 0,
      );
      const community = everything.filter(label =>
        ['add-community', 'Add Community Tool', 'Adobe Community Kit'].includes(
          label,
        ),
      );
      deepStrictEqual(
        [sorted, community, community.toSorted()],
        [
          true,
          ['Add Community Tool', 'add-community', 'Adobe Community Kit'],
          ['Add Community Tool', 'Adobe Community Kit', 'add-community'],
        ],
      );
    });
  });

  it('F-0804 AC-16 (escape): Escape on Select Features shows no pick, screen or dialog from the first clear read to the 2 s mark, ends the wizard and writes nothing, creates no container, image or volume, and leaves no screen, dialog or notice behind', async () => {
    await withWindow('f88-escape', {}, async (window, folder) => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      const before = [
        await dockerObjects(),
        await dockerVolumes(),
        await notificationCentre(window),
      ];
      await clearQuickPickInput(window);
      const pressed = Date.now();
      await pressEscape(window);
      const clear = await clearThrough(window, pressed, IMMEDIATE_MILLISECONDS);
      await new Promise(resolve => setTimeout(resolve, 2000));
      deepStrictEqual(
        [
          clear,
          existing(folder, '.devcontainer'),
          await devContainersOf(folder),
          [
            await dockerObjects(),
            await dockerVolumes(),
            await notificationCentre(window),
          ],
          await quickPickOf(window),
          await dialogOf(window),
        ],
        [true, [], [], before, undefined, undefined],
      );
    });
  });

  it('F-0801 AC-40 (template-then-feature): Select Features opens with 0 Selected after the template with its defaults, and a template that carries a Feature and a picked Feature are both written, the template’s first, the picked one with no options, and no dialog shows', async () => {
    await withWindow('f88-dind', {}, async (window, folder) => {
      await startCommand(window);
      await chooseWorkspace(window);
      await chooseQuickPickRow(window, 'Docker in Docker');
      await takenUntil(window, FEATURES);
      const arrival = await quickPickChrome(window);
      const nothingChecked = (await quickPickChecks(window)).filter(
        each => each.checked,
      );
      await toggleQuickPickRow(window, DOCKER_IN_DOCKER);
      await pressQuickPickTitleButton(window, 'Finish');
      await takeOptionalScreen(window);
      const configuration = await configurationOf(folder);
      deepStrictEqual(
        [
          arrival.counter,
          nothingChecked,
          Object.keys(configuration.features ?? {}).map(key =>
            key.split('/').slice(-1).join(''),
          ),
          Object.values(configuration.features ?? {}),
          await dialogOf(window),
        ],
        [
          '0 Selected',
          [],
          ['docker-in-docker:2', 'docker-in-docker:4'],
          [{version: 'latest', moby: 'true'}, {}],
          undefined,
        ],
      );
    });
  });

  it('F-0804 AC-5 (built): a Feature checked in the wizard is built into the container the window reopens in', async () => {
    await withWindow('f88-built', {}, async (window, folder) => {
      await startedWith(window, 'bare-lab');
      await screenWith(window, FEATURES);
      await toggleQuickPickRow(window, LAB_OPTIONS);
      await pressQuickPickTitleButton(window, 'Finish');
      await configurationOf(folder);
      // The template's own image lacks what the run's server needs, so the written file names the run's image instead.
      const file = path.join(folder, CONFIGURATION);
      writeFileSync(
        file,
        readFileSync(file, 'utf8').replace(
          /"image": "[^"]*"/,
          `"image": "${variable('HARNESS_DEVCONTAINER_IMAGE')}"`,
        ),
      );
      try {
        const mark = containersLog().length;
        await reopenInContainer(window).catch((caught: unknown) => {
          throw new Error(
            `${String(caught)}; the log: ${containersLogSince(mark).slice(-25).join(' | ')}`,
            {cause: caught},
          );
        });
        const [containerId = ''] = await devContainersOf(folder);
        const {stdout} = await execFileAsync('docker', [
          'exec',
          containerId,
          'cat',
          '/usr/local/share/remote-oss-run/lab-options.env',
        ]);
        deepStrictEqual(
          stdout.split('\n').some(line => line.startsWith('LEVEL=')),
          true,
        );
      } finally {
        await removeContainers(folder);
      }
    });
  });
});
