import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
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
  timeOf,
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

describe('F-0415 the command forms, the failures and the metadata (card containers-44)', function () {
  this.timeout(900_000);

  it('F-0415 AC-1 (c1): initializeCommand in its string, array and object forms runs on the host in the local folder, under the host’s name and user', async () => {
    const whoCommand = 'echo "$(hostname) $(id -un)" > init-who';
    const forms: Array<[string, unknown]> = [
      ['c44-init-string', whoCommand],
      ['c44-init-array', ['sh', '-c', whoCommand]],
      ['c44-init-object', {first: whoCommand}],
    ];
    const seen: string[] = [];
    for (const [folderName, command] of forms) {
      const folder = devContainerFolder(folderName, {
        name: folderName,
        initializeCommand: command,
      });
      try {
        const name = await openFolderWindow(folder);
        await reopenInContainer(name);
        seen.push(hostFile(folder, 'init-who').trim());
        await closeWindow(name);
      } finally {
        await removeContainers(folder);
      }
    }
    const expected = `${os.hostname()} ${os.userInfo().username}`;
    deepStrictEqual(seen, [expected, expected, expected]);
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
          initializeCommand: 'initializeCommand' in merged,
        },
        {
          onCreateCommand: 'echo create ${containerWorkspaceFolder}',
          updateContentCommand: ['echo', 'update'],
          postCreateCommand: {first: 'echo one', second: ['echo', 'two']},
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

  /** The value of the `Version:` line in the `section` of the raw `docker version` output. */
  function versionOf(output: string, section: string): string {
    const from = output.indexOf(section);
    const lines =
      from === -1
        ? []
        : output
            .slice(from + section.length)
            .split('\n')
            .slice(1);
    const line = lines.find(each => each.includes('Version:'));
    return line === undefined
      ? 'unknown'
      : (line.split('Version:')[1] ?? '').trim();
  }

  it('F-0415 AC-23 (c23): a process an in-container command backgrounds with & ends with the command, a nohup one has the fate the engine gives under a plain terminal-attached exec, and a plain docker exec’s child survives', async () => {
    // The lifecycle form of the command: each form backgrounds its own sleep and records its pid, and the order
    // file line times the dispatch's end. The control runs the same forms, shifted, as a terminal-attached exec of
    // the same container, the way the CLI runs the command under a pty.
    const lifecycleCommand =
      'sleep 301 & echo $! > c44-301.pid; nohup sleep 302 >/dev/null 2>&1 & echo $! > c44-302.pid; nohup sh -c "sleep 304 &" >/dev/null 2>&1 & echo $! > c44-304.pid';
    const controlCommand =
      'sleep 311 & echo $! > c44-311.pid; nohup sleep 312 >/dev/null 2>&1 & echo $! > c44-312.pid; nohup sh -c "sleep 314 &" >/dev/null 2>&1 & echo $! > c44-314.pid';
    const NOHUP_PAIRS: Array<[string, string]> = [
      ['sleep 302', 'sleep 312'],
      ['sleep 304', 'sleep 314'],
    ];
    const POLL_WINDOW_MS = 15_000;
    const folder = devContainerFolder('c44-background', {
      name: 'Background',
      postStartCommand: `${lifecycleCommand}; ${mark('postStart')}`,
    });
    try {
      const name = await openFolderWindow(folder);
      await reopenInContainer(name);
      const containerId = await containerOf(folder);
      await untilLabels(containerId, folder, ['postStart']);
      const dispatchEnded =
        (await timeOf(containerId, folder, 'postStart')) * 1000;
      const engineOutput = await docker('version');
      const engine = [
        versionOf(engineOutput, ' Engine:'),
        `containerd ${versionOf(engineOutput, ' containerd:')}`,
        `runc ${versionOf(engineOutput, ' runc:')}`,
        await docker(
          'info',
          '--format',
          '{{.Driver}} cgroup {{.CgroupVersion}}',
        ),
      ].join(', ');
      console.log(`c23 on ${engine}`);
      await docker(
        'exec',
        '-t',
        '--workdir',
        workspaceOf(folder),
        containerId,
        'sh',
        '-c',
        controlCommand,
      );
      const controlEnded = Date.now();
      await docker('exec', '-d', containerId, 'sleep', '303');
      // A dispatch's & child ends with it, on every engine; a nohup child's end is the engine's, so each nohup form's
      // fate must equal the same form's under a plain terminal-attached exec. Each child is polled once a second, up
      // to 15 s from the end of its own dispatch; a survivor is named with its group, session and terminal and the
      // wait.
      function lineOf(listing: string, command: string): string[] | undefined {
        return listing
          .split('\n')
          .map(line => line.trim().split(/\s+/))
          .find(
            fields =>
              fields.length >= 7 && fields.slice(6).join(' ') === command,
          );
      }
      function listed(listing: string, command: string): boolean {
        return lineOf(listing, command) !== undefined;
      }
      function tableOf(): Promise<string> {
        return docker(
          'exec',
          containerId,
          'ps',
          '-o',
          'pid,ppid,pgid,sid,stat,tty,args',
        );
      }
      const children = [
        {command: 'sleep 301', ended: dispatchEnded, ampersand: true},
        {command: 'sleep 311', ended: controlEnded, ampersand: true},
        {command: 'sleep 302', ended: dispatchEnded, ampersand: false},
        {command: 'sleep 312', ended: controlEnded, ampersand: false},
        {command: 'sleep 304', ended: dispatchEnded, ampersand: false},
        {command: 'sleep 314', ended: controlEnded, ampersand: false},
      ];
      const fates = new Map<string, 'alive' | 'gone'>();
      let table = await tableOf();
      for (;;) {
        const timestamp = Date.now();
        const late: Array<{
          child: string;
          fields: string[] | undefined;
          waited: number;
        }> = [];
        for (const child of children) {
          if (fates.has(child.command)) {
            continue;
          }
          const fields = lineOf(table, child.command);
          if (fields === undefined) {
            fates.set(child.command, 'gone');
            continue;
          }
          if (timestamp >= child.ended + POLL_WINDOW_MS) {
            fates.set(child.command, 'alive');
            if (child.ampersand) {
              late.push({
                child: child.command,
                fields,
                waited: timestamp - child.ended,
              });
            }
          }
        }
        if (late.length > 0) {
          const survivors = late.map(entry => {
            const fields = entry.fields;
            const waited = String(Math.round(entry.waited / 100) / 10);
            return fields === undefined
              ? `${entry.child} after ${waited} s`
              : `${entry.child} (pgid ${String(fields[2])}, sid ${String(fields[3])}, tty ${String(fields[5])}) after ${waited} s`;
          });
          throw new Error(
            `the command's & child had not ended: ${survivors.join('; ')}, on ${engine}`,
          );
        }
        if (fates.size === children.length) {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1_000));
        table = await tableOf();
      }
      for (const [extensionForm, controlForm] of NOHUP_PAIRS) {
        const extensionFate = String(fates.get(extensionForm));
        const controlFate = String(fates.get(controlForm));
        if (extensionFate !== controlFate) {
          throw new Error(
            `the nohup form ${extensionForm} has fate ${extensionFate} but the control's ${controlForm} has fate ${controlFate}, on ${engine}`,
          );
        }
      }
      await closeWindow(name);
      deepStrictEqual(
        {
          ampersand: [listed(table, 'sleep 301'), listed(table, 'sleep 311')],
          nohup: fates.get('sleep 302') === fates.get('sleep 312'),
          nohupShell: fates.get('sleep 304') === fates.get('sleep 314'),
          plainExec: listed(table, 'sleep 303'),
        },
        {
          ampersand: [false, false],
          nohup: true,
          nohupShell: true,
          plainExec: true,
        },
      );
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

  it('F-0415 AC-31 (c31): a string command runs through /bin/sh and an array command runs its program with no shell', async () => {
    const zero = 'echo "$0" > .c44-zero';
    const folder = devContainerFolder('c44-shell-forms', {
      name: 'Shell Forms',
      initializeCommand: 'echo "$0" > init-zero',
      onCreateCommand: zero,
      updateContentCommand: ['touch', 'literal*star'],
      postCreateCommand: mark('postCreate'),
    });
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
        {host: hostFile(folder, 'init-zero').trim(), inside, literal},
        {host: '/bin/sh', inside: '/bin/sh', literal: '1'},
      );
    } finally {
      await removeContainers(folder);
    }
  });
});
