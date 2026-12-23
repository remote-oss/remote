import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  attachedToIn,
  attachStorage,
  closedWindowsBut,
  docker,
  inContainer,
  machineSettingsOf,
  noticesOf,
  openedTerminal,
  printedInTerminal,
  removeGroup,
  started,
  writeImageFile,
  writeNameFile,
} from '../windows/attach-support.ts';
import {installedIn} from '../windows/container-extensions.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  openWindowNames,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {pressEscape, rememberPage} from '../windows/renderer.ts';
import {
  freePort,
  rowsWhen,
  showPorts,
} from '../containers-ports/ports-support.ts';

const FIRST = 'c3829-apply-a';
const SECOND = 'c3829-apply-b';
const GROUP = 'apply';

/** The file that counts the attaches of AC-6, one line for each run of the command. */
const COUNT_FILE = '/tmp/c3829-attach-count';

/** Removes every attach file of the profile, so that each row starts from none. */
function clearedFiles(): void {
  rmSync(attachStorage('imageConfigs'), {recursive: true, force: true});
  rmSync(attachStorage('nameConfigs'), {recursive: true, force: true});
}

/** The font size of the machine settings of container `name` once they hold a value, or none after `wait` ms. */
async function fontSizeOf(name: string, wait = 120_000): Promise<unknown> {
  let size: unknown;
  await waitFor(
    `the machine settings of ${name} to hold a font size`,
    async () => {
      size = (await machineSettingsOf(name))?.['editor.fontSize'];
      return size !== undefined;
    },
    wait,
  ).catch(() => undefined);
  return size;
}

/** The folders in the extensions folder of container `name` whose name begins with `prefix`, once one does. */
async function installedWith(name: string, prefix: string): Promise<string[]> {
  let found: string[] = [];
  await waitFor(
    `${prefix} to be installed in ${name}`,
    async () => {
      found = (await installedIn(name)).filter(entry =>
        entry.startsWith(prefix),
      );
      return found.length > 0;
    },
    240_000,
  ).catch(() => undefined);
  return found;
}

/** The ports the Ports view of `window` lists with their origin, once it lists `count` of them. */
async function listedPorts(window: string, count: number): Promise<string[][]> {
  await showPorts(window);
  const rows = await rowsWhen(window, shown => shown.length >= count);
  return rows.map(shown => [shown.port, shown.origin]);
}

