import {deepStrictEqual} from 'node:assert';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  inWindow,
  reopenInContainer,
  variable,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  notificationCentre,
  waitForDialog,
  waitForDialogReading,
} from '../windows/renderer.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';
import {composeFolder} from '../windows/compose-support.ts';
import {missingDockerReading} from '../windows/dialog-reading.ts';
import {
  DISTRO,
  distroContainersOf,
  inDistro,
  labelOf,
} from '../windows/distro-engine.ts';
import {composeFolder} from '../windows/compose-support.ts';

/** The words of the notification that a workspace folder's drive is not shared with the engine (S356). */
const S356 = 'The drive of the workspace folder is not shared';

/** The distro's path of a Windows folder: `/mnt/` and its drive letter in lower case, then the rest with forward slashes. */
function distroPathOf(windowsPath: string): string {
  return `/mnt/${windowsPath.slice(0, 1).toLowerCase()}/${windowsPath.slice(3).replaceAll('\\', '/')}`;
}

/**
 * The lines of the Windows-side engine stand-in (the platform workflow's `engine-stand-in.log`) about a container
 * create for `folderName`: the stand-in reports every create it relays, with its local folder label and its sources,
 * so a create the CLI made on Windows is there whatever its sources; one made in the distro never passes it.
 */
function standInCreatesOf(folderName: string): string[] {
  const temporary = process.env.RUNNER_TEMP;
  if (temporary === undefined) {
    throw new Error(
      'RUNNER_TEMP is unset: the engine stand-in runs in the platform workflow only',
    );
  }
  return readFileSync(path.join(temporary, 'engine-stand-in.log'), 'utf8')
    .split('\n')
    .filter(
      line => line.includes('containers/create') && line.includes(folderName),
    );
}

/**
 * Runs every cleanup step, even after one fails. After a body that failed, a step's failure is only logged, so the
 * body's own error is the one the row reports; otherwise the first step that failed fails the row.
 */
async function cleanedUp(
  bodyFailed: boolean,
  steps: ReadonlyArray<() => Promise<unknown>>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of steps) {
    try {
      await step();
    } catch (caught) {
      failures.push(caught);
    }
  }
  if (bodyFailed) {
    for (const failure of failures) {
      console.log(
        `the cleanup after the failure failed too: ${String(failure)}`,
      );
    }
  } else if (failures.length > 0) {
    throw failures[0];
  }
}

