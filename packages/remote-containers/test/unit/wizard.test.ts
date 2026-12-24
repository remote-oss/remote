import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import type {CatalogueTemplate} from '../../src/authoring/catalogue.ts';
import type {RootEntry} from '../../src/authoring/curated-templates.ts';
import {
  runWizard,
  walkStages,
  wizardRunnerOf,
} from '../../src/authoring/wizard.ts';
import type {
  StagePorts,
  StageResult,
  WizardPorts,
  WizardStage,
  WizardState,
} from '../../src/authoring/wizard-stages.ts';
import {NO_TEMPLATE, stagesOf} from '../../src/authoring/wizard-stages.ts';
import type {WriteOutcome, WriteRequest} from '../../src/authoring/write.ts';
import type {LocationPorts} from '../../src/authoring/location.ts';
import {
  checking,
  type FakeOptionPicker,
  pick,
  pressBack,
  FINISH_BUTTON,
  pressEscape,
  type Step,
  repeatedInput,
  scriptedInput,
  takeDefaults,
} from './option-picker.fixture.ts';
import {FakeLocationPicker, FakePicker} from './template-picker.fixture.ts';

/** The configs folder of the fake store, as the client's path module writes it, and a path below it. */
const STORE_CONFIGS = path.join('/store', 'configs');

function stored(...segments: string[]): string {
  return path.join(STORE_CONFIGS, ...segments);
}

/** The name an outcome gives the file of the workspace or of a slot: the client's own path form. */
const CONFIG_FILE = path.join('.devcontainer', 'devcontainer.json');

const NEVER = new AbortController().signal;
const PREFIX = 'ghcr.io/devcontainers/templates/';
const SPECIFICATION = 'https://github.com/devcontainers/templates';

const INITIAL: WizardState = {
  folder: '/work/ws',
  target: {kind: 'workspace'},
  template: NO_TEMPLATE,
  templateArgs: {},
  features: [],
  featureMode: 'defaults',
  omitPaths: [],
  metadataMissing: false,
  composeService: '',
};

interface Entry {
  name: string;
  mark: string | undefined;
  kept: string | undefined;
}

/** Walks stages that give the results listed for each name, and reports how each was entered. */
async function walkedOf(
  gives: Array<[string, StageResult[]]>,
): Promise<{walked: Awaited<ReturnType<typeof walkStages>>; entries: Entry[]}> {
  const entries: Entry[] = [];
  const stages = gives.map(([name, results]): WizardStage => ({
    name,
    execute: (state, previous) => {
      entries.push({
        name,
        mark: state.templateArgs.mark,
        kept: previous?.state.templateArgs.mark,
      });
      return Promise.resolve(results.shift() ?? {kind: 'cancelled'});
    },
  }));
  return {walked: await walkStages(stages, INITIAL, NEVER), entries};
}

function marked(mark: string): WizardState {
  return {...INITIAL, templateArgs: {mark}};
}

function next(mark: string, shown = true): StageResult {
  return {kind: 'next', state: marked(mark), shown};
}

const BACK_KEEP: StageResult = {kind: 'back', keep: true};
const BACK_DROP: StageResult = {kind: 'back', keep: false};

describe('the stage runner of the wizard (card containers-80)', () => {
  it('F-0801 BR-5: each stage is entered with the state the one before gave, and the last state ends the walk', async () => {
    const {walked, entries} = await walkedOf([
      ['one', [next('a')]],
      ['two', [next('b')]],
    ]);
    deepStrictEqual(
      [walked, entries.map(each => [each.name, each.mark])],
      [
        {kind: 'state', state: marked('b')},
        [
          ['one', undefined],
          ['two', 'a'],
        ],
      ],
    );
  });

  it('F-0801 BR-5: Back with keep runs the previous shown stage again with the state it was entered with and its last answer', async () => {
    const {walked, entries} = await walkedOf([
      ['one', [next('a'), next('a2')]],
      ['two', [BACK_KEEP, next('b')]],
    ]);
    deepStrictEqual(
      [walked, entries.map(each => [each.name, each.mark, each.kept])],
      [
        {kind: 'state', state: marked('b')},
        [
          ['one', undefined, undefined],
          ['two', 'a', undefined],
          ['one', undefined, 'a'],
          ['two', 'a2', undefined],
        ],
      ],
    );
  });

  it('F-0801 BR-5: Back without keep runs the previous shown stage again with no last answer', async () => {
    const {entries} = await walkedOf([
      ['one', [next('a'), next('a2')]],
      ['two', [BACK_DROP, next('b')]],
    ]);
    deepStrictEqual(
      entries.map(each => [each.name, each.kept]),
      [
        ['one', undefined],
        ['two', undefined],
        ['one', undefined],
        ['two', undefined],
      ],
    );
  });

  it('F-0801 BR-5: Back passes over a stage that showed nothing', async () => {
    const {entries} = await walkedOf([
      ['one', [next('a'), next('a2')]],
      ['quiet', [next('q', false), next('q2', false)]],
      ['three', [BACK_KEEP, next('c')]],
    ]);
    deepStrictEqual(
      entries.map(each => each.name),
      ['one', 'quiet', 'three', 'one', 'quiet', 'three'],
    );
  });

  it('F-0801 BR-5: Back from the first shown stage runs that stage again', async () => {
    const {walked, entries} = await walkedOf([['one', [BACK_DROP, next('a')]]]);
    deepStrictEqual(
      [walked, entries.map(each => each.name)],
      [{kind: 'state', state: marked('a')}, ['one', 'one']],
    );
  });

  it('F-0801 BR-5: a stage that cancels ends the walk with nothing after it run', async () => {
    const {walked, entries} = await walkedOf([
      ['one', [{kind: 'cancelled'}]],
      ['two', [next('b')]],
    ]);
    deepStrictEqual(
      [walked, entries.map(each => each.name)],
      [{kind: 'ended', outcome: {kind: 'cancelled'}}, ['one']],
    );
  });

  it('F-0801 BR-5: a stage that ends the wizard gives its outcome', async () => {
    const {walked} = await walkedOf([
      ['one', [{kind: 'done', outcome: {kind: 'failed', detail: 'why'}}]],
    ]);
    deepStrictEqual(walked, {
      kind: 'ended',
      outcome: {kind: 'failed', detail: 'why'},
    });
  });

  it('F-0801 BR-5: no stage at all gives the initial state', async () => {
    deepStrictEqual((await walkedOf([])).walked, {
      kind: 'state',
      state: INITIAL,
    });
  });
});

function templateOf(
  part: string,
  options: Record<string, unknown> = {},
  optionalPaths: string[] = [],
): CatalogueTemplate {
  return {
    id: `${PREFIX}${part}`,
    version: '1',
    name: part,
    owner: 'devcontainers',
    collectionRepository: SPECIFICATION,
    options,
    optionalPaths,
  };
}

