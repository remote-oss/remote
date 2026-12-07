import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import path from 'node:path';
import {
  attachedWindow,
  closedWindowsBut,
  docker,
  forwardedWhen,
  listingOnly,
  noticesOf,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {forwardByHand} from '../windows/forward-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  openWindowNames,
  variable,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {
  notificationButtons,
  notificationCentre,
  pressEscape,
  rememberPage,
  terminalText,
} from '../windows/renderer.ts';
import {
  echoes,
  ensureListening,
  listenInTerminal,
  portsOf,
  rowsWhen,
  showPorts,
} from '../containers-ports/ports-support.ts';

const NAME = 'c3829-ports';

/** The remote user's machine settings file in the container, as the server of the profile keeps it. */
const MACHINE_SETTINGS =
  '/root/.vscodium-server-insiders/data/Machine/settings.json';

/** The folder of the image files in the extension's global storage. */
function imageFolder(): string {
  return path.join(
    variable('HARNESS_USER_DATA'),
    'User',
    'globalStorage',
    'remote-oss.remote-containers',
    'imageConfigs',
  );
}

/** The node inspect port: core's notice heuristic skips it, though it is below 10000. */
const NODE_INSPECT_PORT = 9229;

/**
 * A port below 10000 that no process of the host listens on: core shows the notice of `notify` only for such a port (or
 * a multiple of 1000), and a port the harness picks at random is far above it. Never the node inspect port, which
 * core's heuristic skips.
 */
async function lowPort(taken: readonly number[] = []): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = 9000 + Math.floor(Math.random() * 900);
    if (port === NODE_INSPECT_PORT || taken.includes(port)) {
      continue;
    }
    const free = await new Promise<boolean>(resolve => {
      const server = createServer();
      server.once('error', () => {
        resolve(false);
      });
      server.listen(port, () =>
        server.close(() => {
          resolve(true);
        }),
      );
    });
    if (free) {
      return port;
    }
  }
  throw new Error('no free port below 10000');
}

/** The text of the notice that a port is available, with the number of the port and, when it has one, its label. */
function availableOf(port: number, label?: string): string {
  return `Your application${label === undefined ? '' : ` (${label})`} running on port ${String(port)} is available.`;
}

/** Whether the notification centre of `window` holds the notice for `port`, with `label` when given. */
async function noticeShown(
  window: string,
  port: number,
  label?: string,
): Promise<boolean> {
  return (await notificationCentre(window)).some(text =>
    text.includes(availableOf(port, label)),
  );
}

/** Waits for the notice for `port` (with `label` when given) in `window`; the error that a timeout throws says what the notification centre held. */
async function noticeWaited(
  window: string,
  port: number,
  label?: string,
): Promise<void> {
  try {
    await waitFor(
      `the notice for port ${String(port)}`,
      () => noticeShown(window, port, label),
      60_000,
    );
  } catch (caught) {
    throw new Error(
      `${caught instanceof Error ? caught.message : String(caught)}; the notification centre held ${JSON.stringify(await notificationCentre(window))}`,
      {cause: caught},
    );
  }
}

