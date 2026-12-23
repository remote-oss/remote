import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  reloadWindow,
  reopenInContainer,
  terminalNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  accountDockerfileLines,
  containerOf,
  inWorkspace,
  labelsOf,
  mark,
  untilLabels,
} from './lifecycle-support.ts';

const execFileAsync = promisify(execFile);

/** The lines of the Dev Containers log after the line `running`, the ones `prefix` starts, in order. */
function writtenAfter(
  lines: readonly string[],
  running: string,
  prefix: string,
): string[] {
  return lines
    .slice(lines.indexOf(running) + 1)
    .filter(line => line.startsWith(prefix));
}

describe('F-0415 the markers and the output of the lifecycle commands (card coverage-77)', function () {
  this.timeout(900_000);

  it('F-0415 AC-27 (c77-output): every line a host and an in-container command wrote to standard output and to standard error is in the log after the command’s Running line, in order', async () => {
    const folder = devContainerFolder('c77-output', {
      name: 'Output',
      initializeCommand:
        'echo c77-host-1; sleep 0.4; echo c77-host-2 >&2; sleep 0.4; echo c77-host-3',
      postCreateCommand:
        'echo c77-inside-1; sleep 0.4; echo c77-inside-2 >&2; sleep 0.4; echo c77-inside-3',
    });
    try {
      const mark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await waitFor(
        'the postCreateCommand output in the log',
        () =>
          Promise.resolve(
            containersLogSince(mark).some(line => line === 'c77-inside-3'),
          ),
        120_000,
      );
      const lines = containersLogSince(mark);
      await closeWindow(name);
      deepStrictEqual(
        {
          host: writtenAfter(
            lines,
            'Running the initializeCommand from devcontainer.json...',
            'c77-host',
          ),
          inside: writtenAfter(
            lines,
            'Running the postCreateCommand from devcontainer.json...',
            'c77-inside',
          ),
          container: containerId.length > 0,
        },
        {
          host: ['c77-host-1', 'c77-host-2', 'c77-host-3'],
          inside: ['c77-inside-1', 'c77-inside-2', 'c77-inside-3'],
          container: true,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-9b (c77-first-start): a container whose earlier run failed before postStartCommand ran runs postStartCommand and postAttachCommand when the window is merely reloaded', async () => {
    const folder = devContainerFolder('c77-first-start', {
      name: 'First Start',
      postCreateCommand: `${mark('postCreate')}; exit 1`,
      postStartCommand: mark('postStart'),
      postAttachCommand: mark('postAttach'),
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await untilLabels(containerId, folder, ['postCreate']);
      const before = await labelsOf(containerId, folder);
      await reloadWindow(name);
      await untilLabels(containerId, folder, ['postStart', 'postAttach']);
      const after = await labelsOf(containerId, folder);
      await closeWindow(name);
      deepStrictEqual(
        {
          beforeReload: before.filter(label => label !== 'postCreate'),
          postCreateRuns: after.filter(label => label === 'postCreate').length,
          postStartRuns: after.filter(label => label === 'postStart').length,
          postAttachRuns: after.filter(label => label === 'postAttach').length,
        },
        {
          beforeReload: [],
          postCreateRuns: 1,
          postStartRuns: 1,
          postAttachRuns: 1,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-28 (c77-markers): the first connect leaves the marker files in the remote user’s home, the onCreate one even with onCreateCommand empty and the postStart one with postStartCommand alone set and none for postAttachCommand, and a reload that loses the onCreate marker reruns only onCreateCommand', async () => {
    const base = devContainerFolder('c77-markers', {
      name: 'Markers',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: mark('onCreate'),
      postCreateCommand: '',
      postAttachCommand: mark('postAttach'),
    });
    const reload = devContainerFolder('c77-markers-reload', {
      name: 'Markers Reload',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: mark('onCreate'),
      updateContentCommand: mark('updateContent'),
      postCreateCommand: mark('postCreate'),
      postStartCommand: mark('postStart'),
      postAttachCommand: mark('postAttach'),
    });
    const forms = devContainerFolder('c77-markers-forms', {
      name: 'Markers Forms',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: '',
      updateContentCommand: mark('updateContent'),
      postStartCommand: mark('postStart'),
    });
    const solo = devContainerFolder('c77-markers-solo', {
      name: 'Markers Solo',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: mark('onCreate'),
    });
    for (const folder of [base, reload, forms, solo]) {
      mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
      writeFileSync(
        path.join(folder, '.devcontainer', 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}
${accountDockerfileLines('vscode')}`,
      );
    }
    const markers = '/home/vscode/.devcontainer';
    /** The names of a `ls -A` listing, sorted. */
    function sortedList(listing: string): string[] {
      return listing
        .split('\n')
        .filter(each => each !== '')
        .sort();
    }
    try {
      const name = await openFolderWindow(base);
      await reopenInContainer(name);
      const baseId = await containerOf(base);
      await untilLabels(baseId, base, ['onCreate', 'postAttach']);
      const listed = sortedList(
        await inWorkspace(baseId, base, `ls -A ${markers}`),
      );
      await closeWindow(name);

      const reloadName = await openFolderWindow(reload);
      await reopenInContainer(reloadName);
      const reloadId = await containerOf(reload);
      await untilLabels(reloadId, reload, [
        'onCreate',
        'updateContent',
        'postCreate',
        'postStart',
        'postAttach',
      ]);
      await execFileAsync('docker', [
        'exec',
        reloadId,
        'rm',
        `${markers}/.onCreateCommandMarker`,
      ]);
      await reloadWindow(reloadName);
      await waitFor(
        'the reload’s postAttachCommand',
        async () =>
          (await labelsOf(reloadId, reload)).filter(
            label => label === 'postAttach',
          ).length >= 2,
        180_000,
      );
      const reloadLabels = await labelsOf(reloadId, reload);
      const back = (
        await inWorkspace(reloadId, reload, `ls -A ${markers}`)
      ).split('\n');
      await closeWindow(reloadName);

      const formsName = await openFolderWindow(forms);
      await reopenInContainer(formsName);
      const formsId = await containerOf(forms);
      await untilLabels(formsId, forms, ['updateContent', 'postStart']);
      const formsListed = sortedList(
        await inWorkspace(formsId, forms, `ls -A ${markers}`),
      );
      await closeWindow(formsName);

      const soloName = await openFolderWindow(solo);
      const soloLogMark = containersLog().length;
      await reopenInContainer(soloName);
      const soloId = await containerOf(solo);
      await untilLabels(soloId, solo, ['onCreate']);
      await waitFor(
        'the background run of the solo folder to end',
        () =>
          containersLogSince(soloLogMark).includes(
            'the lifecycle commands finished',
          ),
        120_000,
      );
      const soloListed = sortedList(
        await inWorkspace(soloId, solo, `ls -A ${markers}`),
      );
      await closeWindow(soloName);

      deepStrictEqual(
        {
          listed,
          runs: ['onCreate', 'updateContent', 'postCreate'].map(
            label => reloadLabels.filter(each => each === label).length,
          ),
          markerBack: back.includes('.onCreateCommandMarker'),
          formsListed,
          soloListed,
        },
        {
          listed: [
            '.onCreateCommandMarker',
            '.postCreateCommandMarker',
            '.postStartCommandMarker',
            '.updateContentCommandMarker',
          ],
          runs: [2, 1, 1],
          markerBack: true,
          formsListed: [
            '.onCreateCommandMarker',
            '.postCreateCommandMarker',
            '.postStartCommandMarker',
            '.updateContentCommandMarker',
          ],
          soloListed: [
            '.onCreateCommandMarker',
            '.postCreateCommandMarker',
            '.updateContentCommandMarker',
          ],
        },
      );
    } finally {
      await removeContainers(base);
      await removeContainers(reload);
      await removeContainers(forms);
      await removeContainers(solo);
    }
  });

  /** A folder that builds an image with the account `vscode`, with a devcontainer.json that sets `commands` and nothing else of the lifecycle. */
  function lifecycleFolder(
    label: string,
    commands: Readonly<Record<string, unknown>> = {},
  ): string {
    const folder = devContainerFolder(label, {
      name: label,
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      ...commands,
    });
    mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
    writeFileSync(
      path.join(folder, '.devcontainer', 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}
${accountDockerfileLines('vscode')}`,
    );
    return folder;
  }

  /** Whether the path `target` exists in container `containerId`. */
  async function existsIn(
    containerId: string,
    target: string,
  ): Promise<boolean> {
    try {
      await execFileAsync('docker', [
        'exec',
        containerId,
        'test',
        '-e',
        target,
      ]);
      return true;
    } catch {
      return false;
    }
  }

  it('BR-17 of F-0415 (c5760-no-commands): a configuration that sets no lifecycle command and no dotfiles apply leaves the home with no .devcontainer folder', async () => {
    const folder = lifecycleFolder('c5760-no-commands');
    try {
      const logMark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await waitFor(
        'the background run to end',
        () =>
          containersLogSince(logMark).includes(
            'the lifecycle commands finished',
          ),
        120_000,
      );
      const exists = await existsIn(containerId, '/home/vscode/.devcontainer');
      await closeWindow(name);
      deepStrictEqual({exists}, {exists: false});
    } finally {
      await removeContainers(folder);
    }
  });

  it('BR-17 of F-0415 (c5760-reload-no-commands): a reload of the container of a configuration with no lifecycle command shows no Configuring terminal, runs no lifecycle command and still leaves the home with no .devcontainer folder', async () => {
    const folder = lifecycleFolder('c5760-reload-no-commands');
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      const logMark = containersLog().length;
      await reloadWindow(name);
      await waitFor(
        'the background run of the reload to end',
        () =>
          containersLogSince(logMark).includes(
            'the lifecycle commands finished',
          ),
        120_000,
      );
      const after = containersLogSince(logMark);
      const terminals = await terminalNames(name);
      const exists = await existsIn(containerId, '/home/vscode/.devcontainer');
      await closeWindow(name);
      deepStrictEqual(
        {
          configuring: terminals.includes('Configuring...'),
          runningLines: after.filter(line => line.startsWith('Running the')),
          exists,
        },
        {configuring: false, runningLines: [], exists: false},
      );
    } finally {
      await removeContainers(folder);
    }
  });

  /** The names in the markers folder of container `containerId`, sorted; none when it has no such folder. */
  async function markersIn(containerId: string): Promise<string[]> {
    const {stdout} = await execFileAsync('docker', [
      'exec',
      containerId,
      'sh',
      '-c',
      'ls -A /home/vscode/.devcontainer 2>/dev/null || true',
    ]);
    return stdout
      .split('\n')
      .filter(each => each !== '')
      .sort();
  }

  /** The markers folder of the container of `folder` once its background run ended after the connect, and again after a reload. */
  async function markersAcrossReload(
    folder: string,
  ): Promise<{connected: string[]; reloaded: string[]}> {
    const name = await openFolderWindow(folder);
    const connectMark = containersLog().length;
    await reopenInContainer(name);
    const containerId = await containerOf(folder);
    async function afterRun(logMark: number): Promise<string[]> {
      // A run that fails ends too: the markers it left are the read, and a run that does not end is read as it stands.
      await waitFor(
        'the background run to end',
        () =>
          containersLogSince(logMark).some(line =>
            /^the lifecycle commands (finished|failed)/u.test(line),
          ),
        120_000,
      ).catch(() => undefined);
      return markersIn(containerId);
    }
    const connected = await afterRun(connectMark);
    const reloadMark = containersLog().length;
    await reloadWindow(name);
    const reloaded = await afterRun(reloadMark);
    await closeWindow(name);
    return {connected, reloaded};
  }

  it('F-0415 AC-42 (c5800-initialize-only): a configuration whose only command is the initializeCommand leaves the home with no .devcontainer folder, at the connect and at a reload', async () => {
    const folder = lifecycleFolder('c5800-initialize-only', {
      initializeCommand: 'echo c5800',
    });
    try {
      deepStrictEqual(await markersAcrossReload(folder), {
        connected: [],
        reloaded: [],
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-42 (c5800-all-empty): a configuration whose five in-container commands are all empty strings, beside an initializeCommand, leaves the home with no .devcontainer folder, at the connect and at a reload', async () => {
    const folder = lifecycleFolder('c5800-all-empty', {
      initializeCommand: 'echo c5800',
      onCreateCommand: '',
      updateContentCommand: '',
      postCreateCommand: '',
      postStartCommand: '',
      postAttachCommand: '',
    });
    try {
      deepStrictEqual(await markersAcrossReload(folder), {
        connected: [],
        reloaded: [],
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-42 (c5800-empty-forms): a configuration whose five in-container commands are [], {}, {"first": ""}, [""] and "" leaves the home with no .devcontainer folder, at the connect and at a reload', async () => {
    const folder = lifecycleFolder('c5800-empty-forms', {
      onCreateCommand: [],
      updateContentCommand: {},
      postCreateCommand: {first: ''},
      postStartCommand: [''],
      postAttachCommand: '',
    });
    try {
      deepStrictEqual(await markersAcrossReload(folder), {
        connected: [],
        reloaded: [],
      });
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-42 (c5800-post-attach-only): a configuration whose only in-container command is the postAttachCommand leaves the four markers of the other commands and not the postAttach one, at the connect and at a reload', async () => {
    const folder = lifecycleFolder('c5800-post-attach-only', {
      postAttachCommand: 'echo c5800',
    });
    const four = [
      '.onCreateCommandMarker',
      '.postCreateCommandMarker',
      '.postStartCommandMarker',
      '.updateContentCommandMarker',
    ];
    try {
      deepStrictEqual(await markersAcrossReload(folder), {
        connected: four,
        reloaded: four,
      });
    } finally {
      await removeContainers(folder);
    }
  });
});
