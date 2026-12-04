import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {readFileSync, realpathSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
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
} from '../windows/renderer.ts';
import {openFolderWindow, setUserSetting} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** The WSL distro that holds the engine: the one the platform workflow's Windows job runs Docker Engine in (`Ubuntu-24.04`). */
const DISTRO = 'Ubuntu-24.04';

/** The words of the notification that a workspace folder's drive is not shared with the engine (S356). */
const S356 = 'The drive of the workspace folder is not shared';

/**
 * The value of `devcontainer.local_folder` for a Windows folder: its path with a lower-case drive letter and the rest as
 * it is (F-0405).
 */
function labelOf(folder: string): string {
  return `${folder.slice(0, 1).toLowerCase()}${folder.slice(1)}`;
}

/** The distro's path of a Windows folder: `/mnt/` and its drive letter in lower case, then the rest with forward slashes. */
function distroPathOf(windowsPath: string): string {
  return `/mnt/${windowsPath.slice(0, 1).toLowerCase()}/${windowsPath.slice(3).replaceAll('\\', '/')}`;
}

/**
 * Runs `docker` with the arguments inside the distro and gives what it printed, without its final newline. The program
 * is started directly, not through the distro's shell, which would take the backslashes of a Windows path for escapes.
 */
async function inDistro(...dockerArguments: string[]): Promise<string> {
  const {stdout} = await execFileAsync('wsl', [
    '-d',
    DISTRO,
    '--exec',
    'docker',
    ...dockerArguments,
  ]);
  return stdout.trim();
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
          containers: await inDistro(
            'ps',
            '-a',
            '-q',
            '--filter',
            `label=devcontainer.local_folder=${labelOf(folder)}`,
          ),
        },
        {
          message: 'Docker version 17.12.0 or later required.',
          details: `Command not found: '${bogus}'. Check the license for details.`,
          containers: '',
        },
      );
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
      await closeWindow(name);
    }
  });

  it('F-0411 AC-25 (c3022-execute-in-wsl): with executeInWSL true, a Windows folder’s window reopens in its container made from the distro (no create through the Windows-side engine), bound from /mnt/<drive>, labelled with the Windows path, and with no consistency or S356', async () => {
    const folder = devContainerFolder('c3022-wsl', {name: 'c3022-wsl'});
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
          throughStandIn: standInCreatesOf('c3022-wsl'),
        },
        {
          bind: ['bind', distroPathOf(realpathSync.native(folder))],
          target: '/workspaces/c3022-wsl',
          consistency: '',
          labelled: label,
          openedAt: ['/workspaces/c3022-wsl'],
          s356: [false, false],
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
});