describe('Dev Containers with its engine in a WSL distro (F-0411, card #3022)', function () {
  this.timeout(900_000);

  it('F-0411 AC-24 (c3022-distro-only): with the engine only in the distro and executeInWSL unset, Reopen in Container gives the dialog of a machine without Docker', async () => {
    const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'c3022-no-docker');
    const folder = devContainerFolder('c3022-distro-only', {
      name: 'c3022-distro-only',
    });
    const name = await openFolderWindow(folder);
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialog = await waitForDialog(name, 60_000);
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      deepStrictEqual(
        {
          message: dialog.message,
          details: dialog.details,
          containers: await distroContainersOf(folder),
        },
        {
          message: missingDockerReading(bogus).message,
          details: missingDockerReading(bogus).details,
          containers: '',
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await closeWindow(name);
    }
  });

  it('F-0413 AC-32 (c6029-compose-no-docker): with no Docker on the Windows PATH and WSL present, Reopen in Container on a Compose configuration gives the install-Docker-in-WSL dialog before any Compose step is logged, and creates no container', async () => {
    const bogus = path.join(variable('HARNESS_RUN_FOLDER'), 'c6029-no-docker');
    const folder = composeFolder({
      name: 'c6029-compose-no-docker',
      place: 'devcontainer',
    });
    const name = await openFolderWindow(folder);
    await setUserSetting('dev.containers.dockerPath', bogus);
    try {
      const mark = containersLog().length;
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      // A reading or none, so that a window that shows no dialog fails the comparison, not a thrown wait.
      const dialog = await waitForDialogReading(name, 60_000).then(
        reading => reading,
        () => undefined,
      );
      await answerDialog(name, 'Cancel').catch(() => undefined);
      await running.catch(() => undefined);
      const expected = missingDockerReading(bogus, 'win32');
      deepStrictEqual(
        {
          message: dialog?.message,
          details: dialog?.details,
          kind: dialog?.kind,
          containers: await distroContainersOf(folder),
          composeLines: containersLogSince(mark).filter(line =>
            /Compose|config runs in|top-level name/.test(line),
          ),
        },
        {
          message: expected.message,
          details: expected.details,
          kind: expected.kind,
          containers: '',
          composeLines: [],
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await closeWindow(name);
    }
  });

  it('F-0411 AC-23, AC-25 (c3022-execute-in-wsl): with executeInWSL true, a Windows folder’s window reopens in its container made from the distro (no create through the Windows-side engine), bound from /mnt/<drive>, labelled with the Windows path, and with no consistency or S356', async () => {
    const folder = devContainerFolder('c3022-wsl', {name: 'c3022-wsl'});
    writeFileSync(path.join(folder, 'probe.txt'), 'c3022 probe');
    const label = labelOf(folder);
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
    let name: string | undefined;
    let containerId = '';
    let bodyFailed = false;
    try {
      name = await openFolderWindow(folder);
      const before = (await notificationCentre(name)).some(text =>
        text.includes(S356),
      );
      await reopenInContainer(name);
      containerId = await inDistro(
        'ps',
        '-q',
        '--filter',
        `label=devcontainer.local_folder=${label}`,
      );
      if (containerId === '') {
        throw new Error(
          `no container in the distro is labelled devcontainer.local_folder=${label}; the distro's containers: ${await inDistro('ps', '-a', '--format', '{{.ID}} {{.Names}} [{{.Label "devcontainer.local_folder"}}]')}`,
        );
      }
      const inspected = (JSON.parse(
        await inDistro(
          'inspect',
          containerId,
          '--format',
          '{{json .HostConfig.Mounts}}',
        ),
      ) ?? []) as Array<{Type: string; Source: string; Target: string}>;
      const labelled = await inDistro(
        'inspect',
        containerId,
        '--format',
        '{{index .Config.Labels "devcontainer.local_folder"}}',
      );
      const bind = inspected.find(
        mount => mount.Target === '/workspaces/c3022-wsl',
      );
      const consistency = await inDistro(
        'inspect',
        containerId,
        '--format',
        '{{range .HostConfig.Mounts}}{{.Consistency}}{{end}}',
      );
      const content = await inDistro(
        'exec',
        containerId,
        'cat',
        '/workspaces/c3022-wsl/probe.txt',
      );
      const after = (await notificationCentre(name)).some(text =>
        text.includes(S356),
      );
      const folders = (await windowState(name)).folders;
      deepStrictEqual(
        {
          bind: bind === undefined ? undefined : [bind.Type, bind.Source],
          target: bind?.Target,
          consistency,
          labelled,
          openedAt: folders.map(each =>
            each.slice(-'/workspaces/c3022-wsl'.length),
          ),
          s356: [before, after],
          content,
          throughStandIn: standInCreatesOf('c3022-wsl'),
        },
        {
          bind: ['bind', distroPathOf(label)],
          target: '/workspaces/c3022-wsl',
          consistency: '',
          labelled: label,
          openedAt: ['/workspaces/c3022-wsl'],
          s356: [false, false],
          content: 'c3022 probe',
          throughStandIn: [],
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      const window = name;
      await cleanedUp(bodyFailed, [
        () => setUserSetting('dev.containers.executeInWSL', undefined),
        () => setUserSetting('dev.containers.executeInWSLDistro', undefined),
        async () => {
          if (containerId !== '') {
            await inDistro('rm', '-f', containerId);
          }
        },
        async () => {
          if (window !== undefined) {
            await closeWindow(window);
          }
        },
      ]);
    }
  });

  it('F-0413 AC-33 (c6030-compose-in-wsl): with executeInWSL true, a Windows Compose folder reopens in the distro with the Linux flow’s project, services and labels, its compose file named by its /mnt path and its generated file under the distro’s /tmp, and no local-folder label on db', async () => {
    const project = 'c6030-compose-in-wsl';
    const folder = composeFolder({name: project, place: 'devcontainer'});
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
    let name: string | undefined;
    let bodyFailed = false;
    /** The value of `label` on the container of the project's service `service`, read in the distro. */
    async function labelOfService(
      service: string,
      label: string,
    ): Promise<string> {
      const container = await inDistro(
        'ps',
        '-q',
        '--filter',
        `label=com.docker.compose.project=${project}`,
        '--filter',
        `label=com.docker.compose.service=${service}`,
      );
      return container === ''
        ? ''
        : inDistro(
            'inspect',
            container,
            '--format',
            `{{index .Config.Labels "${label}"}}`,
          );
    }
    try {
      name = await openFolderWindow(folder);
      // A value, so that a window that never connects fails the comparison and not a thrown wait.
      const connected = await reopenInContainer(name).then(
        () => true,
        () => false,
      );
      const files = (
        await labelOfService('app', 'com.docker.compose.project.config_files')
      ).split(',');
      deepStrictEqual(
        {
          connected,
          services: (
            await inDistro(
              'ps',
              '--filter',
              `label=com.docker.compose.project=${project}`,
              '--format',
              '{{.Label "com.docker.compose.service"}} {{.State}}',
            )
          )
            .split('\n')
            .filter(line => line !== '')
            .sort(),
          appFolder: await labelOfService('app', 'devcontainer.local_folder'),
          dbFolder: await labelOfService('db', 'devcontainer.local_folder'),
          composeFile: files[0],
          generated: /^\/tmp\/devcontainercli-[^/]+\/docker-compose\//.test(
            files.at(-1) ?? '',
          ),
        },
        {
          connected: true,
          services: ['app running', 'db running'],
          appFolder: labelOf(folder),
          dbFolder: '',
          composeFile: distroPathOf(
            path.join(folder, '.devcontainer', 'docker-compose.yml'),
          ),
          generated: true,
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      const window = name;
      await cleanedUp(bodyFailed, [
        () => setUserSetting('dev.containers.executeInWSL', undefined),
        () => setUserSetting('dev.containers.executeInWSLDistro', undefined),
        async () => {
          await inDistro('compose', '-p', project, 'down', '-v');
        },
        async () => {
          if (window !== undefined) {
            await closeWindow(window);
          }
        },
      ]);
    }
  });

  it('F-0207 AC-37 (c2157-no-docker-in-distro): with executeInWSL true and a Docker program the distro does not have, Reopen in Container checks in the distro, offers Docker in WSL, and Cancel leaves the window local with nothing made', async () => {
    const missing = 'c2157-no-docker';
    const folder = devContainerFolder('c2157-no-docker-in-distro', {
      name: 'c2157-no-docker-in-distro',
    });
    await setUserSetting('dev.containers.executeInWSL', true);
    await setUserSetting('dev.containers.executeInWSLDistro', DISTRO);
    await setUserSetting('dev.containers.dockerPath', missing);
    let name: string | undefined;
    let bodyFailed = false;
    try {
      name = await openFolderWindow(folder);
      const mark = containersLog().length;
      const running = inWindow(name, 'remote-containers.reopenInContainer');
      running.catch(() => undefined);
      const dialog = await waitForDialogReading(name, 60_000);
      await answerDialog(name, 'Cancel');
      await running.catch(() => undefined);
      const logged = containersLogSince(mark);
      deepStrictEqual(
        {
          dialog,
          remoteName: (await windowState(name)).remoteName,
          containers: await distroContainersOf(folder),
          checkedInDistro: logged.some(line =>
            line.startsWith(`${missing} was not found; PATH: `),
          ),
          wslStatus: logged.some(line =>
            line.startsWith('WSL status: installed, default distribution '),
          ),
        },
        {
          dialog: missingDockerReading(missing),
          remoteName: null,
          containers: '',
          checkedInDistro: true,
          wslStatus: true,
        },
      );
    } catch (caught) {
      bodyFailed = true;
      throw caught;
    } finally {
      const window = name;
      await cleanedUp(bodyFailed, [
        () => setUserSetting('dev.containers.executeInWSL', undefined),
        () => setUserSetting('dev.containers.executeInWSLDistro', undefined),
        () => setUserSetting('dev.containers.dockerPath', undefined),
        async () => {
          if (window !== undefined) {
            await closeWindow(window);
          }
        },
      ]);
    }
  });
});
