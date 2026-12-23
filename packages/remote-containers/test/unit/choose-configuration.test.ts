import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {CliFailure, ConfigurationResult} from '../../src/cli/cli-lines.ts';
import type {Candidate} from '../../src/config/discovery.ts';
import {
  chooseConfiguration,
  type ConfigurationChoice,
  type PickerAnswer,
} from '../../src/config/choose-configuration.ts';
import type {FirstCheckResult} from '../../src/engine/preflight.ts';
import {type Pending, pendingOf, settled, unhandledDuring} from './pending.ts';

const FOLDER = '/w/p';
const DOCKER = '/usr/bin/docker';
const ALPHA = '.devcontainer/a/devcontainer.json';
const BETA = '.devcontainer/b/devcontainer.json';
const ONLY = '.devcontainer/devcontainer.json';
const IMAGE = '{"name":"Alpha","image":"i"}';
const NEVER = new AbortController().signal;

/** What a row steers and what the fakes recorded. */
interface Scene {
  /** The content of each file, by its path relative to the folder. */
  contents: Record<string, string>;
  /** What the picker answers. */
  answer: PickerAnswer;
  /** What the error dialogs answer. */
  errorAnswer: string | undefined;
  /** What the warning answers. */
  warningAnswer: string | undefined;
  read: ConfigurationResult | CliFailure;
  /** What the CLI's read answers when a row wants to settle it by hand; else `read` is the answer. */
  reading: Promise<ConfigurationResult | CliFailure> | undefined;
  /** The engine check, which a row may hold open. */
  engineCheck: Promise<FirstCheckResult>;
  /** What the worktree setting is, as the command passes it. */
  mountGitWorktreeCommonDir: boolean;
  /** The configuration of the folder in the store of user data; none by default. */
  stored: Candidate | undefined;
  /** How many times the store was asked. */
  storedAsked: number;
  /** The configurations the folder's remotes map to under the roots; none by default. */
  mirrored: Candidate[];
  /** How many times the mirrored lookup was asked. */
  mirroredAsked: number;
  /** The absolute paths that exist besides the configuration files; none by default, so a named Dockerfile is missing. */
  existing: string[];
  /** What the Compose check answers; none when the flow has no such check. */
  composeCheck: FirstCheckResult | undefined;
  calls: string[];
  /** The title each picker was given. */
  titles: Array<string | undefined>;
  rows: unknown[];
  targets: unknown[];
  /** Whether the engine program can be spawned, as the port answers; none when the flow has no such port. */
  spawns: boolean | undefined;
  /** The results the next reads give, in turn, before `read` is the answer. */
  queued: Array<ConfigurationResult | CliFailure>;
  /** Whether each read asked for the merged configuration. */
  merged: Array<boolean | undefined>;
  sink: MemorySink;
}

function configurationOf(workspaceFolder: string): ConfigurationResult {
  return {
    kind: 'configuration',
    configuration: {},
    workspaceFolder,
    workspaceMount: undefined,
    mergedConfiguration: undefined,
  };
}

function sceneOf(contents: Scene['contents']): Scene {
  return {
    contents,
    answer: {kind: 'picked', index: 0},
    errorAnswer: undefined,
    warningAnswer: undefined,
    read: configurationOf('/workspaces/p'),
    reading: undefined,
    engineCheck: Promise.resolve('proceed'),
    mountGitWorktreeCommonDir: false,
    stored: undefined,
    storedAsked: 0,
    mirrored: [],
    mirroredAsked: 0,
    existing: [],
    composeCheck: undefined,
    calls: [],
    rows: [],
    titles: [],
    targets: [],
    merged: [],
    queued: [],
    spawns: undefined,
    sink: new MemorySink(),
  };
}

/** The listing of the folder a scene's relative paths describe. */
function listing(scene: Scene): Record<string, Array<[string, string]>> {
  const tree: Record<string, Array<[string, string]>> = {};
  for (const relative of Object.keys(scene.contents)) {
    const parts = relative.split('/');
    let folder = FOLDER;
    parts.forEach((part, index) => {
      const last = index === parts.length - 1;
      (tree[folder] ??= []).push([part, last ? 'file' : 'folder']);
      folder = `${folder}/${part}`;
    });
  }
  for (const [folder, entries] of Object.entries(tree)) {
    const seen = new Set<string>();
    tree[folder] = entries.filter(([name]) => {
      const fresh = !seen.has(name);
      seen.add(name);
      return fresh;
    });
  }
  return tree;
}

