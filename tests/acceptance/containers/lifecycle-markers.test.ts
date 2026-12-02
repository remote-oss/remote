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

  it('F-0415 AC-28 (c77-markers): the first connect leaves the marker files in the remote user’s home, for the three base properties set or not and empty or not, the postStart one only when postStartCommand or postAttachCommand is set, and none for postAttachCommand, and a deleted onCreateCommand marker makes only onCreateCommand run again', async () => {
    const base = devContainerFolder('c77-markers', {
      name: 'Markers',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: mark('onCreate'),
      postCreateCommand: '',
      postAttachCommand: mark('postAttach'),
    });
    const solo = devContainerFolder('c77-markers-solo', {
      name: 'Markers Solo',
      build: {dockerfile: 'Dockerfile'},
      remoteUser: 'vscode',
      onCreateCommand: mark('onCreate'),
    });
    for (const folder of [base, solo]) {
      mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
      writeFileSync(
        path.join(folder, '.devcontainer', 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}
${accountDockerfileLines('vscode')}`,
      );
    }
    const markers = '/home/vscode/.devcontainer';
    try {
      const name = await openFolderWindow(base);
      await reopenInContainer(name);
      const containerId = await containerOf(base);
      await untilLabels(containerId, base, ['onCreate', 'postAttach']);
      const listed = (await inWorkspace(containerId, base, `ls -A ${markers}`))
        .split('\n')
        .filter(each => each !== '')
        .sort();
      await execFileAsync('docker', [
        'exec',
        containerId,
        'rm',
        `${markers}/.onCreateCommandMarker`,
      ]);
      await reloadWindow(name);
      await waitFor(
        'the second onCreateCommand',
        async () =>
          (await labelsOf(containerId, base)).filter(
            label => label === 'onCreate',
          ).length === 2,
        180_000,
      );
      const labels = await labelsOf(containerId, base);
      const back = (
        await inWorkspace(containerId, base, `ls -A ${markers}`)
      ).split('\n');
      await closeWindow(name);
      const soloName = await openFolderWindow(solo);
      await reopenInContainer(soloName);
      const soloId = await containerOf(solo);
      await untilLabels(soloId, solo, ['onCreate']);
      const soloListed = (await inWorkspace(soloId, solo, `ls -A ${markers}`))
        .split('\n')
        .filter(each => each !== '')
        .sort();
      await closeWindow(soloName);
      deepStrictEqual(
        {
          listed,
          runs: ['onCreate', 'postCreate', 'postAttach'].map(
            label => labels.filter(each => each === label).length,
          ),
          markerBack: back.includes('.onCreateCommandMarker'),
          soloListed,
        },
        {
          listed: [
            '.onCreateCommandMarker',
            '.postCreateCommandMarker',
            '.postStartCommandMarker',
            '.updateContentCommandMarker',
          ],
          runs: [2, 0, 2],
          markerBack: true,
          soloListed: [
            '.onCreateCommandMarker',
            '.postCreateCommandMarker',
            '.updateContentCommandMarker',
          ],
        },
      );
    } finally {
      await removeContainers(base);
      await removeContainers(solo);
    }
  });
});
