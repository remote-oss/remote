import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  reloadingCommand,
  runLabelArguments,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  answerFolderDialog,
  chooseQuickPickItem,
  dialogOf,
  quickPickOf,
  type ShownDialog,
  waitForDialog,
  waitForQuickPick,
  windowTitle,
} from '../windows/renderer.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {scriptProgram} from '../windows/script-program.ts';

const execFileAsync = promisify(execFile);

/** The key the dev container format gives the GPU requirement, which is shorter than a name may be. */
const GPU_KEY = 'gpu';

/** The line of the dialog that starts the part about the configuration. */
const CONFIGURATION_MARK = 'devcontainer.json: ';

/** One GiB, in bytes. */
const GIBIBYTE = 1024 ** 3;

/** The commands of the flows, and the message and the picker they raise. */
const REOPEN = 'remote-containers.reopenInContainer';
const REBUILD_REOPEN = 'remote-containers.rebuildAndReopenInContainer';
const REBUILD_NO_CACHE_REOPEN =
  'remote-containers.rebuildNoCacheAndReopenInContainer';
const REOPEN_LOCALLY = 'remote-containers.reopenLocally';
const OPEN_FOLDER = 'remote-containers.openFolder';
const MESSAGE =
  'Not all host requirements in devcontainer.json are met by the Docker daemon.';
const PICKER = 'Select a devcontainer.json file.';

/** The window and folder of a row's reopen, which the row's `afterEach` closes and removes. */
interface Opened {
  name: string;
  folder: string;
}

/** What a reopen of a folder shows: the dialog's two parts and its buttons, and where it was shown. */
interface DialogLines {
  daemon: string;
  configuration: string;
  buttons: string[];
  folder: string;
  name: string;
}

