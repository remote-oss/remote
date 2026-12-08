import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectedToContainer,
  startInWindow,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openMemoryWindow} from '../windows/folder-windows.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  answerDialog,
  dialogOf,
  inputBoxOf,
  pressEnter,
  pressEscape,
  typeInQuickPick,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  clonedVolumes,
  containersWith,
  dockerLines,
  removeClone,
} from './volume-clones.ts';
import {coreButtons} from '../windows/platform-forms.ts';
import {
  commitFiles,
  FIXTURE_CONFIGURATION,
  serveRepository,
} from './clone-fixtures.ts';

const execFileAsync = promisify(execFile);

/** The command the rows run. */
const COMMAND = 'remote-containers.openPullRequestInVolume';

/** The public repository the rows clone: it has a dev container configuration, and the stand-in knows its pull requests 1 and 2. */
const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';
const FOLDER = 'vscode-remote-try-node';

/** The text of the clone warning, which shows once in the profile. */
const CLONE_WARNING =
  'Cloning a repository in a Dev Container may execute arbitrary code.';

/** The message of the input box while the text passes the live check, and while it doesn't. */
const MESSAGE_VALID =
  "Enter a GitHub pull request url (Press 'Enter' to confirm or 'Escape' to cancel)";
const MESSAGE_INVALID = 'Invalid pull request url';

/** The placeholder of the input box. */
const PLACEHOLDER = 'e.g. https://github.com/owner/repo/pull/123';

/** The pull request texts the rows clone, as typed. */
const TYPED_ONE = `${REPOSITORY}/pull/1`;
const TYPED_TWO = 'github.com/microsoft/vscode-remote-try-node/pull/1/files';

/** Opens a new local window and runs the command in it, once its agent is up. */
async function startCommand(): Promise<string> {
  const local = await openMemoryWindow();
  await startInWindow(local, COMMAND);
  return local;
}

/** The volumes, whatever repository they hold, that carry the unique label: the rows leave none but their own. */
async function pullRequestVolumes(): Promise<string[]> {
  const {stdout} = await execFileAsync('docker', [
    'volume',
    'ls',
    '--filter',
    'label=vsch.local.repository.pullRequestId',
    '--format',
    '{{.Name}}',
  ]);
  return stdout.split('\n').filter(line => line !== '');
}

/** The value of the label `label` of volume `volume`. */
async function labelOfVolume(volume: string, label: string): Promise<string> {
  const {stdout} = await execFileAsync('docker', [
    'volume',
    'inspect',
    '--format',
    `{{index .Labels "${label}"}}`,
    volume,
  ]);
  return stdout.trim();
}

/** The bootstrap containers, in any state, by the image they run. */
function bootstrapContainers(): Promise<string[]> {
  return dockerLines(
    'ps',
    '-a',
    '-q',
    '--filter',
    'ancestor=vsc-volume-bootstrap:latest',
  );
}

/** The lines of the download host's request log that are lookups of the stand-in for GitHub's API. */
function lookupLines(): string[] {
  return readFileSync(variable('HARNESS_DOWNLOADS_LOG'), 'utf8')
    .split('\n')
    .filter(line => line.includes(' /github/repos/'));
}

/** Waits until the input box of window `name` shows `message`. */
async function waitForMessage(name: string, message: string): Promise<void> {
  await waitFor(
    `the input box to show "${message}"`,
    async () => (await inputBoxOf(name))?.message === message,
    30_000,
  );
}

