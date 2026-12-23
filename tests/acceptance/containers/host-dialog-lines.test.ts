import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {answerDialog, waitForDialog} from '../windows/renderer.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

const execFileAsync = promisify(execFile);

/** The key the dev container format gives the GPU requirement, which is shorter than a name may be. */
const GPU_KEY = 'gpu';

/** The line of the dialog that starts the part about the configuration. */
const CONFIGURATION_MARK = 'devcontainer.json: ';

/** One GiB, in bytes. */
const GIBIBYTE = 1024 ** 3;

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
    const dialog = await waitForDialog(name, 120_000);
    const marked = dialog.details.indexOf(CONFIGURATION_MARK);
    const lines = {
      daemon: dialog.details.slice(0, Math.max(marked, 0)).trim(),
      configuration: dialog.details.slice(marked + CONFIGURATION_MARK.length),
      buttons: dialog.buttons,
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
});
