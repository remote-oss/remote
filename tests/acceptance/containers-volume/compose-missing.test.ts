/**
 * @fileoverview Clone Repository in Container Volume on a repository whose Compose file is missing, and the same
 * repository once the file is added (card #5957, F-0413 AC-12, AC-52, AC-62, AC-48): the failure's dialog has the clone
 * flow's buttons and the generic detail, the bootstrap container is gone whichever button or Escape follows, the
 * recovery container opens the configuration in a window of its own, and Reopen in Container there connects the Compose
 * service from its own image with the labels of a clone.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  type ServedRepository,
  startServedRepository,
} from '../windows/broken-repository.ts';
import {forbiddenShown} from '../windows/compose-forbidden.ts';
import {cloneFailureButtons} from '../windows/dialog-reading.ts';
import {
  connectedToContainer,
  containersLog,
  containersLogSince,
  openEmptyWindows,
  reopenInContainer,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  answerDialog,
  connectedIndicator,
  editorTabs,
  pressEscape,
  quickPickOf,
  type ShownDialog,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {closeWindowsBut, openWindowNames} from './leftover-windows.ts';
import {
  bootstrapContainers,
  dockerLines,
  recoveryContainers,
  removeClone,
  startClone,
  volumeOf,
} from './volume-clones.ts';

const execFileAsync = promisify(execFile);

/** The repository's name: the folder under `/workspaces`, and the clone window's name. */
const NAME = 'compose-missing';

/** The generic failure (S034). */
const SETUP_FAILED = 'An error occurred setting up the container.';

/** The offer's button. */
const RECOVERY = 'Edit devcontainer.json in Recovery Container';

/** What the CLI says of the file, which the dialog never shows. */
const MISSING = 'The following referenced docker compose files do not exist';

/** The configuration: the Compose file is at the repository root, and nothing names the project. */
const CONFIGURATION = JSON.stringify({
  name: NAME,
  dockerComposeFile: '../docker-compose.yml',
  service: 'app',
  workspaceFolder: `/workspaces/${NAME}`,
});

/** The Compose file the row adds to the clone: the service runs from the run's image. */
function composeFile(): string {
  return `services:\n  app:\n    image: ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n    command: sleep infinity\n`;
}

/** The path of a folder the window agent reports: it gives a remote window's folders as URIs, and a failed read as text. */
function pathOf(folder: string): string {
  return URL.canParse(folder)
    ? decodeURIComponent(new URL(folder).pathname)
    : folder;
}

/** The labels of container `container`, its image and the volume it mounts at `/workspaces`, as `docker inspect` gives them. */
async function inspected(container: string): Promise<{
  labels: Record<string, string>;
  image: string;
  mounted: string;
}> {
  const {stdout} = await execFileAsync('docker', [
    'inspect',
    '--format',
    '{{json .Config.Labels}}|{{.Config.Image}}|{{range .Mounts}}{{if eq .Destination "/workspaces"}}{{.Name}}{{end}}{{end}}',
    container,
  ]);
  const [labels = '{}', image = '', mounted = ''] = stdout.trim().split('|');
  return {labels: JSON.parse(labels) as Record<string, string>, image, mounted};
}

/**
 * The value `read` gives once `settled` accepts it, or its last value when `milliseconds` have passed: the bound ends
 * the wait with a value for the row's comparison, and not with a thrown timeout.
 */
async function settledValue<Value>(
  read: () => Promise<Value>,
  settled: (value: Value) => boolean,
  milliseconds: number,
): Promise<Value> {
  const deadline = Date.now() + milliseconds;
  let value = await read();
  while (!settled(value) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    value = await read();
  }
  return value;
}

/** Whether window `window` shows devcontainer.json as a preview tab. */
async function showsPreview(window: string): Promise<boolean> {
  return (await editorTabs(window)).some(
    entry => entry.label.startsWith('devcontainer') && entry.preview,
  );
}