const ALPINE = templateOf(
  'alpine',
  {
    imageVariant: {type: 'string', default: '3.23'},
    flag: {type: 'boolean', default: false},
  },
  ['.github/dependabot.yml'],
);

const INDEX = JSON.stringify({
  collections: [
    {
      sourceInformation: {repository: SPECIFICATION},
      templates: [
        {
          id: `${PREFIX}alpine`,
          version: '1',
          name: 'Alpine',
          options: ALPINE.options,
          optionalPaths: ALPINE.optionalPaths,
        },
        {
          id: `${PREFIX}docker-existing-dockerfile`,
          version: '1',
          name: 'Existing Dockerfile',
        },
      ],
    },
  ],
});

const FLAT_INDEX = JSON.stringify({
  collections: [
    {templates: [{id: `${PREFIX}alpine`, version: '1', name: 'Alpine'}]},
  ],
});

interface Scene {
  pickers: FakePicker[];
  locationPickers: FakeLocationPicker[];
  failures: string[];
  written: WriteRequest[];
  logged: string[];
  warned: string[];
  files: Map<string, string>;
  writes: Array<[string, string]>;
  ports: WizardPorts;
  outcome: WriteOutcome;
  root: RootEntry[];
  /** The folder the write's adjustment runs in. */
  scratch: string;
}

/** The wizard's ports over fakes; `answer` is what the index download gives. */
function sceneOf(
  download: () => Promise<string> = () => Promise.resolve(INDEX),
): Scene {
  const scene: Scene = {
    pickers: [],
    locationPickers: [],
    failures: [],
    written: [],
    logged: [],
    warned: [],
    files: new Map(),
    writes: [],
    outcome: {kind: 'written', files: ['.devcontainer/devcontainer.json']},
    root: [],
    scratch: '/scratch',
    ports: undefined as never,
  };
  scene.ports = {
    catalogue: {
      environment: {},
      download,
      setTimer: () => () => undefined,
    },
    stored: {
      files: {
        exists: () => Promise.resolve(false),
        read: () => Promise.resolve(new Uint8Array()),
        write: () => Promise.resolve(),
        makeFolder: () => Promise.resolve(),
        removeFolder: () => Promise.resolve(),
      },
      show: () => Promise.resolve(undefined),
      translate: template => template,
    },
    dialogs: {
      showModalError: message => {
        scene.failures.push(message);
        return Promise.resolve(undefined);
      },
    },
    pick: {
      createQuickPick: () => {
        const picker = new FakePicker();
        scene.pickers.push(picker);
        return picker;
      },
      verifiedIcon: 'verified',
      openFileIcon: 'file',
      openExternal: () => undefined,
      templateMetadata: () =>
        Promise.resolve({
          kind: 'metadata',
          metadata: {
            options: {size: {type: 'string', default: '3'}},
            optionalPaths: ['a', 2],
          },
        }),
      translate: template => template,
    },
    options: repeatedInput(takeDefaults),
    write: async request => {
      scene.written.push(request);
      await request.adjust?.(scene.scratch);
      return scene.outcome;
    },
    files: {
      list: () => Promise.resolve(scene.root),
      read: file =>
        Promise.resolve(new TextEncoder().encode(scene.files.get(file) ?? '')),
      write: (file, bytes) => {
        scene.writes.push([file, new TextDecoder().decode(bytes)]);
        return Promise.resolve();
      },
    },
    slotFolder: slot => stored(slot),
    record: (line, level) => {
      (level === 'warn' ? scene.warned : scene.logged).push(line);
    },
    translate: template => template,
  };
  return scene;
}

/** Location ports over the scene's picker, with an empty store. */
function locationOf(scene: Scene): LocationPorts {
  return {
    createQuickPick: () => {
      const picker = new FakeLocationPicker();
      scene.locationPickers.push(picker);
      return picker;
    },
    storeRoot: STORE_CONFIGS,
    store: {
      folderNames: () => Promise.resolve([]),
      readText: () => Promise.resolve(undefined),
    },
    home: '/store',
  };
}

/** The stages of a catalogue with one template and no Feature, over the ports of `scene`. */
function stagesWithoutFeatures(scene: Scene): ReturnType<typeof stagesOf> {
  return stagesOf({kind: 'catalogue', templates: [ALPINE], features: []}, {
    ...scene.ports,
    title: 'T',
    facts: {rootEntries: [], files: [], truncated: false},
    roots: [],
  } satisfies StagePorts);
}

