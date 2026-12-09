import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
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
  notifications,
  pressEnter,
  pressEscape,
  statusBarText,
  typeInQuickPick,
  waitForDialog,
  windowTitle,
} from '../windows/renderer.ts';
import {
  CLONE_WARNING,
  dockerLines,
  lifecycleOf,
  removeClone,
} from './volume-clones.ts';
import {
  commitFiles,
  FIXTURE_CONFIGURATION,
  PULL_REQUEST_COMMAND,
  PULL_REQUEST_MESSAGE_VALID,
  serveRepository,
} from './clone-fixtures.ts';

const execFileAsync = promisify(execFile);

/** The public repository the rows clone: it has a dev container configuration, and the stand-in knows its pull requests 1 and 2. */
const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';

/** The message of the input box while the text fails the live check. */
const MESSAGE_INVALID = 'Invalid pull request url';

/** The pull request texts the rows clone, as typed. */
const TYPED_ONE = `${REPOSITORY}/pull/1`;
const TYPED_TWO = 'github.com/microsoft/vscode-remote-try-node/pull/1/files';

/** Opens a new local window and runs the command in it, once its agent is up. */
async function startCommand(): Promise<string> {
  const local = await openMemoryWindow();
  await startInWindow(local, PULL_REQUEST_COMMAND);
  // The first command of a profile asks the clone warning, which the first-pull-request launch's row reads: the rows
  // here take it as given, whichever of them or of the other volume files runs first.
  await waitFor(
    'the clone warning or the input box',
    async () =>
      (await dialogOf(local)) !== undefined ||
      (await inputBoxOf(local)) !== undefined,
    60_000,
  );
  if ((await dialogOf(local))?.message === CLONE_WARNING) {
    await answerDialog(local, 'Got It');
  }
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
      const expected = failing.includes(text)
        ? MESSAGE_INVALID
        : PULL_REQUEST_MESSAGE_VALID;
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
          failing.includes(text) ? MESSAGE_INVALID : PULL_REQUEST_MESSAGE_VALID,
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

  it('F-0703 AC-5, AC-6 (c153-sign-in-part): by 7.E3 a segment the anonymous lookup does not resolve (abc, 0, -1, thirty digits, an unknown number) is looked up as typed, with no Authorization, and then asks the editor’s GitHub sign-in naming Dev Containers, with the window not reloaded and nothing in Docker; the failure after Cancel is the genuine client’s row', async () => {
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

  it('F-0703 AC-23 (c153-not-reloaded): while the lookup of a segment it cannot resolve waits on the GitHub sign-in, and after Cancel fails it, the window’s title, indicator and notifications are those from before Enter', async () => {
    const local = await startCommand();
    await waitFor(
      'the input box',
      async () => (await inputBoxOf(local)) !== undefined,
      60_000,
    );
    async function shown() {
      return {
        title: await windowTitle(local),
        indicator: await statusBarText(local, 'status.host'),
        notifications: await notifications(local),
      };
    }
    const before = await shown();
    const events = lifecycleOf(local);
    await typeInQuickPick(
      local,
      'https://github.com/octocat/Hello-World/pull/999999',
    );
    await pressEnter(local);
    await waitForDialog(local, 60_000);
    const pending = await shown();
    await answerDialog(local, 'Cancel');
    await waitFor(
      'the dialog to be gone',
      async () => (await dialogOf(local)) === undefined,
      30_000,
    );
    const failed = await shown();
    const reloads = lifecycleOf(local) - events;
    await closeWindow(local);
    deepStrictEqual([pending, failed, reloads], [before, before, 0]);
  });
});