async function choose(
  scene: Scene,
  configFile?: string,
  switching?: {
    current: string;
    reconnectCurrent: boolean;
    windowFolder?: string;
  },
  external?: boolean,
  mergedRead?: boolean,
): Promise<ConfigurationChoice> {
  const tree = listing(scene);
  return chooseConfiguration(
    {
      folder: FOLDER,
      dockerPath: DOCKER,
      mountGitWorktreeCommonDir: scene.mountGitWorktreeCommonDir,
      features: {defaultFeatures: {}, lockfile: true},
      cancellation: NEVER,
      engineCheck: scene.engineCheck,
      ...(configFile === undefined ? {} : {configFile}),
      ...(switching === undefined ? {} : {switching}),
      ...(external === undefined ? {} : {external}),
      ...(mergedRead === undefined ? {} : {mergedRead}),
    },
    {
      files: {
        list: folder =>
          Promise.resolve(
            (tree[folder] ?? []).map(([name, kind]) => ({
              name,
              kind: kind as 'file' | 'folder',
            })),
          ),
        read: file => {
          scene.calls.push(`read ${file.slice(FOLDER.length + 1)}`);
          const content =
            scene.contents[file] ??
            scene.contents[file.slice(FOLDER.length + 1)];
          return Promise.resolve(
            content === undefined || content === 'unreadable'
              ? 'unreadable'
              : Buffer.from(content),
          );
        },
        exists: file => {
          scene.calls.push(
            `exists ${path.relative(FOLDER, file).split(path.sep).join('/')}`,
          );
          return Promise.resolve(scene.existing.includes(file));
        },
      },
      surfaces: {
        pick: (rows, placeholder, tooltip, title) => {
          scene.calls.push('pick');
          scene.titles.push(title);
          scene.rows.push([rows, placeholder, tooltip]);
          return Promise.resolve(scene.answer);
        },
        dialogs: {
          showError: (message, detail, items) => {
            scene.calls.push(
              `showError ${JSON.stringify([message, detail, items])}`,
            );
            return Promise.resolve(scene.errorAnswer);
          },
          revealLog: () => {
            scene.calls.push('revealLog');
          },
        },
        showWarning: (message, detail, items) => {
          scene.calls.push(
            `showWarning ${JSON.stringify([message, detail, items])}`,
          );
          return Promise.resolve(scene.warningAnswer);
        },
        openPreview: file => {
          scene.calls.push(`openPreview ${file.slice(FOLDER.length + 1)}`);
          return Promise.resolve();
        },
      },
      stored: () => {
        scene.storedAsked += 1;
        return Promise.resolve(scene.stored);
      },
      mirrored: () => {
        scene.mirroredAsked += 1;
        return Promise.resolve(scene.mirrored);
      },
      useTemplate: folder => {
        scene.calls.push(`useTemplate ${folder}`);
        return Promise.resolve();
      },
      // eslint-disable-next-line id-length -- the choice's dependency is named cli
      cli: {
        readConfiguration: (
          target,
          containerId,
          onEvent,
          cancellation,
          onStdin,
          includeMerged,
        ) => {
          scene.targets.push([target, containerId]);
          scene.merged.push(includeMerged);
          scene.calls.push('readConfiguration');
          onEvent({
            kind: 'log',
            level: 3,
            text: 'reading',
            channel: undefined,
            type: 'text',
            timestamp: undefined,
            startTimestamp: undefined,
          });
          onEvent({
            kind: 'progress',
            name: 'Reading',
            status: 'running',
            detail: undefined,
          });
          return (
            scene.reading ?? Promise.resolve(scene.queued.shift() ?? scene.read)
          );
        },
      },
      ...(scene.spawns === undefined
        ? {}
        : {
            programSpawns: () => {
              scene.calls.push('programSpawns');
              return Promise.resolve(scene.spawns ?? true);
            },
          }),
      ...(scene.composeCheck === undefined
        ? {}
        : {
            composeCheck: (folder: string) => {
              scene.calls.push(`composeCheck ${folder}`);
              return Promise.resolve(scene.composeCheck ?? 'proceed');
            },
          }),
      compare: new Intl.Collator('en', {sensitivity: 'accent'}).compare,
      translate: template => template,
      logger: createLogger(scene.sink, {minimumLevel: () => 'debug'}),
    },
  );
}

/** The descriptions of the rows of each picker the scene showed. */
function descriptionsOf(scene: Scene): string[][] {
  return (scene.rows as Array<[Array<{description: string}>]>).map(([rows]) =>
    rows.map(each => each.description),
  );
}

function lines(scene: Scene): string[] {
  return scene.sink.lines.map(line => `${line.level}: ${line.message}`);
}

function infoLines(scene: Scene): string[] {
  return lines(scene).filter(line => line.startsWith('info'));
}

function S181(relative: string): string {
  return `Failed to read Dev Container configuration '${relative}' file.`;
}
function S113(relative: string): string {
  return `Dev Container configuration '${relative}' file is missing image information. You can add this manually or overwrite with a template.`;
}