/** Starts the wizard and gives the first quick pick it makes, once the catalogue and the folder were read. */
async function started(
  scene: Scene,
  folder = '/work/ws',
): Promise<{
  picker: FakePicker;
  result: ReturnType<typeof runWizard>;
}> {
  const result = runWizard(
    {title: 'Add Dev Container Configuration Files', folder},
    scene.ports,
    NEVER,
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  const [picker] = scene.pickers;
  if (picker === undefined) {
    throw new Error('the wizard made no quick pick');
  }
  return {picker, result};
}

/** What the wizard writes when the user types the custom template id `a/b/c` and accepts it. */
async function customWritten(scene: Scene): Promise<WriteRequest[]> {
  const {picker, result} = await started(scene);
  picker.type('a/b/c');
  picker.accept("Use 'a/b/c' as template...");
  await result;
  return scene.written;
}

describe('the wizard (card containers-80)', () => {
  it('F-0801 AC-35: a failed fetch is shown and ends the wizard, with no screen shown first', async () => {
    const scene = sceneOf(() => Promise.reject(new Error('no route')));
    const outcome = await runWizard(
      {title: 'T', folder: '/work/ws'},
      scene.ports,
      NEVER,
    );
    deepStrictEqual(
      [outcome, scene.failures, scene.pickers.length],
      [
        {kind: 'failed', detail: 'no route'},
        [
          "The list of dev container templates couldn't be downloaded: no route",
        ],
        0,
      ],
    );
  });

  it('F-0801 AC-4: a template picked is written into the folder with its defaults, no Features and every optional path left out', async () => {
    const scene = sceneOf();
    const {picker, result} = await started(scene);
    picker.accept('Alpine');
    deepStrictEqual(
      [await result, scene.written],
      [
        {
          kind: 'written',
          files: ['.devcontainer/devcontainer.json'],
          target: '/work/ws',
          place: 'workspace',
        },
        [
          {
            targetFolder: '/work/ws',
            templateId: `${PREFIX}alpine`,
            templateArgs: {imageVariant: '3.23', flag: 'false'},
            features: [],
            omitPaths: ['.github/dependabot.yml'],
          },
        ],
      ],
    );
  });

  it('F-0803 AC-4: the boolean screen of a custom template names it by its metadata’s name, or by its id when the metadata has none', async () => {
    const placeholders: Array<string | undefined> = [];
    for (const metadata of [
      {name: 'Lab', options: {flag: {type: 'boolean'}}},
      {options: {flag: {type: 'boolean'}}},
    ]) {
      const scene = sceneOf();
      const input = scriptedInput([takeDefaults, takeDefaults]);
      scene.ports.options = input.ports;
      scene.ports.pick.templateMetadata = () =>
        Promise.resolve({kind: 'metadata', metadata});
      await customWritten(scene);
      placeholders.push(input.pickers[0]?.placeholder);
    }
    deepStrictEqual(placeholders, [
      "Select the options for the 'Lab' dev container",
      "Select the options for the 'a/b/c' dev container",
    ]);
  });

  it('F-0803 AC-20: Escape on the first option screen cancels the wizard and writes nothing', async () => {
    const scene = sceneOf();
    scene.ports.options = scriptedInput([pressEscape]).ports;
    const {picker, result} = await started(scene);
    picker.accept('Alpine');
    deepStrictEqual([await result, scene.written], [{kind: 'cancelled'}, []]);
  });

  it('F-0803 BR-14: Back from the first option screen runs the template pick again, and the template chosen again is written with the new answers', async () => {
    const scene = sceneOf();
    scene.ports.options = scriptedInput([
      pressBack,
      takeDefaults,
      takeDefaults,
      takeDefaults,
      takeDefaults,
    ]).ports;
    const {picker, result} = await started(scene);
    picker.accept('Alpine');
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.pickers[1]?.accept('Alpine');
    await result;
    deepStrictEqual(
      [scene.pickers.length, scene.written.map(each => each.templateArgs)],
      [2, [{imageVariant: '3.23', flag: 'false'}]],
    );
  });

  it('F-0802 AC-19: Escape on the template pick cancels the wizard and writes nothing', async () => {
    const scene = sceneOf();
    const {picker, result} = await started(scene);
    picker.hide();
    deepStrictEqual([await result, scene.written], [{kind: 'cancelled'}, []]);
  });

  it('F-0802 AC-18: Learn More ends the wizard as cancelled', async () => {
    const scene = sceneOf();
    const {picker, result} = await started(scene);
    picker.accept('Learn More');
    deepStrictEqual([await result, scene.written], [{kind: 'cancelled'}, []]);
  });

  it('F-0802 AC-11: a custom template id is written with the metadata’s options and optional paths', async () => {
    const scene = sceneOf();
    deepStrictEqual(await customWritten(scene), [
      {
        targetFolder: '/work/ws',
        templateId: 'a/b/c',
        templateArgs: {size: '3'},
        features: [],
        omitPaths: ['a'],
      },
    ]);
  });

  it('F-0802 AC-9: a custom template id whose metadata could not be read is written with no options and no omitted path', async () => {
    const scene = sceneOf();
    scene.ports.pick.templateMetadata = () =>
      Promise.resolve({kind: 'configurationFailed', message: 'x'});
    deepStrictEqual(
      [await customWritten(scene), scene.warned],
      [
        [
          {
            targetFolder: '/work/ws',
            templateId: 'a/b/c',
            templateArgs: {},
            features: [],
            omitPaths: [],
          },
        ],
        [
          'the template a/b/c has no metadata, so every optional file is included',
        ],
      ],
    );
  });

  it('F-0802 AC-22: an existing Dockerfile is referred to: the written configuration is changed to name it when it names another', async () => {
    const scene = sceneOf();
    scene.root = [{name: 'api.Dockerfile', kind: 'file'}];
    scene.files.set(
      '/scratch/.devcontainer/devcontainer.json',
      '{\n  // keep\n  "build": {"dockerfile": "../Dockerfile"}\n}',
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'api.Dockerfile'");
    await result;
    deepStrictEqual(scene.writes, [
      [
        '/scratch/.devcontainer/devcontainer.json',
        '{\n  // keep\n  "build": {"dockerfile": "../api.Dockerfile"}\n}',
      ],
    ]);
  });

  it('F-0802 AC-22 (c3709-entry-win): the entry is referred to in the configuration of a scratch folder of a Windows host, at its backslash path', async () => {
    const scene = sceneOf();
    scene.scratch = 'C:\\tmp\\scratch';
    scene.root = [{name: 'api.Dockerfile', kind: 'file'}];
    scene.files.set(
      'C:\\tmp\\scratch\\.devcontainer\\devcontainer.json',
      '{"build": {"dockerfile": "../Dockerfile"}}',
    );
    const {picker, result} = await started(scene, 'C:\\work\\ws');
    picker.accept("From 'api.Dockerfile'");
    await result;
    deepStrictEqual(
      scene.writes.map(([file]) => file),
      ['C:\\tmp\\scratch\\.devcontainer\\devcontainer.json'],
    );
  });

  it('F-0802 AC-22: the written configuration is left as it is when it already names the entry', async () => {
    const scene = sceneOf();
    scene.root = [{name: 'Dockerfile', kind: 'file'}];
    scene.files.set(
      '/scratch/.devcontainer/devcontainer.json',
      '{"build": {"dockerfile": "../Dockerfile"}}',
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'Dockerfile'");
    await result;
    deepStrictEqual(scene.writes, []);
  });

  it('F-0802 AC-22: a written configuration with no build gets one that names the entry, and a text that is no object is rewritten as one', async () => {
    const scene = sceneOf();
    scene.root = [{name: 'Dockerfile', kind: 'file'}];
    scene.files.set('/scratch/.devcontainer/devcontainer.json', '[1]');
    const {picker, result} = await started(scene);
    picker.accept("From 'Dockerfile'");
    await result;
    deepStrictEqual(
      scene.writes.map(([, text]) =>
        text.includes('"dockerfile": "../Dockerfile"'),
      ),
      [true],
    );
  });

  it('F-0802 AC-22: a From row with no existing-Dockerfile template in the catalogue fails the wizard with the catalogue failure shown', async () => {
    const scene = sceneOf(() => Promise.resolve(FLAT_INDEX));
    scene.root = [{name: 'Dockerfile', kind: 'file'}];
    const {picker, result} = await started(scene);
    picker.accept("From 'Dockerfile'");
    deepStrictEqual(
      [await result, scene.failures],
      [
        {
          kind: 'failed',
          detail: 'the catalogue has no docker-existing-dockerfile template',
        },
        [
          "The list of dev container templates couldn't be downloaded: the catalogue has no docker-existing-dockerfile template",
        ],
      ],
    );
  });

  it('F-0801 AC-30: a write that failed or was cancelled is the wizard’s outcome', async () => {
    const failed = sceneOf();
    failed.outcome = {kind: 'failed', detail: 'read-only'};
    const first = await started(failed);
    first.picker.accept('Alpine');
    const cancelled = sceneOf();
    cancelled.outcome = {kind: 'cancelled'};
    const second = await started(cancelled);
    second.picker.accept('Alpine');
    deepStrictEqual(
      [await first.result, await second.result],
      [{kind: 'failed', detail: 'read-only'}, {kind: 'cancelled'}],
    );
  });

  it('F-0802 BR-14: with no specification collection the log says so once and the flat list shows', async () => {
    const scene = sceneOf(() => Promise.resolve(FLAT_INDEX));
    const {picker} = await started(scene);
    deepStrictEqual(
      [scene.logged, picker.items.map(each => each.label)],
      [
        [
          'the catalogue has no specification template collection; the flat list is shown',
        ],
        ['Learn More', 'Alpine'],
      ],
    );
  });

  it('F-0801 BR-5, F-0413 6.2: the stage list is the template pick, the Compose service, the template’s options, Select Features, the Features’ options and the optional paths', () => {
    const scene = sceneOf();
    const stages = stagesWithoutFeatures(scene);
    deepStrictEqual(
      stages.map(each => each.name),
      [
        'templatePick',
        'composeService',
        'templateOptions',
        'selectFeatures',
        'featureOptions',
        'optionalPaths',
      ],
    );
  });

  /** The Select Features stage over a catalogue of one Feature, with the screen played by `step`. */
  function featuresStageOver(step: Step) {
    const scene = sceneOf();
    scene.ports.options = scriptedInput([step]).ports;
    const stages = stagesOf(
      {
        kind: 'catalogue',
        templates: [ALPINE],
        features: [
          {
            id: 'ghcr.io/x/features/git',
            version: '1.3.2',
            name: 'Git',
            options: {},
          },
        ],
      },
      {
        ...scene.ports,
        title: 'T',
        facts: {rootEntries: [], files: [], truncated: false},
        roots: [],
      } satisfies StagePorts,
    );
    return stages.find(stage => stage.name === 'selectFeatures');
  }

  it('F-0804 BR-7, AC-16: Back from Select Features goes back with nothing kept, and Escape cancels the wizard', async () => {
    deepStrictEqual(
      [
        await featuresStageOver(pressBack)?.execute(INITIAL, undefined, NEVER),
        await featuresStageOver(pressEscape)?.execute(
          INITIAL,
          undefined,
          NEVER,
        ),
      ],
      [{kind: 'back', keep: false}, {kind: 'cancelled'}],
    );
  });

  it('F-0804 BR-9: Back from a later stage with keep opens Select Features with the Features checked before', async () => {
    const seen: string[][] = [];
    const stage = featuresStageOver(picker => {
      seen.push(picker.selectedItems.map(each => each.label));
      pressEscape(picker);
    });
    await stage?.execute(
      INITIAL,
      {
        state: {
          ...INITIAL,
          features: [{id: 'ghcr.io/x/features/git:1', options: {}}],
        },
      },
      NEVER,
    );
    deepStrictEqual(seen, [['Git']]);
  });

  it('F-0804 BR-8, BR-11, AC-5: the Features checked and the mode of the button are in the state, and the write takes the Features in order', async () => {
    const scene = sceneOf();
    scene.ports.options = scriptedInput([
      picker => {
        picker.selectedItems = picker.items;
        picker.trigger(FINISH_BUTTON);
      },
    ]).ports;
    scene.ports.catalogue.download = () =>
      Promise.resolve(
        JSON.stringify({
          collections: [
            {
              templates: [
                {id: `${PREFIX}alpine`, version: '1', name: 'Alpine'},
              ],
              features: [
                {id: 'ghcr.io/x/features/git', version: '1.3.2', name: 'Git'},
              ],
            },
          ],
        }),
      );
    const {picker, result} = await started(scene);
    picker.accept('Alpine');
    await result;
    deepStrictEqual(
      scene.written.map(each => each.features),
      [[{id: 'ghcr.io/x/features/git:1', options: {}}]],
    );
  });

  /** A catalogue with an Alpine template and the Feature `Lab Options`, which declares a boolean and an enum. */
  function labCatalogue(): string {
    return JSON.stringify({
      collections: [
        {
          templates: [{id: `${PREFIX}alpine`, version: '1', name: 'Alpine'}],
          features: [
            {
              id: 'ghcr.io/x/features/lab',
              version: '1.0.0',
              name: 'Lab Options',
              options: {
                enabled: {type: 'boolean', default: true},
                level: {type: 'string', enum: ['low', 'high'], default: 'low'},
              },
            },
          ],
        },
      ],
    });
  }

  /** Runs the wizard over the lab catalogue to its end, the Features' screens played by `steps`. */
  async function ranOverLab(steps: Step[]) {
    const scene = sceneOf();
    const input = scriptedInput(steps);
    scene.ports.options = input.ports;
    scene.ports.catalogue.download = () => Promise.resolve(labCatalogue());
    const {picker, result} = await started(scene);
    picker.accept('Alpine');
    await result;
    return {scene, input, result};
  }

  it('F-0803 AC-11, BR-5: OK on Select Features with a Feature that declares options asks Keep Defaults or Configure Options, and Keep Defaults writes the Feature as {}', async () => {
    const {scene, input} = await ranOverLab([
      picker => {
        picker.acceptChecked(['Lab Options']);
      },
      pick('Keep Defaults'),
    ]);
    deepStrictEqual(
      [scene.written.map(each => each.features), input.pickers[1]?.title],
      [
        [[{id: 'ghcr.io/x/features/lab:1', options: {}}]],
        'Keep Feature defaults or configure options?',
      ],
    );
  });

  it('F-0803 AC-25, BR-14: Back in the Features’ walk reopens Select Features with nothing checked', async () => {
    const {input} = await ranOverLab([
      picker => {
        picker.acceptChecked(['Lab Options']);
      },
      pick('Configure Options'),
      pressBack,
      pressEscape,
    ]);
    deepStrictEqual(
      [
        input.pickers.map(each => each.title),
        input.pickers[3]?.selectedItems.length,
      ],
      [
        [
          'Select Features',
          'Keep Feature defaults or configure options?',
          "Select boolean options for 'Lab Options'",
          'Select Features',
        ],
        0,
      ],
    );
  });

  it('coverage-117: an Escape in a Feature’s options walk ends the wizard cancelled, writing nothing', async () => {
    const {scene, input, result} = await ranOverLab([
      picker => {
        picker.acceptChecked(['Lab Options']);
      },
      pick('Configure Options'),
      pressEscape,
    ]);
    deepStrictEqual(
      [await result, scene.written, input.pickers.map(each => each.title)],
      [
        {kind: 'cancelled'},
        [],
        [
          'Select Features',
          'Keep Feature defaults or configure options?',
          "Select boolean options for 'Lab Options'",
        ],
      ],
    );
  });

  it('F-0803 BR-8: a Feature the catalogue does not list keeps its entry and asks nothing', async () => {
    const scene = sceneOf();
    const input = scriptedInput([]);
    scene.ports.options = input.ports;
    const stages = stagesWithoutFeatures(scene);
    const result = await stages
      .find(stage => stage.name === 'featureOptions')
      ?.execute(
        {
          ...INITIAL,
          features: [{id: 'ghcr.io/x/features/gone:1', options: {}}],
          featureMode: 'configure',
        },
        undefined,
        NEVER,
      );
    deepStrictEqual(
      [result?.kind === 'next' && result.state.features, input.pickers.length],
      [[{id: 'ghcr.io/x/features/gone:1', options: {}}], 0],
    );
  });

  /** The optional paths stage over the state of a template with `paths`, the screen played by `steps`. */
  async function optionalStageOver(
    paths: readonly string[],
    steps: Step[],
    extra: Partial<WizardState> = {},
  ) {
    const scene = sceneOf();
    const input = scriptedInput(steps);
    scene.ports.options = input.ports;
    const stages = stagesWithoutFeatures(scene);
    const result = await stages
      .find(stage => stage.name === 'optionalPaths')
      ?.execute(
        {
          ...INITIAL,
          template: {...NO_TEMPLATE, id: 'a/b/c', optionalPaths: paths},
          omitPaths: ['stale'],
          ...extra,
        },
        undefined,
        NEVER,
      );
    return {scene, input, result};
  }

  it('F-0805 7.E1: a template that declares no optional path shows nothing, leaves nothing out and logs nothing', async () => {
    const {scene, input, result} = await optionalStageOver([], []);
    deepStrictEqual(
      [
        result?.kind === 'next' && [result.state.omitPaths, result.shown],
        input.pickers.length,
        scene.warned,
        scene.logged,
      ],
      [[[], false], 0, [], []],
    );
  });

  it('F-0805 7.E2: a custom id with no metadata shows nothing, leaves nothing out and warns in the log only', async () => {
    const {scene, result} = await optionalStageOver([], [], {
      metadataMissing: true,
    });
    deepStrictEqual(
      [result?.kind === 'next' && result.shown, scene.warned, scene.logged],
      [
        false,
        [
          'the template a/b/c has no metadata, so every optional file is included',
        ],
        [],
      ],
    );
  });

  it('F-0805 AC-4: OK sets what was not checked as the paths to leave out, and the screen counts as shown', async () => {
    const {result} = await optionalStageOver(
      ['x.txt', 'y.txt'],
      [checking(['y.txt'])],
    );
    deepStrictEqual(
      result?.kind === 'next' && [result.state.omitPaths, result.shown],
      [['x.txt'], true],
    );
  });

  it('F-0805 AC-9, AC-18: Back keeps the answer of the stage before it', async () => {
    const {result} = await optionalStageOver(['x.txt'], [pressBack]);
    deepStrictEqual(result, {kind: 'back', keep: true});
  });

  it('F-0801 BR-5: with the location ports the location stage runs before the template pick', () => {
    const scene = sceneOf();
    const stages = stagesOf(
      {kind: 'catalogue', templates: [ALPINE], features: []},
      {
        ...scene.ports,
        location: locationOf(scene),
        title: 'T',
        facts: {rootEntries: [], files: [], truncated: false},
        roots: [],
      } satisfies StagePorts,
    );
    deepStrictEqual(
      stages.map(each => each.name),
      [
        'location',
        'templatePick',
        'composeService',
        'templateOptions',
        'selectFeatures',
        'featureOptions',
        'optionalPaths',
      ],
    );
  });

  it('F-0302 AC-4: a write to the user data target gets the display path with ~ and then the marker of the folder, and the workspace target gets neither', async () => {
    const userData = sceneOf();
    userData.ports = {...userData.ports, location: locationOf(userData)};
    const first = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      userData.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    userData.locationPickers[0]?.accept(
      'Add configuration to user data folder',
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    userData.pickers[0]?.accept('Alpine');
    await first;
    const workspace = sceneOf();
    const second = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      workspace.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    workspace.pickers[0]?.accept('Alpine');
    await second;
    deepStrictEqual(
      [
        userData.written.map(each => each.displayPath?.('x/y.json')),
        userData.writes,
        workspace.written.map(each => each.displayPath),
        workspace.writes,
      ],
      [
        [path.join('~', 'configs', 'ws', 'x', 'y.json')],
        [
          [
            stored('ws', '.devcontainer', '.devcontainer-internal.json'),
            '// Maintained by the Dev Container extension\n{"rootFolder":"/home/a/ws"}\n',
          ],
        ],
        [undefined],
        [],
      ],
    );
  });

  /** Ports whose store holds a slot of `/home/a/ws`, and whose dialog answers `answer`; the removals are recorded. */
  function withSlot(
    scene: Scene,
    answer: string | undefined,
    removed: string[],
  ): WizardPorts {
    const marker =
      '// Maintained by the Dev Container extension\n{"rootFolder":"/home/a/ws"}\n';
    return {
      ...scene.ports,
      location: {
        ...locationOf(scene),
        store: {
          folderNames: () => Promise.resolve(['ws']),
          readText: file =>
            Promise.resolve(
              file.endsWith('.devcontainer-internal.json') ? marker : '{}',
            ),
        },
      },
      stored: {
        ...scene.ports.stored,
        files: {
          ...scene.ports.stored.files,
          removeFolder: folder => {
            removed.push(folder);
            return Promise.resolve();
          },
        },
        show: () => Promise.resolve(answer),
      },
    };
  }

  /** Runs the wizard over a store holding the folder's slot, answers the location pick with `choice` and waits for the template pick. */
  async function pastLocation(
    scene: Scene,
    choice: string,
    answer?: string,
    removed: string[] = [],
  ): Promise<{result: ReturnType<typeof runWizard>}> {
    scene.ports = withSlot(scene, answer, removed);
    const result = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      scene.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.locationPickers[0]?.accept(choice);
    await new Promise(resolve => setTimeout(resolve, 0));
    return {result};
  }

  const COPY = 'Copy existing configuration to workspace';

  it('F-0801 AC-8: with a stored configuration and the workspace chosen the chooser offers the copy, and Delete in S108 ends the wizard with the workspace file written and the slot removed', async () => {
    const scene = sceneOf();
    const removed: string[] = [];
    const {result} = await pastLocation(
      scene,
      'Add configuration to workspace',
      'Delete',
      removed,
    );
    const offered = scene.pickers[0]?.items.map(each => each.label);
    scene.pickers[0]?.accept(COPY);
    deepStrictEqual(
      [offered?.slice(0, 2), await result, removed, scene.written.length],
      [
        ['From a predefined container configuration template...', COPY],
        {
          kind: 'written',
          files: [CONFIG_FILE],
          target: '/home/a/ws',
          place: 'workspace',
        },
        [stored('ws')],
        0,
      ],
    );
  });

  it('F-0302 AC-34: the Open File button of the copy row ends the wizard with the stored file to show and nothing written', async () => {
    const scene = sceneOf();
    const {result} = await pastLocation(
      scene,
      'Add configuration to workspace',
    );
    scene.pickers[0]?.pressButton(COPY);
    deepStrictEqual(
      [await result, scene.written.length],
      [
        {
          kind: 'openStored',
          file: stored('ws', '.devcontainer', 'devcontainer.json'),
        },
        0,
      ],
    );
  });

  it('F-0801 AC-8: the copy is not offered when the configuration goes to the user data folder', async () => {
    const scene = sceneOf();
    const {result} = await pastLocation(
      scene,
      'Add configuration to user data folder',
    );
    const labelsShown = scene.pickers[0]?.items.map(each => each.label);
    scene.pickers[0]?.hide();
    await result;
    deepStrictEqual(labelsShown?.includes(COPY), false);
  });

  it('F-0801 AC-3: Escape on the location pick cancels the wizard before any template is asked', async () => {
    const scene = sceneOf();
    scene.ports = {...scene.ports, location: locationOf(scene)};
    const result = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      scene.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.locationPickers[0]?.hide();
    deepStrictEqual(
      [await result, scene.pickers.length, scene.written.length],
      [{kind: 'cancelled'}, 0, 0],
    );
  });

  it('F-0302 AC-35: a user data write that was cancelled or failed writes no marker', async () => {
    const scene = sceneOf();
    scene.outcome = {kind: 'cancelled'};
    const result = runWizard(
      {
        title: 'T',
        folder: '/home/a/ws',
        target: {kind: 'userData', slot: 'ws'},
      },
      scene.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.pickers[0]?.accept('Alpine');
    deepStrictEqual([await result, scene.writes], [{kind: 'cancelled'}, []]);
  });

  it('F-0801 BR-5: a request aimed at a slot of the store writes into that slot’s folder', async () => {
    const scene = sceneOf();
    const result = runWizard(
      {title: 'T', folder: '/work/ws', target: {kind: 'userData', slot: 'one'}},
      scene.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.pickers[0]?.accept('Alpine');
    deepStrictEqual(
      [await result, scene.written.map(each => each.targetFolder)],
      [
        {
          kind: 'written',
          files: ['.devcontainer/devcontainer.json'],
          target: stored('one'),
          place: 'userData',
        },
        [stored('one')],
      ],
    );
  });

  /** A scene whose location stage refuses the store; the location pick is answered with `choice`. */
  async function refusingStore(choice: string): Promise<{
    scene: Scene;
    outcome: string;
  }> {
    const scene = sceneOf();
    scene.ports = {
      ...scene.ports,
      location: {
        ...locationOf(scene),
        refuseStore: folder => new Error(`refused ${folder}`),
      },
    };
    const result = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      scene.ports,
      NEVER,
    ).then(
      outcome => outcome.kind,
      (caught: unknown) => (caught as Error).message,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.locationPickers[0]?.accept(choice);
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.pickers[0]?.accept('Alpine');
    return {scene, outcome: await result};
  }

  it('F-0801 AC-14: with refuseStore set, a write to the store throws its error after the stages, and nothing is written', async () => {
    const {scene, outcome} = await refusingStore(
      'Add configuration to user data folder',
    );
    deepStrictEqual(
      [
        outcome.startsWith(`refused ${STORE_CONFIGS}${path.sep}`),
        scene.pickers.length,
        scene.writes,
        scene.written,
      ],
      [true, 1, [], []],
    );
  });

  it('F-0801 AC-14: with refuseStore set, a write to the workspace goes on', async () => {
    const {scene, outcome} = await refusingStore(
      'Add configuration to workspace',
    );
    deepStrictEqual(
      [outcome, scene.written.map(each => each.targetFolder)],
      ['written', ['/home/a/ws']],
    );
  });

  it('F-0801 AC-1: the runner the commands use titles the pick S024 and writes into the folder it is given', async () => {
    const scene = sceneOf();
    const result = wizardRunnerOf(scene.ports)('/work/ws', []);
    await new Promise(resolve => setTimeout(resolve, 0));
    const [picker] = scene.pickers;
    picker?.accept('Alpine');
    deepStrictEqual(
      [picker?.title, (await result).kind, scene.written.length],
      ['Add Dev Container Configuration Files', 'written', 1],
    );
  });
});

describe('the wizard’s Compose path (card containers-145)', () => {
  const COMPOSE_INDEX = JSON.stringify({
    collections: [
      {
        sourceInformation: {repository: SPECIFICATION},
        templates: [
          {
            id: `${PREFIX}docker-existing-docker-compose`,
            version: '1',
            name: 'Existing Docker Compose (Extend)',
            optionalPaths: ['.github/dependabot.yml'],
          },
        ],
      },
    ],
  });

  /** The configuration the existing-Compose template writes. */
  const TEMPLATE_CONFIGURATION =
    '{\n\t"name": "Existing Docker Compose (Extend)",\n\t"dockerComposeFile": [\n\t\t"../docker-compose.yml",\n\t\t"docker-compose.yml"\n\t],\n\t"service": "your-service-name-here"\n}\n';

  /** The compose file the existing-Compose template writes beside it. */
  const TEMPLATE_COMPOSE =
    "version: '3.8'\nservices:\n  # Update this to the name of the service\n  your-service-name-here:\n    command: sleep infinity\n";

  /** A scene whose root holds `entry` with `text`, the template's two files written in the scratch folder, and the screens played by `steps`. */
  function composeScene(
    entry: string,
    text: string,
    steps: Step[],
    windows = false,
  ) {
    const scene = sceneOf(() => Promise.resolve(COMPOSE_INDEX));
    scene.root = [{name: entry, kind: 'file'}];
    // A Windows host writes its folders with backslashes, the editor's folder and the scratch folder alike.
    scene.scratch = windows ? 'C:\\tmp\\scratch' : '/scratch';
    const separator = windows ? '\\' : '/';
    const folder = windows ? 'C:\\work\\ws' : '/work/ws';
    scene.files.set(`${folder}${separator}${entry}`, text);
    scene.files.set(
      `${scene.scratch}${separator}.devcontainer${separator}devcontainer.json`,
      TEMPLATE_CONFIGURATION,
    );
    scene.files.set(
      `${scene.scratch}${separator}.devcontainer${separator}docker-compose.yml`,
      TEMPLATE_COMPOSE,
    );
    const input = scriptedInput([
      ...steps,
      takeDefaults,
      takeDefaults,
      takeDefaults,
      takeDefaults,
    ]);
    scene.ports.options = input.ports;
    return {scene, input};
  }

  /** The written text of `file`, the last write of it. */
  function writtenText(scene: Scene, file: string): string | undefined {
    return scene.writes.filter(([name]) => name === file).at(-1)?.[1];
  }

  it('F-0413 AC-3, F-0801 AC-21, F-0802 AC-32: two services give the service pick, and the picked one is the service of both written files', async () => {
    const {scene, input} = composeScene(
      'docker-compose.yml',
      'services:\n  web: {}\n  db: {}\n',
      [pick('db')],
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    await result;
    const configuration = JSON.parse(
      writtenText(scene, '/scratch/.devcontainer/devcontainer.json') ?? '{}',
    ) as Record<string, unknown>;
    deepStrictEqual(
      [
        input.pickers[0]?.placeholder,
        configuration.dockerComposeFile,
        configuration.service,
        writtenText(scene, '/scratch/.devcontainer/docker-compose.yml')?.split(
          '\n',
        )[3],
        scene.written.map(request => request.templateId),
      ],
      [
        'Select a service',
        ['../docker-compose.yml', 'docker-compose.yml'],
        'db',
        '  db:',
        [`${PREFIX}docker-existing-docker-compose`],
      ],
    );
  });

  it('F-0413 AC-54 (c3709-compose-win): the compose file of a Windows folder is read at its backslash path, and the configuration and the generated file are written in the Windows scratch folder at theirs', async () => {
    const {scene} = composeScene(
      'compose.yaml',
      'services:\n  app: {}\n',
      [],
      true,
    );
    const {picker, result} = await started(scene, 'C:\\work\\ws');
    picker.accept("From 'compose.yaml'");
    await result;
    deepStrictEqual(
      [
        scene.writes.map(([file]) => file),
        (
          JSON.parse(
            writtenText(
              scene,
              'C:\\tmp\\scratch\\.devcontainer\\devcontainer.json',
            ) ?? '{}',
          ) as Record<string, unknown>
        ).service,
      ],
      [
        [
          'C:\\tmp\\scratch\\.devcontainer\\devcontainer.json',
          'C:\\tmp\\scratch\\.devcontainer\\docker-compose.yml',
        ],
        'app',
      ],
    );
  });

  it('F-0302 AC-4 (c3709-display-win): the display path of a write to the user data of a Windows host is joined with backslashes', async () => {
    const scene = sceneOf();
    scene.ports = {
      ...scene.ports,
      slotFolder: slot => `C:\\store\\configs\\${slot}`,
      // A home that holds no slot on any drive, so the display path stays whole where the checkout is on C:.
      location: {...locationOf(scene), home: '/home/a'},
    };
    const result = runWizard(
      {title: 'T', folder: '/home/a/ws'},
      scene.ports,
      NEVER,
    );
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.locationPickers[0]?.accept('Add configuration to user data folder');
    await new Promise(resolve => setTimeout(resolve, 0));
    scene.pickers[0]?.accept('Alpine');
    await result;
    deepStrictEqual(
      scene.written.map(each => each.displayPath?.('x/y.json')),
      ['C:\\store\\configs\\ws\\x\\y.json'],
    );
  });

  it('F-0413 AC-54, F-0801 AC-33: one service in compose.yaml is used with no pick, and the picked file comes first', async () => {
    const {scene, input} = composeScene(
      'compose.yaml',
      'services:\n  app: {}\n',
      [],
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'compose.yaml'");
    await result;
    const configuration = JSON.parse(
      writtenText(scene, '/scratch/.devcontainer/devcontainer.json') ?? '{}',
    ) as Record<string, unknown>;
    deepStrictEqual(
      [
        input.pickers.some(each => each.placeholder === 'Select a service'),
        configuration.dockerComposeFile,
        configuration.service,
      ],
      [false, ['../compose.yaml', 'docker-compose.yml'], 'app'],
    );
  });

  it('F-0413 AC-4, AC-27: no service gives "service": "" and the nameless placeholder in the generated file', async () => {
    const {scene} = composeScene('docker-compose.yml', 'services:\n', []);
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    await result;
    deepStrictEqual(
      [
        (
          JSON.parse(
            writtenText(scene, '/scratch/.devcontainer/devcontainer.json') ??
              '{}',
          ) as Record<string, unknown>
        ).service,
        writtenText(scene, '/scratch/.devcontainer/docker-compose.yml')?.split(
          '\n',
        )[3],
      ],
      ['', '  :'],
    );
  });

  it('F-0801 AC-11: a written configuration that is no object is rewritten as one that names the file and the service', async () => {
    const {scene} = composeScene(
      'docker-compose.yml',
      'services:\n  app: {}\n',
      [],
    );
    scene.files.set('/scratch/.devcontainer/devcontainer.json', '[1]');
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    await result;
    deepStrictEqual(
      JSON.parse(
        writtenText(scene, '/scratch/.devcontainer/devcontainer.json') ?? '{}',
      ),
      {
        dockerComposeFile: ['../docker-compose.yml', 'docker-compose.yml'],
        service: 'app',
      },
    );
  });

  it('F-0413 AC-61: Back from the service pick shows the chooser again, and nothing is written', async () => {
    const {scene} = composeScene(
      'docker-compose.yml',
      'services:\n  web: {}\n  db: {}\n',
      [pressBack],
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    const again = scene.pickers[1];
    const shownAgain = [again?.placeholder, again?.items.length];
    again?.hide();
    await result;
    deepStrictEqual(
      [shownAgain, scene.written],
      [['How would you like to create your container configuration?', 3], []],
    );
  });

  it('F-0413 AC-26: Escape at the service pick ends the wizard silently with nothing written', async () => {
    const {scene} = composeScene(
      'docker-compose.yml',
      'services:\n  web: {}\n  db: {}\n',
      [pressEscape],
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    deepStrictEqual(
      [await result, scene.written, scene.failures],
      [{kind: 'cancelled'}, [], []],
    );
  });

  it('F-0413 7.E2: a compose file that isn’t YAML fails the command with its error, and nothing is written', async () => {
    const {scene} = composeScene(
      'docker-compose.yml',
      'services:\n  web: [\n',
      [],
    );
    const {picker, result} = await started(scene);
    picker.accept("From 'docker-compose.yml'");
    const failure = await result.then(
      () => 'resolved',
      (caught: unknown) => (caught instanceof Error ? 'error' : 'other'),
    );
    deepStrictEqual([failure, scene.written], ['error', []]);
  });
});

describe('the wizard with a name step (F-0806, card #1979)', () => {
  function pause(): Promise<unknown> {
    return new Promise(resolve => setTimeout(resolve, 0));
  }
  const naming = {volumes: () => Promise.resolve(new Set(['alpine']))};

  /** A scene whose screens after the template pick are played by `steps`, then by the defaults. */
  function namedScene(...steps: Step[]) {
    const scene = sceneOf();
    const input = scriptedInput([
      ...steps,
      ...Array<Step>(8).fill(takeDefaults),
    ]);
    scene.ports = {...scene.ports, options: input.ports, naming};
    return {scene, screens: input.pickers};
  }

  async function runNamed(scene: Scene): Promise<{
    result: ReturnType<typeof runWizard>;
    templates: FakePicker;
  }> {
    const result = runWizard(
      {title: 'T', folder: '/scratch'},
      scene.ports,
      NEVER,
    );
    await pause();
    const [templates] = scene.pickers;
    if (templates === undefined) {
      throw new Error('the wizard made no quick pick');
    }
    templates.accept('Alpine');
    await pause();
    return {result, templates};
  }

  it('F-0806 5.0, 6.1: the name step follows the template pick, and the screens after it go with it', () => {
    const {scene} = namedScene();
    const stages = stagesWithoutFeatures(scene);
    deepStrictEqual(
      stages.map(each => each.name),
      [
        'templatePick',
        'containerName',
        'composeService',
        'templateOptions',
        'selectFeatures',
        'featureOptions',
        'optionalPaths',
      ],
    );
  });

  it('F-0806 AC-3, AC-4: Create Dev Container writes the template with its defaults under the name, which is the template’s id with the first free suffix, and shows no other screen', async () => {
    const {scene, screens} = namedScene(takeDefaults);
    const {result} = await runNamed(scene);
    deepStrictEqual(
      [
        await result,
        scene.written.map(each => each.templateArgs),
        screens.length,
        screens[0]?.value,
      ],
      [
        {
          kind: 'written',
          files: ['.devcontainer/devcontainer.json'],
          target: '/scratch',
          place: 'workspace',
          name: 'alpine-2',
        },
        [{}],
        1,
        'alpine-2',
      ],
    );
  });

  it('F-0806 AC-6: Additional Options goes on through the template’s options with the name typed', async () => {
    const {scene, screens} = namedScene(picker => {
      picker.type('mine');
      picker.accept('Additional Options...');
    });
    const {result} = await runNamed(scene);
    const outcome = await result;
    deepStrictEqual(
      [outcome.kind === 'written' ? outcome.name : outcome, screens.length > 1],
      ['mine', true],
    );
  });

  it('F-0806 6.7: Back from the name step shows the template pick again, and the same template picked has its own default, not the text edited', async () => {
    const opened: string[] = [];
    const {scene} = namedScene(
      picker => {
        opened.push(picker.value);
        picker.type('edited');
        pressBack(picker);
      },
      picker => {
        opened.push(picker.value);
        takeDefaults(picker);
      },
    );
    const {result} = await runNamed(scene);
    await pause();
    scene.pickers[1]?.accept('Alpine');
    const outcome = await result;
    deepStrictEqual(
      [
        scene.pickers.length,
        opened,
        outcome.kind === 'written' ? outcome.name : outcome,
      ],
      [2, ['alpine-2', 'alpine-2'], 'alpine-2'],
    );
  });

  it('F-0806 6.7: Back from the options screen reopens the name step with the text as it was left', async () => {
    const {scene, screens} = namedScene(
      picker => {
        picker.type('mine');
        picker.accept('Additional Options...');
      },
      pressBack,
      takeDefaults,
    );
    const {result} = await runNamed(scene);
    const outcome = await result;
    deepStrictEqual(
      [screens[2]?.value, outcome.kind === 'written' ? outcome.name : outcome],
      ['mine', 'mine'],
    );
  });

  it('F-0806 6.6, AC-13: Escape at the name step ends the wizard cancelled with nothing written', async () => {
    const {scene} = namedScene(pressEscape);
    const {result} = await runNamed(scene);
    deepStrictEqual([await result, scene.written], [{kind: 'cancelled'}, []]);
  });
});

/** A scene whose three ports make picks that start without `ignoreFocusOut`, and the option picks they made. */
function focusLostScene(): {scene: Scene; optionPickers: FakeOptionPicker[]} {
  const scene = sceneOf();
  const optionPickers: FakeOptionPicker[] = [];
  const {pick: pickPorts, options} = scene.ports;
  const location = locationOf(scene);
  scene.ports = {
    ...scene.ports,
    pick: {
      ...pickPorts,
      createQuickPick: () => {
        const picker = pickPorts.createQuickPick();
        picker.ignoreFocusOut = false;
        return picker;
      },
    },
    options: {
      ...options,
      createQuickPick: () => {
        const picker = options.createQuickPick() as FakeOptionPicker;
        picker.ignoreFocusOut = false;
        optionPickers.push(picker);
        return picker;
      },
    },
    location: {
      ...location,
      createQuickPick: () => {
        const picker = location.createQuickPick();
        picker.ignoreFocusOut = false;
        return picker;
      },
    },
  };
  return {scene, optionPickers};
}

/** Runs the wizard in `/work/ws` of `scene` through its location pick, the workspace row taken, and Alpine. */
async function throughAlpine(
  scene: Scene,
): Promise<ReturnType<typeof runWizard>> {
  const result = runWizard(
    {title: 'T', folder: '/work/ws'},
    scene.ports,
    NEVER,
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  const [location] = scene.locationPickers;
  location?.accept('Add configuration to workspace');
  await new Promise(resolve => setTimeout(resolve, 0));
  scene.pickers[0]?.accept('Alpine');
  return result;
}

describe('the wizard’s picks as one chain (card #5902)', () => {
  it('F-0413 7.E2, F-0801 7.E4: the pick of each of the three ports is shown kept open on focus out', async () => {
    const {scene, optionPickers} = focusLostScene();
    await throughAlpine(scene);
    deepStrictEqual(
      [
        scene.locationPickers.map(each => each.ignoreFocusOut),
        scene.pickers.map(each => each.ignoreFocusOut),
        optionPickers.length > 0 &&
          optionPickers.every(each => each.ignoreFocusOut),
      ],
      [[true], [true], true],
    );
  });

  it('F-0413 7.E2: a run that returns hides the last pick it showed', async () => {
    const {scene, optionPickers} = focusLostScene();
    const outcome = await throughAlpine(scene);
    deepStrictEqual(
      [outcome.kind, optionPickers.at(-1)?.hidden],
      ['written', true],
    );
  });

  it('F-0413 7.E2: a run that throws leaves its last pick shown, and an accept on it then only disposes it', async () => {
    const {scene, optionPickers} = focusLostScene();
    let writes = 0;
    scene.ports = {
      ...scene.ports,
      write: () => {
        writes += 1;
        return Promise.reject(new Error('compose file not parsed'));
      },
    };
    const thrown = await throughAlpine(scene).then(
      () => 'returned',
      (caught: unknown) => String(caught),
    );
    const last = optionPickers.at(-1);
    const shownAfterThrow = last?.hidden === false;
    last?.acceptFocused();
    await new Promise(resolve => setTimeout(resolve, 0));
    deepStrictEqual(
      [thrown, shownAfterThrow, last?.disposed, last?.hidden, writes],
      ['Error: compose file not parsed', true, true, false, 1],
    );
  });
});
