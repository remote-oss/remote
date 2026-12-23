/**
 * @fileoverview F-0304 AC-42, AC-54 and AC-58 (card #5663): the substitutions that need a set-up of their own, two
 * configurations in one folder, a host value that changes between two connects of one container, and a Docker daemon
 * that is not the run's.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {terminalOutput} from '../windows/attach-support.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {editorFolderOf} from '../windows/editor-folder.ts';
import {
  dockerWith,
  engineSettingsAre,
  secondEngine,
} from '../windows/engine-fixture.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  devContainersOf,
  inWindow,
  readUserSettings,
  relaunch,
  reloadingCommand,
  reopenInContainer,
  restoreUserSettings,
  runLabelArguments,
  runScopedName,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {chooseQuickPickItem, waitForQuickPick} from '../windows/renderer.ts';
import {textOfFile} from './support.ts';

/** The form of a `${devcontainerId}`: 52 characters of base 32. */
const ID_SHAPE = /^[0-9a-v]{52}$/;

/** The labels and the configured environment of container `containerId`. */
async function factsOf(containerId: string): Promise<{
  labels: Record<string, string>;
  environment: Record<string, string>;
}> {
  const config = JSON.parse(
    await docker('inspect', '--format', '{{json .Config}}', containerId),
  ) as {Labels: Record<string, string>; Env: string[]};
  return {
    labels: config.Labels,
    environment: Object.fromEntries(
      config.Env.map(line => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
    ),
  };
}

/** The text of `file` in container `containerId` once it reads `wanted`, or what it read last when it did not within a minute. */
async function textOnceReading(
  containerId: string,
  file: string,
  wanted: string,
): Promise<string> {
  let text = '';
  await waitFor(
    `${file} to read ${wanted}`,
    async () => {
      text = await textOfFile(containerId, file);
      return text === wanted;
    },
    60_000,
  ).catch(() => undefined);
  return text;
}

/** The `${devcontainerId}` a container's configuration wrote into its environment. */
function identifierOf(facts: {environment: Record<string, string>}): string {
  return facts.environment.C5663_ID ?? '';
}

describe('Variable substitution in set-ups of their own (card #5663)', function () {
  this.timeout(900_000);

  it('F-0304 AC-42 (c5663-two-configs): the two configuration files of one folder each connect, and their ${devcontainerId} differ', async () => {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'c5663-two');
    for (const which of ['a', 'b']) {
      mkdirSync(path.join(folder, '.devcontainer', which), {recursive: true});
      writeFileSync(
        path.join(folder, '.devcontainer', which, 'devcontainer.json'),
        JSON.stringify({
          name: which.toUpperCase(),
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: runLabelArguments(),
          containerEnv: {C5663_ID: '${devcontainerId}'},
        }),
      );
    }
    const window = await openFolderWindow(folder);
    /** Connects the folder with the configuration named `choice`, and gives the container it made. */
    async function connectedWith(choice: string): Promise<string> {
      const known = await devContainersOf(folder);
      const running = inWindow(window, 'remote-containers.reopenInContainer');
      await waitForQuickPick(window, 60_000);
      await chooseQuickPickItem(window, choice);
      await running.catch(() => undefined);
      await connectedToContainer(window);
      const made = (await devContainersOf(folder)).filter(
        each => !known.includes(each),
      );
      return made[0] ?? known.at(-1) ?? '';
    }
    try {
      const first = await connectedWith('A');
      await reloadingCommand(window, 'remote-containers.reopenLocally');
      const second = await connectedWith('B');
      const [chosenA, chosenB] = await Promise.all([
        factsOf(first),
        factsOf(second),
      ]);
      deepStrictEqual(
        {
          shapes: [
            ID_SHAPE.test(identifierOf(chosenA)),
            ID_SHAPE.test(identifierOf(chosenB)),
          ],
          differ: identifierOf(chosenA) !== identifierOf(chosenB),
          sameFolder:
            chosenA.labels['devcontainer.local_folder'] ===
              chosenB.labels['devcontainer.local_folder'] &&
            chosenA.labels['devcontainer.local_folder'] ===
              editorFolderOf(folder),
          files: [
            chosenA.labels['devcontainer.config_file']?.endsWith(
              '.devcontainer/a/devcontainer.json',
            ),
            chosenB.labels['devcontainer.config_file']?.endsWith(
              '.devcontainer/b/devcontainer.json',
            ),
          ],
        },
        {
          shapes: [true, true],
          differ: true,
          sameFolder: true,
          files: [true, true],
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0304 AC-54 (c5663-fresh-value): a ${localEnv:VAR} in remoteEnv gives the new value to postAttachCommand and a new terminal when VAR changed on the host and the container is reconnected', async () => {
    const folder = devContainerFolder('c5663-fresh', {
      name: 'c5663-fresh',
      remoteEnv: {C5663_FRESH: '${localEnv:C5663_VALUE}'},
      postAttachCommand: 'printf %s "$C5663_FRESH" > /tmp/c5663-attach',
    });
    const window = await openFolderWindow(folder);
    try {
      await relaunch(window, {environment: {C5663_VALUE: 'one'}});
      await reopenInContainer(window);
      const [containerId = ''] = await devContainersOf(folder);
      const before = await textOfFile(containerId, '/tmp/c5663-attach');
      await relaunch(window, {environment: {C5663_VALUE: 'two'}});
      await connectedToContainer(window);
      const after = {
        containers: await devContainersOf(folder),
        attach: await textOnceReading(containerId, '/tmp/c5663-attach', 'two'),
        terminal: await terminalOutput(
          window,
          containerId,
          'echo "[$C5663_FRESH]"',
        ),
      };
      deepStrictEqual(
        {before, after},
        {
          before: 'one',
          after: {
            containers: [containerId],
            attach: 'two',
            terminal: '[two]',
          },
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0304 AC-58 (c5663-remote-daemon): on a separate daemon ${localEnv:HOME} is this machine’s and ${containerEnv:PATH} the container’s', async () => {
    const saved = readUserSettings();
    const second = await secondEngine();
    const engine = {DOCKER_HOST: second.address};
    const folder = devContainerFolder('c5663-daemon', {
      name: 'c5663-daemon',
      workspaceMount: `source=${runScopedName('c5663-workspace')},target=/workspaces/c5663-daemon,type=volume`,
      workspaceFolder: '/workspaces/c5663-daemon',
      containerEnv: {C5663_HOME: '${localEnv:HOME}'},
      remoteEnv: {C5663_PATH: '${containerEnv:PATH}'},
      postCreateCommand: 'printf %s "$C5663_PATH" > /tmp/c5663-path',
    });
    let window: string | undefined;
    try {
      await engineSettingsAre(saved, {'containers.environment': engine});
      window = await openFolderWindow(folder);
      await reopenInContainer(window);
      const [found = ''] = (
        await dockerWith(
          engine,
          'ps',
          '-q',
          '--filter',
          `label=devcontainer.local_folder=${editorFolderOf(folder)}`,
        )
      ).split('\n');
      function there(...command: string[]): Promise<string> {
        return dockerWith(engine, 'exec', found, ...command).catch(() => '');
      }
      const written = await there('cat', '/tmp/c5663-path');
      deepStrictEqual(
        {
          onTheRunsEngine: await devContainersOf(folder),
          home: (
            await dockerWith(
              engine,
              'inspect',
              '--format',
              '{{json .Config.Env}}',
              found,
            ).catch(() => '')
          ).includes(`C5663_HOME=${homedir()}`),
          path: written,
        },
        {
          onTheRunsEngine: [],
          home: true,
          path: await there('printenv', 'PATH'),
        },
      );
    } finally {
      if (window !== undefined) {
        await closeWindow(window).catch(() => undefined);
      }
      restoreUserSettings(saved);
      await second.stop();
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
