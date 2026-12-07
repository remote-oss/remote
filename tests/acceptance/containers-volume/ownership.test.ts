import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  type BrokenRepository,
  startBrokenRepository,
} from '../windows/broken-repository.ts';
import {
  closeWindow,
  connectedToContainer,
  readUserSettings,
  reopenInContainer,
  restoreUserSettings,
  waitFor,
} from '../windows/harness.ts';
import {pressEscape} from '../windows/renderer.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {
  containersWith,
  removeClone,
  startClone,
  volumeOf,
} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The image of the owner repositories, whose default remote user is `node`; the git image reads the volume. */
const NODE_IMAGE = 'mcr.microsoft.com/devcontainers/javascript-node:22';
const GIT_IMAGE =
  'mcr.microsoft.com/devcontainers/base@sha256:edfb983aab9c579a385dc23c57d7d3703f5ec920124d99c16204a2cac465aab4';

/** What a command run as root in `container` printed, without its final newline. */
async function asRoot(container: string, script: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'exec',
    '--user',
    'root',
    container,
    'sh',
    '-c',
    script,
  ]);
  return stdout.trim();
}

/** The dev container of the clone `source` made, the one that mounts its volume. */
async function containerOf(source: string): Promise<string> {
  const [container = ''] = await containersWith(
    `vsch.local.repository.volume=${await volumeOf(source)}`,
  );
  return container;
}

/** What the clone `folder` in `container` holds that does not belong to `user:group`, and what is writable by all. */
async function strays(
  container: string,
  folder: string,
  owner: string,
): Promise<{foreign: string; parent: string; writableByAll: string}> {
  return {
    foreign: await asRoot(
      container,
      `find ${folder} ! -user ${owner} -o ! -group ${owner}`,
    ),
    parent: await asRoot(container, 'stat -c %U:%G /workspaces'),
    writableByAll: await asRoot(
      container,
      `find ${folder} ! -type l ! -name "made-*" -perm -o+w`,
    ),
  };
}

describe('the owner of a volume clone (card #4195, F-0701 BR-19)', function () {
  this.timeout(2_400_000);
  let repository: BrokenRepository;
  let settingsBefore: string | undefined;

  before(async () => {
    repository = await startBrokenRepository();
    settingsBefore = readUserSettings();
    await removeClone(repository.ownerNodeUrl);
    await removeClone(repository.ownerRootUrl);
  });

  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
  });

  after(async () => {
    restoreUserSettings(settingsBefore);
    await removeClone(repository.ownerNodeUrl);
    await removeClone(repository.ownerRootUrl);
    await repository.stop();
  });

  it('F-0701 AC-76: an image whose default remote user is node gives it /workspaces and the whole clone, links included and not followed, nothing is writable by all, and the postCreateCommand’s file and folder are node’s', async () => {
    await startClone(repository.ownerNodeUrl);
    await connectedToContainer('owner-node', 900_000);
    const container = await containerOf(repository.ownerNodeUrl);
    await waitFor(
      'the postCreateCommand to have made its folder',
      async () =>
        (await asRoot(container, 'ls /workspaces/owner-node')).includes(
          'made-folder',
        ),
      60_000,
    );
    deepStrictEqual(
      {
        ...(await strays(container, '/workspaces/owner-node', 'node')),
        made: await asRoot(
          container,
          'cd /workspaces/owner-node && stat -c %U made-file made-folder',
        ),
        linkOwner: await asRoot(
          container,
          'stat -c %U /workspaces/owner-node/link-to-hostname',
        ),
        linkTargetOwner: await asRoot(container, 'stat -c %U -L /etc/hostname'),
      },
      {
        foreign: '',
        parent: 'node:node',
        writableByAll: '',
        made: 'node\nnode',
        linkOwner: 'node',
        linkTargetOwner: 'root',
      },
    );
    await closeWindow('owner-node');
  });

  it('F-0701 AC-77: containerUser node with remoteUser root leaves /workspaces and the whole clone root’s', async () => {
    await startClone(repository.ownerRootUrl);
    await connectedToContainer('owner-root', 900_000);
    const container = await containerOf(repository.ownerRootUrl);
    deepStrictEqual(await strays(container, '/workspaces/owner-root', 'root'), {
      foreign: '',
      parent: 'root:root',
      writableByAll: '',
    });
    await closeWindow('owner-root');
  });

  it('F-0701 AC-78: Rebuild Container with the configuration changed to name no user hands the whole tree, the first setup’s files included, to the image’s default remote user before the new postCreateCommand runs', async () => {
    const volume = await volumeOf(repository.ownerRootUrl);
    const configuration = JSON.stringify({
      image: NODE_IMAGE,
      postCreateCommand: 'stat -c %U made-by-root > /tmp/owner-at-create',
    });
    await execFileAsync('docker', [
      'run',
      '--rm',
      '--volume',
      `${volume}:/volume`,
      '--env',
      `CONFIGURATION=${configuration}`,
      '--entrypoint',
      'sh',
      GIT_IMAGE,
      '-c',
      'folder=$(dirname "$(find /volume -maxdepth 3 -name .git | head -n 1)"); printf "%s\\n" "$CONFIGURATION" > "$folder/.devcontainer/devcontainer.json"',
    ]);
    await startClone(repository.ownerRootUrl);
    await connectedToContainer('owner-root', 900_000);
    await reopenInContainer(
      'owner-root',
      900_000,
      'remote-containers.rebuildContainer',
    );
    const container = await containerOf(repository.ownerRootUrl);
    await waitFor(
      'the new postCreateCommand to have recorded the owner',
      async () =>
        (await asRoot(container, 'cat /tmp/owner-at-create 2>/dev/null')) !==
        '',
      60_000,
    );
    deepStrictEqual(
      {
        recorded: await asRoot(container, 'cat /tmp/owner-at-create'),
        ...(await strays(container, '/workspaces/owner-root', 'node')),
      },
      {
        recorded: 'node',
        foreign: '',
        parent: 'node:node',
        writableByAll: '',
      },
    );
    await closeWindow('owner-root');
  });
});
