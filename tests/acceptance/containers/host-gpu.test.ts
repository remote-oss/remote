/**
 * @fileoverview F-0206's GPU requirement on a daemon without a GPU: what a reopen does with `gpu` as `true`,
 * `"optional"` and the object form under each `dev.containers.gpuAvailability`, and the requirements the container's
 * label holds.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  devContainersOf,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {docker} from '../windows/dev-containers-view.ts';
import {
  openFolderWindow,
  removeContainers,
  setUserSetting,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  pressEscape,
  waitForDialog,
  waitForQuickPick,
} from '../windows/renderer.ts';
import {recoveryButtons} from '../windows/dialog-reading.ts';

/** The key the dev container format gives the GPU requirement, which is shorter than a name may be. */
const GPU_KEY = 'gpu';

/**
 * The `State.Error` of a created container whose GPU request no engine can serve: the CDI text of an engine with CDI,
 * and the device-driver text of one without (athena's ruling on F-0206 AC-12); any other text, or none, fails the row
 * with the text in its diff.
 */
const NO_GPU_ERROR =
  /failed to discover GPU vendor from CDI: no known GPU vendor found|could not select device driver "" with capabilities: \[\[gpu\]\]/;

/** What the row's `error` reads when the text is one of those two. */
const NO_GPU_LABEL = 'a no-GPU-vendor error';

/** What the reopen of a folder showed and left. */
interface Reopened {
  /** The messages of the dialogs that showed while the window connected. */
  dialogs: string[];
  /** The Dev Containers log's lines about a GPU that is required and may be marked optional, written since the start. */
  warnings: string[];
  /** The id of the folder's container. */
  container: string;
}

/**
 * Reopens a folder whose requirements are `requirements`, with `dev.containers.gpuAvailability` at `availability`
 * (unset for undefined), and gives `read` what the window connected to; the folder's containers are removed after.
 */
async function reopenedWith<Result>(
  label: string,
  requirements: Record<string, unknown>,
  availability: string | undefined,
  read: (reopened: Reopened) => Promise<Result>,
): Promise<Result> {
  await setUserSetting('dev.containers.gpuAvailability', availability);
  const folder = devContainerFolder(label, {
    name: label,
    hostRequirements: requirements,
  });
  try {
    const mark = containersLog().length;
    const name = await openFolderWindow(folder);
    const dialogs: string[] = [];
    inWindow(name, 'remote-containers.reopenInContainer').catch(
      () => undefined,
    );
    await waitFor(
      `the container of ${label}`,
      async () => {
        const shown = await dialogOf(name);
        if (shown !== undefined) {
          dialogs.push(shown.message);
        }
        return (
          (await windowState(name)).remoteName === 'dev-container' &&
          (await devContainersOf(folder)).length === 1
        );
      },
      300_000,
    );
    const [container = ''] = await devContainersOf(folder);
    const result = await read({
      dialogs,
      warnings: containersLog()
        .slice(mark)
        .filter(line => /gpu/i.test(line) && /optional/i.test(line)),
      container,
    });
    await closeWindow(name);
    return result;
  } finally {
    await setUserSetting('dev.containers.gpuAvailability', undefined);
    await removeContainers(folder);
  }
}

/** The dialogs, whether the log warned, and the device requests of the container a reopen of `requirements` made under `availability`. */
function gpuReopen(
  label: string,
  requirements: Record<string, unknown>,
  availability: string | undefined,
): Promise<[string[], boolean, unknown]> {
  return reopenedWith(label, requirements, availability, async reopened => [
    reopened.dialogs,
    reopened.warnings.length > 0,
    JSON.parse(
      await docker(
        'inspect',
        '--format',
        '{{json .HostConfig.DeviceRequests}}',
        reopened.container,
      ),
    ) as unknown,
  ]);
}

