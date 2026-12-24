/**
 * @fileoverview F-0205 and F-0106 with a Docker engine reached over SSH (card tooling-123): Attach to Running Container
 * and Reopen in Container through an `ssh://` context, and a dev container made there against the same folder made on
 * the local engine. The folder is in a place the SSH host's container shares at the same path, so its bind resolves on
 * the host's side.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {
  dockerWith,
  ownEngineDocker,
  sshClientEnvironment,
  sshEngine,
  type SshEngine,
} from '../windows/engine-fixture.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  reopenInContainer,
  runLabelArguments,
  runScopedName,
  startInWindow,
  variable,
} from '../windows/harness.ts';
import {
  answerDialog,
  dialogOf,
  inputBoxOf,
  pressEscape,
  quickPickRows,
  rememberPage,
  toastDetails,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';

/** What a dev container of a folder is, as F-0205 BR-9 compares it: its devcontainer labels, mounts, user and kind of name. */
interface ContainerFacts {
  /** Whether the engine named it itself (adjective_name), as for any container made with no name. */
  generatedName: boolean;
  labels: Record<string, string>;
  mounts: string[];
  user: string;
}

/** The facts of the dev container that the engine `client` reaches holds for `folder`. */
async function factsOf(
  client: Readonly<Record<string, string>>,
  folder: string,
): Promise<ContainerFacts> {
  const [found = ''] = (
    await dockerWith(
      client,
      'ps',
      '-aq',
      '--filter',
      `label=devcontainer.local_folder=${folder}`,
    )
  ).split('\n');
  const inspected = JSON.parse(
    await dockerWith(client, 'inspect', '--format', '{{json .}}', found),
  ) as {
    Name: string;
    Config: {Labels: Record<string, string>; User: string};
    Mounts: Array<{Destination: string}>;
  };
  return {
    generatedName: /^\/[a-z]+_[a-z]+$/u.test(inspected.Name),
    labels: Object.fromEntries(
      Object.entries(inspected.Config.Labels).filter(([key]) =>
        key.startsWith('devcontainer.'),
      ),
    ),
    mounts: inspected.Mounts.map(each => each.Destination).sort(),
    user: inspected.Config.User,
  };
}

/** The creation time of the `vscode` volume on the run's own engine, whatever context is current, or `absent`. */
function localVolumeCreation(): Promise<string> {
  return ownEngineDocker(
    'volume',
    'inspect',
    '--format',
    '{{.CreatedAt}}',
    'vscode',
  ).catch(() => 'absent');
}

/** The name of the volume that the dev container of `folder`, on the engine `client` reaches, mounts at /vscode. */
async function vscodeMountOf(
  client: Readonly<Record<string, string>>,
  folder: string,
): Promise<string> {
  const [found = ''] = (
    await dockerWith(
      client,
      'ps',
      '-aq',
      '--filter',
      `label=devcontainer.local_folder=${folder}`,
    )
  ).split('\n');
  if (found === '') {
    return 'no container';
  }
  const mounts = JSON.parse(
    await dockerWith(client, 'inspect', '--format', '{{json .Mounts}}', found),
  ) as Array<{Destination: string; Name?: string}>;
  return (
    mounts.find(each => each.Destination === '/vscode')?.Name ?? 'no mount'
  );
}

/**
 * Removes the containers that mount the `vscode` volume on the engine `docker` reaches, those that also match `filters`,
 * and then the volume itself, which stays when something else mounts it.
 */
async function freeVscodeVolume(
  docker: (...argv: string[]) => Promise<string>,
  ...filters: string[]
): Promise<void> {
  const mounting = (
    await docker(
      'ps',
      '-aq',
      '--filter',
      'volume=vscode',
      ...filters.flatMap(filter => ['--filter', filter]),
    ).catch(() => '')
  )
    .split('\n')
    .filter(line => line !== '');
  if (mounting.length > 0) {
    await docker('rm', '-f', ...mounting).catch(() => undefined);
  }
  await docker('volume', 'rm', 'vscode').catch(() => undefined);
}

/** What window `name` shows besides its editor: whether a dialog or an input box is open, and its toasts. */
async function shownBy(
  name: string,
): Promise<{dialog: boolean; inputBox: boolean; toasts: string[]}> {
  return {
    dialog: (await dialogOf(name)) !== undefined,
    inputBox: (await inputBoxOf(name)) !== undefined,
    toasts: (await toastDetails(name)).map(each => each.message),
  };
}

