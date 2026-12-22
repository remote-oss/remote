import {deepStrictEqual} from 'node:assert';
import {
  commandsOf,
  containersLog,
  inWindow,
  waitFor,
} from '../windows/harness.ts';
import {
  ADD_ITEM,
  indicatorMenu,
  withWindow,
} from '../windows/authoring-support.ts';
import {
  noticesOnceSettled,
  paletteRows,
  pressEscape,
  quickPickOf,
  rememberPage,
} from '../windows/renderer.ts';

/** What the rows of the two commands of F-0707 say; the entry that clones a repository in a container volume is another feature's and is offered. */
const CONTINUE_ROW = 'Continue Working in Container Volume';

/** What core's placeholder of the Continue Working On pick begins with. */
const PICK_PLACEHOLDER =
  'Select a development environment to continue working on ';

/** The two commands of F-0707, which are registered and offered nowhere. */
const COMMANDS = [
  'remote-containers.openRepositoryFromGitWithEditSession',
  'remote-containers.openRepositoryFromRemoteHubWithEditSession',
];

describe('the edit-session entries are dormant (card containers-156)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  it('F-0707 AC-1, AC-3, AC-6, AC-8 (c156-dormant): the palette and the indicator menu are filled with this extension’s own entries, and yet the two commands are registered and found nowhere; no row says Continue Working in Container Volume in the palette or the remote indicator menu, and the window shows no notification and writes no log line about them', async () => {
    await withWindow('c156-dormant', {}, async window => {
      const before = containersLog().length;
      const indicator = await indicatorMenu(window);
      const registered = (
        await commandsOf(window, 'remote-containers.openRepositoryFrom')
      ).sort();
      const palette = await paletteRows(
        window,
        'Dev Containers: Clone Repository in a Container Volume',
      );
      const continuing = await paletteRows(window, CONTINUE_ROW);
      const ownPalette = await paletteRows(
        window,
        'Add Dev Container Configuration',
      );
      deepStrictEqual(
        {
          filled: [
            ownPalette.includes(`Dev Containers: ${ADD_ITEM}`),
            indicator.includes(ADD_ITEM),
          ],
          registered,
          palette: palette.filter(entry => entry.includes(CONTINUE_ROW)),
          continuing: continuing.filter(entry => entry.includes(CONTINUE_ROW)),
          indicator: indicator.filter(entry => entry.includes(CONTINUE_ROW)),
          notices: await noticesOnceSettled(window),
          lines: containersLog()
            .slice(before)
            .filter(text => /edit.?session|Container Volume/i.test(text)),
        },
        {
          filled: [true, true],
          registered: COMMANDS,
          palette: [],
          continuing: [],
          indicator: [],
          notices: [],
          lines: [],
        },
      );
    });
  });

  it('F-0707 AC-8 (c156-key-true): with remoteHub:hasVirtualFolders set true from outside, no Continue Working in Container Volume entry shows in the indicator menu or the palette, nor in the Continue Working On pick in an editor where it opens (BR-8)', async () => {
    await withWindow('c156-key-true', {}, async window => {
      try {
        await inWindow(
          window,
          'setContext',
          'remoteHub:hasVirtualFolders',
          true,
        );
        const indicator = await indicatorMenu(window);
        const palette = await paletteRows(window, CONTINUE_ROW);
        // The palette the last read left may still be closing: the pick is read only once no quick input is open, so that its rows are the pick's.
        await waitFor(
          'the quick input to close',
          async () => (await quickPickOf(window)) === undefined,
          10_000,
        );
        // The pick is told from any other quick input by the placeholder core gives it.
        void inWindow(
          window,
          '_workbench.editSessions.actions.continueEditSession',
        ).catch(() => undefined);
        let shown: Awaited<ReturnType<typeof quickPickOf>>;
        await waitFor(
          'the Continue Working On pick',
          async () => {
            shown = await quickPickOf(window).catch(() => undefined);
            return (shown?.placeholder ?? '').startsWith(PICK_PLACEHOLDER);
          },
          30_000,
        ).catch(() => undefined);
        const opened = (shown?.placeholder ?? '').startsWith(PICK_PLACEHOLDER);
        const pick = opened ? (shown?.items ?? []) : [];
        const registered = await commandsOf(
          window,
          '_workbench.editSessions.actions.continueEditSession',
        );
        // VSCodium has no Continue Working On pick, so the pick is asserted only where it opens, and the log says which it is.
        console.log(
          `c156-key-true: the pick opened: ${String(opened)}, its command registered: ${JSON.stringify(registered)}, its placeholder: ${JSON.stringify(shown?.placeholder)}, its rows: ${JSON.stringify(pick)}`,
        );
        if (opened) {
          await pressEscape(window);
        }
        deepStrictEqual(
          {
            pick: pick.filter(label =>
              /Continue Working in Container Volume|Clone Repository in a Container Volume/.test(
                label,
              ),
            ),
            indicator: indicator.filter(label => label.includes(CONTINUE_ROW)),
            palette: palette.filter(entry => entry.includes(CONTINUE_ROW)),
          },
          {pick: [], indicator: [], palette: []},
        );
      } finally {
        await inWindow(
          window,
          'setContext',
          'remoteHub:hasVirtualFolders',
          false,
        ).catch(() => undefined);
      }
    });
  });
});