describe('The GPU requirement on a daemon without a GPU (card #5537, F-0206)', function () {
  this.timeout(600_000);

  before(async () => {
    const runtimes = await docker('info', '--format', '{{json .Runtimes}}');
    if (/nvidia/i.test(runtimes)) {
      throw new Error(`the daemon lists an NVIDIA runtime: ${runtimes}`);
    }
  });

  it('F-0206 AC-7 (c5537-required-detect): with `"gpu": true` and `detect`, a reopen shows no dialog, the log warns that a GPU was required and none is available, and the container has no device request', async () => {
    deepStrictEqual(
      await gpuReopen('c5537-required-detect', {[GPU_KEY]: true}, undefined),
      [[], true, null],
    );
  });

  it('F-0206 AC-8 (c5537-optional-detect): with `"gpu": "optional"` and `detect`, a reopen shows no dialog and no GPU warning, and the container has no device request', async () => {
    deepStrictEqual(
      await gpuReopen(
        'c5537-optional-detect',
        {[GPU_KEY]: 'optional'},
        undefined,
      ),
      [[], false, null],
    );
  });

  it('F-0206 AC-11 (c5537-object-form): the object form of `gpu` with `cores` and `memory` gives what `"gpu": true` gives: no dialog, the warning and no device request', async () => {
    const object = await gpuReopen(
      'c5537-object-form',
      {[GPU_KEY]: {cores: 1, memory: '1gb'}},
      undefined,
    );
    const plain = await gpuReopen(
      'c5537-object-plain',
      {[GPU_KEY]: true},
      undefined,
    );
    deepStrictEqual([object, plain], [[[], true, null], object]);
  });

  it('F-0206 AC-13 (c5537-required-none): with `"gpu": true` and `none`, a reopen shows no dialog, the log warns that a GPU was required and none is available, and the container has no device request', async () => {
    deepStrictEqual(
      await gpuReopen('c5537-required-none', {[GPU_KEY]: true}, 'none'),
      [[], true, null],
    );
  });

  it('F-0206 AC-22 (c5537-optional-none): with `"gpu": "optional"` and `none`, a reopen shows no dialog and no GPU warning, and the container has no device request', async () => {
    deepStrictEqual(
      await gpuReopen('c5537-optional-none', {[GPU_KEY]: 'optional'}, 'none'),
      [[], false, null],
    );
  });

  it('F-0206 AC-2 (c5537-label): the `devcontainer.metadata` label of the container holds the `hostRequirements` object as written', async () => {
    const requirements = {cpus: 1, memory: '1gb', storage: '1gb'};
    const facts = await reopenedWith(
      'c5537-label',
      requirements,
      undefined,
      async reopened => ({
        dialogs: reopened.dialogs,
        written: (
          JSON.parse(
            await docker(
              'inspect',
              '--format',
              '{{index .Config.Labels "devcontainer.metadata"}}',
              reopened.container,
            ),
          ) as Array<{hostRequirements?: unknown}>
        ).some(
          entry =>
            JSON.stringify(entry.hostRequirements) ===
            JSON.stringify(requirements),
        ),
      }),
    );
    deepStrictEqual(facts, {dialogs: [], written: true});
  });

  it('F-0206 AC-12 (c5537-all-no-gpu): with `all` and `"gpu": true` on a host without a GPU, the error dialog shows and a created container remains with a GPU device request and an error', async () => {
    await setUserSetting('dev.containers.gpuAvailability', 'all');
    const folder = devContainerFolder('c5537-all-no-gpu', {
      name: 'c5537-all-no-gpu',
      hostRequirements: {[GPU_KEY]: true},
    });
    try {
      const name = await openFolderWindow(folder);
      inWindow(name, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
      const dialog = await waitForDialog(name, 300_000);
      const [container = ''] = await devContainersOf(folder);
      const [status, error, requests] = (
        await docker(
          'inspect',
          '--format',
          '{{json .State.Status}}\t{{json .State.Error}}\t{{json .HostConfig.DeviceRequests}}',
          container,
        )
      ).split('\t');
      const errorText = JSON.parse(error ?? '""') as string;
      process.stdout.write(`c5537-all-no-gpu State.Error: ${errorText}\n`);
      const device = JSON.parse(requests ?? 'null') as Array<{
        Capabilities: string[][];
        Count: number;
      }> | null;
      deepStrictEqual(
        {
          details: dialog.details,
          buttons: [...dialog.buttons],
          status: JSON.parse(status ?? '""') as string,
          requests: device?.map(request => [
            request.Capabilities,
            request.Count,
          ]),
          error: NO_GPU_ERROR.test(errorText) ? NO_GPU_LABEL : errorText,
        },
        {
          details: 'An error occurred setting up the container.',
          buttons: recoveryButtons(),
          status: 'created',
          requests: [[[['gpu']], -1]],
          error: NO_GPU_LABEL,
        },
      );
      await closeWindow(name);
    } finally {
      await setUserSetting('dev.containers.gpuAvailability', undefined);
      await removeContainers(folder);
    }
  });

  it('F-0206 AC-9 (c5565-gpu-listed-any-setting): the requirements dialog\u2019s configuration line ends with ", GPU" whatever `dev.containers.gpuAvailability` is', async () => {
    const lines: Array<string | undefined> = [];
    try {
      for (const availability of [undefined, 'all', 'none']) {
        await setUserSetting('dev.containers.gpuAvailability', availability);
        const folder = devContainerFolder('c5565-gpu-listed', {
          name: 'c5565-gpu-listed',
          hostRequirements: {cpus: 4096, [GPU_KEY]: true},
        });
        try {
          const name = await openFolderWindow(folder);
          inWindow(name, 'remote-containers.reopenInContainer').catch(
            () => undefined,
          );
          const dialog = await waitForDialog(name, 120_000);
          lines.push(/devcontainer\.json: (.+)$/.exec(dialog.details)?.[1]);
          await answerDialog(name, 'Cancel');
          await closeWindow(name);
        } finally {
          await removeContainers(folder);
        }
      }
    } finally {
      await setUserSetting('dev.containers.gpuAvailability', undefined);
    }
    deepStrictEqual(lines, [
      'CPUs 4096, GPU',
      'CPUs 4096, GPU',
      'CPUs 4096, GPU',
    ]);
  });

  it('F-0206 AC-26 (c5565-invalid-setting): a `dev.containers.gpuAvailability` outside `all`, `detect` and `none`, as text or as a number, ends a reopen in the error dialog with no container, and the log shows the setup rejecting it', async () => {
    const outcomes: unknown[] = [];
    try {
      for (const form of ['sometimes', 1]) {
        await setUserSetting('dev.containers.gpuAvailability', form);
        const folder = devContainerFolder('c5565-invalid', {
          name: 'c5565-invalid',
        });
        try {
          const mark = containersLog().length;
          const name = await openFolderWindow(folder);
          inWindow(name, 'remote-containers.reopenInContainer').catch(
            () => undefined,
          );
          const dialog = await waitForDialog(name, 300_000);
          const logged = containersLog()
            .slice(mark)
            .filter(line => /gpu-availability/i.test(line));
          process.stdout.write(
            `c5565-invalid-setting ${JSON.stringify(form)}: ${JSON.stringify(logged)}\n`,
          );
          outcomes.push([
            dialog.details,
            await devContainersOf(folder),
            logged.length > 0,
          ]);
          await closeWindow(name);
        } finally {
          await removeContainers(folder);
        }
      }
    } finally {
      await setUserSetting('dev.containers.gpuAvailability', undefined);
    }
    const refused = ['An error occurred setting up the container.', [], true];
    deepStrictEqual(outcomes, [refused, refused]);
  });

  it('F-0206 AC-38 (c5565-gpu-retry-rebuild): after the GPU failure of `all`, Retry returns the same dialog with the same container, and Rebuild Container replaces it with a new created one', async () => {
    await setUserSetting('dev.containers.gpuAvailability', 'all');
    const folder = devContainerFolder('c5565-retry', {
      name: 'c5565-retry',
      hostRequirements: {[GPU_KEY]: true},
    });
    const name = await openFolderWindow(folder);
    try {
      inWindow(name, 'remote-containers.reopenInContainer').catch(
        () => undefined,
      );
      await waitForDialog(name, 300_000);
      const [firstId = ''] = await devContainersOf(folder);
      await answerDialog(name, 'Retry');
      const again = await waitForDialog(name, 300_000);
      const afterRetry = await devContainersOf(folder);
      await answerDialog(name, 'More Actions...');
      await waitForQuickPick(name, 30_000);
      await chooseQuickPickRow(name, 'Rebuild Container');
      await waitFor(
        'a new container to replace the first',
        async () => {
          const containerIds = await devContainersOf(folder);
          return containerIds.length === 1 && containerIds[0] !== firstId;
        },
        300_000,
      );
      const [replacement = ''] = await devContainersOf(folder);
      deepStrictEqual(
        {
          retryDetails: again.details,
          afterRetry,
          replaced: replacement !== firstId && replacement !== '',
          status: JSON.parse(
            await docker(
              'inspect',
              '--format',
              '{{json .State.Status}}',
              replacement,
            ),
          ) as string,
        },
        {
          retryDetails: 'An error occurred setting up the container.',
          afterRetry: [firstId],
          replaced: true,
          status: 'created',
        },
      );
    } finally {
      if ((await dialogOf(name).catch(() => undefined)) !== undefined) {
        await pressEscape(name);
      }
      await closeWindow(name);
      await setUserSetting('dev.containers.gpuAvailability', undefined);
      await removeContainers(folder);
    }
  });
});