describe('What an attach applies from the file (card #3829, F-0602)', function () {
  this.timeout(900_000);

  before(() => rememberPage('local'));

  beforeEach(clearedFiles);

  after(clearedFiles);

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    await removeGroup(GROUP);
  });

  it('F-0602 AC-5 (c3829-first-attach): settings and extensions of the file before a container’s first attach are applied; added after its first attach, a later attach as the same user does not apply them', async () => {
    const open = openWindowNames();
    try {
      await started(FIRST, GROUP);
      writeNameFile(FIRST, {
        settings: {'editor.fontSize': 17},
        extensions: ['editorconfig.editorconfig'],
      });
      await closeWindow(await attachedToIn(GROUP, FIRST));
      const applied = [
        await fontSizeOf(FIRST),
        (await installedWith(FIRST, 'editorconfig.editorconfig-')).length,
      ];
      await removeGroup(GROUP);
      await started(SECOND, GROUP);
      await closeWindow(await attachedToIn(GROUP, SECOND));
      writeNameFile(SECOND, {
        settings: {'editor.fontSize': 21},
        extensions: ['dracula-theme.theme-dracula'],
        postAttachCommand: 'touch /tmp/c3829-second-attach',
      });
      const window = await attachedToIn(GROUP, SECOND);
      await waitFor(
        'the second attach to run its post-attach command',
        async () =>
          (await inContainer(
            SECOND,
            'test -e /tmp/c3829-second-attach && echo yes || echo no',
          )) === 'yes',
        240_000,
      );
      await new Promise(resolve => setTimeout(resolve, 20_000));
      deepStrictEqual(
        [
          applied,
          (await machineSettingsOf(SECOND))?.['editor.fontSize'],
          (await installedIn(SECOND).catch(() => [])).filter(entry =>
            entry.startsWith('dracula-theme.theme-dracula-'),
          ),
        ],
        [[17, 1], undefined, []],
      );
      await closeWindow(window);
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-6 (c3829-post-attach-again): a postAttachCommand runs again at each attach, three times for three attaches', async () => {
    await started(FIRST, GROUP);
    writeNameFile(FIRST, {postAttachCommand: `echo x >> ${COUNT_FILE}`});
    const open = openWindowNames();
    try {
      const counts: number[] = [];
      for (let attach = 1; attach <= 3; attach += 1) {
        const window = await attachedToIn(GROUP, FIRST);
        await waitFor(
          `the command to have run ${String(attach)} times`,
          async () =>
            Number(
              await inContainer(FIRST, `cat ${COUNT_FILE} 2>/dev/null | wc -l`),
            ) >= attach,
          240_000,
        );
        await closeWindow(window);
      }
      await new Promise(resolve => setTimeout(resolve, 10_000));
      counts.push(
        Number(await inContainer(FIRST, `cat ${COUNT_FILE} | wc -l`)),
      );
      deepStrictEqual(counts, [3]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  /**
   * Attaches twice with `file` of the first and of the second attach written between them, and reads each time what a
   * terminal prints for A, the user and the probe variable and, with `ports`, the Ports view.
   */
  async function changedBetweenAttaches(
    ports: boolean,
  ): Promise<{reads: unknown[]; first: number; second: number}> {
    const [first, second] = [await freePort(), await freePort()];
    await started(FIRST, GROUP);
    await inContainer(
      FIRST,
      'echo "export C3829_PROBE=login" > /etc/profile.d/c3829.sh',
    );
    const open = openWindowNames();
    async function attached(
      file: Readonly<Record<string, unknown>>,
      port: number,
    ): Promise<unknown> {
      writeNameFile(FIRST, ports ? {...file, forwardPorts: [port]} : file);
      const window = await attachedToIn(GROUP, FIRST);
      await openedTerminal(window);
      const read = [
        await printedInTerminal(window, 'ENVA', '$ALPHA'),
        await printedInTerminal(window, 'ENVU', '$(whoami)'),
        await printedInTerminal(window, 'ENVP', '${C3829_PROBE:-none}'),
        ...(ports ? [await listedPorts(window, 1)] : []),
      ];
      await closeWindow(window);
      return read;
    }
    try {
      return {
        reads: [
          await attached(
            {remoteEnv: {ALPHA: '1'}, remoteUser: 'root', userEnvProbe: 'none'},
            first,
          ),
          await attached(
            {
              remoteEnv: {ALPHA: '2'},
              remoteUser: 'node',
              userEnvProbe: 'loginShell',
            },
            second,
          ),
        ],
        first,
        second,
      };
    } finally {
      await closedWindowsBut(open);
    }
  }

  it('F-0602 AC-7 (c3829-changed-properties-part): remoteEnv, remoteUser and userEnvProbe changed between two attaches are in effect at the second', async () => {
    deepStrictEqual((await changedBetweenAttaches(false)).reads, [
      ['1', 'root', 'none'],
      ['2', 'node', 'login'],
    ]);
  });

  // The declared port of the file is not forwarded in an attached window yet: card #4451.
  it.skip('F-0602 AC-7 (c3829-changed-properties): waits for #4451 (the attach registration never calls the forwarder): forwardPorts, remoteEnv, remoteUser and userEnvProbe changed between two attaches are in effect at the second, the Ports view listing the new port', async () => {
    const {reads, first, second} = await changedBetweenAttaches(true);
    deepStrictEqual(reads, [
      ['1', 'root', 'none', [[String(first), 'Dev Containers']]],
      ['2', 'node', 'login', [[String(second), 'Dev Containers']]],
    ]);
  });

  it('F-0602 AC-8 (c3829-image-file-fallback): a new container of an image with an image-level file and no name-level file gets the image file’s properties, and no name-level file is made', async () => {
    await started(FIRST, GROUP);
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      FIRST,
    );
    writeImageFile(image, {settings: {'editor.fontSize': 17}});
    const open = openWindowNames();
    try {
      const window = await attachedToIn(GROUP, FIRST);
      const size = await fontSizeOf(FIRST);
      await closeWindow(window);
      deepStrictEqual(
        [
          size,
          existsSync(attachStorage('nameConfigs'))
            ? readdirSync(attachStorage('nameConfigs'))
            : [],
        ],
        [17, []],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0602 AC-16 (c3829-extension-version): an extension written with a version is installed in that version in a new container', async () => {
    await started(FIRST, GROUP);
    writeNameFile(FIRST, {extensions: ['ms-vscode.hexeditor@1.11.1']});
    const open = openWindowNames();
    try {
      const window = await attachedToIn(GROUP, FIRST);
      const found = await installedWith(FIRST, 'ms-vscode.hexeditor-');
      await closeWindow(window);
      deepStrictEqual(
        found.map(entry => entry.startsWith('ms-vscode.hexeditor-1.11.1')),
        [true],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  /**
   * Attaches to two containers whose files hold comments and a trailing comma, and a comma missing between two
   * properties, and reads the settings, the notices and, with `ports`, the Ports view of each window.
   */
  async function tolerantlyParsed(
    ports: boolean,
  ): Promise<{reads: unknown[]; declared: number[]}> {
    const declared = [await freePort(), await freePort()];
    const [first = 0, second = 0] = declared;
    function forwards(port: number): string {
      return ports ? `"forwardPorts": [${String(port)}],` : '';
    }
    const files: Array<[string, string]> = [
      [
        FIRST,
        `// the file\n{\n  /* settings */\n  "settings": {"editor.fontSize": 17,},\n  ${forwards(first)}\n}\n`,
      ],
      [
        SECOND,
        `{\n  "settings": {"editor.fontSize": 18}\n  ${forwards(second).replace(/,$/, '')}\n}\n`,
      ],
    ];
    const open = openWindowNames();
    try {
      const reads: unknown[] = [];
      for (const [name, text] of files) {
        await removeGroup(GROUP);
        await started(name, GROUP);
        writeNameFile(name, text);
        const window = await attachedToIn(GROUP, name);
        reads.push([
          await fontSizeOf(name),
          ...(ports ? [await listedPorts(window, 1)] : []),
          await noticesOf(window),
        ]);
        await closeWindow(window);
      }
      return {reads, declared};
    } finally {
      await closedWindowsBut(open);
    }
  }

  it('F-0602 AC-18 (c3829-tolerant-parse-part): the settings of a file with comments and a trailing comma and of one with a comma missing between two properties apply, with no error shown', async () => {
    deepStrictEqual((await tolerantlyParsed(false)).reads, [
      [17, {dialog: undefined, notices: []}],
      [18, {dialog: undefined, notices: []}],
    ]);
  });

  // The declared port of the file is not forwarded in an attached window yet: card #4451.
  it.skip('F-0602 AC-18 (c3829-tolerant-parse): waits for #4451 (the attach registration never calls the forwarder): a file with comments and a trailing comma, and a file with a comma missing between two properties, apply every recoverable property, forwardPorts included, with no error shown', async () => {
    const {reads, declared} = await tolerantlyParsed(true);
    const [first, second] = declared;
    deepStrictEqual(reads, [
      [
        17,
        [[String(first), 'Dev Containers']],
        {dialog: undefined, notices: []},
      ],
      [
        18,
        [[String(second), 'Dev Containers']],
        {dialog: undefined, notices: []},
      ],
    ]);
  });

  it('F-0602 AC-19 (c3829-negated-extension): an extension entry that starts with a dash is not installed, also when the image label lists it, with no error shown, and the file is left as it was', async () => {
    const text = JSON.stringify({
      extensions: ['editorconfig.editorconfig', '-ms-vscode.hexeditor'],
    });
    const label = `devcontainer.metadata=${JSON.stringify([
      {customizations: {vscode: {extensions: ['ms-vscode.hexeditor']}}},
    ])}`;
    const open = openWindowNames();
    try {
      const reads: unknown[] = [];
      for (const labels of [[], [label]]) {
        await removeGroup(GROUP);
        await started(
          FIRST,
          GROUP,
          variable('HARNESS_DEVCONTAINER_IMAGE'),
          labels,
        );
        writeNameFile(FIRST, text);
        const window = await attachedToIn(GROUP, FIRST);
        const installed = await installedWith(
          FIRST,
          'editorconfig.editorconfig-',
        );
        await new Promise(resolve => setTimeout(resolve, 15_000));
        reads.push([
          installed.length,
          (await installedIn(FIRST)).filter(entry =>
            entry.startsWith('ms-vscode.hexeditor-'),
          ),
          await noticesOf(window),
          readFileSync(
            path.join(attachStorage('nameConfigs'), `${FIRST}.json`),
            'utf8',
          ) === text,
        ]);
        await closeWindow(window);
      }
      deepStrictEqual(reads, [
        [1, [], {dialog: undefined, notices: []}, true],
        [1, [], {dialog: undefined, notices: []}, true],
      ]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  it('F-0502 AC-16 (c-5781-attach-no-git): an attach to a container with no git raises no dialog or notification, logs that git was not found and sets no credential helper, and the window connects', async () => {
    const open = openWindowNames();
    const image = 'c5781-no-git:latest';
    const context = mkdtempSync(path.join(tmpdir(), 'c5781-'));
    try {
      writeFileSync(
        path.join(context, 'Dockerfile'),
        `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}
RUN rm -f "$(command -v git)" && ! command -v git
`,
      );
      await docker('build', '-t', image, context);
      await started(FIRST, GROUP, image, []);
      const logMark = containersLog().length;
      const window = await attachedToIn(GROUP, FIRST);
      const {dialog, notices} = await noticesOf(window);
      let noGitLine = false;
      await waitFor(
        'the log to say the container has no git',
        () =>
          Promise.resolve(
            containersLogSince(logMark).includes(
              "the container has no git: the host's Git configuration is not copied and no credential helper is set",
            ),
          ),
        60_000,
      ).then(
        () => {
          noGitLine = true;
        },
        () => undefined,
      );
      const credentialLines = (
        await inContainer(
          FIRST,
          'cat ~/.gitconfig 2>/dev/null | grep -c credential || true',
        )
      ).trim();
      await closeWindow(window);
      deepStrictEqual(
        {
          connected: window !== '',
          dialog,
          notices,
          noGitLine,
          helper: credentialLines === '0' ? '' : credentialLines,
        },
        {
          connected: true,
          dialog: undefined,
          notices: [],
          noGitLine: true,
          helper: '',
        },
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
      await docker('rmi', '-f', image).catch(() => undefined);
      rmSync(context, {recursive: true, force: true});
    }
  });
});