describe('choosing the configuration (card containers-13)', () => {
  it('F-0411 AC-35: the worktree setting reaches the read of the configuration, whose workspace folder the window opens at', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.mountGitWorktreeCommonDir = true;
    scene.read = configurationOf('/workspaces/wt-rel/wt');
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.targets.map(
          read =>
            (read as [{mountGitWorktreeCommonDir: boolean}, unknown])[0]
              .mountGitWorktreeCommonDir,
        ),
      ],
      [
        {
          kind: 'chosen',
          configFile: '/w/p/.devcontainer/devcontainer.json',
          workspaceFolder: '/workspaces/wt-rel/wt',
          features: [],
        },
        [true],
      ],
    );
  });

  it('F-0206 BR-13: a merged read reports what the merged configuration asks of the daemon, and a read that is not merged reports nothing', async () => {
    const merged = sceneOf({[ONLY]: IMAGE});
    merged.read = {
      ...configurationOf('/workspaces/p'),
      mergedConfiguration: {hostRequirements: {cpus: 64, memory: '512gb'}},
    };
    const plain = sceneOf({[ONLY]: IMAGE});
    const mergedChoice = await choose(
      merged,
      undefined,
      undefined,
      undefined,
      true,
    );
    const plainChoice = await choose(plain);
    deepStrictEqual(
      [
        mergedChoice.kind === 'chosen' && mergedChoice.hostRequirements,
        merged.merged,
        plainChoice.kind === 'chosen' && 'hostRequirements' in plainChoice,
        plain.merged,
      ],
      [
        {cpus: 64, memory: 512 * 1024 ** 3, needsGpu: false},
        [true],
        false,
        [false],
      ],
    );
  });

  it('F-0206 AC-17, AC-29, AC-46: a merged read whose cpus is the merge’s default of 0 reports the memory alone', async () => {
    const merged = sceneOf({[ONLY]: IMAGE});
    merged.read = {
      ...configurationOf('/workspaces/p'),
      mergedConfiguration: {
        hostRequirements: {cpus: 0, memory: '68719476736'},
      },
    };
    const choice = await choose(merged, undefined, undefined, undefined, true);
    deepStrictEqual(choice.kind === 'chosen' && choice.hostRequirements, {
      memory: 64 * 1024 ** 3,
      needsGpu: false,
    });
  });

  it('F-0403 AC-4: a configuration file given by the request is the only candidate: the folder is not searched, and the CLI reads it with the folder as the workspace', async () => {
    const stored = '/store/configs/p/.devcontainer/devcontainer.json';
    const scene = sceneOf({[stored]: IMAGE, [ONLY]: IMAGE});
    scene.read = configurationOf('/workspaces/p');
    const choice = await choose(scene, stored);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call => call.startsWith('pick')),
        scene.targets
          .map(
            read =>
              (
                read as [{workspaceFolder: string; configFile: string}, unknown]
              )[0],
          )
          .map(target => [target.workspaceFolder, target.configFile]),
      ],
      [
        {
          kind: 'chosen',
          configFile: stored,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
        [],
        [[FOLDER, stored]],
      ],
    );
  });

  it('F-0301 AC-1: one configuration is chosen with no picker, and the CLI reads it with the target of the folder (BR-4)', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    const choice = await choose(scene);
    deepStrictEqual(
      [choice, scene.calls.includes('pick'), scene.targets],
      [
        {
          kind: 'chosen',
          configFile: '/w/p/.devcontainer/devcontainer.json',
          workspaceFolder: '/workspaces/p',
          features: [],
        },
        false,
        [
          [
            {
              workspaceFolder: '/w/p',
              configFile: '/w/p/.devcontainer/devcontainer.json',
              dockerPath: DOCKER,
              idLabels: [],
              mountWorkspaceGitRoot: true,
              mountGitWorktreeCommonDir: false,
              features: {defaultFeatures: {}, lockfile: true},
              mounts: [],
              logLevel: 'info',
            },
            undefined,
          ],
        ],
      ],
    );
  });

  it('F-0902 BR-7: a configuration file the caller names is chosen and read with no discovery and no picker, though the folder holds two', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    const choice = await choose(scene, `${FOLDER}/${BETA}`);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call => call !== 'readConfiguration'),
        scene.targets.map(
          target => (target as [{configFile: string}])[0].configFile,
        ),
      ],
      [
        {
          kind: 'chosen',
          configFile: `${FOLDER}/${BETA}`,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
        [`read ${BETA}`],
        [`${FOLDER}/${BETA}`],
      ],
    );
  });

  it('F-0902 BR-7: a configuration file the caller names that cannot be read shows the dialog with its path relative to the folder, and no picker', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE});
    const choice = await choose(scene, `${FOLDER}/${BETA}`);
    deepStrictEqual(
      [
        choice,
        scene.calls.includes('pick'),
        scene.calls.filter(call => call.startsWith('showError')),
      ],
      [
        {kind: 'rejected'},
        false,
        [`showError ${JSON.stringify(['', S181(BETA), ['Show Log']])}`],
      ],
    );
  });

  it('F-0301 AC-3, AC-5: two configurations give one picker with their names and paths, the placeholder and the tooltip (5.0 step 4)', async () => {
    const scene = sceneOf({
      [ALPHA]: '{"name":"Alpha","image":"i"}',
      [BETA]: '{"name":"Beta","image":"i"}',
    });
    await choose(scene);
    deepStrictEqual(scene.rows, [
      [
        [
          {label: 'Alpha', description: ALPHA},
          {label: 'Beta', description: BETA},
        ],
        'Select a devcontainer.json file.',
        'Open File',
      ],
    ]);
  });

  it('F-0301 5.0 step 4: the file picked is read again and chosen', async () => {
    const scene = sceneOf({
      [ALPHA]: '{"name":"Alpha","image":"i"}',
      [BETA]: '{"name":"Beta","image":"i"}',
    });
    scene.answer = {kind: 'picked', index: 1};
    const choice = await choose(scene);
    deepStrictEqual(
      [choice, scene.calls.filter(call => call === `read ${BETA}`).length],
      [
        {
          kind: 'chosen',
          configFile: `/w/p/${BETA}`,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
        2,
      ],
    );
  });

  it('F-0301 AC-30, BR-12: a configuration cut after "image": is labelled by its name, an empty one by its folder, and each leads to its own dialog', async () => {
    const files = {
      [ALPHA]: IMAGE,
      '.devcontainer/b/devcontainer.json': '',
      '.devcontainer/c/devcontainer.json': '{ "name": "Gamma", "image": ',
    };
    const labels = sceneOf(files);
    await choose(labels);
    const second = sceneOf(files);
    second.answer = {kind: 'picked', index: 1};
    await choose(second);
    const third = sceneOf({
      ...files,
      '.devcontainer/c/devcontainer.json': '{ "name": "Gamma" }',
    });
    third.answer = {kind: 'picked', index: 2};
    await choose(third);
    deepStrictEqual(
      [
        (labels.rows[0] as [Array<{label: string}>])[0].map(item => item.label),
        second.calls.filter(call => call.startsWith('showError')),
        third.calls.filter(call => call.startsWith('showWarning')),
      ],
      [
        ['Alpha', 'b', 'Gamma'],
        [
          `showError ${JSON.stringify(['', S181('.devcontainer/b/devcontainer.json'), ['Show Log']])}`,
        ],
        [
          `showWarning ${JSON.stringify(['', S113('.devcontainer/c/devcontainer.json'), ['Use Template']])}`,
        ],
      ],
    );
  });

  it('F-0301 AC-42: a configuration that cannot be read is listed by its fallback, and picking it opens it and shows the dialog (7.E9)', async () => {
    const scene = sceneOf({
      [ALPHA]: IMAGE,
      '.devcontainer/c/devcontainer.json': 'unreadable',
    });
    scene.answer = {kind: 'picked', index: 1};
    const choice = await choose(scene);
    deepStrictEqual(
      [
        (scene.rows[0] as [Array<{label: string}>])[0].map(item => item.label),
        scene.calls.filter(
          call =>
            call.startsWith('openPreview') || call.startsWith('showError'),
        ),
        choice,
      ],
      [
        ['Alpha', 'c'],
        [
          'openPreview .devcontainer/c/devcontainer.json',
          `showError ${JSON.stringify(['', S181('.devcontainer/c/devcontainer.json'), ['Show Log']])}`,
        ],
        {kind: 'rejected'},
      ],
    );
  });

  it('F-0301 AC-43: a single configuration that cannot be read shows the dialog with no picker and no read by the CLI', async () => {
    const scene = sceneOf({[ONLY]: 'unreadable'});
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.includes('pick'),
        scene.calls.includes('readConfiguration'),
      ],
      [{kind: 'rejected'}, false, false],
    );
  });

  it('F-0301 AC-9: an empty file is opened before the dialog, and Show Log reveals the log (7.E1)', async () => {
    const scene = sceneOf({[ONLY]: ''});
    scene.errorAnswer = 'Show Log';
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call =>
          /^(openPreview|showError|revealLog)/.test(call),
        ),
      ],
      [
        {kind: 'rejected'},
        [
          `openPreview ${ONLY}`,
          `showError ${JSON.stringify(['', S181(ONLY), ['Show Log']])}`,
          'revealLog',
        ],
      ],
    );
  });

  it('F-0301 7.E1: the same dialog cancelled does not reveal the log', async () => {
    const scene = sceneOf({[ONLY]: ''});
    await choose(scene);
    deepStrictEqual(scene.calls.includes('revealLog'), false);
  });

  it('F-0301 AC-10, AC-54, AC-70: a configuration with no container source is warned about, and its file opens only after the warning closes (7.E2)', async () => {
    const scene = sceneOf({[ONLY]: '{"name":"x"}'});
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call =>
          /^(showWarning|openPreview|readConfiguration)/.test(call),
        ),
      ],
      [
        {kind: 'rejected'},
        [
          `showWarning ${JSON.stringify(['', S113(ONLY), ['Use Template']])}`,
          `openPreview ${ONLY}`,
        ],
      ],
    );
  });

  it('F-0301 7.E2: Use Template on the warning adds a configuration to the folder, opens no file and ends the choice', async () => {
    const scene = sceneOf({[ONLY]: '{"name":"x"}'});
    scene.warningAnswer = 'Use Template';
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call => /^(openPreview|useTemplate)/.test(call)),
      ],
      [{kind: 'rejected'}, [`useTemplate ${FOLDER}`]],
    );
  });

  it('F-0301 AC-8: a picker closed shows nothing, opens nothing and logs that the selection was cancelled (6.3)', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    scene.answer = {kind: 'dismissed'};
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(
          call => !call.startsWith('read .') && call !== 'pick',
        ),
        lines(scene),
      ],
      [
        {kind: 'dismissed'},
        [],
        ['info: Cancelled container configuration selection.'],
      ],
    );
  });

  it('F-0301 AC-15: Open File on a row opens that file and ends the choice, with no read by the CLI (5.0 step 6)', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    scene.answer = {kind: 'openFile', index: 1};
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call =>
          /^(openPreview|readConfiguration)/.test(call),
        ),
      ],
      [{kind: 'dismissed'}, [`openPreview ${BETA}`]],
    );
  });

  it('F-0301 6.2: no configuration is the answer noConfiguration, with nothing shown', async () => {
    const scene = sceneOf({});
    const choice = await choose(scene);
    deepStrictEqual(
      [choice, scene.calls, lines(scene)],
      [
        {kind: 'noConfiguration'},
        [],
        ['info: no dev container configuration in /w/p'],
      ],
    );
  });

  it('F-0301 AC-44: a relative workspace folder from the CLI is refused with its dialog (7.E10)', async () => {
    const outcomes: unknown[] = [];
    for (const workspaceFolder of ['src', 'relative/sub/dir']) {
      const scene = sceneOf({[ONLY]: IMAGE});
      scene.read = configurationOf(workspaceFolder);
      scene.errorAnswer = 'Show Log';
      outcomes.push([
        await choose(scene),
        scene.calls.filter(call => /^(showError|revealLog)/.test(call)),
      ]);
    }
    const dialog = `showError ${JSON.stringify(['Workspace folder in devcontainer.json must be an absolute path.', '', ['Show Log']])}`;
    deepStrictEqual(outcomes, [
      [{kind: 'rejected'}, [dialog, 'revealLog']],
      [{kind: 'rejected'}, [dialog, 'revealLog']],
    ]);
  });

  it('F-0301 7.E10: a workspace folder the substitution made absolute is chosen', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = configurationOf('/w/p/x');
    deepStrictEqual(await choose(scene), {
      kind: 'chosen',
      configFile: `/w/p/${ONLY}`,
      workspaceFolder: '/w/p/x',
      features: [],
    });
  });

  it('F-0301 7.E1: a configuration the CLI cannot read shows S181 and opens the file, with a warn line naming the failure', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'configurationFailed', message: 'bad'};
    scene.errorAnswer = 'Show Log';
    deepStrictEqual(
      [
        await choose(scene),
        scene.calls.filter(call =>
          /^(openPreview|showError|revealLog)/.test(call),
        ),
        lines(scene).filter(line => line.startsWith('warn')),
      ],
      [
        {kind: 'rejected'},
        [
          `openPreview ${ONLY}`,
          `showError ${JSON.stringify(['', S181(ONLY), ['Show Log']])}`,
          'revealLog',
        ],
        ['warn: the configuration could not be read: configurationFailed: bad'],
      ],
    );
  });

  it('F-0206 reading-2146-requirements-lookup: a merged read that fails is followed by the plain one, which is chosen with no merged requirements and one warn line', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.queued = [{kind: 'configurationFailed', message: 'no image'}];
    const choice = await choose(scene, undefined, undefined, undefined, true);
    deepStrictEqual(
      [
        choice.kind === 'chosen' && 'hostRequirements' in choice,
        scene.merged,
        lines(scene).filter(line => line.startsWith('warn')),
      ],
      [
        false,
        [true, false],
        [
          'warn: the merged configuration could not be read (configurationFailed: no image); the configuration is read without it',
        ],
      ],
    );
  });

  it('F-0206 reading-2146-requirements-lookup: when the plain read fails too, the configuration is refused with S181', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'configurationFailed', message: 'bad'};
    deepStrictEqual(
      [
        await choose(scene, undefined, undefined, undefined, true),
        scene.merged,
        scene.calls.filter(call => call.startsWith('showError')),
      ],
      [
        {kind: 'rejected'},
        [true, false],
        [`showError ${JSON.stringify(['', S181(ONLY), ['Show Log']])}`],
      ],
    );
  });

  it('F-0206 reading-2146-requirements-lookup: a merged read that is cancelled ends the choice, and no plain read follows', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'cancelled'};
    deepStrictEqual(
      [
        await choose(scene, undefined, undefined, undefined, true),
        scene.merged,
      ],
      [{kind: 'dismissed'}, [true]],
    );
  });

  /** A switch from `ALPHA` to `BETA` in a connected window whose container folder is `/workspaces/old`. */
  async function switched(
    scene: Scene,
    windowFolder: string | undefined,
  ): Promise<ConfigurationChoice> {
    scene.answer = {kind: 'picked', index: 1};
    return choose(scene, undefined, {
      current: `${FOLDER}/${ALPHA}`,
      reconnectCurrent: false,
      ...(windowFolder === undefined ? {} : {windowFolder}),
    });
  }

  it('F-0201 AC-50 (card #3808): a switch whose read succeeds takes the folder from the read, and never asks whether the program spawns', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    scene.spawns = false;
    deepStrictEqual(
      [
        await switched(scene, '/workspaces/old'),
        scene.calls.includes('programSpawns'),
      ],
      [
        {
          kind: 'chosen',
          configFile: `${FOLDER}/${BETA}`,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
        false,
      ],
    );
  });

  it('F-0201 AC-50 (card #3808): a switch whose read fails only because the program cannot be spawned goes on with the picked file and the window’s folder, and shows no dialog', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    scene.read = {kind: 'noResult', status: 1};
    scene.spawns = false;
    const choice = await switched(scene, '/workspaces/old');
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call => call.startsWith('showError')),
        lines(scene).filter(line =>
          line.startsWith('info: the engine program'),
        ),
      ],
      [
        {
          kind: 'chosen',
          configFile: `${FOLDER}/${BETA}`,
          workspaceFolder: '/workspaces/old',
          features: [],
        },
        [],
        [
          `info: the engine program ${DOCKER} cannot be spawned: the switch goes on to the reload, whose check says so`,
        ],
      ],
    );
  });

  it('F-0201 AC-50 (card #3808): a switch whose read fails for another reason, or that has no window folder, keeps the failed-read dialog of F-0301', async () => {
    const results = [];
    for (const [spawns, windowFolder] of [
      [true, '/workspaces/old'],
      [false, undefined],
    ] as const) {
      const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
      scene.read = {kind: 'noResult', status: 1};
      scene.spawns = spawns;
      results.push([
        await switched(scene, windowFolder),
        scene.calls.filter(call => call.startsWith('showError')).length,
      ]);
    }
    deepStrictEqual(results, [
      [{kind: 'rejected'}, 1],
      [{kind: 'rejected'}, 1],
    ]);
  });

  it('F-0301 7.E1: a read that fails without a message is logged with its kind', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'noResult', status: 1};
    await choose(scene);
    deepStrictEqual(
      lines(scene).filter(line => line.startsWith('warn')),
      ['warn: the configuration could not be read: noResult'],
    );
  });

  it('contracts §6: a read the CLI was cancelled in is dismissed', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'cancelled'};
    deepStrictEqual(await choose(scene), {kind: 'dismissed'});
  });

  it('contracts §6: what the CLI says while it reads goes to the debug log', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    await choose(scene);
    deepStrictEqual(
      lines(scene).filter(line => line.startsWith('debug')),
      ['debug: reading', 'debug: Reading'],
    );
  });

  it('F-0301 BR-8: choosing writes nothing: the files it was given cannot write', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    await choose(scene);
    deepStrictEqual(
      scene.calls.filter(call => /write|save|create/i.test(call)),
      [],
    );
  });
});

