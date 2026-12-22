import {activeWindowName} from './display.ts';
import {allRows} from './palette-rows.ts';
import {startInWindow, terminalFacts, windowEvents} from './harness.ts';
import {
  chooseQuickPickRow,
  focusForPalette,
  moveQuickPickFocus,
  pageFocusFacts,
  pressEscape,
  quickPickOf,
  typeInQuickPick,
  waitForQuickPick,
} from './renderer.ts';

/** How long the palette's list must read the same, in milliseconds, before it counts as settled. */
const SETTLE_MILLISECONDS = 600;

/** How often the pages' quick input and focus are read while a palette is awaited, in milliseconds. */
const SAMPLE_INTERVAL_MILLISECONDS = 250;

/** How many reads at most, so that the trail of a palette that does not show covers about 3 s. */
const SAMPLE_COUNT = 12;

/**
 * Reads the pages' quick input and focus every `SAMPLE_INTERVAL_MILLISECONDS` after `sent`, into `trail`, until
 * `state.shown` is set or `SAMPLE_COUNT` reads are made, so that a palette that shows and goes can be told from one that
 * never shows. A palette that shows stops it: it costs at most the read in flight.
 */
async function sampleQuickInput(
  sent: number,
  trail: string[],
  state: {shown: boolean},
): Promise<void> {
  for (let reads = 0; reads < SAMPLE_COUNT; reads += 1) {
    await new Promise(resolve =>
      setTimeout(resolve, SAMPLE_INTERVAL_MILLISECONDS),
    );
    if (state.shown) {
      return;
    }
    const facts = await pageFocusFacts().catch((caught: unknown) => [
      String(caught),
    ]);
    trail.push(`@${String(Date.now() - sent)} ${facts.join(' | ')}`);
  }
}

/**
 * Opens the Command Palette of window `name` and waits for its list. When it does not show, the error says what the
 * pages' focus and quick input were and what the window's agent did with the command, so that a palette that has no
 * effect can be told from one that never got the command.
 */
async function showedPalette(name: string): Promise<void> {
  // A keyboard the window's terminal holds is in the workbench first, as a user clicking the editor would: a quick
  // input does not open over a focused terminal (#2424).
  await focusForPalette(name);
  const sent = Date.now();
  const trail: string[] = [];
  const state = {shown: false};
  await startInWindow(name, 'workbench.action.showCommands');
  const sampling = sampleQuickInput(sent, trail, state);
  try {
    await waitForQuickPick(name, 30_000);
    state.shown = true;
  } catch (caught) {
    await sampling;
    // The pages and the events come first: asking for the terminals focuses and clears one, and adds events of its own.
    const pages = await pageFocusFacts().catch((reading: unknown) => [
      `unreadable: ${String(reading)}`,
    ]);
    const events = windowEvents(name)
      .slice(-14)
      .map(
        entry =>
          `${entry.event}${entry.id === undefined ? '' : `#${entry.id.slice(-4)}`}${entry.terminal === undefined ? '' : `:${String(entry.terminal)}`}@${String(entry.time - sent)}`,
      );
    // A window that does not answer must not replace the palette's own error.
    const terminals = await terminalFacts(name).catch(() => undefined);
    // The taker of the focus is a window the pages' states cannot see: the display's active window says who it is.
    const displayWindowName = await activeWindowName().catch(
      (reading: unknown) => String(reading),
    );
    throw new Error(
      `${String(caught)}; pages ${JSON.stringify(pages)}, the display's active window ${JSON.stringify(displayWindowName)}; the quick input and focus in the first seconds (ms from the command) ${JSON.stringify(trail)}; terminals ${JSON.stringify(terminals?.terminals ?? '(unreadable)')}, active ${JSON.stringify(terminals?.active ?? '(unreadable)')}; the agent's events, with the terminals it saw open or become active (ms from the command, which was sent at 0) ${JSON.stringify(events)}`,
      {cause: caught},
    );
  }
}

/** The labels of the items that the command palette of window `name` lists for `text`, once its list has settled, whose launch has the palette's history of run commands switched off (`PALETTE_HISTORY_OFF` in `tools/acceptance-launches.ts`), so a row that reads the order of the list finds the alphabetical one. */
export async function paletteItems(
  name: string,
  text: string,
): Promise<string[]> {
  await showedPalette(name);
  await typeInQuickPick(name, `>${text}`);
  let items: string[] = [];
  for (let reads = 0; reads < 40; reads += 1) {
    await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
    const next = (await quickPickOf(name))?.items ?? [];
    if (reads > 0 && next.join('\n') === items.join('\n')) {
      break;
    }
    items = next;
  }
  const rows = await allPaletteRows(name);
  await pressEscape(name);
  return rows;
}

/**
 * The rows of the palette's list once it has settled: the list draws only the rows that fit the window, so the rows
 * below the first draw are reached by moving the focus (an ArrowUp from the first row goes to the last), as `allRows`
 * does.
 */
async function allPaletteRows(name: string): Promise<string[]> {
  return allRows({
    read: async () => {
      await new Promise(resolve => setTimeout(resolve, SETTLE_MILLISECONDS));
      return (await quickPickOf(name))?.items ?? [];
    },
    down: async count => {
      for (let step = 0; step < count; step += 1) {
        await moveQuickPickFocus(name, 'ArrowDown');
      }
    },
    moveUp: () => moveQuickPickFocus(name, 'ArrowUp'),
  });
}

/** Runs the command of the Command Palette whose title is exactly `title` in window `name`, not the first match. */
export async function runFromPalette(
  name: string,
  title: string,
): Promise<void> {
  await showedPalette(name);
  await typeInQuickPick(name, `>${title}`);
  await new Promise(resolve => setTimeout(resolve, 1000));
  await chooseQuickPickRow(name, title);
}