describe('Clone Repository in Container Volume with a missing Compose file (card #5957, F-0413)', function () {
  this.timeout(2_400_000);
  let repository: ServedRepository;

  before(async () => {
    repository = await startServedRepository('compose-missing', NAME, {
      '.devcontainer/devcontainer.json': CONFIGURATION,
    });
    await removeClone(repository.url);
  });

  // A row closes its windows at its end; one that fails before then would leave them for the rows after it.
  let kept: string[] = [];
  beforeEach(() => {
    kept = openWindowNames();
  });
  afterEach(async () => {
    await closeWindowsBut(kept, pressEscape);
    await removeClone(repository.url);
  });

  after(async () => {
    await removeClone(repository.url);
    await repository.stop();
  });

  /** Starts the clone and waits for its failure dialog. */
  async function failed() {
    const mark = containersLog().length;
    await startClone(repository.url);
    const dialog = await waitForDialog(NAME, 900_000);
    return {dialog, log: containersLogSince(mark), mark};
  }

  /**
   * The bootstrap containers, not counting the recovery container of the volume that runs the same image, once none is
   * left or a minute has passed, and the remote name of `window`.
   */
  async function afterButton(window: string): Promise<{
    bootstrap: string[];
    remoteName: string | null;
  }> {
    async function bootstrapsLeft(): Promise<string[]> {
      const recovery = await recoveryContainers(await volumeOf(repository.url));
      return (await bootstrapContainers()).filter(
        container => !recovery.includes(container),
      );
    }
    return {
      bootstrap: await settledValue(
        bootstrapsLeft,
        found => found.length === 0,
        60_000,
      ),
      remoteName: (await windowState(window)).remoteName,
    };
  }

  it('F-0413 AC-12 (c5957-dialog): the clone of a repository whose Compose file is missing fails with the generic detail and the clone flow’s buttons, and the CLI’s words about the file are not in the log', async () => {
    const {dialog, log, mark} = await failed();
    deepStrictEqual(
      {
        detail: dialog.details,
        buttons: dialog.buttons,
        logsFile: log.some(line => line.includes(MISSING)),
        forbidden: await forbiddenShown(NAME, mark, dialog),
      },
      {
        detail: SETUP_FAILED,
        buttons: cloneFailureButtons(),
        logsFile: false,
        forbidden: false,
      },
    );
  });

  it('F-0413 AC-62 (c5957-buttons): after Retry, Edit devcontainer.json in Recovery Container, More Actions..., Escape on the dialog, and Close Remote, no bootstrap container is left, and the window is still a remote window except after Close Remote, which leaves the plain local window', async () => {
    const reads: Array<
      [string, string[], string | null, string[] | null, boolean]
    > = [];
    for (const button of [
      'Retry',
      RECOVERY,
      'More Actions...',
      'Escape',
      'Close Remote',
    ]) {
      const known = openEmptyWindows();
      const {dialog, mark} = await failed();
      if (button === 'Escape') {
        await pressEscape(NAME);
      } else {
        await answerDialog(NAME, button);
      }
      if (button === 'Retry') {
        await waitForDialog(NAME, 900_000);
      } else if (button === RECOVERY) {
        await connectedToContainer(NAME, 900_000);
      } else if (button === 'More Actions...') {
        await waitFor(
          'the More Actions pick',
          async () => (await quickPickOf(NAME)) !== undefined,
          30_000,
        );
      }
      let window = NAME;
      if (button === 'Close Remote') {
        await waitFor(
          'an empty local window',
          () => {
            window =
              openEmptyWindows().find(each => !known.includes(each)) ?? '';
            return window !== '';
          },
          60_000,
        );
      }
      const after = await afterButton(window);
      reads.push([
        button,
        after.bootstrap,
        after.remoteName,
        button === 'Close Remote' ? (await windowState(window)).folders : null,
        await forbiddenShown(
          button === 'Close Remote' ? undefined : window,
          mark,
          dialog,
        ),
      ]);
      await closeWindowsBut(kept, pressEscape);
      await removeClone(repository.url);
    }
    deepStrictEqual(reads, [
      ['Retry', [], 'dev-container', null, false],
      [RECOVERY, [], 'dev-container', null, false],
      ['More Actions...', [], 'dev-container', null, false],
      ['Escape', [], 'dev-container', null, false],
      ['Close Remote', [], null, [], false],
    ]);
  });

  /** Clones, takes the recovery container, and gives its window once it is connected. */
  async function recovered(): Promise<{dialog: ShownDialog; mark: number}> {
    const {dialog, mark} = await failed();
    await answerDialog(NAME, RECOVERY);
    await connectedToContainer(NAME, 900_000);
    return {dialog, mark};
  }

  it('F-0413 AC-52 (c5957-recovery): Edit devcontainer.json in Recovery Container opens a window titled for the repository and the recovery container, with the Recovery Container indicator and devcontainer.json in a preview tab', async () => {
    const {dialog, mark} = await recovered();
    const title = await settledValue(
      () => windowTitle(NAME),
      read => read.includes('[Recovery Container]'),
      60_000,
    );
    deepStrictEqual(
      [
        title.includes(NAME) && title.includes('[Recovery Container]'),
        (await connectedIndicator(NAME)).includes('Recovery Container'),
        await settledValue(
          () => showsPreview(NAME),
          shown => shown,
          60_000,
        ),
        await forbiddenShown(NAME, mark, dialog),
      ],
      [true, true, true, false],
      `the title ${title}, the indicator ${await connectedIndicator(NAME)}, the tabs ${JSON.stringify(await editorTabs(NAME))}`,
    );
  });

  it('F-0413 AC-48 (c5957-reopen): once the Compose file is added in the recovery window, Reopen in Container connects with the repository folder as the root, the clone’s labels beside the Compose ones, and the service from its own image', async () => {
    await recovered();
    const [recovery = ''] = await recoveryContainers(
      await volumeOf(repository.url),
    );
    await execFileAsync('docker', [
      'exec',
      recovery,
      'sh',
      '-c',
      `printf '%s' '${composeFile()}' > /workspaces/${NAME}/docker-compose.yml`,
    ]);
    const mark = containersLog().length;
    const reopened = await reopenInContainer(NAME, 600_000).then(
      () => 'connected',
      (caught: unknown) => String(caught),
    );
    const [service = ''] = await settledValue(
      () =>
        dockerLines(
          'ps',
          '-q',
          '--filter',
          'label=com.docker.compose.service=app',
          '--filter',
          `label=com.docker.compose.project=${NAME}`,
        ),
      found => found.length > 0,
      120_000,
    );
    const {labels, image, mounted}: Awaited<ReturnType<typeof inspected>> =
      service === ''
        ? {labels: {}, image: '', mounted: ''}
        : await inspected(service);
    const configFiles = labels['com.docker.compose.project.config_files'] ?? '';
    deepStrictEqual(
      {
        reopened,
        folders: (await windowState(NAME)).folders.map(pathOf),
        repository: labels['vsch.local.repository'],
        volume: labels['vsch.local.repository.volume'],
        folder: labels['vsch.local.repository.folder'],
        project: labels['com.docker.compose.project'],
        workingDirectory: labels['com.docker.compose.project.working_dir'],
        generated: configFiles
          .split(',')
          .at(-1)
          ?.startsWith('/tmp/devcontainercli-root/docker-compose/'),
        image,
        mounted,
      },
      {
        reopened: 'connected',
        folders: [`/workspaces/${NAME}`],
        repository: repository.url,
        volume: await volumeOf(repository.url),
        folder: NAME,
        project: NAME,
        workingDirectory: `/workspaces/${NAME}`,
        generated: true,
        image: variable('HARNESS_DEVCONTAINER_IMAGE'),
        mounted: await volumeOf(repository.url),
      },
      `the log of the reopen:\n${containersLogSince(mark).slice(-40).join('\n')}`,
    );
  });
});
