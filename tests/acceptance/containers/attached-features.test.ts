import {deepStrictEqual} from 'node:assert';
import {existsSync, readdirSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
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
  inWindow,
  openWindowNames,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {
  acceptQuickPick,
  pressEscape,
  quickPickFacts,
  toggleQuickPickRow,
  waitForQuickPick,
} from '../windows/renderer.ts';

const NAME = 'c5718-features';
const GROUP = 'c5718-features';
const FEATURE = 'Git (from source)';
const GATE = 'Keep Feature defaults or configure options?';
const CONFIGURATION = '/tmp/.devcontainer/devcontainer.json';
const FEATURE_KEY = 'ghcr.io/devcontainers/features/git:1';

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

/** Starts Configure Container Features in the attached window `window` and gives the command's end, once its pick of Features is open. */
async function featuresPicked(
  window: string,
): Promise<{running: Promise<void>}> {
  const running = inWindow(
    window,
    'remote-containers.configureContainerFeatures',
  );
  running.catch(() => undefined);
  await waitForQuickPick(window, 120_000);
  return {running};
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
    await closedWindowsBut(known);
    await removeGroup(GROUP);
  });

  it('F-0109 AC-39 (c5718-features-dismissed): a pick of Features that is dismissed creates, changes and removes no Docker object and writes no file', async () => {
    const before = [await holdings(containerId), await configurationOf()];
    const {running} = await featuresPicked(window);
    await pressEscape(window);
    await running;
    deepStrictEqual(
      [await holdings(containerId), await configurationOf()],
      before,
    );
  });

  it('F-0109 AC-39 (c5718-features-confirmed): a Feature that is picked and confirmed creates, changes and removes no Docker object, and the file of the container’s folder is as it was or holds that Feature and nothing else', async () => {
    const before = await holdings(containerId);
    const configuration = (await configurationOf()) as object;
    const {running} = await featuresPicked(window);
    await toggleQuickPickRow(window, FEATURE);
    await acceptQuickPick(window);
    await waitFor(
      'the question',
      async () => (await quickPickFacts(window))?.title === GATE,
      60_000,
    );
    await acceptQuickPick(window);
    await running;
    await new Promise(resolve => setTimeout(resolve, 3000));
    const after = await configurationOf();
    deepStrictEqual(
      [
        await holdings(containerId),
        [configuration, {...configuration, features: {[FEATURE_KEY]: {}}}].some(
          each => isDeepStrictEqual(each, after),
        ),
      ],
      [before, true],
    );
  });
});