describe('F-0205, the commands on an engine reached over SSH (card tooling-123)', function () {
  this.timeout(1_200_000);
  const shared = path.join(
    homedir(),
    '.cache',
    'remote-oss-acceptance',
    runScopedName('c205'),
  );
  const context = runScopedName('c205-cmd');
  let engine: SshEngine;
  let remote: Record<string, string>;

  before(async () => {
    await rememberPage('local');
    mkdirSync(shared, {recursive: true});
    engine = await sshEngine({shared});
    remote = {...sshClientEnvironment(), DOCKER_HOST: engine.address('engine')};
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      context,
      '--docker',
      `host=${engine.address('engine')}`,
    );
  });

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await dockerWith({}, 'context', 'use', 'default').catch(() => undefined);
  });

  after(async () => {
    await dockerWith({}, 'context', 'rm', '--force', context).catch(
      () => undefined,
    );
    await engine.stop();
    rmSync(shared, {recursive: true, force: true});
  });

  it('F-0205 AC-2 (c205-attach-part): with the ssh:// context current, Attach to Running Container... shows F-0106’s confirmation and then a picker that lists the container only that engine holds, with no other dialog, notification or input box', async () => {
    await dockerWith({}, 'context', 'use', context);
    await startInWindow('local', 'remote-containers.attachToRunningContainer');
    const warning = [...(await waitForDialog('local', 60_000)).buttons].sort();
    await answerDialog('local', 'Got It');
    await waitForQuickPick('local', 120_000);
    const rows = (await quickPickRows('local')).map(each => each.label);
    const toasts = (await toastDetails('local')).map(each => each.message);
    deepStrictEqual(
      {warning, listed: rows.includes('/only'), toasts},
      {warning: ['Cancel', 'Got It', 'Learn More'], listed: true, toasts: []},
    );
  });

  it('F-0205 AC-2, AC-15a, F-0106 AC-16 (c205-same): Reopen in Container through the ssh:// context proceeds as on the local engine, and makes a container whose devcontainer labels, mounts, user and kind of name are the local one’s, with nothing more shown', async () => {
    const folder = path.join(shared, 'c205-same');
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        name: 'Same',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    try {
      const localWindow = await openFolderWindow(folder);
      await reopenInContainer(localWindow);
      const localShown = await shownBy(localWindow);
      const localFacts = await factsOf({}, folder);
      await closeWindow(localWindow);
      await dockerWith({}, 'context', 'use', context);
      const remoteWindow = await openFolderWindow(folder);
      await reopenInContainer(remoteWindow);
      const remoteShown = await shownBy(remoteWindow);
      const remoteFacts = await factsOf(remote, folder);
      await closeWindow(remoteWindow);
      deepStrictEqual(
        {shown: remoteShown, facts: remoteFacts},
        {shown: localShown, facts: localFacts},
      );
    } finally {
      await removeContainers(folder).catch(() => undefined);
    }
  });

  it('F-0419 AC-38 (c6091-other-daemon): with the ssh:// context current, a dev container made with the cache volume at its default and the volume it mounts at /vscode are on that engine, and the local engine gets no container and no new vscode volume', async () => {
    const folder = path.join(shared, 'c6091-other-daemon');
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        name: 'Other daemon',
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
      }),
    );
    // The run's own containers that mount a vscode volume, and the volume, are removed on both engines first, so that what the
    // row reads afterwards was created by it; the comparison holds that this succeeded.
    await freeVscodeVolume(
      ownEngineDocker,
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    );
    await freeVscodeVolume((...argv) => dockerWith(remote, ...argv));
    const localBefore = await localVolumeCreation();
    const remoteBefore = await dockerWith(
      remote,
      'volume',
      'inspect',
      'vscode',
    ).then(
      () => 'present',
      () => 'absent',
    );
    let window: string | undefined;
    try {
      await dockerWith({}, 'context', 'use', context);
      window = await openFolderWindow(folder);
      await reopenInContainer(window);
      const remoteMount = await vscodeMountOf(remote, folder);
      const remoteVolume = await dockerWith(
        remote,
        'volume',
        'inspect',
        'vscode',
      ).then(
        () => true,
        () => false,
      );
      deepStrictEqual(
        {
          before: {local: localBefore, remote: remoteBefore},
          remoteMount,
          remoteVolume,
          localSame: (await localVolumeCreation()) === localBefore,
          localContainer:
            (await ownEngineDocker(
              'ps',
              '-aq',
              '--filter',
              `label=devcontainer.local_folder=${folder}`,
            )) !== '',
        },
        {
          before: {local: 'absent', remote: 'absent'},
          remoteMount: 'vscode-x',
          remoteVolume: true,
          localSame: true,
          localContainer: false,
        },
      );
    } finally {
      if (window !== undefined) {
        await closeWindow(window).catch(() => undefined);
      }
      await removeContainers(folder).catch(() => undefined);
    }
  });
});
