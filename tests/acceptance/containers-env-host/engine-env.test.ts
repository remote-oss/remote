import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {
  ENGINE_HOST_ADDRESS,
  ENGINE_HOST_CONTEXT,
} from '../../../tools/acceptance-launches.ts';
import {
  dockerWith,
  engineSettingsAre,
  type SecondEngine,
  secondEngine,
  showsNoEngine,
  viewLabels,
} from '../windows/engine-fixture.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  readUserSettings,
  recentlyOpenedIn,
  reopenInContainer,
  restoreUserSettings,
  runLabelArguments,
  runScopedName,
  startInWindow,
  variable,
  windowState,
} from '../windows/harness.ts';
import {
  chooseQuickPickRow,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';

/** Which of the engines' own containers the labels list, by the engines' names. */
function listedOf(
  labels: readonly string[] | undefined,
  engines: Readonly<Record<string, SecondEngine>>,
): string[] | undefined {
  return labels === undefined
    ? undefined
    : Object.entries(engines)
        .filter(([, engine]) =>
          labels.some(each => each.startsWith(engine.marker)),
        )
        .map(([name]) => name);
}

describe('the engine of an editor that starts with a DOCKER_HOST and a DOCKER_CONTEXT (card containers-133)', function () {
  this.timeout(900_000);

  let saved: string | undefined;
  let editorHost: SecondEngine;
  let setting: SecondEngine;
  let named: SecondEngine;
  const context = runScopedName('c133named');
  // The daemon of the editor's DOCKER_HOST binds the folders the title row opens from here, outside the daemon's own /tmp.
  const shared = path.join(
    homedir(),
    '.cache',
    'remote-oss-acceptance',
    runScopedName('c133env'),
  );

  /** The engines the view lists after the settings are `change`. */
  async function listedAfter(
    change: Readonly<Record<string, unknown>>,
  ): Promise<string[] | undefined> {
    await engineSettingsAre(saved, change);
    return listedOf(await viewLabels(), {process: editorHost, setting, named});
  }

  before(async () => {
    saved = readUserSettings();
    // Made here so that the folder is the user's: the daemon's container would create it as root.
    mkdirSync(shared, {recursive: true});
    editorHost = await secondEngine({
      hostPort: Number(new URL(ENGINE_HOST_ADDRESS).port),
      shared,
    });
    setting = await secondEngine();
    named = await secondEngine();
    await dockerWith(
      {},
      'context',
      'create',
      context,
      '--docker',
      `host=${named.address}`,
    );
    await dockerWith(
      {},
      'context',
      'create',
      ENGINE_HOST_CONTEXT,
      '--docker',
      `host=${named.address}`,
    );
  });

  after(async () => {
    rmSync(shared, {recursive: true, force: true});
    restoreUserSettings(saved);
    for (const each of [context, ENGINE_HOST_CONTEXT]) {
      await dockerWith({}, 'context', 'rm', '--force', each).catch(
        () => undefined,
      );
    }
    for (const each of [editorHost, setting, named]) {
      await each.stop();
    }
  });

  it('F-0205 AC-14d (c133-env-conflict): with DOCKER_HOST and a conflicting DOCKER_CONTEXT in the editor’s environment, the view lists the containers of the DOCKER_HOST endpoint only', async () => {
    deepStrictEqual(await listedAfter({}), ['process']);
  });

  it('F-0205 AC-38 (c133-env-title): a container opened through the DOCKER_HOST of the editor names that address after its name, in the window’s title and its indicator', async () => {
    const folder = path.join(shared, 'c133-env-title');
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        name: 'Env Title',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    await engineSettingsAre(saved, {});
    const window = await openFolderWindow(folder);
    try {
      await reopenInContainer(window);
      deepStrictEqual(
        (await windowTitle(window)).includes(
          `[Dev Container: Env Title @ ${ENGINE_HOST_ADDRESS}]`,
        ),
        true,
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0504 AC-33 (c133-env-label): a folder connected through the DOCKER_HOST of the editor has, after its window is closed, an Open Recent entry whose label ends [Dev Container] and holds no configuration name, and choosing it opens the folder in its container', async () => {
    const folder = path.join(shared, 'c133-env-label');
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        name: 'Env Label',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    const plain = path.join(shared, 'c133-env-label-starter');
    mkdirSync(plain, {recursive: true});
    await engineSettingsAre(saved, {});
    const window = await openFolderWindow(folder);
    const starter = await openFolderWindow(plain);
    try {
      await reopenInContainer(window);
      await closeWindow(window);
      const labels = (await recentlyOpenedIn(starter))
        .filter(
          entry =>
            entry.remoteAuthority?.startsWith('dev-container+') === true &&
            entry.uri.endsWith('/workspaces/c133-env-label'),
        )
        .map(entry => entry.label ?? '');
      await startInWindow(starter, 'workbench.action.openRecent');
      await waitForQuickPick(starter, 30_000);
      await new Promise(resolve => setTimeout(resolve, 2000));
      // Core shows an entry under the last path segment of its label.
      const shown = (labels[0] ?? '').split('/').at(-1) ?? '';
      await chooseQuickPickRow(starter, shown);
      await connectedToContainer('c133-env-label');
      const reopened = (await windowState('c133-env-label')).remoteName;
      deepStrictEqual(
        {
          entries: labels.length,
          endsInDevContainer: labels.every(label =>
            label.endsWith(' [Dev Container]'),
          ),
          noName: labels.every(label => !label.includes('Env Label')),
          reopened,
        },
        {
          entries: 1,
          endsInDevContainer: true,
          noName: true,
          reopened: 'dev-container',
        },
      );
    } finally {
      await closeWindow('c133-env-label').catch(() => undefined);
      await closeWindow(starter).catch(() => undefined);
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0205 AC-32 (c133-env-precedence): a DOCKER_HOST in any of the three settings wins over the editor’s, and the editor’s DOCKER_HOST wins over a DOCKER_CONTEXT in containers.environment', async () => {
    deepStrictEqual(
      [
        await listedAfter({
          'containers.environment': {DOCKER_HOST: setting.address},
        }),
        await listedAfter({
          'docker.environment': {DOCKER_HOST: setting.address},
        }),
        await listedAfter({'docker.host': setting.address}),
        await listedAfter({
          'containers.environment': {DOCKER_CONTEXT: context},
        }),
      ],
      [['setting'], ['setting'], ['setting'], ['process']],
    );
  });

  it('F-0205 AC-42 (c133-env-three): with the editor’s DOCKER_HOST, a named context and another endpoint, containers.environment holding the context and the endpoint gives the endpoint’s containers only', async () => {
    deepStrictEqual(
      await listedAfter({
        'containers.environment': {
          DOCKER_CONTEXT: context,
          DOCKER_HOST: setting.address,
        },
      }),
      ['setting'],
    );
  });

  it('F-0205 AC-14b (c133-env-broken): with a working current context and a DOCKER_HOST of the editor that nothing answers, the view shows the welcome content of an unreachable engine', async () => {
    await dockerWith({}, 'context', 'use', context);
    try {
      await editorHost.stop();
      await engineSettingsAre(saved, {});
      deepStrictEqual(await showsNoEngine(), true);
    } finally {
      await dockerWith({}, 'context', 'use', 'default').catch(() => undefined);
    }
  });
});