/** The calls of a scene that reached a surface. */
function surfaceCalls(scene: Scene): string[] {
  return scene.calls.filter(call =>
    /^(pick|showError|showWarning|openPreview|revealLog)/.test(call),
  );
}

/** What the CLI's read gives. */
type ReadResult = ConfigurationResult | CliFailure;

/** Chooses with the check held open, and then settled as `outcome`: what had happened by then, and the answer. */
async function chosenWhileChecking(scene: Scene, outcome: FirstCheckResult) {
  const check = pendingOf<FirstCheckResult>();
  scene.engineCheck = check.promise;
  const answered: {choice?: ConfigurationChoice} = {};
  const choosing = choose(scene).then(choice => {
    answered.choice = choice;
  });
  await settled();
  const during = {choice: answered.choice, calls: [...scene.calls]};
  check.resolve(outcome);
  await choosing;
  return {during, choice: answered.choice};
}

/** Chooses with a check that stopped, then ends the CLI's read as `end` says: the answer, and the info lines at each time. */
async function stoppedBeforeRead(
  scene: Scene,
  end: (reading: Pending<ReadResult>) => void,
) {
  const reading = pendingOf<ReadResult>();
  scene.reading = reading.promise;
  scene.engineCheck = Promise.resolve('stopped');
  const choice = await choose(scene);
  const before = infoLines(scene);
  end(reading);
  await settled();
  return {choice, before, after: infoLines(scene)};
}

