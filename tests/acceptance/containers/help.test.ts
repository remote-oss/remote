/**
 * @fileoverview The help commands of F-0105 (card containers-218): where each is offered, what it opens, and what it
 * leaves behind. The URLs are the package's own (R-31); the reference's are reference data only.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync, readdirSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  inWindow,
  isOpen,
  variable,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {
  connectedWindow,
  openFolderWindow,
  openWorkspaceWindow,
  removeContainers,
} from '../windows/folder-windows.ts';
import {
  answerDialog,
  dialogOf,
  issueReporterForm,
  issueReporterWindows,
  closeIssueReporter,
  notifications,
  focusWindow,
  paletteRows,
  pressControlAlt,
  pressEscape,
  quickPickOf,
  type IssueReporterForm,
} from '../windows/renderer.ts';
import {runFromPalette} from '../windows/palette.ts';
import {bindKeys, userFilesText} from '../windows/key-bindings.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';
import {readStateDatabase} from '../windows/state-database.ts';
import {dockerObjects} from './resolve-support.ts';

/** The addresses the commands open, the package's own. */
const ADDRESSES = {
  documentation:
    'https://github.com/remote-oss/remote/tree/main/docs/remote-containers',
  getStarted:
    'https://github.com/remote-oss/remote/blob/main/docs/remote-containers/README.md',
  feedback: 'https://github.com/remote-oss/remote/issues/new/choose',
};

/** The titles the commands hold in the palette, category first. */
const HELP = 'Dev Containers: Help';
const GET_STARTED = 'Dev Containers: Get Started with Dev Containers';
const REPORT = 'Dev Containers: Report Issue...';
const FEEDBACK = 'Dev Containers: Provide Feedback';

/** The title get-started's command holds without its category, as R-46's notice names it. */
const GET_STARTED_TITLE = 'Get Started with Dev Containers';

/** The text the issue reporter is prefilled with (S188). */
const ISSUE_BODY =
  'For bug reports please include the complete log output. (In the VS Code window: `F1` > `Dev Containers: Show Container Log`.)';

/** A folder of the run named `label`, with no files: a window that has a folder but nothing in it. */
function plainFolder(label: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return folder;
}

/** A `.code-workspace` file of the run named `label` listing `folders`. */
function workspaceFile(label: string, folders: readonly object[]): string {
  const file = path.join(
    variable('HARNESS_RUN_FOLDER'),
    `${label}.code-workspace`,
  );
  writeFileSync(file, JSON.stringify({folders}));
  return file;
}

/**
 * Waits for the link a command opens to reach the recording browser past `before` recorded addresses, answering
 * core's link-protection prompt when it shows: the prompt is core's, and the row reads the link it lets through. The
 * palette that ran the command closes after the link it opened is recorded, so the window is waited on until its
 * quick pick has closed: a pick mid-close is not a pick a command left open, and a row that reads the window's state
 * right after this reads a settled window.
 */
async function linkOpened(name: string, before: number): Promise<void> {
  await waitFor(
    'the link to be opened',
    async () => {
      const prompt = await dialogOf(name);
      if (prompt !== undefined) {
        await answerDialog(name, 'Open');
      }
      return openedUrls().length > before;
    },
    30_000,
  );
  await waitFor(
    `the quick pick of window ${name} to close`,
    async () => (await quickPickOf(name)) === undefined,
    30_000,
  );
}

/**
 * The keys of the profile's global state that name the extension, read between the editor's writes: the rows compare
 * the extension's own keys, so a core key that core creates on its own — `editorOverrideService.cache` on a fresh
 * profile — is not the extension's doing and cannot turn a row red.
 */
function globalStateKeys(): string[] {
  return readStateDatabase(
    path.join(variable('HARNESS_USER_DATA'), 'User/globalStorage/state.vscdb'),
    database =>
      (
        database
          .prepare(
            "SELECT key FROM ItemTable WHERE key LIKE '%remote-containers%'",
          )
          .all() as Array<{
          key: string;
        }>
      )
        .map(entry => entry.key)
        .sort(),
  );
}

/** Proves that a keybinding of the launch's `keybindings.json` is live in `name`: the key bound to the palette opens it. */
async function bindingsAreLive(name: string, probe: string): Promise<void> {
  await pressControlAlt(name, probe);
  await waitFor(
    `the Command Palette to open on the probe key in ${name}`,
    async () => (await quickPickOf(name)) !== undefined,
    15_000,
  );
  await pressEscape(name);
  await waitFor(
    `the Command Palette to close in ${name}`,
    async () => (await quickPickOf(name)) === undefined,
    15_000,
  );
}

