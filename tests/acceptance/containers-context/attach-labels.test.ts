import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  attachedWindow,
  attachFileNameOf,
  attachStorage,
  closedSince,
  docker,
  inContainer,
  pickedAfter,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {
  openWindowNames,
  variable,
  waitFor,
  windowNames,
} from '../windows/harness.ts';
import {coreButtons, shownLabel} from '../windows/platform-forms.ts';
import {
  answerDialogAt,
  dialogOf,
  notificationCentre,
  pageAddresses,
  pressEscape,
  rememberPage,
  statusItemText,
  waitForDialogElsewhere,
} from '../windows/renderer.ts';

/** The label of the attach rows' containers and images. */
const GROUP = 'c5716';

/** The image the run's dev containers are made from. */
const IMAGE = variable('HARNESS_DEVCONTAINER_IMAGE');

/** The user of the run's image that is not root, which the image does not run as, so only its label can make the attach use it. */
const LABEL_USER = 'node';

/** What the dialog of an attach that fails to place the server reads: its detail and its buttons (7.E4). */
const ATTACH_FAILED = [
  'An error occurred attaching to the container.',
  coreButtons(['Close Remote', 'More Actions...', 'Retry']),
];

/** Builds the image `reference` from the run's image with the label `devcontainer.metadata` set to `metadata` and, when `user` is given, that user added to it, and gives the reference. */
async function labelledImage(
  reference: string,
  metadata: string,
  user?: string,
): Promise<string> {
  const folder = mkdtempSync(path.join(tmpdir(), 'c5716-image-'));
  try {
    writeFileSync(
      path.join(folder, 'Dockerfile'),
      `FROM ${IMAGE}\n${user === undefined ? '' : `RUN adduser -D ${user}\n`}LABEL devcontainer.metadata='${metadata}'\n`,
    );
    await docker('build', '--tag', reference, folder);
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
  return reference;
}

/** The users of the server's processes in container `container`, once, as the process list names them. */
async function serverUsers(container: string): Promise<string[]> {
  const listing = await inContainer(container, 'ps -o user,comm');
  return [
    ...new Set(
      listing
        .split('\n')
        .map(line => line.trim().split(/\s+/u))
        .filter(([, command]) => command === 'MainThread')
        .map(([user = '']) => user),
    ),
  ].sort();
}

describe('The devcontainer.metadata label of an attached container (card #5716, F-0601)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
  });

  /** Picks the container `name` after it started, and gives the dialog of the new window (7.E4), answered with Close Remote. */
  async function attachFailure(name: string): Promise<unknown[]> {
    const before = windowNames();
    const earlierPages = await pageAddresses();
    try {
      await pickedAfter(`/${name}`, () => Promise.resolve());
      const {dialog, address} = await waitForDialogElsewhere(
        'local',
        240_000,
        earlierPages,
      );
      const failed = windowNames().find(each => !before.includes(each));
      await answerDialogAt(address, 'Close Remote');
      // Close Remote reloads the failed window as an empty local one under a new name; the cleanup must see it, or the
      // next row or file takes it for the window its own attach opens.
      await waitFor(
        'the empty window Close Remote opens',
        () =>
          Promise.resolve(
            openWindowNames().some(
              each => !before.includes(each) && each !== failed,
            ),
          ),
        60_000,
      );
      return [dialog.details, dialog.buttons];
    } finally {
      await closedSince(before);
    }
  }

  it('F-0601 AC-18 (c5716-image-label-first): the image’s label applies on the first attach: its remoteUser, the image’s user that is not root, is the user of the server’s processes and of the file its postAttachCommand makes', async () => {
    const name = 'c5716-image-label-first';
    const image = await labelledImage(
      `${name}:latest`,
      `[{"remoteUser":"${LABEL_USER}","postAttachCommand":"touch /tmp/c5716-post-attach"}]`,
    );
    const before = windowNames();
    try {
      rmSync(
        path.join(attachStorage('imageConfigs'), attachFileNameOf(image)),
        {force: true},
      );
      await started(name, GROUP, image);
      await attachedWindow(name, before);
      await waitFor(
        'the label’s postAttachCommand to have run',
        () =>
          inContainer(name, 'test -f /tmp/c5716-post-attach && echo yes').then(
            text => text === 'yes',
            () => false,
          ),
        120_000,
      );
      deepStrictEqual(
        [
          await inContainer(name, 'stat -c %U /tmp/c5716-post-attach'),
          await serverUsers(name),
        ],
        [LABEL_USER, [LABEL_USER]],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });

  it('F-0601 AC-18 (c5716-image-label-nobody): the image’s label with a remoteUser that cannot write the server location gives the attach error dialog on the first attach', async () => {
    const name = 'c5716-image-label-nobody';
    const image = await labelledImage(
      `${name}:latest`,
      '[{"remoteUser":"nobody"}]',
    );
    try {
      rmSync(
        path.join(attachStorage('imageConfigs'), attachFileNameOf(image)),
        {force: true},
      );
      await started(name, GROUP, image);
      deepStrictEqual(await attachFailure(name), ATTACH_FAILED);
    } finally {
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });

  it('F-0601 AC-55 (c5716-container-label-nobody): a container’s own label with a remoteUser that cannot write the server location gives the attach error dialog', async () => {
    const name = 'c5716-container-label-nobody';
    await started(name, GROUP, 'alpine:latest', [
      'devcontainer.metadata=[{"remoteUser":"nobody"}]',
    ]);
    try {
      deepStrictEqual(await attachFailure(name), ATTACH_FAILED);
    } finally {
      await removeGroup(GROUP);
    }
  });

  it('F-0601 AC-56 (c5716-container-label-wins): the container’s label wins over the image’s: a remoteUser of root attaches, with the container’s reference in the status bar and no dialog', async () => {
    const name = 'c5716-container-label-wins';
    const image = await labelledImage(
      `${name}:latest`,
      '[{"remoteUser":"nobody"}]',
    );
    const before = windowNames();
    try {
      await started(name, GROUP, image, [
        'devcontainer.metadata=[{"remoteUser":"root"}]',
      ]);
      const window = await attachedWindow(name, before);
      const indicator = await statusItemText(
        window,
        'status.host',
        shownLabel(`Container ${image} (${name})`),
        60_000,
      );
      deepStrictEqual(
        [indicator, await dialogOf(window)],
        [shownLabel(`Container ${image} (${name})`), undefined],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });

  it('F-0601 AC-57 (c5716-label-invalid): an image label that is no JSON is ignored: the attach completes, with no dialog and no notification', async () => {
    const name = 'c5716-label-invalid';
    const image = await labelledImage(`${name}:latest`, '[{"remoteUser":');
    const before = windowNames();
    try {
      await started(name, GROUP, image);
      const window = await attachedWindow(name, before);
      deepStrictEqual(
        [await dialogOf(window), await notificationCentre(window)],
        [undefined, []],
      );
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });

  it('F-0601 AC-58 (c5716-label-object): an image label that is one object and not an array is applied: its remoteUser gives the attach error dialog', async () => {
    const name = 'c5716-label-object';
    const image = await labelledImage(
      `${name}:latest`,
      '{"remoteUser":"nobody"}',
    );
    try {
      await started(name, GROUP, image);
      deepStrictEqual(await attachFailure(name), ATTACH_FAILED);
    } finally {
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });

  it('F-0601 AC-68 (c5716-container-user): a container started as root with the label containerUser vscode attaches with the server’s processes running as root and none as vscode; the Given’s mcr.microsoft.com/devcontainers/base:ubuntu is played by the harness image with a vscode user added, started --user 0 (athena, 7993380431)', async () => {
    const name = 'c5716-container-user';
    const image = await labelledImage(
      'c5716-vscode-user:latest',
      '[]',
      'vscode',
    );
    const before = windowNames();
    try {
      await started(
        name,
        GROUP,
        image,
        ['devcontainer.metadata=[{"containerUser":"vscode"}]'],
        [],
        ['--user', '0'],
      );
      await attachedWindow(name, before);
      deepStrictEqual(await serverUsers(name), ['root']);
    } finally {
      await closedSince(before);
      await removeGroup(GROUP);
      await docker('rmi', '--force', image).catch(() => undefined);
    }
  });
});