describe('choosing the configuration while the engine is checked (card containers-24)', () => {
  it('ruling (c): a stopped check answers stopped and shows nothing, on every surface path', async () => {
    const pair = {[ALPHA]: IMAGE, [BETA]: IMAGE};
    const none = sceneOf({});
    const picker = sceneOf(pair);
    const refused = sceneOf({[ONLY]: ''});
    const warned = sceneOf({[ONLY]: '{"name":"x"}'});
    const relative = sceneOf({[ONLY]: IMAGE});
    relative.read = configurationOf('src');
    const outcomes: unknown[] = [];
    for (const scene of [none, picker, refused, warned, relative]) {
      scene.engineCheck = Promise.resolve('stopped');
      outcomes.push([await choose(scene), surfaceCalls(scene)]);
    }
    deepStrictEqual(
      outcomes,
      Array.from({length: 5}, () => [{kind: 'stopped'}, []]),
    );
  });

  it('ruling (c): a configuration of one file is read by the CLI while the check runs, and chosen only after it passes', async () => {
    const {during, choice} = await chosenWhileChecking(
      sceneOf({[ONLY]: IMAGE}),
      'proceed',
    );
    deepStrictEqual(
      [during, choice],
      [
        {
          choice: undefined,
          calls: [`read ${ONLY}`, 'readConfiguration'],
        },
        {
          kind: 'chosen',
          configFile: `/w/p/${ONLY}`,
          workspaceFolder: '/workspaces/p',
          features: [],
        },
      ],
    );
  });

  it('ruling (c): a read that fails is answered rejected only after the check passes', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.read = {kind: 'configurationFailed', message: 'bad'};
    const {during, choice} = await chosenWhileChecking(scene, 'proceed');
    deepStrictEqual([during.choice, choice], [undefined, {kind: 'rejected'}]);
  });

  it('ruling (c): with several files the labels are read while the check runs, the picker waits for a passing check, and the CLI read follows the pick', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    const {during} = await chosenWhileChecking(scene, 'proceed');
    deepStrictEqual(
      [
        during.calls,
        scene.calls.indexOf('pick') < scene.calls.indexOf('readConfiguration'),
      ],
      [[`read ${ALPHA}`, `read ${BETA}`], true],
    );
  });

  it('ruling (c): a check that stops while the labels are read shows no picker and starts no read', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    const {choice} = await chosenWhileChecking(scene, 'stopped');
    deepStrictEqual(
      [
        choice,
        scene.calls.includes('pick'),
        scene.calls.includes('readConfiguration'),
      ],
      [{kind: 'stopped'}, false, false],
    );
  });

  it('ruling (c): a picker the user closes is dismissed, since the check had passed before it showed', async () => {
    const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    scene.answer = {kind: 'dismissed'};
    deepStrictEqual(await choose(scene), {kind: 'dismissed'});
  });

  it('ruling (c): a stopped check does not wait for the CLI read, and the read that ends later is logged at info', async () => {
    const {choice, before, after} = await stoppedBeforeRead(
      sceneOf({[ONLY]: IMAGE}),
      reading => {
        reading.resolve({kind: 'configurationFailed', message: 'bad'});
      },
    );
    deepStrictEqual(
      [choice, before, after],
      [
        {kind: 'stopped'},
        [],
        [
          'info: the configuration was read while the engine check failed: configurationFailed',
        ],
      ],
    );
  });

  it('ruling (c): a read that rejects while the check runs is handled, and is the failure of the choice once the check passes', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    const reading = pendingOf<ReadResult>();
    scene.reading = reading.promise;
    const check = pendingOf<FirstCheckResult>();
    scene.engineCheck = check.promise;
    let failure: unknown;
    const unhandled = await unhandledDuring(async () => {
      const choosing = choose(scene).catch((caught: unknown) => {
        failure = caught;
      });
      await settled();
      reading.reject(new Error('boom'));
      await settled();
      check.resolve('proceed');
      await choosing;
    });
    deepStrictEqual(
      [unhandled, failure instanceof Error ? failure.message : failure],
      [[], 'boom'],
    );
  });

  it('ruling (c): a read that rejects when the check has stopped is logged at info with its message and is not unhandled', async () => {
    let after: string[] = [];
    const unhandled = await unhandledDuring(async () => {
      ({after} = await stoppedBeforeRead(sceneOf({[ONLY]: IMAGE}), reading => {
        reading.reject(new Error('boom'));
      }));
    });
    deepStrictEqual(
      [unhandled, after],
      [
        [],
        [
          'info: the configuration was read while the engine check failed: boom',
        ],
      ],
    );
  });

  it('ruling (c): a rejection that is not an error is logged by its text', async () => {
    const {after} = await stoppedBeforeRead(
      sceneOf({[ONLY]: IMAGE}),
      reading => {
        reading.reject('plain');
      },
    );
    deepStrictEqual(after, [
      'info: the configuration was read while the engine check failed: plain',
    ]);
  });

  const MISSING = '{"name":"x","build":{"dockerfile":"Missing"}}';
  const MISSING_DETAIL = `"${path.resolve('/w/p/.devcontainer/Missing')}" does not exist.`;
  const BUTTON = 'Open devcontainer.json';

  it('F-0412 AC-18, AC-32: a missing build.dockerfile (7.E3) shows S004 with the absolute path and the button, and goes no further', async () => {
    const scene = sceneOf({[ONLY]: MISSING});
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.filter(call => call.startsWith('showError')),
        scene.calls.includes('readConfiguration'),
      ],
      [
        {kind: 'rejected'},
        [`showError ${JSON.stringify(['', MISSING_DETAIL, [BUTTON]])}`],
        false,
      ],
    );
  });

  it('F-0412 7.E3: the button opens the configuration, and Cancel opens nothing', async () => {
    const opened = sceneOf({[ONLY]: MISSING});
    opened.errorAnswer = BUTTON;
    await choose(opened);
    const cancelled = sceneOf({[ONLY]: MISSING});
    const choice = await choose(cancelled);
    deepStrictEqual(
      [
        opened.calls.filter(call => call.startsWith('openPreview')),
        cancelled.calls.filter(call => call.startsWith('openPreview')),
        choice,
      ],
      [[`openPreview ${ONLY}`], [], {kind: 'rejected'}],
    );
  });

  it('F-0412 7.E3: the legacy dockerFile is checked too', async () => {
    const scene = sceneOf({[ONLY]: '{"name":"x","dockerFile":"Missing"}'});
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.some(call => call.includes(JSON.stringify(MISSING_DETAIL))),
      ],
      [{kind: 'rejected'}, true],
    );
  });

  it('F-0412 7.E3: the path resolves from the configuration’s folder, and the button names a dotfile configuration', async () => {
    const nested = sceneOf({
      '.devcontainer/sub/devcontainer.json':
        '{"name":"x","build":{"dockerfile":"../Dockerfile"}}',
    });
    nested.existing = [path.resolve('/w/p/.devcontainer/Dockerfile')];
    const choice = await choose(nested);
    const dotfile = sceneOf({
      '.devcontainer.json': '{"name":"x","dockerFile":"Missing"}',
    });
    await choose(dotfile);
    deepStrictEqual(
      [
        nested.calls.filter(call => call.startsWith('exists')),
        choice.kind,
        dotfile.calls.some(call => call.includes('"Open .devcontainer.json"')),
      ],
      [['exists .devcontainer/Dockerfile'], 'chosen', true],
    );
  });

  const STORED_FILE =
    '/home/u/.config/store/configs/p/.devcontainer/devcontainer.json';
  const STORED: Candidate = {
    file: STORED_FILE,
    relative: '~/.config/store/configs/p/.devcontainer/devcontainer.json',
    place: {kind: 'stored', slot: 'p'},
  };

  it('F-0302 AC-6: a stored configuration alone is chosen with no picker and read with the stored file and the opened folder', async () => {
    const scene = sceneOf({[STORED_FILE]: IMAGE});
    scene.stored = STORED;
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice,
        scene.calls.includes('pick'),
        (
          scene.targets[0] as [{workspaceFolder: string; configFile: string}]
        )[0],
      ].map(each => (each === choice ? choice.kind : each)),
      [
        'chosen',
        false,
        {
          workspaceFolder: FOLDER,
          configFile: STORED_FILE,
          dockerPath: DOCKER,
          idLabels: [],
          mountWorkspaceGitRoot: true,
          mountGitWorktreeCommonDir: false,
          features: {defaultFeatures: {}, lockfile: true},
          mounts: [],
          logLevel: 'info',
        },
      ],
    );
  });

  it('F-0302 BR-3: a stored configuration beside the folder’s own gives the pick, every row ordered by absolute path with its ~ path, and the stored one picked is chosen', async () => {
    const scene = sceneOf({[ONLY]: IMAGE, [STORED_FILE]: '{"image":"i"}'});
    scene.stored = STORED;
    scene.answer = {kind: 'picked', index: 1};
    const choice = await choose(scene);
    deepStrictEqual(
      [scene.rows, choice.kind === 'chosen' ? choice.configFile : choice.kind],
      [
        [
          [
            [
              {label: 'Main', description: STORED.relative},
              {label: 'Alpha', description: ONLY},
            ],
            'Select a devcontainer.json file.',
            'Open File',
          ],
        ],
        '/w/p/.devcontainer/devcontainer.json',
      ],
    );
  });

  it('F-0302 BR-3: without a stored configuration the folder’s order stays, and a file the caller names is not matched with the store', async () => {
    const without = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    await choose(without);
    const named = sceneOf({[ONLY]: IMAGE});
    named.stored = STORED;
    await choose(named, `${FOLDER}/${ONLY}`);
    deepStrictEqual(
      [
        (without.rows[0] as [Array<{description: string}>])[0].map(
          entry => entry.description,
        ),
        named.storedAsked,
      ],
      [[ALPHA, BETA], 0],
    );
  });

  const MIRRORED_FILE =
    '/roots/one/github.com/o/n/.devcontainer/devcontainer.json';
  const MIRRORED: Candidate = {
    file: MIRRORED_FILE,
    relative: MIRRORED_FILE,
    place: {kind: 'main'},
  };
  const OTHER_FILE = '/roots/two/github.com/o/n/.devcontainer.json';
  const OTHER: Candidate = {
    file: OTHER_FILE,
    relative: OTHER_FILE,
    place: {kind: 'dotfile'},
  };

  it('F-0302 AC-1, BR-14: a mirrored configuration alone is chosen with no picker, and the CLI reads it with the mirrored file and the opened folder', async () => {
    const scene = sceneOf({[MIRRORED_FILE]: IMAGE});
    scene.mirrored = [MIRRORED];
    const choice = await choose(scene);
    deepStrictEqual(
      [
        choice.kind === 'chosen' ? choice.configFile : choice.kind,
        scene.calls.includes('pick'),
        (scene.targets[0] as [{workspaceFolder: string; configFile: string}])[0]
          .configFile,
        (scene.targets[0] as [{workspaceFolder: string; configFile: string}])[0]
          .workspaceFolder,
      ],
      [MIRRORED_FILE, false, MIRRORED_FILE, FOLDER],
    );
  });

  it('F-0302 AC-12: two mirrored configurations give the pick, ordered by absolute path with the first focused, and nothing is chosen silently', async () => {
    const scene = sceneOf({
      [MIRRORED_FILE]: IMAGE,
      [OTHER_FILE]: '{"image":"i"}',
    });
    scene.mirrored = [OTHER, MIRRORED];
    await choose(scene);
    deepStrictEqual(
      (scene.rows[0] as [Array<{description: string}>])[0].map(
        entry => entry.description,
      ),
      [MIRRORED_FILE, OTHER_FILE],
    );
  });

  it('F-0302 AC-13, AC-19: the folder’s own file, a stored one and mirrored ones are all listed, none collapsed, ordered by absolute path whatever the source; the one picked is chosen', async () => {
    const scene = sceneOf({
      [ONLY]: IMAGE,
      [STORED_FILE]: '{"image":"i"}',
      [MIRRORED_FILE]: '{"image":"i"}',
      [OTHER_FILE]: '{"image":"i"}',
    });
    scene.stored = STORED;
    scene.mirrored = [OTHER, MIRRORED];
    scene.answer = {kind: 'picked', index: 2};
    const choice = await choose(scene);
    deepStrictEqual(
      [
        (scene.rows[0] as [Array<{description: string}>])[0].map(
          entry => entry.description,
        ),
        choice.kind === 'chosen' ? choice.configFile : choice.kind,
      ],
      [[STORED.relative, MIRRORED_FILE, OTHER_FILE, ONLY], OTHER_FILE],
    );
  });

  it('F-0302 BR-3: a file that two sources find counts once, so one candidate is chosen with no picker', async () => {
    const scene = sceneOf({[MIRRORED_FILE]: IMAGE});
    scene.mirrored = [MIRRORED, MIRRORED];
    scene.stored = {...MIRRORED, place: {kind: 'stored', slot: 'p'}};
    const choice = await choose(scene);
    deepStrictEqual(
      [choice.kind, scene.calls.includes('pick')],
      ['chosen', false],
    );
  });

  it('F-0302 BR-12: with external false neither source is asked and the folder’s own files are all there is', async () => {
    const scene = sceneOf({[MIRRORED_FILE]: IMAGE, [STORED_FILE]: IMAGE});
    scene.mirrored = [MIRRORED];
    scene.stored = STORED;
    const choice = await choose(scene, undefined, undefined, false);
    deepStrictEqual(
      [choice.kind, scene.mirroredAsked, scene.storedAsked],
      ['noConfiguration', 0, 0],
    );
  });

  it('F-0302 BR-3: a file the caller names does not ask the mirrored lookup either', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.mirrored = [MIRRORED];
    await choose(scene, `${FOLDER}/${ONLY}`);
    deepStrictEqual(scene.mirroredAsked, 0);
  });

  it('F-0412 5.1: an existing Dockerfile goes on to the read', async () => {
    const scene = sceneOf({[ONLY]: MISSING});
    scene.existing = [path.resolve('/w/p/.devcontainer/Missing')];
    const choice = await choose(scene);
    deepStrictEqual(
      [choice.kind, scene.calls.includes('readConfiguration')],
      ['chosen', true],
    );
  });

  it('F-0412 BR-16: an image configuration is not checked, and a dockerfile with a variable is not either', async () => {
    const image = sceneOf({[ONLY]: IMAGE});
    await choose(image);
    const variable = sceneOf({
      [ONLY]:
        '{"name":"x","build":{"dockerfile":"${localWorkspaceFolder}/Dockerfile"}}',
    });
    const choice = await choose(variable);
    deepStrictEqual(
      [
        image.calls.some(call => call.startsWith('exists')),
        variable.calls.some(call => call.startsWith('exists')),
        choice.kind,
      ],
      [false, false, 'chosen'],
    );
  });

  it('F-0301 AC-20, F-0411 AC-17: a Compose configuration with no workspaceFolder, or an empty one, shows S412 with Open devcontainer.json, before the Compose check, and the folder is rejected', async () => {
    const results = [];
    for (const text of [
      '{"dockerComposeFile":"c.yml","service":"app"}',
      '{"dockerComposeFile":["c.yml"],"service":"app","workspaceFolder":""}',
    ]) {
      const scene = sceneOf({[ONLY]: text});
      scene.composeCheck = 'proceed';
      results.push([
        await choose(scene),
        scene.calls.filter(call =>
          /^(showError|openPreview|composeCheck)/.test(call),
        ),
      ]);
    }
    deepStrictEqual(results, [
      [
        {kind: 'rejected'},
        [
          'showError ["Workspace folder not specified in devcontainer.json.","",["Open devcontainer.json"]]',
        ],
      ],
      [
        {kind: 'rejected'},
        [
          'showError ["Workspace folder not specified in devcontainer.json.","",["Open devcontainer.json"]]',
        ],
      ],
    ]);
  });

  it('F-0301 AC-63: Open devcontainer.json opens the file as a preview, and Cancel opens nothing', async () => {
    const results = [];
    for (const answer of ['Open devcontainer.json', undefined]) {
      const scene = sceneOf({
        [ONLY]: '{"dockerComposeFile":"c.yml","service":"app"}',
      });
      scene.errorAnswer = answer;
      await choose(scene);
      results.push(scene.calls.filter(call => call.startsWith('openPreview')));
    }
    deepStrictEqual(results, [
      ['openPreview .devcontainer/devcontainer.json'],
      [],
    ]);
  });

  it('F-0201 AC-6: a Compose configuration with a workspaceFolder goes through the Compose check, whose stop ends the choice and whose pass lets it go on', async () => {
    const results = [];
    for (const check of ['stopped', 'proceed'] as const) {
      const scene = sceneOf({
        [ONLY]:
          '{"dockerComposeFile":"c.yml","service":"app","workspaceFolder":"/workspace"}',
      });
      scene.composeCheck = check;
      results.push([
        (await choose(scene)).kind,
        scene.calls.filter(call => call.startsWith('composeCheck')),
      ]);
    }
    deepStrictEqual(results, [
      ['stopped', ['composeCheck /w/p']],
      ['chosen', ['composeCheck /w/p']],
    ]);
  });

  it('F-0301 AC-64: a configuration with an image beside its compose file is no Compose one: no S412, no Compose check', async () => {
    const scene = sceneOf({
      [ONLY]: '{"dockerComposeFile":"c.yml","service":"app","image":42}',
    });
    scene.composeCheck = 'stopped';
    deepStrictEqual(
      [
        (await choose(scene)).kind,
        scene.calls.filter(call => /^(showError|composeCheck)/.test(call)),
      ],
      ['chosen', []],
    );
  });

  it('F-0201 AC-5: a flow with no Compose check goes on with a Compose configuration', async () => {
    const scene = sceneOf({
      [ONLY]:
        '{"dockerComposeFile":"c.yml","service":"app","workspaceFolder":"/workspace"}',
    });
    deepStrictEqual((await choose(scene)).kind, 'chosen');
  });

  it('F-0407 AC-2, AC-19: switching gives the picker the title S299 and marks the description of the connected configuration " (Current)"; a plain choice gives no title and no mark', async () => {
    const plain = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    await choose(plain);
    const switching = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
    await choose(switching, undefined, {
      current: `${FOLDER}/${BETA}`,
      reconnectCurrent: false,
    });
    deepStrictEqual(
      [
        plain.titles,
        descriptionsOf(plain),
        switching.titles,
        descriptionsOf(switching),
      ],
      [
        [undefined],
        [[ALPHA, BETA]],
        ['Select Configuration'],
        [[ALPHA, `${BETA} (Current)`]],
      ],
    );
  });

  it('F-0407 AC-4, BR-5: choosing the connected configuration ends the choice as dismissed with nothing read; in a window with no folder it goes on and reads it', async () => {
    const results = [];
    for (const reconnectCurrent of [false, true]) {
      const scene = sceneOf({[ALPHA]: IMAGE, [BETA]: IMAGE});
      scene.answer = {kind: 'picked', index: 1};
      const choice = await choose(scene, undefined, {
        current: `${FOLDER}/${BETA}`,
        reconnectCurrent,
      });
      results.push([choice.kind, scene.calls.includes('readConfiguration')]);
    }
    deepStrictEqual(results, [
      ['dismissed', false],
      ['chosen', true],
    ]);
  });

  it('F-0407 BR-5: the connected configuration alone, with the engine check stopped, ends the choice as stopped and not as dismissed', async () => {
    const scene = sceneOf({[ONLY]: IMAGE});
    scene.engineCheck = Promise.resolve('stopped');
    const choice = await choose(scene, undefined, {
      current: `${FOLDER}/${ONLY}`,
      reconnectCurrent: false,
    });
    deepStrictEqual(
      [choice.kind, scene.calls.includes('pick')],
      ['stopped', false],
    );
  });
});