describe('the help commands of Dev Containers (card containers-218)', function () {
  this.timeout(900_000);

  /** The keybindings the keybinding rows press, written for the rows as a whole: the editor applies the file when it is read, so it is put there before a row's window opens, and put back when the rows are done. */
  let unbind: (() => void) | undefined;
  before(() => {
    unbind = bindKeys([
      {key: 'ctrl+alt+q', command: 'workbench.action.showCommands'},
      {key: 'ctrl+alt+f', command: 'remote-containers.provideFeedback'},
      {key: 'ctrl+alt+s', command: 'remote-containers.getStarted'},
    ]);
  });
  after(() => {
    unbind?.();
  });

  it('F-0105 AC-1, AC-25 (c218-help): Help from the palette of a local window hands its documentation address to the system opener and changes no other UI of its own', async () => {
    installBrowser();
    const name = await openFolderWindow(plainFolder('c218-help'));
    try {
      await focusWindow(name);
      await runFromPalette(name, HELP);
      await linkOpened(name, 0);
      deepStrictEqual(
        {
          opened: openedUrls(),
          pick: (await quickPickOf(name)) !== undefined,
          dialog: (await dialogOf(name)) !== undefined,
          toasts: await notifications(name),
        },
        {
          opened: [ADDRESSES.documentation],
          pick: false,
          dialog: false,
          toasts: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-2 (c218-getstarted): Get Started from the palette of a local window hands its getting-started address to the system opener', async () => {
    installBrowser();
    const name = await openFolderWindow(plainFolder('c218-getstarted'));
    try {
      await focusWindow(name);
      await runFromPalette(name, GET_STARTED);
      await linkOpened(name, 0);
      deepStrictEqual(
        {
          opened: openedUrls(),
          pick: (await quickPickOf(name)) !== undefined,
          dialog: (await dialogOf(name)) !== undefined,
          toasts: await notifications(name),
        },
        {
          opened: [ADDRESSES.getStarted],
          pick: false,
          dialog: false,
          toasts: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-5 (c218-feedback-absent): in a local window the palette lists no Provide Feedback', async () => {
    const name = await openFolderWindow(plainFolder('c218-feedback-absent'));
    try {
      deepStrictEqual(
        (await paletteRows(name, 'Dev Containers: Provide Feedback')).includes(
          FEEDBACK,
        ),
        false,
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-6 (c218-report): Report Issue... opens the Issue Reporter for Dev Containers with its issue body, and no plain external URL', async () => {
    installBrowser();
    const name = await openFolderWindow(plainFolder('c218-report'));
    try {
      await runFromPalette(name, REPORT);
      await waitFor(
        'the Issue Reporter window',
        async () => (await issueReporterWindows()) === 1,
        60_000,
      );
      let form: IssueReporterForm | undefined;
      await waitFor(
        'the reporter form to name its extension',
        async () => {
          form = await issueReporterForm();
          return form.extension !== undefined;
        },
        30_000,
      );
      const settled = form;
      if (settled === undefined) {
        throw new Error('the reporter form named no extension');
      }
      deepStrictEqual(
        {
          opened: openedUrls(),
          source: settled.source,
          listed: settled.extensions.includes('Dev Containers'),
          extension: settled.extension,
          body: settled.body === undefined || settled.body === ISSUE_BODY,
        },
        {
          opened: [],
          // The launch's editor is VSCodium, and core's option names it as such.
          source: 'A VSCodium extension',
          listed: true,
          extension: 'Dev Containers',
          body: true,
        },
      );
    } finally {
      await closeIssueReporter().catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-10 (c218-repeat): Help hands its address to the opener again each time it runs, and leaves no setting, state key or file changed', async () => {
    installBrowser();
    const folder = plainFolder('c218-repeat');
    const name = await openFolderWindow(folder);
    try {
      const filesBefore = userFilesText();
      const stateBefore = globalStateKeys();
      await focusWindow(name);
      await runFromPalette(name, HELP);
      await linkOpened(name, 0);
      const first = openedUrls();
      await runFromPalette(name, HELP);
      await linkOpened(name, first.length);
      deepStrictEqual(
        {
          first,
          second: openedUrls(),
          files: userFilesText(),
          state: globalStateKeys(),
          folder: readdirSync(folder).sort(),
        },
        {
          first: [ADDRESSES.documentation],
          second: [ADDRESSES.documentation, ADDRESSES.documentation],
          files: filesBefore,
          state: stateBefore,
          folder: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-3, AC-4, AC-12, AC-22 (c218-container): in a dev-container window Get Started is absent from the palette, Provide Feedback is its sole match and hands its address to the opener, and Help and Report Issue... are listed', async () => {
    installBrowser();
    const {name, folder} = await connectedWindow('c218-container');
    try {
      const listing = {
        getStarted: (
          await paletteRows(name, 'Dev Containers: Get Started')
        ).includes(GET_STARTED),
        help: (await paletteRows(name, 'Dev Containers: Help')).includes(HELP),
        report: (
          await paletteRows(name, 'Dev Containers: Report Issue')
        ).includes(REPORT),
        feedback: await paletteRows(name, 'Dev Containers: Provide Feedback'),
      };
      await focusWindow(name);
      await runFromPalette(name, FEEDBACK);
      await linkOpened(name, 0);
      deepStrictEqual(
        {
          ...listing,
          opened: openedUrls(),
          pick: (await quickPickOf(name)) !== undefined,
          dialog: (await dialogOf(name)) !== undefined,
          toasts: await notifications(name),
        },
        {
          getStarted: false,
          help: true,
          report: true,
          feedback: [FEEDBACK],
          opened: [ADDRESSES.feedback],
          pick: false,
          dialog: false,
          toasts: [],
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });

  it('F-0105 AC-19 (c218-mixed): in a workspace mixing one disk root with a virtual root, Get Started is offered, the same as in a plain local window', async () => {
    const disk = plainFolder('c218-mixed');
    const name = await openWorkspaceWindow(
      workspaceFile('c218-mixed', [{path: disk}, {uri: 'memfs:/'}]),
    );
    try {
      deepStrictEqual(
        (await paletteRows(name, 'Dev Containers: Get Started')).includes(
          GET_STARTED,
        ),
        true,
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-20 (c218-keybinding-feedback): a keybinding with no `when` clause on the provide-feedback command id of a local window hands its address to the opener, and creates or changes no docker object, setting, state key or file', async () => {
    installBrowser();
    const name = await openFolderWindow(
      plainFolder('c218-keybinding-feedback'),
    );
    try {
      await focusWindow(name);
      await bindingsAreLive(name, 'q');
      const filesBefore = userFilesText();
      const stateBefore = globalStateKeys();
      const dockerBefore = await dockerObjects();
      await pressControlAlt(name, 'f');
      await linkOpened(name, 0);
      deepStrictEqual(
        {
          opened: openedUrls(),
          files: userFilesText(),
          state: globalStateKeys(),
          docker: await dockerObjects(),
          remoteName: (await windowState(name)).remoteName,
          open: isOpen(name),
        },
        {
          opened: [ADDRESSES.feedback],
          files: filesBefore,
          state: stateBefore,
          docker: dockerBefore,
          remoteName: null,
          open: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
    }
  });

  it('F-0105 AC-21 (c218-report-again): a still-open Issue Reporter window is not multiplied by another Report Issue...; closing it, the command opens a new one', async () => {
    const name = await openFolderWindow(plainFolder('c218-report-again'));
    try {
      await focusWindow(name);
      await runFromPalette(name, REPORT);
      await waitFor(
        'the Issue Reporter window',
        async () => (await issueReporterWindows()) === 1,
        60_000,
      );
      // The reporter window holds the display's focus; the command runs again by its id, which needs no focus, and returns while the first reporter is still open, so its outcome is awaited.
      await inWindow(name, 'remote-containers.reportIssue');
      await new Promise(resolve => setTimeout(resolve, 10_000));
      deepStrictEqual(
        {
          afterSecond: await issueReporterWindows(),
          afterTenSeconds: await issueReporterWindows(),
        },
        {afterSecond: 1, afterTenSeconds: 1},
      );
      await closeIssueReporter();
      await waitFor(
        'the Issue Reporter window to close',
        async () => (await issueReporterWindows()) === 0,
        30_000,
      );
      await focusWindow(name);
      await runFromPalette(name, REPORT);
      await waitFor(
        'the new Issue Reporter window',
        async () => (await issueReporterWindows()) === 1,
        60_000,
      );
    } finally {
      await closeIssueReporter().catch(() => undefined);
      await closeWindow(name).catch(() => undefined);
    }
  });

  it("F-0105 AC-23 (c218-keybinding-started): a keybinding with no `when` clause on the get-started command id of a dev-container window opens its address or R-46's notice, and creates or changes no container, image or volume, setting or state key", async () => {
    installBrowser();
    const {name, folder} = await connectedWindow('c218-keybinding-started');
    try {
      await focusWindow(name);
      await bindingsAreLive(name, 'q');
      const filesBefore = userFilesText();
      const stateBefore = globalStateKeys();
      const dockerBefore = await dockerObjects();
      await pressControlAlt(name, 's');
      await waitFor(
        'the press to show its effect',
        async () => {
          const prompt = await dialogOf(name);
          if (prompt !== undefined) {
            await answerDialog(name, 'Open');
          }
          return (
            openedUrls().length > 0 ||
            (await notifications(name)).some(toast =>
              toast.includes('is not possible in the current context'),
            )
          );
        },
        30_000,
      );
      const opened = openedUrls();
      const notices = (await notifications(name)).filter(toast =>
        toast.includes('is not possible in the current context'),
      );
      deepStrictEqual(
        {
          // The press shows the address, or core's notice that the command is not possible in the current context.
          shownTheAddressOrNotice:
            (opened.length === 1 &&
              opened[0] === ADDRESSES.getStarted &&
              notices.length === 0) ||
            (opened.length === 0 &&
              notices.length === 1 &&
              notices[0] ===
                `'${GET_STARTED_TITLE}' is not possible in the current context.`),
          files: userFilesText(),
          state: globalStateKeys(),
          docker: await dockerObjects(),
          remoteName: (await windowState(name)).remoteName,
          open: isOpen(name),
        },
        {
          shownTheAddressOrNotice: true,
          files: filesBefore,
          state: stateBefore,
          docker: dockerBefore,
          remoteName: 'dev-container',
          open: true,
        },
      );
    } finally {
      await closeWindow(name).catch(() => undefined);
      await removeContainers(folder);
    }
  });
});
