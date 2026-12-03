import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  devContainerFolder,
  devContainersOf,
  reopenInContainer,
  reopenStarted,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {
  dialogOf,
  type ShownDialog,
  statusItem,
  waitForDialog,
} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';
import {
  containerOf,
  inWorkspace,
  labelsOf,
  mark,
  ORDER_FILE,
  untilLabels,
  workspaceOf,
} from './lifecycle-support.ts';

const execFileAsync = promisify(execFile);

/** The string of the editor's table that the failed-setup dialog shows, and F-0410's three buttons, sorted. */
const S034 = 'An error occurred setting up the container.';
const RECOVERY_BUTTONS = [
  'Edit devcontainer.json Locally',
  'More Actions...',
  'Retry',
];

/** How long a connect that ends in a dialog takes. */
const DIALOG_MILLISECONDS = 180_000;

/** How long a dialog left alone is watched (the same wait as F-0410 AC-2's row). */
const IDLE_MILLISECONDS = 35_000;

/** A dialog's details and sorted buttons. */
function sayingAndButtons(dialog: ShownDialog): {
  details: string;
  buttons: string[];
} {
  return {details: dialog.details, buttons: [...dialog.buttons].sort()};
}

/** Opens `folder`, starts Reopen in Container, and gives the window's name and the dialog that ends the connect. */
async function failedConnect(
  folder: string,
): Promise<{name: string; dialog: ShownDialog}> {
  const name = await openFolderWindow(folder);
  await reopenStarted(name);
  return {name, dialog: await waitForDialog(name, DIALOG_MILLISECONDS)};
}

/** Runs `docker` with `programArguments` and gives its trimmed standard output. */
async function docker(...programArguments: string[]): Promise<string> {
  const {stdout} = await execFileAsync('docker', programArguments);
  return stdout.trim();
}

/** The text of `fileName` in `folder` on the host, or an empty string when the command has not written it. */
function hostFile(folder: string, fileName: string): string {
  try {
    return readFileSync(path.join(folder, fileName), 'utf8');
  } catch {
    return '';
  }
}

/** Whether `fileName` exists in `folder` on the host. */
function hostFileExists(folder: string, fileName: string): boolean {
  try {
    statSync(path.join(folder, fileName));
    return true;
  } catch {
    return false;
  }
}