describe('Clone GitHub Pull Request in Container Volume (card containers-153, part A)', function () {
  this.timeout(1_800_000);
  before(async () => {
    const work = mkdtempSync(path.join(tmpdir(), 'pull-request-fixtures-'));
    await execFileAsync('git', ['init', '-q', '-b', 'main', work]);
    await commitFiles(work, 'fixture', {
      'README.md': 'fixture\n',
      '.devcontainer/devcontainer.json': FIXTURE_CONFIGURATION,
    });
    await serveRepository(work, 'microsoft/vscode-remote-try-node');
    rmSync(work, {recursive: true, force: true});
    await removeClone(TYPED_ONE);
    await removeClone(TYPED_TWO);
  });

  after(async () => {
    await removeClone(TYPED_ONE);
    await removeClone(TYPED_TWO);
  });

  it('F-0703 AC-2, AC-3 (c153-box): the trust dialog shows before the input box in a profile that has not accepted it, and not again once it has; the box has no title, no items, the placeholder and the message of the text it holds', async () => {
    const local = await startCommand();
    await waitFor(
      'the clone warning',
      async () => (await dialogOf(local)) !== undefined,
      60_000,
    );
    const warned = {
      dialog: (await dialogOf(local))?.message,
      boxWhileAsked: await inputBoxOf(local),
    };
    await answerDialog(local, 'Got It');
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const opened = await inputBoxOf(local);
    await pressEscape(local);
    await waitFor(
      'the input box to close',
      async () => (await inputBoxOf(local)) === undefined,
      30_000,
    );
    await startInWindow(local, COMMAND);
    await waitFor(
      'the input box again',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const again = {dialog: await dialogOf(local)};
    await pressEscape(local);
    deepStrictEqual(
      {
        warned,
        opened: {
          title: opened?.title,
          items: opened?.items,
          placeholder: opened?.placeholder,
          message: opened?.message,
        },
        again,
      },
      {
        warned: {dialog: CLONE_WARNING, boxWhileAsked: undefined},
        opened: {
          title: '',
          items: 0,
          placeholder: PLACEHOLDER,
          message: MESSAGE_VALID,
        },
        again: {dialog: undefined},
      },
    );
    await closeWindow(local);
  });

  it('F-0703 AC-4, AC-28, AC-14 (c153-live): the message follows the text as it is typed, Enter on a failing text does nothing, and Escape closes the box with no dialog, no reload and no Docker object', async () => {
    const local = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const failing = [
      'http://github.com/o/r/pull/1',
      'https://www.github.com/o/r/pull/1',
      'https://github.com/o',
      'https://github.com/',
      'https://example.com/o/r/pull/1',
      'garbage',
      '  https://github.com/o/r/pull/1',
      'https://github.com:443/o/r/pull/1',
      'https://user@github.com/o/r/pull/1',
      'https://github.com//r/pull/1',
      'https://github.com/o//pull/1',
    ];
    const passing = [
      'github.com/o/r/pull/1',
      'HTTPS://github.com/o/r/pull/1',
      'Https://github.com/o/r/pull/1',
      'https://GitHub.com/o/r/pull/1',
      'https://github.com/o/r/pull/1/files',
      'https://github.com/o/r',
    ];
    const messages: Array<[string, string]> = [];
    for (const text of [...failing, ...passing]) {
      await typeInQuickPick(local, text);
      const expected = failing.includes(text) ? MESSAGE_INVALID : MESSAGE_VALID;
      await waitForMessage(local, expected);
      messages.push([text, (await inputBoxOf(local))?.message ?? '']);
    }
    await typeInQuickPick(local, 'https://github.com/o');
    await waitForMessage(local, MESSAGE_INVALID);
    await pressEnter(local);
    const afterEnter = {
      open: (await inputBoxOf(local)) !== undefined,
      dialog: await dialogOf(local),
    };
    await pressEscape(local);
    await waitFor(
      'the input box to close',
      async () => (await inputBoxOf(local)) === undefined,
      30_000,
    );
    deepStrictEqual(
      {
        messages,
        afterEnter,
        closed: {
          dialog: await dialogOf(local),
          remoteName: (await windowState(local)).remoteName,
          volumes: await pullRequestVolumes(),
        },
      },
      {
        messages: [...failing, ...passing].map(text => [
          text,
          failing.includes(text) ? MESSAGE_INVALID : MESSAGE_VALID,
        ]),
        afterEnter: {open: true, dialog: undefined},
        closed: {dialog: undefined, remoteName: null, volumes: []},
      },
    );
    await closeWindow(local);
  });

  it('F-0703 AC-5 (c153-not-a-pull-request): Enter on a repository address shows the modal with the text as typed and one OK button, and OK ends the command with no Docker object', async () => {
    const local = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    const typed = 'https://github.com/octocat/Hello-World';
    await typeInQuickPick(local, typed);
    await pressEnter(local);
    const dialog = await waitForDialog(local, 60_000);
    await answerDialog(local, 'OK');
    await waitFor(
      'the dialog to close',
      async () => (await dialogOf(local)) === undefined,
      30_000,
    );
    await waitFor(
      'the input box to close',
      async () => (await inputBoxOf(local)) === undefined,
      30_000,
    );
    deepStrictEqual(
      {
        dialog: [dialog.message, dialog.details, dialog.buttons],
        inputBox: await inputBoxOf(local),
        volumes: await pullRequestVolumes(),
      },
      {
        dialog: ['', `Invalid pull request URL '${typed}'.`, ['OK']],
        inputBox: undefined,
        volumes: [],
      },
    );
    await closeWindow(local);
  });

  it('F-0703 AC-5, AC-6, AC-23 (c153-sign-in-part): by 7.E3 a segment the anonymous lookup does not resolve (abc, 0, -1, thirty digits, an unknown number) is looked up as typed, with no Authorization, and then asks the editor’s GitHub sign-in naming Dev Containers, with the window not reloaded and nothing in Docker; the failure after Cancel is the genuine client’s row', async () => {
    const segments = [
      'abc',
      '0',
      '-1',
      '123456789012345678901234567890',
      '999999',
    ];
    const outcomes: unknown[] = [];
    for (const segment of segments) {
      const local = await startCommand();
      await waitFor(
        'the input box',
        async () => (await inputBoxOf(local)) !== undefined,
        60_000,
      );
      const before = lookupLines().length;
      await typeInQuickPick(
        local,
        `https://github.com/octocat/Hello-World/pull/${segment}`,
      );
      await pressEnter(local);
      await waitFor('the lookup', () => lookupLines().length > before, 60_000);
      await new Promise(resolve => setTimeout(resolve, 3000));
      outcomes.push([
        segment,
        {
          requests: lookupLines()
            .slice(before)
            .map(line => line.split(' ').slice(2, 3).join('')),
          authorized: lookupLines().filter(line =>
            line.includes('[authorization]'),
          ),
          remoteName: (await windowState(local)).remoteName,
          dialog: await dialogOf(local),
          volumes: await pullRequestVolumes(),
          bootstraps: (await bootstrapContainers()).length,
        },
      ]);
      await answerDialog(local, 'Cancel');
      await closeWindow(local);
    }
    deepStrictEqual(
      outcomes,
      segments.map(segment => [
        segment,
        {
          requests: [
            `/github/repos/octocat/Hello-World/pulls/${encodeURIComponent(segment)}`,
          ],
          authorized: [],
          remoteName: null,
          dialog: {
            message: '',
            details:
              "The extension 'Dev Containers' wants to sign in using GitHub.",
            buttons: coreButtons(['Cancel', 'Allow']),
          },
          volumes: [],
          bootstraps: 0,
        },
      ]),
    );
  });

  it('F-0703 AC-7, AC-18, AC-24, AC-25 (c153-clone-part): a typed pull request clones the base repository into a volume named and labelled from the text and the segment as typed and connects the reloaded window; the same text again reuses it, and the other text of the same pull request is a second volume', async () => {
    const local = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    await typeInQuickPick(local, TYPED_ONE);
    await pressEnter(local);
    await connectedToContainer(FOLDER, 900_000);
    const volumes = await clonedVolumes(TYPED_ONE);
    const volume = String(volumes[0]?.split(' ')[0]);
    const first = {
      volumes: volumes.map(line =>
        line.replace(/-[0-9a-f]{64} /, '-<digest> '),
      ),
      pullRequestId: await labelOfVolume(
        volume,
        'vsch.local.repository.pullRequestId',
      ),
      remoteName: (await windowState(FOLDER)).remoteName,
      containers: (
        await containersWith(`vsch.local.repository.volume=${volume}`)
      ).length,
    };
    await closeWindow(FOLDER);
    const again = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(again)) !== undefined,
      60_000,
    );
    await typeInQuickPick(again, TYPED_ONE);
    await pressEnter(again);
    await connectedToContainer(FOLDER, 600_000);
    const reused = {
      volumes: await clonedVolumes(TYPED_ONE),
      containers: await containersWith(
        `vsch.local.repository.volume=${volume}`,
      ),
    };
    await closeWindow(FOLDER);
    const other = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(other)) !== undefined,
      60_000,
    );
    await typeInQuickPick(other, TYPED_TWO);
    await pressEnter(other);
    await connectedToContainer(FOLDER, 600_000);
    const second = await clonedVolumes(TYPED_TWO);
    await closeWindow(FOLDER);
    deepStrictEqual(
      {
        first,
        reusedSameVolume:
          reused.volumes.length === 1 && reused.containers.length === 1,
        second: second.map(line =>
          line.replace(/-[0-9a-f]{64} /, '-<digest> '),
        ),
        twoVolumes: new Set([
          ...volumes.map(line => line.split(' ')[0]),
          ...second.map(line => line.split(' ')[0]),
        ]).size,
      },
      {
        first: {
          volumes: [`${FOLDER}-pull-1-<digest> true`],
          pullRequestId: '1',
          remoteName: 'dev-container',
          containers: 1,
        },
        reusedSameVolume: true,
        second: [`${FOLDER}-pull-1-<digest> true`],
        twoVolumes: 2,
      },
    );
  });
});
