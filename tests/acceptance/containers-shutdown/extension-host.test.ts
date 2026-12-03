import {deepStrictEqual} from 'node:assert';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  variable,
} from '../windows/harness.ts';
import {
  openFolderWindow,
  openWorkspaceWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  composeFolder,
  dockerRun,
  openedCompose,
  removeComposeContainers,
} from '../windows/compose-support.ts';
import {
  type DevelopmentHost,
  startedDevelopmentHost,
  withExtensionHostLaunch,
} from '../windows/extension-host.ts';

/** The ids of the dev containers of the run, running or not, sorted. */
async function containersOfRun(): Promise<string[]> {
  return (
    await dockerRun(
      'ps',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      'label=remote-oss.acceptance.devcontainer=1',
      '--filter',
      `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    )
  )
    .split('\n')
    .filter(line => line !== '')
    .sort();
}

/** The Compose projects the run's containers belong to, sorted. */
async function composeProjectsOfRun(): Promise<string[]> {
  const projects = await dockerRun(
    'ps',
    '--all',
    '--filter',
    `label=remote-oss.acceptance.run=${variable('HARNESS_RUN_ID')}`,
    '--format',
    '{{.Label "com.docker.compose.project"}}',
  );
  return [...new Set(projects.split('\n').filter(line => line !== ''))].sort();
}

/** What a new window of an Extension Development Host shows of F-0507 AC-37: a connection and no folder. */
function shownBy(host: DevelopmentHost): {
  started: boolean;
  remoteName: string | null;
  indicator: string;
  noFolder: boolean;
  welcome: boolean;
} {
  return {
    started: host.started,
    remoteName: host.remoteName,
    indicator: host.indicator,
    noFolder: host.page.includes('No Folder Opened'),
    welcome:
      host.page.includes('Connected to remote.') &&
      host.page.includes('Open Folder'),
  };
}

describe('an Extension Development Host started from a dev container window (card #3759, F-0507)', function () {
  this.timeout(900_000);

  it('F-0507 AC-37 (c507-compose): the new window of a Compose container resolves the same container and the same project, with no folder', async () => {
    const folder = composeFolder({name: 'c507-compose', place: 'devcontainer'});
    withExtensionHostLaunch(folder);
    const {name, project} = await openedCompose(folder);
    try {
      const before = await containersOfRun();
      const host = await startedDevelopmentHost(name);
      const after = await containersOfRun();
      const projects = await composeProjectsOfRun();
      await closeWindow(host.name);
      deepStrictEqual(
        {
          shown: shownBy(host),
          containers: before.length,
          unchanged: after.join() === before.join(),
          projects,
        },
        {
          shown: {
            started: true,
            remoteName: 'dev-container',
            indicator: 'Dev Container: c507-compose',
            noFolder: true,
            welcome: true,
          },
          containers: 2,
          unchanged: true,
          projects: [project],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeComposeContainers();
    }
  });

  it('F-0507 AC-37 (c507-workspace): the new window of a container reopened from a workspace file resolves the same container, with no folder', async () => {
    const folder = devContainerFolder('c507-workspace', {
      name: 'Workspace Host',
    });
    withExtensionHostLaunch(folder);
    const file = path.join(folder, 'c507.code-workspace');
    writeFileSync(file, JSON.stringify({folders: [{path: '.'}]}));
    try {
      const name = await openWorkspaceWindow(file);
      await reopenInContainer(name);
      const before = await containersOfRun();
      const host = await startedDevelopmentHost(name);
      const after = await containersOfRun();
      await closeWindow(host.name);
      await closeWindow(name);
      deepStrictEqual(
        {
          shown: shownBy(host),
          containers: before.length,
          unchanged: after.join() === before.join(),
        },
        {
          shown: {
            started: true,
            remoteName: 'dev-container',
            indicator: 'Dev Container: Workspace Host',
            noFolder: true,
            welcome: true,
          },
          containers: 1,
          unchanged: true,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0507 AC-38 (c507-two-folders): two windows on two folders each open a host connected to their own container, and one container per folder stays', async () => {
    const left = devContainerFolder('c507-left', {name: 'Left Folder'});
    const right = devContainerFolder('c507-right', {name: 'Right Folder'});
    withExtensionHostLaunch(left);
    withExtensionHostLaunch(right);
    try {
      const leftWindow = await openFolderWindow(left);
      await reopenInContainer(leftWindow);
      const rightWindow = await openFolderWindow(right);
      await reopenInContainer(rightWindow);
      const before = await containersOfRun();
      const leftHost = await startedDevelopmentHost(leftWindow);
      const rightHost = await startedDevelopmentHost(rightWindow);
      const after = await containersOfRun();
      const perFolder = [
        (await devContainersOf(left)).length,
        (await devContainersOf(right)).length,
      ];
      await closeWindow(leftHost.name);
      await closeWindow(rightHost.name);
      await closeWindow(leftWindow);
      await closeWindow(rightWindow);
      deepStrictEqual(
        {
          left: shownBy(leftHost),
          right: shownBy(rightHost),
          containers: before.length,
          unchanged: after.join() === before.join(),
          perFolder,
        },
        {
          left: {
            started: true,
            remoteName: 'dev-container',
            indicator: 'Dev Container: Left Folder',
            noFolder: true,
            welcome: true,
          },
          right: {
            started: true,
            remoteName: 'dev-container',
            indicator: 'Dev Container: Right Folder',
            noFolder: true,
            welcome: true,
          },
          containers: 2,
          unchanged: true,
          perFolder: [1, 1],
        },
      );
    } finally {
      await removeContainers(left);
      await removeContainers(right);
    }
  });
});
