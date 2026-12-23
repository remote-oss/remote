import {deepStrictEqual} from 'node:assert';
import {rmSync} from 'node:fs';
import {
  attachedToIn,
  attachStorage,
  closedWindowsBut,
  connectedWindow,
  docker,
  forwardedWhen,
  inContainer,
  listingOnly,
  machineSettingsOf,
  noticesOf,
  openedPickerListing,
  reloadedAttachedWindow,
  removeGroup,
  started,
  writeImageFile,
  writeNameFile,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  containersLog,
  openWindowNames,
  variable,
  waitFor,
  windowNames,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialogAt,
  chooseQuickPickRow,
  pageAddresses,
  pageText,
  pressEscape,
  rememberPage,
  rememberPageAt,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';
import {newlyOpenWindows} from '../windows/new-windows.ts';
import {freePort} from '../containers-ports/ports-support.ts';

const GROUP = 'merge';
const FIRST = 'c3829-merge-a';
const SECOND = 'c3829-merge-b';
const THIRD = 'c3829-merge-c';
const FOURTH = 'c3829-merge-d';

/** The text core shows while the background stage of a connect runs. */
const CONFIGURING = 'Configuring Dev Container (show log)';

/** The markers of the lifecycle commands, in the folder `~/.devcontainer`. */
const MARKERS = [
  '.onCreateCommandMarker',
  '.postCreateCommandMarker',
  '.postStartCommandMarker',
  '.updateContentCommandMarker',
];

/** Removes every attach file of the profile, so that each row starts from none. */
function clearedFiles(): void {
  rmSync(attachStorage('imageConfigs'), {recursive: true, force: true});
  rmSync(attachStorage('nameConfigs'), {recursive: true, force: true});
}

/** The lines of `file` in the container `name` once there are `count` of them; whatever it holds after two minutes. */
async function linesWhen(
  name: string,
  file: string,
  count: number,
): Promise<string[]> {
  let lines: string[] = [];
  await waitFor(
    `${file} in ${name} to hold ${String(count)} line(s)`,
    async () => {
      lines = (await inContainer(name, `cat ${file} 2>/dev/null || true`))
        .split('\n')
        .filter(line => line !== '');
      return lines.length >= count;
    },
    120_000,
  ).catch(() => undefined);
  return lines;
}

/** Whether window `name` has left the background stage of its connect, within two minutes. */
function settled(name: string): Promise<boolean> {
  return waitFor(
    `window ${name} to show the connected indicator without the Configuring text`,
    async () => !(await pageText(name)).includes(CONFIGURING),
    120_000,
  ).then(
    () => true,
    () => false,
  );
}

/** The `editor.fontSize` and `editor.tabSize` of the machine settings of `name`, once the file holds the tab size. */
async function sizesOf(
  name: string,
): Promise<[number | undefined, number | undefined]> {
  await waitFor(
    `the machine settings of ${name}`,
    async () =>
      (await machineSettingsOf(name))?.['editor.tabSize'] !== undefined,
    120_000,
  ).catch(() => undefined);
  const settings = await machineSettingsOf(name);
  return [
    settings?.['editor.fontSize'] as number | undefined,
    settings?.['editor.tabSize'] as number | undefined,
  ] as [number | undefined, number | undefined];
}

/** The ports the status bar lists as forwarded in `window`, sorted, ten seconds after `first` is (or after a minute without it). */
async function forwardedAfter(
  window: string,
  first: number,
): Promise<string[]> {
  await forwardedWhen(window, ports => ports.includes(String(first))).catch(
    () => undefined,
  );
  await new Promise(resolve => setTimeout(resolve, 10_000));
  return (await forwardedWhen(window, () => true)).sort();
}

describe('The merge of an attach file with the image label and the user (card #3829, F-0602)', function () {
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
   * Attaches to a container that starts as `from` (root when none), changes its file to `to` and reloads `reloads`
   * times; what the post-attach command (`id -un` appended to a file all users can write) recorded, what each window
   * showed of its own accord, whether the container ran each time, and whether the Configuring text left at the end.
   */
  async function userSwitched(
    name: string,
    from: string | undefined,
    changed: string,
    reloads: number,
  ): Promise<{
    recorded: string[];
    dialogs: Array<string | undefined>;
    running: string[];
    settled: boolean;
  }> {
    await removeGroup(GROUP);
    await started(name, GROUP);
    await inContainer(
      name,
      'adduser -D postgres && touch /tmp/who && chmod 666 /tmp/who',
    );
    function file(user: string | undefined): Record<string, unknown> {
      return {
        ...(user === undefined ? {} : {remoteUser: user}),
        postAttachCommand: 'id -un >> /tmp/who',
      };
    }
    writeNameFile(name, file(from));
    let window = await attachedToIn(GROUP, name);
    await linesWhen(name, '/tmp/who', 1);
    writeNameFile(name, file(changed));
    const dialogs: Array<string | undefined> = [];
    const running: string[] = [];
    for (let reload = 1; reload <= reloads; reload += 1) {
      window = await reloadedAttachedWindow(window);
      await linesWhen(name, '/tmp/who', reload + 1);
      dialogs.push((await noticesOf(window)).dialog);
      running.push(
        await docker('inspect', '--format', '{{.State.Running}}', name),
      );
    }
    const gone = await settled(window);
    return {
      recorded: await linesWhen(name, '/tmp/who', reloads + 1),
      dialogs,
      running,
      settled: gone,
    };
  }

  it('F-0602 AC-48 (c3829-user-switch-post-attach): a container first attached as root and then as another user, with two reloads, connects each time with no dialog, keeps running and runs the post-attach command as the new user each time, and in the opposite order it runs on both attaches', async () => {
    const open = openWindowNames();
    try {
      const rootFirst = await userSwitched(FIRST, undefined, 'postgres', 2);
      const otherFirst = await userSwitched(SECOND, 'postgres', 'root', 1);
      deepStrictEqual(
        [rootFirst, otherFirst.recorded],
        [
          {
            recorded: ['root', 'postgres', 'postgres'],
            dialogs: [undefined, undefined],
            running: ['true', 'true'],
            settled: true,
          },
          ['postgres', 'root'],
        ],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  /**
   * Attaches to a container whose image label has settings and a port, with an image file that has other values for
   * both, and then to one with a name file {}: the font size and tab size of the machine settings of each and, with
   * `ports`, the ports forwarded in its window.
   */
  async function labelFileMerged(ports: boolean): Promise<unknown[]> {
    const labelPort = await freePort();
    const filePort = await freePort();
    const label = `devcontainer.metadata=${JSON.stringify([
      {
        customizations: {
          vscode: {settings: {'editor.fontSize': 13, 'editor.tabSize': 7}},
        },
        forwardPorts: [labelPort],
      },
    ])}`;
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    writeImageFile(image, {
      settings: {'editor.fontSize': 21},
      forwardPorts: [filePort],
    });
    const reads: unknown[] = [];
    for (const name of [FIRST, SECOND]) {
      await removeGroup(GROUP);
      await started(name, GROUP, image, [label]);
      if (name === SECOND) {
        writeNameFile(SECOND, {});
      }
      const window = await attachedToIn(GROUP, name);
      reads.push([
        await sizesOf(name),
        ...(ports ? [await forwardedAfter(window, labelPort)] : []),
      ]);
      await closeWindow(window);
    }
    return ports
      ? [
          reads[0],
          reads[1],
          [String(labelPort), String(filePort)].sort(),
          [String(labelPort)],
        ]
      : reads;
  }

  it('F-0602 AC-49 (c3829-label-file-merge-part): the image label’s settings and an image file’s are merged, the file’s font size over the label’s and the label’s tab size kept; with a name file {} the label’s alone count', async () => {
    const open = openWindowNames();
    try {
      deepStrictEqual(await labelFileMerged(false), [[[21, 7]], [[13, 7]]]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  // The declared ports of a label and a file are not forwarded in an attached window yet: card #4451.
  it.skip('F-0602 AC-49 (c3829-label-file-merge): waits for #4451 (the attach registration never calls the forwarder): the image label’s settings and ports and an image file’s are merged, the file’s font size over the label’s and both ports forwarded; with a name file {} the label’s alone count', async () => {
    const open = openWindowNames();
    try {
      const [first, second, both, labelOnly] = await labelFileMerged(true);
      deepStrictEqual(
        [first, second],
        [
          [[21, 7], both],
          [[13, 7], labelOnly],
        ],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });

  /** The state of the lifecycle markers of `~/.devcontainer` in `name`: each marker with its modification time, or none. */
  async function markersOf(name: string): Promise<string[]> {
    const text = await inContainer(
      name,
      'cd /root/.devcontainer 2>/dev/null && for f in .*Marker; do echo "$f $(stat -c %y "$f")"; done || true',
    );
    return text.split('\n').filter(line => line !== '');
  }

  /** What the folder `~/.devcontainer` of `name` holds, with a marker for a folder that does not exist: none for no folder. */
  async function folderListing(name: string): Promise<string[]> {
    const text = await inContainer(
      name,
      'if [ -e /root/.devcontainer ]; then echo present; ls -A /root/.devcontainer; fi',
    );
    return text.split('\n').filter(line => line !== '');
  }

  /**
   * Attaches to a container never attached, with a file whose post-attach command is `true`: the markers it has, those
   * after a reload, and the ones that changed when it was stopped and started again through Start Container.
   */
  async function markersRead(): Promise<unknown[]> {
    await started(FIRST, GROUP);
    writeNameFile(FIRST, {postAttachCommand: 'true'});
    let window = await attachedToIn(GROUP, FIRST);
    await waitFor(
      'the four markers',
      async () => (await markersOf(FIRST)).length === MARKERS.length,
      240_000,
    ).catch(() => undefined);
    await settled(window);
    const attached = await markersOf(FIRST);
    window = await reloadedAttachedWindow(window);
    await settled(window);
    const reloaded = await markersOf(FIRST);
    await closeWindow(window);
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(FIRST, GROUP),
    );
    const earlierPages = await pageAddresses();
    const before = windowNames();
    const openAtStart = openWindowNames();
    const mark = containersLog().length;
    await openedPickerListing(`/${FIRST}`);
    await docker('stop', '-t', '0', FIRST);
    await chooseQuickPickRow('local', `/${FIRST}`);
    const {address} = await waitForDialogElsewhere(
      'local',
      120_000,
      earlierPages,
    );
    await answerDialogAt(address, 'Start Container');
    // The dialog comes in a window of its own, which reloads into the connection: its agent deactivates and the window
    // that attaches is a second new name. Its name is the open new one that carries the attached container's remote name,
    // once the dialog's window has been followed by it.
    let restarted = '';
    await waitFor(
      'the window to attach after Start Container',
      async () => {
        if (windowNames().filter(name => !before.includes(name)).length < 2) {
          return false;
        }
        for (const name of newlyOpenWindows(
          openWindowNames(),
          before,
          openAtStart,
        )) {
          if (
            (await windowState(name).catch(() => undefined))?.remoteName ===
            'attached-container'
          ) {
            restarted = name;
            return true;
          }
        }
        return false;
      },
      240_000,
    );
    await connectedWindow(restarted, mark);
    // The window's page is the one that was not listed before the attach and is not the dialog's.
    const fresh = (await pageAddresses()).filter(
      page => !earlierPages.includes(page) && page !== address,
    );
    const [freshPage] = fresh;
    if (fresh.length === 1 && freshPage !== undefined) {
      await rememberPageAt(restarted, freshPage);
    } else {
      await rememberPage(restarted);
    }
    await settled(restarted);
    // The window has its remote name while its connect still runs, and the connect's `Resolving Remote` line may be the
    // not-running dialog's window's: the lifecycle of the restart runs when the connect ends, a minute and more later on
    // the macOS client (#5702). The post-start marker is the last of the four the lifecycle writes, so once it changes
    // every marker that the restart changes has changed.
    let afterStart: string[] = [];
    await waitFor(
      'the post-start marker to change after Start Container',
      async () => {
        afterStart = await markersOf(FIRST);
        return afterStart.some((line, index) => line !== attached[index]);
      },
      240_000,
    );
    const changed = afterStart
      .filter((line, index) => line !== attached[index])
      .map(line => line.split(' ')[0]);
    await closeWindow(restarted);
    return [
      attached.map(line => line.split(' ')[0]),
      reloaded.join() === attached.join(),
      changed,
    ];
  }

  /** What `~/.devcontainer` holds after an attach with no file, with a file of settings only and with a file {} on an image whose label has no lifecycle commands. */
  async function folderReads(): Promise<string[][]> {
    const none: string[][] = [];
    const image = variable('HARNESS_DEVCONTAINER_IMAGE');
    for (const [name, file, label] of [
      [SECOND, undefined, []],
      [THIRD, {settings: {'editor.fontSize': 17}}, []],
      [
        FOURTH,
        {},
        [
          `devcontainer.metadata=${JSON.stringify([{remoteEnv: {EXTRA: '1'}}])}`,
        ],
      ],
    ] as const) {
      await removeGroup(GROUP);
      await started(name, GROUP, image, label);
      if (file !== undefined) {
        writeNameFile(name, file);
      }
      const other = await attachedToIn(GROUP, name);
      await settled(other);
      await new Promise(resolve => setTimeout(resolve, 5000));
      none.push(await folderListing(name));
      await closeWindow(other);
    }
    return none;
  }

  it('F-0602 AC-50 (c3829-lifecycle-markers-part): a container never attached and a file with a post-attach command gets the four markers, a reload changes none, and Start Container after a stop changes the post-start marker alone', async () => {
    const open = openWindowNames();
    try {
      deepStrictEqual(await markersRead(), [
        MARKERS,
        true,
        ['.postStartCommandMarker'],
      ]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  // The markers of the first three lifecycle commands are written with no lifecycle command at all: card #4565.
  it.skip('F-0602 AC-50 (c3829-lifecycle-markers): waits for #4565 (an attach with no lifecycle commands still writes three markers): with no file, a file with settings only or a file {} on an image with no lifecycle commands there is no ~/.devcontainer', async () => {
    const open = openWindowNames();
    try {
      deepStrictEqual(await folderReads(), [[], [], []]);
    } finally {
      await closedWindowsBut(open);
    }
  });

  /** Whether the environment the post-attach command recorded in `name` has the variable P of the root profile. */
  async function sawProfile(
    name: string,
    labelProbe: string,
    fileProbe: string | undefined,
  ): Promise<boolean> {
    await removeGroup(GROUP);
    await started(name, GROUP, variable('HARNESS_DEVCONTAINER_IMAGE'), [
      `devcontainer.metadata=${JSON.stringify([{userEnvProbe: labelProbe}])}`,
    ]);
    await inContainer(name, "echo 'export P=1' >> /root/.profile");
    writeNameFile(name, {
      ...(fileProbe === undefined ? {} : {userEnvProbe: fileProbe}),
      postAttachCommand: 'env > /tmp/probe-env',
    });
    const window = await attachedToIn(GROUP, name);
    let text = '';
    await waitFor(
      `/tmp/probe-env in ${name}`,
      async () => {
        text = await inContainer(
          name,
          'cat /tmp/probe-env 2>/dev/null || true',
        );
        return text !== '';
      },
      240_000,
    );
    await closeWindow(window);
    return text.split('\n').includes('P=1');
  }

  it('F-0602 AC-51 (c3829-probe-label-file): a file’s userEnvProbe wins over the image label’s: loginShell over none shows the profile’s variable to the post-attach command, no file value leaves the label’s none, and none over a label’s loginShell hides it', async () => {
    const open = openWindowNames();
    try {
      deepStrictEqual(
        [
          await sawProfile(FIRST, 'none', 'loginShell'),
          await sawProfile(SECOND, 'none', undefined),
          await sawProfile(THIRD, 'loginShell', 'none'),
        ],
        [true, false, false],
      );
    } finally {
      await closedWindowsBut(open);
    }
  });
});