describe('The port attributes of an attach file (card #3829, F-0602)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
  });

  /**
   * Starts the container `NAME` with `label` as its image metadata label, writes `file` as the attach file of its
   * image, attaches to it, and gives the window, the container's id and the image file.
   */
  async function attachedWith(
    label: readonly unknown[],
    file: Readonly<Record<string, unknown>>,
  ): Promise<{window: string; containerId: string; imageFile: string}> {
    const before = windowNames();
    const containerId = await started(
      NAME,
      'ports',
      variable('HARNESS_DEVCONTAINER_IMAGE'),
      [`devcontainer.metadata=${JSON.stringify(label)}`],
    );
    await setUserSetting(
      'dev.containers.dockerPath',
      listingOnly(NAME, 'ports'),
    );
    const image = await docker(
      'inspect',
      '--format',
      '{{.Config.Image}}',
      NAME,
    );
    const imageFile = path.join(
      imageFolder(),
      `${image.replaceAll(':', '%3a').replaceAll('/', '%2f')}.json`,
    );
    mkdirSync(imageFolder(), {recursive: true});
    writeFileSync(imageFile, JSON.stringify(file));
    const window = await attachedWindow(NAME, before);
    return {window, containerId, imageFile};
  }

  /** The `remote.portsAttributes` the container's machine settings hold once they do. */
  async function portsAttributes(): Promise<unknown> {
    let text = '';
    await waitFor(
      'the machine settings to hold the port attributes',
      async () => {
        text = await docker(
          'exec',
          NAME,
          'sh',
          '-c',
          `cat ${MACHINE_SETTINGS} 2>/dev/null || true`,
        );
        return text.includes('remote.portsAttributes');
      },
      60_000,
    );
    return (JSON.parse(text) as Record<string, unknown>)[
      'remote.portsAttributes'
    ];
  }

  it('F-0602 AC-58 (c3829-port-replaced): a file’s entry for a port replaces the image label’s entry for that port whole: the connection gives the window the file’s entry alone, the notice carries no name, and the Ports view row shows no label', async () => {
    const port = await lowPort();
    const kept = await lowPort([port]);
    const open = openWindowNames();
    try {
      const {window, containerId} = await attachedWith(
        [
          {
            portsAttributes: {
              [String(port)]: {label: 'Application', onAutoForward: 'silent'},
              [String(kept)]: {label: 'Kept', onAutoForward: 'silent'},
            },
          },
        ],
        {portsAttributes: {[String(port)]: {onAutoForward: 'notify'}}},
      );
      const attributes = await portsAttributes();
      await ensureListening(containerId, port, () =>
        listenInTerminal(window, containerId, port),
      );
      await forwardedWhen(window, ports => ports.includes(String(port)));
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        portsOf(shown).includes(String(port)),
      );
      await noticeWaited(window, port);
      deepStrictEqual(
        [
          attributes,
          portsOf(rows),
          (await notificationCentre(window)).some(text =>
            text.includes('Application'),
          ),
        ],
        [
          {
            [String(port)]: {onAutoForward: 'notify'},
            [String(kept)]: {label: 'Kept', onAutoForward: 'silent'},
          },
          [String(port)],
          false,
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  it('F-0602 AC-20 (c3829-port-actions): with silent on one port and ignore on another in the file, the first is forwarded with no notice, the second is not forwarded, and a third is forwarded with the notice; the image file is not given forwardPorts', async () => {
    const silent = await lowPort();
    const ignored = await lowPort([silent]);
    const other = await lowPort([silent, ignored]);
    const open = openWindowNames();
    try {
      const {window, containerId, imageFile} = await attachedWith([], {
        portsAttributes: {
          [String(silent)]: {onAutoForward: 'silent'},
          [String(ignored)]: {onAutoForward: 'ignore'},
        },
      });
      // The third port starts listening once the first two have been seen: core decides what to show for the ports it
      // detects together, and a notice for the unconfigured port that is detected with a silent one is not given.
      for (const port of [ignored, silent]) {
        await ensureListening(containerId, port, () =>
          listenInTerminal(window, containerId, port),
        );
      }
      await forwardedWhen(window, ports => ports.includes(String(silent)));
      await ensureListening(containerId, other, () =>
        listenInTerminal(window, containerId, other),
      );
      await forwardedWhen(window, ports =>
        [silent, other].every(port => ports.includes(String(port))),
      );
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        [silent, other].every(port => portsOf(shown).includes(String(port))),
      );
      await noticeWaited(window, other);
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(
        [
          portsOf(await rowsWhen(window, () => true)).sort(),
          portsOf(rows).includes(String(ignored)),
          await Promise.all(
            [silent, ignored, other].map(port => noticeShown(window, port)),
          ),
          readFileSync(imageFile, 'utf8').includes('forwardPorts'),
        ],
        [
          [String(silent), String(other)].sort(),
          false,
          [false, false, true],
          false,
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });
  it('F-0602 AC-14 (c3829-no-forward-write-back): a port forwarded by hand and one forwarded automatically leave the image file as it was, with no forwardPorts', async () => {
    const manual = await lowPort();
    const automatic = await lowPort([manual]);
    const open = openWindowNames();
    try {
      const {window, containerId, imageFile} = await attachedWith([], {
        remoteUser: 'root',
      });
      const before = readFileSync(imageFile, 'utf8');
      await forwardByHand(window, manual);
      await ensureListening(containerId, automatic, () =>
        listenInTerminal(window, containerId, automatic),
      );
      const forwarded = await forwardedWhen(window, ports =>
        [manual, automatic].every(port => ports.includes(String(port))),
      );
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const after = readFileSync(imageFile, 'utf8');
      deepStrictEqual(
        [forwarded.sort(), after.includes('forwardPorts'), after === before],
        [[String(manual), String(automatic)].sort(), false, true],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  it('F-0602 AC-52 (c3829-port-label-merge): a file’s entry for a port replaces the image label’s whole: its label is in the notice, which the label’s silent no longer holds back, while a port the file does not name keeps the label’s own; with a file {} the first port is forwarded with no notice and the label’s label', async () => {
    const first = await lowPort();
    const second = await lowPort([first]);
    const label = [
      {
        portsAttributes: {
          [String(first)]: {label: 'image-one', onAutoForward: 'silent'},
          [String(second)]: {label: 'image-two'},
        },
      },
    ];
    const open = openWindowNames();
    try {
      const withFile = await attachedWith(label, {
        portsAttributes: {[String(first)]: {label: 'file-one'}},
      });
      const attributes = await portsAttributes();
      // One port at a time: core keeps a single "available" notice, which the next port's replaces.
      await ensureListening(withFile.containerId, first, () =>
        listenInTerminal(withFile.window, withFile.containerId, first),
      );
      await noticeWaited(withFile.window, first, 'file-one');
      const noticeOne = [
        await noticeShown(withFile.window, first, 'file-one'),
        await noticeShown(withFile.window, first, 'image-one'),
      ];
      await ensureListening(withFile.containerId, second, () =>
        listenInTerminal(withFile.window, withFile.containerId, second),
      );
      await forwardedWhen(withFile.window, ports =>
        [first, second].every(port => ports.includes(String(port))),
      );
      await showPorts(withFile.window);
      const rows = await rowsWhen(withFile.window, shown =>
        [first, second].every(port =>
          portsOf(shown).some(text => text.endsWith(`(${String(port)})`)),
        ),
      );
      const replaced = [attributes, ...noticeOne, portsOf(rows).sort()];
      await closedWindowsBut(open);
      await removeGroup('ports');
      const emptyFile = await attachedWith(label, {});
      await ensureListening(emptyFile.containerId, first, () =>
        listenInTerminal(emptyFile.window, emptyFile.containerId, first),
      );
      await forwardedWhen(emptyFile.window, ports =>
        ports.includes(String(first)),
      );
      await showPorts(emptyFile.window);
      const emptyRows = await rowsWhen(emptyFile.window, shown =>
        portsOf(shown).some(text => text.endsWith(`(${String(first)})`)),
      );
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(
        [
          replaced,
          (await notificationCentre(emptyFile.window)).some(text =>
            text.includes(`running on port ${String(first)} is available`),
          ),
          portsOf(emptyRows),
        ],
        [
          [
            {
              [String(first)]: {label: 'file-one'},
              [String(second)]: {label: 'image-two'},
            },
            true,
            false,
            [
              `file-one (${String(first)})`,
              `image-two (${String(second)})`,
            ].sort(),
          ],
          false,
          [`image-one (${String(first)})`],
        ],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  it('F-0602 AC-53 (c3829-port-range-and-pattern): a range key and a pattern key with ignore keep the ports they cover out of the forwards, a port they do not cover is forwarded, and no error is shown', async () => {
    const open = openWindowNames();
    try {
      // The pattern is matched against the process's command line as /proc gives it, with a NUL between the arguments.
      const {window, containerId} = await attachedWith([], {
        portsAttributes: {
          '41880-41882': {onAutoForward: 'ignore'},
          'p.41883': {onAutoForward: 'ignore'},
        },
      });
      for (const port of [41881, 41883, 41885]) {
        try {
          await ensureListening(containerId, port, () =>
            listenInTerminal(window, containerId, port),
          );
        } catch (caught) {
          throw new Error(
            `${caught instanceof Error ? caught.message : String(caught)}; the last terminal showed ${JSON.stringify((await terminalText(window)).slice(-600))}`,
            {cause: caught},
          );
        }
      }
      await forwardedWhen(window, ports => ports.includes('41885'));
      await new Promise(resolve => setTimeout(resolve, 10_000));
      // The whole notification centre and the dialog: no notice of any kind besides what the one forwarded port gets.
      const {dialog, notices} = await noticesOf(window);
      deepStrictEqual(
        [(await forwardedWhen(window, () => true)).sort(), dialog, notices],
        [['41885'], undefined, []],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  it('F-0602 AC-54 (c3829-port-label-notice): a file’s label for a port with no label in the image is in the notice, which offers Open in Browser and Preview in Editor, and on the port’s row of the Ports view', async () => {
    const port = await lowPort();
    const open = openWindowNames();
    try {
      const {window, containerId} = await attachedWith([], {
        portsAttributes: {[String(port)]: {label: 'web'}},
      });
      await ensureListening(containerId, port, () =>
        listenInTerminal(window, containerId, port),
      );
      await noticeWaited(window, port, 'web');
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        portsOf(shown).some(text => text.endsWith(`(${String(port)})`)),
      );
      deepStrictEqual(
        [
          await notificationButtons(window, availableOf(port, 'web')),
          portsOf(rows),
        ],
        [['Open in Browser', 'Preview in Editor'], [`web (${String(port)})`]],
      );
    } finally {
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });

  // Skipped: the attached families' registration (connect/register-connector.ts:464-470) never calls the
  // forwarder, so an attach window forwards nothing its file declares, where the F-0602 spec forwards the
  // file's forwardPorts on every attach; measured on #4343, carded as #4451. AC-34 stays todo.
  it.skip('F-0602 AC-34 (c3829-localhost-forward): waits for #4451 (the attached registration never calls the forwarder, so an attach window forwards nothing its file declares): a forwardPorts entry that names localhost forwards its port to the local host’s localhost', async () => {
    const open = openWindowNames();
    // Core's own auto-forwarding would forward the listener by itself and hide the product's forward, so the row
    // turns it off the way F-1101 AC-36 does: only the product's forward can answer (card #4343's mutation of this
    // row stayed green until the row did this).
    await setUserSetting('remote.autoForwardPorts', false);
    try {
      const {window, containerId} = await attachedWith([], {
        forwardPorts: ['localhost:8123'],
      });
      await ensureListening(containerId, 8123, () =>
        listenInTerminal(window, containerId, 8123),
      );
      await showPorts(window);
      const rows = await rowsWhen(window, shown =>
        portsOf(shown).includes('8123'),
      );
      deepStrictEqual(
        {
          view: portsOf(rows).includes('8123'),
          hostAnswers: await echoes('localhost:8123'),
        },
        {view: true, hostAnswers: true},
      );
    } finally {
      await setUserSetting('remote.autoForwardPorts', undefined);
      await closedWindowsBut(open);
      await removeGroup('ports');
    }
  });
});