describe('F-0415 the command forms, the failures and the metadata (card containers-44)', function () {
  this.timeout(900_000);

  it('F-0415 AC-1 (c1): initializeCommand in its string, array and object forms runs on the host before the container is created, in the local folder, under the host’s name and user', async () => {
    const whoCommand = 'echo "$(hostname) $(id -un)" > init-who';
    const forms: Array<[string, unknown]> = [
      ['c44-init-string', whoCommand],
      ['c44-init-array', ['sh', '-c', whoCommand]],
      ['c44-init-object', {first: whoCommand}],
    ];
    const expected = `${os.hostname()} ${os.userInfo().username}`;
    const seen: Array<[string, string]> = [];
    for (const [folderName, command] of forms) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        initializeCommand: command,
      });
      try {
        const name = await openFolderWindow(folder);
        const atCreation: string[] = [];
        const watcher = waitFor(
          `the host file of ${folderName} to be read once the container appears`,
          async () => {
            if (
              atCreation.length === 0 &&
              (await devContainersOf(folder)).length > 0
            ) {
              atCreation.push(hostFile(folder, 'init-who').trim());
            }
            return atCreation.length > 0 && atCreation[0] !== '';
          },
          180_000,
        );
        await reopenInContainer(name);
        await watcher;
        seen.push([hostFile(folder, 'init-who').trim(), atCreation[0] ?? '']);
        await closeWindow(name);
      } finally {
        await removeContainers(folder);
      }
    }
    deepStrictEqual(seen, [
      [expected, expected],
      [expected, expected],
      [expected, expected],
    ]);
  });

  it('F-0415 AC-10 (c10): Rebuild Container runs all six commands again on the new container', async () => {
    const folder = devContainerFolder('c44-rebuild-all', {
      name: 'Rebuild All',
      initializeCommand: 'echo init >> init-count',
      onCreateCommand: mark('onCreate'),
      updateContentCommand: mark('updateContent'),
      postCreateCommand: mark('postCreate'),
      postStartCommand: mark('postStart'),
      postAttachCommand: mark('postAttach'),
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const first = await containerOf(folder);
      await untilLabels(first, folder, ['postAttach']);
      await reopenInContainer(
        name,
        300_000,
        'remote-containers.rebuildContainer',
      );
      const second = await containerOf(folder);
      await waitFor(
        'the second run of the commands',
        async () => (await labelsOf(second, folder)).length >= 10,
        120_000,
      );
      const labels = await labelsOf(second, folder);
      await closeWindow(name);
      const hookNames = [
        'onCreate',
        'updateContent',
        'postCreate',
        'postStart',
        'postAttach',
      ];
      deepStrictEqual(
        {
          replaced: second !== first,
          labels,
          initialized: hostFile(folder, 'init-count').split('\n').length - 1,
        },
        {replaced: true, labels: [...hookNames, ...hookNames], initialized: 2},
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-13 (c13): a failing onCreateCommand under the default waitFor shows F-0410’s dialog and the window never connects', async () => {
    const folder = devContainerFolder('c44-create-fails', {
      name: 'Create Fails',
      onCreateCommand: 'exit 1',
      postCreateCommand: mark('postCreate'),
    });
    try {
      const {name, dialog} = await failedConnect(folder);
      const [containerId = ''] = await devContainersOf(folder);
      const labels = await labelsOf(containerId, folder);
      const indicator = (await statusItem(name, 'status.host')).text;
      await closeWindow(name);
      deepStrictEqual(
        {saying: sayingAndButtons(dialog), labels, indicator},
        {
          saying: {details: S034, buttons: RECOVERY_BUTTONS},
          labels: [],
          indicator: 'Opening Remote...',
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-17 (c17): a failing initializeCommand creates no container, runs nothing in one, and shows the same dialog', async () => {
    const folder = devContainerFolder('c44-init-fails', {
      name: 'Init Fails',
      initializeCommand: 'exit 1',
      onCreateCommand: mark('onCreate'),
    });
    try {
      const {name, dialog} = await failedConnect(folder);
      const containers = await devContainersOf(folder);
      await closeWindow(name);
      deepStrictEqual(
        {saying: sayingAndButtons(dialog), containers},
        {
          saying: {details: S034, buttons: RECOVERY_BUTTONS},
          containers: [],
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-18 (c18): a failing entry lets its sibling finish, and only then shows the dialog and skips the later commands; the dialog stays', async () => {
    const folder = devContainerFolder('c44-object-fails', {
      name: 'Object Fails',
      updateContentCommand: {
        quick: 'exit 3',
        sibling: `sleep 8; ${mark('sibling-done')}`,
      },
      postCreateCommand: mark('postCreate'),
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      const [containerId = ''] = await (async () => {
        await waitFor(
          'the container',
          async () => (await devContainersOf(folder)).length === 1,
          DIALOG_MILLISECONDS,
        );
        return devContainersOf(folder);
      })();
      const dialog = await waitForDialog(name, DIALOG_MILLISECONDS);
      const labelsAtDialog = await labelsOf(containerId, folder);
      await new Promise(resolve => setTimeout(resolve, IDLE_MILLISECONDS));
      const stillShown = await dialogOf(name);
      const indicator = (await statusItem(name, 'status.host')).text;
      await closeWindow(name);
      deepStrictEqual(
        {
          saying: sayingAndButtons(dialog),
          labelsAtDialog,
          stillShown:
            stillShown === undefined ? undefined : sayingAndButtons(stillShown),
          indicator,
        },
        {
          saying: {details: S034, buttons: RECOVERY_BUTTONS},
          labelsAtDialog: ['sibling-done'],
          stillShown: {details: S034, buttons: RECOVERY_BUTTONS},
          indicator: 'Opening Remote...',
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-18b (ruling-1331): after the setup failure the container is running when the dialog appears and exited within about 15 s, while the dialog stays', async () => {
    const folder = devContainerFolder('c44-failure-stops', {
      name: 'Failure Stops',
      updateContentCommand: 'exit 3',
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenStarted(name);
      await waitFor(
        'the container',
        async () => (await devContainersOf(folder)).length === 1,
        DIALOG_MILLISECONDS,
      );
      const [containerId = ''] = await devContainersOf(folder);
      await waitForDialog(name, DIALOG_MILLISECONDS);
      const shown = Date.now();
      const atDialog = await docker(
        'inspect',
        '-f',
        '{{.State.Status}}',
        containerId,
      );
      let exitedAfter: number | undefined;
      while (exitedAfter === undefined && Date.now() - shown < 25_000) {
        const status = await docker(
          'inspect',
          '-f',
          '{{.State.Status}}',
          containerId,
        );
        if (status === 'exited') {
          exitedAfter = (Date.now() - shown) / 1000;
        } else {
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      const stillShown = await dialogOf(name);
      await closeWindow(name);
      deepStrictEqual(
        {
          atDialog,
          exitedWithinAbout15: exitedAfter !== undefined && exitedAfter <= 17,
          dialog:
            stillShown === undefined ? undefined : sayingAndButtons(stillShown),
        },
        {
          atDialog: 'running',
          exitedWithinAbout15: true,
          dialog: {details: S034, buttons: RECOVERY_BUTTONS},
        },
        `exited ${String(exitedAfter)} s after the dialog`,
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-19 (c19): every command starts in the workspace folder, the host one in the local folder', async () => {
    const probe = 'pwd >> .c44-pwd';
    const folder = devContainerFolder('c44-working-folder', {
      name: 'Working Folder',
      initializeCommand: 'pwd > init-pwd',
      onCreateCommand: probe,
      updateContentCommand: probe,
      postCreateCommand: probe,
      postStartCommand: probe,
      postAttachCommand: probe,
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await waitFor(
        'the five probes',
        async () =>
          (
            await inWorkspace(
              containerId,
              folder,
              'cat .c44-pwd 2>/dev/null || true',
            )
          )
            .split('\n')
            .filter(line => line !== '').length >= 5,
        120_000,
      );
      const inside = (await inWorkspace(containerId, folder, 'cat .c44-pwd'))
        .split('\n')
        .filter(line => line !== '');
      await closeWindow(name);
      deepStrictEqual(
        {host: hostFile(folder, 'init-pwd').trim(), inside},
        {
          host: folder,
          inside: Array<string>(5).fill(workspaceOf(folder)),
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-14 (c14): the label holds each in-container command as authored, with references unexpanded, and never initializeCommand', async () => {
    const folder = devContainerFolder('c44-metadata', {
      name: 'Metadata',
      initializeCommand: 'echo init',
      onCreateCommand: 'echo create ${containerWorkspaceFolder}',
      updateContentCommand: ['echo', 'update'],
      postCreateCommand: {first: 'echo one', second: ['echo', 'two']},
      postStartCommand: 'echo start',
      postAttachCommand: ['echo', 'attach'],
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      const label = JSON.parse(
        await docker(
          'inspect',
          '-f',
          '{{index .Config.Labels "devcontainer.metadata"}}',
          containerId,
        ),
      ) as Array<Record<string, unknown>>;
      await closeWindow(name);
      const merged = Object.assign({}, ...label) as Record<string, unknown>;
      function commandsOf(key: string): unknown {
        return label.map(each => each[key]).find(value => value !== undefined);
      }
      deepStrictEqual(
        {
          onCreateCommand: commandsOf('onCreateCommand'),
          updateContentCommand: commandsOf('updateContentCommand'),
          postCreateCommand: commandsOf('postCreateCommand'),
          postStartCommand: commandsOf('postStartCommand'),
          postAttachCommand: commandsOf('postAttachCommand'),
          initializeCommand: 'initializeCommand' in merged,
        },
        {
          onCreateCommand: 'echo create ${containerWorkspaceFolder}',
          updateContentCommand: ['echo', 'update'],
          postCreateCommand: {first: 'echo one', second: ['echo', 'two']},
          postStartCommand: 'echo start',
          postAttachCommand: ['echo', 'attach'],
          initializeCommand: false,
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-21 (c21): an image’s own command and the devcontainer.json’s both run, the image’s first', async () => {
    const base = 'c44-labelled-base';
    const context = path.join(variable('HARNESS_RUN_FOLDER'), 'c44-labelled');
    mkdirSync(context, {recursive: true});
    const imageCommand = `echo "image-onCreate $(date +%s)" >> ${ORDER_FILE}`;
    writeFileSync(
      path.join(context, 'Dockerfile'),
      `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\nLABEL devcontainer.metadata='${JSON.stringify([{onCreateCommand: imageCommand}])}'\n`,
    );
    await docker('build', '--tag', base, context);
    const folder = devContainerFolder('c44-image-and-file', {
      name: 'Image And File',
      image: base,
      onCreateCommand: mark('file-onCreate'),
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await untilLabels(containerId, folder, ['file-onCreate']);
      const labels = await labelsOf(containerId, folder);
      await closeWindow(name);
      deepStrictEqual(labels, ['image-onCreate', 'file-onCreate']);
    } finally {
      await removeContainers(folder);
      await docker('image', 'rm', '-f', base);
    }
  });

  it('F-0415 AC-23 (c23): a post-start command’s & child ends with the dispatch, its nohup children stay up with the engine’s fate, and a plain unwrapped exec’s child stays up', async () => {
    const folder = devContainerFolder('c44-background', {
      name: 'Background',
      postStartCommand:
        'sleep 301 & nohup sleep 302 >/dev/null 2>&1 & nohup sh -c "sleep 304 &"; sleep 1',
      postAttachCommand: mark('postAttach'),
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      console.log(
        `c23: the engine is ${await docker(
          'version',
          '--format',
          '{{.Server.Version}}',
        )}`,
      );
      // The marker of the command after the post-start command’s dispatch is read as the dispatch’s end.
      await untilLabels(containerId, folder, ['postAttach']);
      const dispatchEnd = Date.now();
      // The spec’s contrast: a plain, unwrapped exec has no -t, so its child is not hung up.
      await docker('exec', containerId, 'sh', '-c', 'sleep 303 &');
      // The engine’s fate is read by polling once a second until 15 s from the dispatch’s end, and the
      // row asserts the deterministic forms only: a command that exits at once races its own nohup child.
      function lineOf(listing: string, command: string): string[] | undefined {
        return listing
          .split('\n')
          .map(line => line.trim().split(/\s+/))
          .find(
            fields =>
              fields.length >= 7 && fields.slice(6).join(' ') === command,
          );
      }
      const children: Array<[string, string]> = [
        ['ampersand', 'sleep 301'],
        ['nohup', 'sleep 302'],
        ['nohupShell', 'sleep 304'],
        ['plainExec', 'sleep 303'],
      ];
      let table = '';
      for (;;) {
        table = await docker(
          'exec',
          containerId,
          'ps',
          '-o',
          'pid,ppid,pgid,sid,stat,tty,args',
        );
        if (Date.now() - dispatchEnd >= 15_000) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1_000));
      }
      const waited = String(Math.round((Date.now() - dispatchEnd) / 100) / 10);
      function stateWordOf(command: string): string {
        return lineOf(table, command) === undefined ? 'gone' : 'alive';
      }
      function stateOf(command: string): string {
        const fields = lineOf(table, command);
        return fields === undefined
          ? 'gone'
          : `alive (pid ${String(fields[0])} pgid ${String(fields[2])} sid ${String(fields[3])} tty ${String(fields[5])})`;
      }
      const observed: Record<string, string> = {};
      for (const [label, command] of children) {
        observed[label] = stateWordOf(command);
      }
      const expected = {
        ampersand: 'gone',
        nohup: 'alive',
        nohupShell: 'alive',
        plainExec: 'alive',
      };
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        const named = children.map(
          ([label, command]) => `${label} ${command}: ${stateOf(command)}`,
        );
        throw new Error(
          `the children had not reached their fates after ${waited} s of polling: ${named.join('; ')}`,
        );
      }
      deepStrictEqual(observed, expected);
      await closeWindow(name);
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-30 (c30): an array entry run without a shell and an entry with spaces in its name run, with remoteEnv present and the entry named unchanged in the log, and an empty string, array and object cause no error and no Running line while a later command still runs', async () => {
    const folder = devContainerFolder('c44-odd-forms', {
      name: 'Odd Forms',
      remoteEnv: {C44_REMOTE_VAR: 'remote-value'},
      onCreateCommand: '',
      updateContentCommand: {
        'spaced entry': mark('spaced'),
        listed: [
          'sh',
          '-c',
          'pwd > .c44-listed-pwd; echo $C44_REMOTE_VAR > .c44-listed-env',
        ],
        unshelled: ['touch', 'literal*star30'],
      },
      postCreateCommand: [],
      postStartCommand: {},
      postAttachCommand: mark('after-empties'),
    });
    try {
      const logMark = containersLog().length;
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await untilLabels(containerId, folder, ['spaced', 'after-empties']);
      const labels = await labelsOf(containerId, folder);
      const lines = containersLogSince(logMark);
      const listedIn = (
        await inWorkspace(containerId, folder, 'cat .c44-listed-pwd')
      ).trim();
      const listedEnv = (
        await inWorkspace(containerId, folder, 'cat .c44-listed-env')
      ).trim();
      const literal = (
        await inWorkspace(
          containerId,
          folder,
          'ls -A | grep -c "^literal\\*star30$"',
        )
      ).trim();
      const dialog = await dialogOf(name);
      await closeWindow(name);
      deepStrictEqual(
        {
          labels,
          listedIn,
          listedEnv,
          literal,
          dialog,
          spacedEntry: lines.filter(line => line.includes('spaced entry')),
          running: lines.filter(line => line.startsWith('Running ')).sort(),
          failures: lines.filter(line => line.includes('commands failed')),
        },
        {
          labels: ['spaced', 'after-empties'],
          listedIn: workspaceOf(folder),
          listedEnv: 'remote-value',
          literal: '1',
          dialog: undefined,
          spacedEntry: [
            'Running spaced entry of updateContentCommand from devcontainer.json...',
          ],
          running: [
            'Running the updateContentCommand from devcontainer.json...',
            'Running spaced entry of updateContentCommand from devcontainer.json...',
            'Running listed of updateContentCommand from devcontainer.json...',
            'Running unshelled of updateContentCommand from devcontainer.json...',
            'Running the postAttachCommand from devcontainer.json...',
          ].sort(),
          failures: [],
        },
      );
    } finally {
      await removeContainers(folder);
    }
  });

  it('F-0415 AC-31 (c31): a string command runs through /bin/sh and an array command runs its program with no shell, on the host and in the container', async () => {
    const zero = 'echo "$0" > .c44-zero';
    const folder = devContainerFolder('c44-shell-forms', {
      name: 'Shell Forms',
      initializeCommand: {
        shell: 'echo "$0" > init-zero',
        direct: ['touch', 'literal*hoststar'],
      },
      onCreateCommand: zero,
      updateContentCommand: ['touch', 'literal*star'],
      postCreateCommand: mark('postCreate'),
    });
    // A file matching each pattern is planted, so a run through a shell expands the glob onto it and a
    // literal-named file can exist only under a run without a shell.
    writeFileSync(path.join(folder, 'literalXhoststar'), '');
    writeFileSync(path.join(folder, 'literalXstar'), '');
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await untilLabels(containerId, folder, ['postCreate']);
      const inside = (
        await inWorkspace(containerId, folder, 'cat .c44-zero')
      ).trim();
      const literal = (
        await inWorkspace(
          containerId,
          folder,
          'ls -A | grep -c "^literal\\*star$"',
        )
      ).trim();
      await closeWindow(name);
      deepStrictEqual(
        {
          host: hostFile(folder, 'init-zero').trim(),
          hostArray: hostFileExists(folder, 'literal*hoststar'),
          inside,
          literal,
        },
        {host: '/bin/sh', hostArray: true, inside: '/bin/sh', literal: '1'},
      );
    } finally {
      await removeContainers(folder);
    }
  });
});
