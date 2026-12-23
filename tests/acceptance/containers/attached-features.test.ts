import {deepStrictEqual} from 'node:assert';
import {existsSync, readdirSync} from 'node:fs';
import {
  attachedWindow,
  attachStorage,
  closedWindowsBut,
  docker,
  listingOnly,
  removeGroup,
  started,
  writeNameFile,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  callCommand,
  openWindowNames,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {
  dialogOf,
  notificationsSettled,
  quickPickOf,
} from '../windows/renderer.ts';

const NAME = 'c5718-features';
const GROUP = 'c5718-features';
const CONFIGURATION = '/tmp/.devcontainer/devcontainer.json';

/** The sorted lines `docker` prints for `parameters`. */
async function listed(...parameters: string[]): Promise<string[]> {
  return (await docker(...parameters)).split('\n').sort();
}

/** What a run of Configure Container Features may not change: the engine's objects and the attach files of the profile. */
async function holdings(containerId: string): Promise<unknown> {
  return {
    containers: await listed('ps', '-aq'),
    images: await listed('images', '-q'),
    volumes: await listed('volume', 'ls', '-q'),
    container: await docker(
      'inspect',
      '-f',
      '{{.Id}} {{.State.Running}} {{.Image}}',
      containerId,
    ),
    attachFiles: ['imageConfigs', 'nameConfigs'].map(kind =>
      existsSync(attachStorage(kind))
        ? readdirSync(attachStorage(kind)).sort()
        : [],
    ),
  };
}

/** The configuration file of the container's folder, parsed. */
async function configurationOf(): Promise<unknown> {
  return JSON.parse(await docker('exec', NAME, 'cat', CONFIGURATION));
}

describe('Configure Container Features in a window attached to a running container (card #5718, F-0109 AC-39)', function () {
  this.timeout(900_000);

  let known: string[] = [];
  let window = '';
  let containerId = '';

  before(async () => {
    await waitFor(
      'the local window',
      () => Promise.resolve(windowNames().includes('local')),
      120_000,
    );
    known = openWindowNames();
    const windowsBefore = windowNames();
    await docker('rm', '-f', NAME).catch(() => undefined);
    containerId = await started(NAME, GROUP, undefined, [`${GROUP}=${GROUP}`]);
    await docker(
      'exec',
      NAME,
      'sh',
      '-c',
      `mkdir -p /tmp/.devcontainer && echo '{"image":"x"}' > ${CONFIGURATION}`,
    );
    await setUserSetting('dev.containers.dockerPath', listingOnly(NAME, GROUP));
    writeNameFile(NAME, {workspaceFolder: '/tmp'});
    window = await attachedWindow(NAME, windowsBefore);
  });

  after(async () => {
    await setUserSetting('dev.containers.dockerPath', undefined);
    await closedWindowsBut(known);
    await removeGroup(GROUP);
  });

  it('F-0109 AC-39 (c5718-features-refused): Configure Container Features in an attached window shows that Features cannot be added and nothing else: no pick, no dialog, no Docker object created, changed or removed, and no file written', async () => {
    const before = [await holdings(containerId), await configurationOf()];
    const result = await callCommand(
      window,
      'remote-containers.configureContainerFeatures',
    );
    deepStrictEqual(
      [
        result.rejection,
        await notificationsSettled(window),
        await quickPickOf(window),
        await dialogOf(window),
        await holdings(containerId),
        await configurationOf(),
      ],
      [
        undefined,
        ['Features cannot be added to an attached container.'],
        undefined,
        undefined,
        ...before,
      ],
    );
  });
});