describe('The host-requirements dialog’s lines for each written form of a requirement (card #5545, F-0206)', function () {
  this.timeout(600_000);

  let cpus = 0;
  let opened: Opened[] = [];

  // Every row's premise is that the requirement is unmet: a daemon of 64 CPUs or 64 GiB would meet some of them.
  before(async () => {
    const {stdout} = await execFileAsync('docker', [
      'info',
      '--format',
      '{{.NCPU}} {{.MemTotal}}',
    ]);
    const [cpuText = '', memoryText = ''] = stdout.trim().split(' ');
    cpus = Number(cpuText);
    if (!(cpus < 64) || !(Number(memoryText) < 64 * GIBIBYTE)) {
      throw new Error(
        `the daemon has ${cpuText} CPUs and ${memoryText} bytes of memory; the rows of card #5545 need fewer than 64 CPUs and less than 64 GiB`,
      );
    }
  });

  afterEach(async () => {
    for (const each of opened) {
      await closeWindow(each.name).catch(() => undefined);
      await removeContainers(each.folder).catch(() => undefined);
    }
    opened = [];
  });

  /** The dialog's two parts and its buttons. */
  function linesOf(dialog: ShownDialog): {
    daemon: string;
    configuration: string;
    buttons: string[];
  } {
    const marked = dialog.details.indexOf(CONFIGURATION_MARK);
    return {
      daemon: dialog.details.slice(0, Math.max(marked, 0)).trim(),
      configuration: dialog.details.slice(marked + CONFIGURATION_MARK.length),
      buttons: dialog.buttons,
    };
  }

  /** Reopens a folder whose requirements are `requirements` and gives the host-requirements dialog's two parts and its buttons, then answers it with `answer`. */
  async function dialogLines(
    label: string,
    requirements: Record<string, unknown>,
    answer: 'Cancel' | 'Continue' = 'Cancel',
  ): Promise<DialogLines> {
    const folder = devContainerFolder(label, {
      name: label,
      hostRequirements: requirements,
    });
    const name = await openFolderWindow(folder);
    opened.push({name, folder});
    const running = inWindow(name, 'remote-containers.reopenInContainer');
    running.catch(() => undefined);
    const lines = {
      ...linesOf(await waitForDialog(name, 120_000)),
      folder,
      name,
    };
    await answerDialog(name, answer);
    if (answer === 'Cancel') {
      await running;
    }
    return lines;
  }

  /** Waits until window `name` is on the dev container authority and the folder's container exists. */
  async function waitForContainer(name: string, folder: string): Promise<void> {
    await waitFor(
      `the container of ${folder}`,
      async () =>
        (await windowState(name)).remoteName === 'dev-container' &&
        (await devContainersOf(folder)).length === 1,
      300_000,
    );
  }

  /** What `docker inspect` says of the container `containerId`, by Go template. */
  async function inspected(
    containerId: string,
    template: string,
  ): Promise<string> {
    const {stdout} = await execFileAsync('docker', [
      'inspect',
      '--format',
      template,
      containerId,
    ]);
    return stdout.trim();
  }

  it('F-0206 AC-10 (c5545-gpu-unlisted): unmet cpus with "gpu": "optional" or "gpu": false gives a configuration line with no GPU in it', async () => {
    const optional = await dialogLines('c5545-gpu-optional', {
      cpus: 4096,
      [GPU_KEY]: 'optional',
    });
    const none = await dialogLines('c5545-gpu-false', {
      cpus: 4096,
      [GPU_KEY]: false,
    });
    deepStrictEqual(
      [optional.configuration, none.configuration],
      ['CPUs 4096', 'CPUs 4096'],
    );
  });

  it('F-0206 AC-16 (c5545-daemon-ram): unmet cpus and no memory key still show RAM on the daemon line', async () => {
    const lines = await dialogLines('c5545-daemon-ram', {cpus: 4096});
    deepStrictEqual(
      /^Docker daemon: CPUs \d+, RAM [\d.]+gb(, GPU)?$/.test(lines.daemon),
      true,
      lines.daemon,
    );
  });

  it('F-0206 AC-17 (c5545-megabytes): memory written in megabytes shows as gigabytes, 65536mb as RAM 64gb and 70000mb as RAM 68.4gb', async () => {
    const small = await dialogLines('c5545-mb-64', {memory: '65536mb'});
    const large = await dialogLines('c5545-mb-68', {memory: '70000mb'});
    deepStrictEqual(
      [small.configuration, large.configuration],
      ['RAM 64gb', 'RAM 68.4gb'],
    );
  });

  it('F-0206 AC-21 (c5545-half-cpu): cpus of the daemon’s CPU count plus 0.5 shows the number as written after CPUs', async () => {
    const lines = await dialogLines('c5545-half-cpu', {cpus: cpus + 0.5});
    deepStrictEqual(lines.configuration, `CPUs ${String(cpus)}.5`);
  });

  it('F-0206 AC-29 (c5545-bytes-text): memory written as a string of bytes shows as RAM 64gb', async () => {
    const lines = await dialogLines('c5545-bytes-text', {
      memory: '68719476736',
    });
    deepStrictEqual(lines.configuration, 'RAM 64gb');
  });

  it('F-0206 AC-46 (c5545-bytes-number): memory written as a JSON number of bytes shows as RAM 512gb', async () => {
    const lines = await dialogLines('c5545-bytes-number', {
      memory: 549755813888,
    });
    deepStrictEqual(lines.configuration, 'RAM 512gb');
  });

  it('F-0206 AC-47 (c5545-cpus-text): cpus written as a string shows as CPUs 64', async () => {
    const lines = await dialogLines('c5545-cpus-text', {cpus: '64'});
    deepStrictEqual(lines.configuration, 'CPUs 64');
  });

  it('F-0206 AC-33 (c5545-gpu-false-continue): { cpus: 999, gpu: false } shows CPUs 999, and Continue gives a container with no GPU warning in the log and no device requests', async () => {
    const mark = containersLog().length;
    const lines = await dialogLines(
      'c5545-gpu-false-continue',
      {cpus: 999, [GPU_KEY]: false},
      'Continue',
    );
    await waitForContainer(lines.name, lines.folder);
    const [containerId = ''] = await devContainersOf(lines.folder);
    deepStrictEqual(
      {
        configuration: lines.configuration,
        gpuWarnings: containersLog()
          .slice(mark)
          .filter(line => /gpu/i.test(line) && /optional/i.test(line)),
        deviceRequests: await inspected(
          containerId,
          '{{json .HostConfig.DeviceRequests}}',
        ),
      },
      {configuration: 'CPUs 999', gpuWarnings: [], deviceRequests: 'null'},
    );
  });

  it('F-0206 AC-34 (c5545-extra-key): an unknown key beside cpus changes nothing in the dialog and is recorded in the container’s label', async () => {
    const plain = await dialogLines('c5545-extra-plain', {cpus: 999});
    const extra = await dialogLines(
      'c5545-extra-key',
      {cpus: 999, bogusExtraKey: 'x'},
      'Continue',
    );
    await waitForContainer(extra.name, extra.folder);
    const [containerId = ''] = await devContainersOf(extra.folder);
    const metadata = JSON.parse(
      await inspected(
        containerId,
        '{{index .Config.Labels "devcontainer.metadata"}}',
      ),
    ) as Array<{hostRequirements?: Record<string, unknown>}>;
    deepStrictEqual(
      {
        dialog: [extra.daemon, extra.configuration, extra.buttons],
        recorded: metadata.some(
          entry => entry.hostRequirements?.bogusExtraKey === 'x',
        ),
      },
      {
        dialog: [plain.daemon, plain.configuration, plain.buttons],
        recorded: true,
      },
    );
  });

  /** Starts `command` in window `name` and gives the dialog it raises, with the command still pending. */
  async function dialogOfCommand(
    name: string,
    command: string,
  ): Promise<{dialog: ShownDialog; running: Promise<unknown>}> {
    const running = inWindow(name, command);
    running.catch(() => undefined);
    return {dialog: await waitForDialog(name, 120_000), running};
  }

  /** Whether window `name` is on a dev container. */
  async function isConnected(name: string): Promise<boolean> {
    return (await windowState(name)).remoteName === 'dev-container';
  }

  /** What identifies a container and its run: its id and when it started. */
  async function stampOf(containerId: string): Promise<string> {
    return inspected(containerId, '{{.Id}} {{.State.StartedAt}}');
  }

  /** Opens a folder whose requirements are unmet, goes on past the dialog to its container, and reopens the window locally. */
  async function containerThenLocal(
    label: string,
    requirements: Record<string, unknown>,
  ): Promise<{name: string; folder: string; containerId: string}> {
    const lines = await dialogLines(label, requirements, 'Continue');
    await waitForContainer(lines.name, lines.folder);
    const [containerId = ''] = await devContainersOf(lines.folder);
    await reloadingCommand(lines.name, REOPEN_LOCALLY);
    await waitFor(
      `window ${lines.name} to be local again`,
      async () => !(await isConnected(lines.name)),
      120_000,
    );
    return {name: lines.name, folder: lines.folder, containerId};
  }

  /** The messages of the dialogs window `name` shows from `command` until it is connected to the container of `folder`; the first dialog ends the wait. */
  async function dialogsUntilConnected(
    name: string,
    folder: string,
    command: string,
  ): Promise<string[]> {
    const running = inWindow(name, command);
    running.catch(() => undefined);
    const seen: string[] = [];
    const progress = {settled: false};
    const connecting = waitForContainer(name, folder);
    connecting.then(
      () => {
        progress.settled = true;
      },
      () => {
        progress.settled = true;
      },
    );
    while (!progress.settled && seen.length === 0) {
      const shown = await dialogOf(name);
      if (shown === undefined) {
        await new Promise(resolve => setTimeout(resolve, 500));
      } else {
        seen.push(shown.message);
      }
    }
    if (seen.length === 0) {
      await connecting;
    }
    return seen;
  }

  /** Starts the flow `begin` in window `name` with the daemon unreachable and gives the message of the dialog that shows, whether a picker was open beside it, and whether a picker or a dialog is left after Cancel. */
  async function reopenedUnreachable(
    name: string,
    begin: (engineChecked: boolean) => Promise<{running: Promise<unknown>}>,
  ): Promise<{
    message: string;
    pickerShown: boolean;
    pickerAfter: boolean;
    dialogAfter: boolean;
  }> {
    const real = (
      await execFileAsync('sh', ['-c', 'command -v docker'])
    ).stdout.trim();
    const program = scriptProgram(
      path.join(variable('HARNESS_RUN_FOLDER'), 'c5546-unreachable'),
      'docker',
      `if [ "$1" = version ]; then echo 'failed to connect to the docker API at unix:///var/run/remote-oss-none.sock' >&2; exit 1; fi\nexec '${real}' "$@"`,
    );
    await setUserSetting('dev.containers.dockerPath', program);
    try {
      const {running} = await begin(true);
      const dialog = await waitForDialog(name, 120_000);
      const pickerShown = (await quickPickOf(name)) !== undefined;
      await answerDialog(name, 'Cancel');
      await running;
      return {
        message: dialog.message,
        pickerShown,
        pickerAfter: (await quickPickOf(name)) !== undefined,
        dialogAfter: (await dialogOf(name)) !== undefined,
      };
    } finally {
      await setUserSetting('dev.containers.dockerPath', undefined);
    }
  }

  it('F-0206 AC-25 (c5546-rebuild-reopen): Rebuild and Reopen, and Rebuild Without Cache and Reopen, from a local window on a folder with unmet requirements show the dialog before the rebuild, and Cancel leaves the container as it was', async () => {
    const made = await containerThenLocal('c5546-rebuild-reopen', {
      cpus: 4096,
    });
    const before = await stampOf(made.containerId);
    const reads: boolean[][] = [];
    for (const command of [REBUILD_REOPEN, REBUILD_NO_CACHE_REOPEN]) {
      const {dialog, running} = await dialogOfCommand(made.name, command);
      const during = await stampOf(made.containerId);
      await answerDialog(made.name, 'Cancel');
      await running;
      reads.push([
        dialog.message === MESSAGE,
        during === before,
        (await stampOf(made.containerId)) === before &&
          !(await isConnected(made.name)) &&
          (await devContainersOf(made.folder)).join() === made.containerId,
      ]);
    }
    deepStrictEqual(reads, [
      [true, true, true],
      [true, true, true],
    ]);
  });

  it('F-0206 AC-36 (c5546-recorded-unmet): the requirements an existing container was built with are asked again after the file changed to a met value, by Reopen and by Rebuild and Reopen, and not once the container is removed', async () => {
    const unmet = cpus * 2;
    const made = await containerThenLocal('c5546-recorded-unmet', {
      cpus: unmet,
    });
    writeFileSync(
      path.join(made.folder, '.devcontainer', 'devcontainer.json'),
      JSON.stringify({
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        runArgs: runLabelArguments(),
        name: 'c5546-recorded-unmet',
        hostRequirements: {cpus: 1},
      }),
    );
    const asked: string[] = [];
    for (const command of [REOPEN, REBUILD_REOPEN]) {
      const {dialog, running} = await dialogOfCommand(made.name, command);
      asked.push(linesOf(dialog).configuration);
      await answerDialog(made.name, 'Cancel');
      await running;
    }
    await removeContainers(made.folder);
    const afterRemoval = await dialogsUntilConnected(
      made.name,
      made.folder,
      REOPEN,
    );
    deepStrictEqual(
      [...asked, afterRemoval],
      [`CPUs ${String(unmet)}`, `CPUs ${String(unmet)}`, []],
    );
  });

  /** A folder of the run with two configurations: High asks for more CPUs than any runner has, Plain asks for nothing. */
  function twoConfigurations(label: string): string {
    const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
    for (const [directory, configuration] of [
      ['high', {name: 'High', hostRequirements: {cpus: 4096}}],
      ['plain', {name: 'Plain'}],
    ] as const) {
      const file = path.join(
        folder,
        '.devcontainer',
        directory,
        'devcontainer.json',
      );
      mkdirSync(path.dirname(file), {recursive: true});
      writeFileSync(
        file,
        JSON.stringify({
          image: variable('HARNESS_DEVCONTAINER_IMAGE'),
          runArgs: runLabelArguments(),
          ...configuration,
        }),
      );
    }
    return folder;
  }

  /** What a way of opening a two-configuration folder shows: the picker before any dialog, the dialog for High, a daemon that is unreachable, and Plain. */
  async function twoConfigurationReads(
    label: string,
    entry: 'reopen' | 'openFolder',
  ): Promise<Record<string, unknown>> {
    const folder = twoConfigurations(label);
    const home =
      entry === 'reopen'
        ? await openFolderWindow(folder)
        : await openFolderWindow(devContainerFolder(`${label}-from`));
    opened.push({name: home, folder: entry === 'reopen' ? folder : ''});
    const titleBefore = await windowTitle(home);
    /** Starts the flow; with `engineChecked` the engine check comes first, so the folder is asked for only when no dialog came before it. */
    async function begin(
      engineChecked = false,
    ): Promise<{running: Promise<unknown>}> {
      const running = inWindow(home, entry === 'reopen' ? REOPEN : OPEN_FOLDER);
      running.catch(() => undefined);
      if (entry === 'openFolder') {
        const early =
          engineChecked &&
          (await waitForDialog(home, 20_000).then(
            () => true,
            () => false,
          ));
        if (!early) {
          await answerFolderDialog(home, folder);
        }
      }
      return {running};
    }
    // High: the picker comes first, then the dialog with only High's figures; Cancel leaves the window as it was.
    const {running: first} = await begin();
    const shown = await waitForQuickPick(home, 60_000);
    const beforePicker = await dialogOf(home);
    await chooseQuickPickItem(home, 'High');
    const high = linesOf(await waitForDialog(home, 120_000));
    await answerDialog(home, 'Cancel');
    await first;
    const unchanged =
      !(await isConnected(home)) &&
      (await windowTitle(home)) === titleBefore &&
      (await devContainersOf(folder)).length === 0;
    // An unreachable daemon: F-0202's dialog, and neither the picker nor this dialog, before or after Cancel.
    const unreachable = await reopenedUnreachable(home, begin);
    // Plain connects with no dialog.
    const {running: second} = await begin();
    await waitForQuickPick(home, 60_000);
    await chooseQuickPickItem(home, 'Plain');
    const target = entry === 'reopen' ? home : path.basename(folder);
    if (entry === 'openFolder') {
      opened.push({name: target, folder});
    }
    const plain: string[] = [];
    await waitFor(
      'the plain configuration to connect',
      async () => {
        const dialog = await dialogOf(target).catch(() => undefined);
        if (dialog !== undefined) {
          plain.push(dialog.message);
          return true;
        }
        return (
          (await devContainersOf(folder)).length === 1 &&
          (await isConnected(target).catch(() => false))
        );
      },
      300_000,
    );
    await second.catch(() => undefined);
    return {
      picker: shown.placeholder,
      beforePicker: beforePicker === undefined ? [] : [beforePicker.message],
      high: high.configuration,
      unchanged,
      unreachable,
      plain,
    };
  }

  it('F-0206 AC-50 (c5546-two-configurations): with two configurations, Reopen in Container and Open Folder in Container show the picker before any host-requirements dialog, the dialog follows the pick of the unmet one with only its figures, Cancel changes nothing, the plain one connects with no dialog, and an unreachable daemon shows F-0202’s dialog and neither', async function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const reopen = await twoConfigurationReads('c5546-two-reopen', 'reopen');
    const openFolder = await twoConfigurationReads(
      'c5546-two-open',
      'openFolder',
    );
    const expected = {
      picker: PICKER,
      beforePicker: [],
      high: 'CPUs 4096',
      unchanged: true,
      unreachable: {
        message: 'Docker returned an error.',
        pickerShown: false,
        pickerAfter: false,
        dialogAfter: false,
      },
      plain: [],
    };
    deepStrictEqual([reopen, openFolder], [expected, expected]);
  });
});
