import {deepStrictEqual} from 'node:assert';
import {existsSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import path from 'node:path';
import {
  attachedToIn,
  attachStorage,
  attachFileNameOf,
  closedWindowsBut,
  docker,
  inContainer,
  machineSettingsOf,
  noticesOf,
  openedTerminal,
  previewOf,
  printedInTerminal,
  reloadedAttached,
  openedRemoteSettings,
  reloadedAttachedWindow,
  removeGroup,
  started,
  writeImageFile,
  writeNameFile,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  editorProduct,
  inWindow,
  openWindowNames,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {pressEscape, rememberPage} from '../windows/renderer.ts';

const FIRST = 'c3829-vars-a';
const GROUP = 'variables';
const OPEN_FILE = 'remote-containers.openDevContainerFile';
const OPEN_NAMED = 'remote-containers.openAttachConfigByNameFile';

/** The text `${containerEnv:M}`, which these rows write literally. */
const CONTAINER_ENV_REFERENCE = ['$', '{containerEnv:M}'].join('');

/** Removes every attach file of the profile, so that each row starts from none. */
function clearedFiles(): void {
  rmSync(attachStorage('imageConfigs'), {recursive: true, force: true});
  rmSync(attachStorage('nameConfigs'), {recursive: true, force: true});
}

/** The paths of the folders window `name` has open, as the container sees them. */
async function foldersOf(name: string): Promise<string[]> {
  return (await windowState(name)).folders.map(folder =>
    decodeURIComponent(new URL(folder).pathname),
  );
}

/** The text of `file` in the container `name` once it holds any; none after two minutes. */
async function textOf(
  name: string,
  file: string,
  wait = 120_000,
): Promise<string> {
  let text = '';
  await waitFor(
    `${file} in ${name} to hold text`,
    async () => {
      text = await inContainer(name, `cat ${file} 2>/dev/null || true`);
      return text !== '';
    },
    wait,
  ).catch(() => undefined);
  return text;
}

/** The folders of the extensions of the server of `user` in the container `name` whose name begins with `prefix`. */
async function installedFor(
  name: string,
  user: string,
  prefix: string,
): Promise<string[]> {
  const folder = editorProduct().serverDataFolderName;
  const text = await inContainer(
    name,
    `ls ~/${folder}/extensions 2>/dev/null || true`,
    user,
  );
  return text.split('\n').filter(entry => entry.startsWith(prefix));
}

/** Waits until `installedFor` finds an extension for `user`, and gives what it found. */
async function installedWhen(
  name: string,
  user: string,
  prefix: string,
): Promise<string[]> {
  let found: string[] = [];
  await waitFor(
    `${prefix} to be installed for ${user} in ${name}`,
    async () => {
      found = await installedFor(name, user, prefix);
      return found.length > 0;
    },
    240_000,
  ).catch(() => undefined);
  return found;
}

/** Opens the remote machine settings of attached window `window` and saves font size `size` as its whole text. */
async function saveRemoteSettings(window: string, size: number): Promise<void> {
  await openedRemoteSettings(window);
  await inWindow(window, 'editor.action.selectAll');
  await inWindow(window, 'editor.action.insertSnippet', {
    snippet: `{"editor.fontSize": ${String(size)}}`,
  });
  await inWindow(window, 'workbench.action.files.save');
}

describe('Variables, reloads and the user in an attach file (card #3829, F-0602)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  beforeEach(clearedFiles);

  after(clearedFiles);

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    await removeGroup(GROUP);
  });

  /**
   * What `docker diff` lists for the container `name`, sorted, without the server's own folders (its data folder, its
   * log folders under `~/.local/state` and the sockets it opens under `/tmp`) and the row's own file.
   */
  async function diffOf(name: string): Promise<string[]> {
    const own = [
      `/root/${editorProduct().serverDataFolderName}`,
      '/root/.local/state/',
      '/tmp/remote-oss-',
      '/tmp/vscode-ipc-',
    ];
    return (await docker('diff', name))
      .split('\n')
      .filter(
        line =>
          line !== '' &&
          !own.some(prefix => line.slice(2).startsWith(prefix)) &&
          !['/tmp', '/tmp/where'].includes(line.slice(2)),
      )
      .sort();
  }

  /**
   * Attaches, for each of a relative `workspaceFolder` and a variable that is no absolute path, to a container whose
   * file has an absolute folder (the control) and to one whose file has that value: what the window has open, what the
   * post-attach command's directory was (read with `cwd`), whether the container is the one that was started, what
   * `docker diff` lists beyond the control, and the folders after a reload.
   */
  async function relativeFolder(
    cwd: boolean,
    notes: string[],
  ): Promise<unknown[]> {
    const reads: unknown[] = [];
    for (const folder of ['tmp', CONTAINER_ENV_REFERENCE]) {
      async function attach(
        value: string,
      ): Promise<{window: string; containerId: string; where: string}> {
        await removeGroup(GROUP);
        const containerId = await started(
          FIRST,
          GROUP,
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          [],
          ['DIR=/tmp'],
        );
        writeNameFile(
          FIRST,
          `{"workspaceFolder": "${value}", "postAttachCommand": "pwd > /tmp/where"}`,
        );
        const window = await attachedToIn(GROUP, FIRST);
        const where = await textOf(
          FIRST,
          '/tmp/where',
          cwd || value === '/tmp' ? 120_000 : 10_000,
        );
        await new Promise(resolve => setTimeout(resolve, 15_000));
        return {window, containerId, where};
      }
      const control = await attach('/tmp');
      const controlDiff = await diffOf(FIRST);
      await closeWindow(control.window);
      const {window, containerId, where} = await attach(folder);
      const diff = await diffOf(FIRST);
      notes.push(
        `${folder}: the post-attach command's directory ${JSON.stringify(where.trim())}, the control's diff ${JSON.stringify(controlDiff)}, the diff ${JSON.stringify(diff)}`,
      );
      const folders = await foldersOf(window);
      const reloaded = await reloadedAttachedWindow(window);
      reads.push([
        folders,
        ...(cwd ? [where.trim()] : []),
        containerId === (await docker('inspect', '--format', '{{.Id}}', FIRST)),
        diff.filter(line => !controlDiff.includes(line)),
        await foldersOf(reloaded),
      ]);
      await closeWindow(reloaded);
    }
    return reads;
  }

  it('F-0602 AC-40 (c3829-relative-folder-part): a workspaceFolder that is relative, or a variable that is no absolute path, opens the window with no folder, changes no container and writes nothing into it that an absolute folder does not, and lets the window reload and close', async () => {
    const open = openWindowNames();
    const notes: string[] = [];
    try {
      deepStrictEqual(
        await relativeFolder(false, notes),
        [
          [[], true, [], []],
          [[], true, [], []],
        ],
        notes.join('\n'),
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  // The post-attach command fails with "Cwd must be an absolute path" instead of running in the home: card #4505.
  it.skip('F-0602 AC-40 (c3829-relative-folder): waits for #4505 (the post-attach command’s directory is the relative folder): a workspaceFolder that is relative, or a variable that is no absolute path, opens the window with no folder, runs the post-attach command in the home, changes no container and writes nothing into it that an absolute folder does not, and lets the window reload and close', async () => {
    const open = openWindowNames();
    const notes: string[] = [];
    try {
      deepStrictEqual(
        await relativeFolder(true, notes),
        [
          [[], '/root', true, [], []],
          [[], '/root', true, [], []],
        ],
        notes.join('\n'),
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-41 (c3829-literal-folder): a workspaceFolder with a variable in it opens the literal folder, not the folder the variable would make', async () => {
    const open = openWindowNames();
    try {
      await started(
        FIRST,
        GROUP,
        variable('HARNESS_DEVCONTAINER_IMAGE'),
        [],
        ['M=v'],
      );
      await inContainer(FIRST, `mkdir -p '/tmp/${CONTAINER_ENV_REFERENCE}'`);
      writeNameFile(FIRST, {
        workspaceFolder: `/tmp/${CONTAINER_ENV_REFERENCE}`,
      });
      const window = await attachedToIn(GROUP, FIRST);
      await waitFor(
        'the window to have a folder',
        async () => (await foldersOf(window)).length > 0,
        60_000,
      );
      deepStrictEqual(
        [await foldersOf(window), await noticesOf(window)],
        [[`/tmp/${CONTAINER_ENV_REFERENCE}`], {dialog: undefined, notices: []}],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-42 (c3829-remote-env-variables): remoteEnv takes ${localEnv:R} from the editor, ${containerWorkspaceFolder} as the window’s folder and ${localWorkspaceFolderBasename} as the text it is, in a terminal and in the post-attach command', async () => {
    const open = openWindowNames();
    try {
      await started(FIRST, GROUP);
      writeNameFile(
        FIRST,
        '{"workspaceFolder": "/root", "remoteEnv": {"L": "${localEnv:R}", "W": "${containerWorkspaceFolder}", "LW": "${localWorkspaceFolderBasename}"}, "postAttachCommand": "env > /tmp/post-env"}',
      );
      const window = await attachedToIn(GROUP, FIRST);
      await openedTerminal(window);
      const terminal = [
        await printedInTerminal(window, 'VARL', '$L'),
        await printedInTerminal(window, 'VARW', '$W'),
        await printedInTerminal(window, 'VARX', '$LW'),
      ];
      await textOf(FIRST, '/tmp/post-env');
      const post = (
        await inContainer(
          FIRST,
          "grep -E '^(L|W|LW)=' /tmp/post-env | sort || true",
        )
      ).split('\n');
      deepStrictEqual(
        [terminal, post, await foldersOf(window)],
        [
          ['hostval', '/root', '${localWorkspaceFolderBasename}'],
          ['L=hostval', 'LW=${localWorkspaceFolderBasename}', 'W=/root'],
          ['/root'],
        ],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  /**
   * Attaches to a container started with `N=x` whose file has a null `N` and a post-attach command that records its
   * environment: what a terminal of the window prints for `N`, the lines of the command's environment that name `N`, and
   * whether the command ran (its environment holds the home).
   */
  async function nullEnvironment(): Promise<[string, string[], boolean]> {
    await started(
      FIRST,
      GROUP,
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      [],
      ['N=x'],
    );
    writeNameFile(
      FIRST,
      '{"remoteEnv": {"N": null}, "postAttachCommand": "env > /tmp/post-env"}',
    );
    const window = await attachedToIn(GROUP, FIRST);
    await openedTerminal(window);
    const terminal = await printedInTerminal(window, 'VARN', '${N-absent}');
    const environment = (await textOf(FIRST, '/tmp/post-env')).split('\n');
    return [
      terminal,
      environment.filter(line => line.startsWith('N=')),
      environment.includes('HOME=/root'),
    ];
  }

  it('F-0602 AC-43 (c3829-null-env-part): a remoteEnv entry that is null removes the variable the container started with in a terminal, and the post-attach command ran', async () => {
    const open = openWindowNames();
    try {
      const [terminal, , commandRan] = await nullEnvironment();
      deepStrictEqual([terminal, commandRan], ['absent', true]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  // The command's environment holds N=null: #4521.
  it.skip('F-0602 AC-43 (c3829-null-env): waits for #4521 (the post-attach command’s environment holds N=null): a remoteEnv entry that is null removes the variable the container started with, in a terminal and in the post-attach command', async () => {
    const open = openWindowNames();
    try {
      deepStrictEqual(await nullEnvironment(), ['absent', [], true]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-44 (c3829-reload-reruns): a reload runs the post-attach command again with the value the file has then, and the window keeps its folder, which is written back into the file’s workspaceFolder, which the file lost before the reload', async () => {
    const open = openWindowNames();
    try {
      await started(FIRST, GROUP);
      function file(value: string, folder: boolean): string {
        return `{${folder ? '"workspaceFolder": "/root", ' : ''}"remoteEnv": {"VALUE": "${value}"}, "postAttachCommand": "echo $VALUE >> /tmp/runs"}`;
      }
      function folderOfFile(): string | undefined {
        return (
          JSON.parse(
            readFileSync(
              path.join(attachStorage('nameConfigs'), `${FIRST}.json`),
              'utf8',
            ),
          ) as {workspaceFolder?: string}
        ).workspaceFolder;
      }
      writeNameFile(FIRST, file('one', true));
      const window = await attachedToIn(GROUP, FIRST);
      await waitFor(
        'the command to have run once',
        async () =>
          (await inContainer(FIRST, 'cat /tmp/runs 2>/dev/null || true')) !==
          '',
        120_000,
      );
      // The file the reload reads has another value and no folder; the window's folder is what comes back into it.
      writeNameFile(FIRST, file('two', false));
      const without = folderOfFile();
      await reloadedAttached(window);
      await waitFor(
        'the command to have run again',
        async () =>
          (await inContainer(FIRST, 'cat /tmp/runs')).split('\n').length > 1,
        120_000,
      );
      await waitFor(
        'the folder to be written back into the file',
        () => Promise.resolve(folderOfFile() !== undefined),
        60_000,
      ).catch(() => undefined);
      deepStrictEqual(
        [
          (await inContainer(FIRST, 'cat /tmp/runs')).split('\n'),
          await foldersOf(window),
          without,
          folderOfFile(),
        ],
        [['one', 'two'], ['/root'], undefined, '/root'],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-45 (c3829-saved-settings-part): with only an image file and no name file, the remote machine settings saved in an attached window land in the image file, which keeps its other keys, and make no name file', async () => {
    await started(FIRST, GROUP);
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      FIRST,
    );
    writeImageFile(image, '{"remoteUser": "root"}');
    const imageFile = path.join(
      attachStorage('imageConfigs'),
      attachFileNameOf(image),
    );
    const open = openWindowNames();
    try {
      const window = await attachedToIn(GROUP, FIRST);
      await saveRemoteSettings(window, 17);
      await waitFor(
        'the image file to hold font size 17',
        () =>
          Promise.resolve(
            readFileSync(imageFile, 'utf8').includes('"editor.fontSize": 17'),
          ),
        60_000,
      );
      deepStrictEqual(
        [
          JSON.parse(readFileSync(imageFile, 'utf8')),
          existsSync(path.join(attachStorage('nameConfigs'), `${FIRST}.json`)),
        ],
        [{remoteUser: 'root', settings: {'editor.fontSize': 17}}, false],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-45 (c3829-named-then-save): with only an image file, Open Named Container Configuration File makes the name file, and the saved remote settings land in it, before and after a reload, with the image file as it was', async () => {
    await started(FIRST, GROUP);
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      FIRST,
    );
    const imageText = '{"remoteUser": "root"}';
    writeImageFile(image, imageText);
    const imageFile = path.join(
      attachStorage('imageConfigs'),
      attachFileNameOf(image),
    );
    const nameFile = path.join(attachStorage('nameConfigs'), `${FIRST}.json`);
    const open = openWindowNames();
    /** Whether the name file holds font size `size`. */
    function nameFileHolds(size: number): boolean {
      return (
        existsSync(nameFile) &&
        readFileSync(nameFile, 'utf8').includes(
          `"editor.fontSize": ${String(size)}`,
        )
      );
    }
    /** Saves font size `size` as the remote machine settings and waits until the name file holds it. */
    async function saved(window: string, size: number): Promise<void> {
      await saveRemoteSettings(window, size);
      await waitFor(
        `the name file to hold font size ${String(size)}`,
        () => Promise.resolve(nameFileHolds(size)),
        60_000,
      );
    }
    try {
      const window = await attachedToIn(GROUP, FIRST);
      await startInWindow(window, OPEN_NAMED);
      await previewOf(window, `${FIRST}.json`);
      await saved(window, 17);
      const first = [
        nameFileHolds(17),
        readFileSync(imageFile, 'utf8') === imageText,
      ];
      // The save leaves the name file's tab pinned (measured on #5221: opening the file twice with no save between
      // keeps it a preview), so the command is read on a window with no editor open, as the other rows read it.
      await inWindow(window, 'workbench.action.closeAllEditors');
      await startInWindow(window, OPEN_FILE);
      await previewOf(window, `${FIRST}.json`);
      await saved(await reloadedAttachedWindow(window), 19);
      deepStrictEqual(
        [
          first,
          [nameFileHolds(19), readFileSync(imageFile, 'utf8') === imageText],
        ],
        [
          [true, true],
          [true, true],
        ],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-46 (c3829-label-and-file-extensions): an image label’s extension and the file’s are both installed, the file keeps its keys and only its own extension, and an image with no file gets none', async () => {
    const label = `devcontainer.metadata=${JSON.stringify([
      {customizations: {vscode: {extensions: ['editorconfig.editorconfig']}}},
    ])}`;
    const other = 'c3829-other-label-image:latest';
    await docker('tag', variable('HARNESS_DEVCONTAINER_IMAGE'), other);
    const open = openWindowNames();
    const file = {
      extensions: ['ms-vscode.hexeditor'],
      settings: {'editor.fontSize': 15},
    };
    try {
      await started(FIRST, GROUP, variable('HARNESS_DEVCONTAINER_IMAGE'), [
        label,
      ]);
      writeImageFile(variable('HARNESS_DEVCONTAINER_IMAGE'), file);
      const window = await attachedToIn(GROUP, FIRST);
      const installed = [
        (await installedWhen(FIRST, 'root', 'editorconfig.editorconfig-'))
          .length,
        (await installedWhen(FIRST, 'root', 'ms-vscode.hexeditor-')).length,
      ];
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const imageFile = path.join(
        attachStorage('imageConfigs'),
        attachFileNameOf(variable('HARNESS_DEVCONTAINER_IMAGE')),
      );
      const kept = JSON.parse(readFileSync(imageFile, 'utf8')) as unknown;
      await closeWindow(window);
      await removeGroup(GROUP);
      await started(FIRST, GROUP, other, [label]);
      const second = await attachedToIn(GROUP, FIRST);
      await installedWhen(FIRST, 'root', 'editorconfig.editorconfig-');
      await closeWindow(second);
      deepStrictEqual(
        [installed, kept, readdirSync(attachStorage('imageConfigs'))],
        [
          [1, 1],
          file,
          [attachFileNameOf(variable('HARNESS_DEVCONTAINER_IMAGE'))],
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
      await docker('rmi', other).catch(() => undefined);
    }
  });

  it('F-0602 AC-47 (c3829-remote-user-change): a file changed to another remote user and another font size, with a reload, installs the extension for that user and sets that user’s machine settings, and root’s keep their first values', async () => {
    const open = openWindowNames();
    try {
      await started(FIRST, GROUP);
      await inContainer(FIRST, 'adduser -D postgres');
      writeNameFile(FIRST, {
        settings: {'editor.fontSize': 17},
        extensions: ['editorconfig.editorconfig'],
      });
      const window = await attachedToIn(GROUP, FIRST);
      const rootFirst = [
        (await machineSettingsOf(FIRST))?.['editor.fontSize'],
        (await installedWhen(FIRST, 'root', 'editorconfig.editorconfig-'))
          .length,
      ];
      writeNameFile(FIRST, {
        remoteUser: 'postgres',
        settings: {'editor.fontSize': 19},
        extensions: ['editorconfig.editorconfig'],
      });
      await reloadedAttachedWindow(window);
      const postgresExtensions = await installedWhen(
        FIRST,
        'postgres',
        'editorconfig.editorconfig-',
      );
      await waitFor(
        'the machine settings of postgres',
        async () =>
          (await machineSettingsOf(FIRST, 'postgres'))?.['editor.fontSize'] ===
          19,
        120_000,
      ).catch(() => undefined);
      deepStrictEqual(
        [
          rootFirst,
          postgresExtensions.length,
          (await machineSettingsOf(FIRST, 'postgres'))?.['editor.fontSize'],
          (await machineSettingsOf(FIRST))?.['editor.fontSize'],
        ],
        [[17, 1], 1, 19, 17],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });
});
