import {inWindow, waitFor, wslTerminalText} from '../windows/harness.ts';
import {toastFacts} from '../windows/renderer.ts';

/** The unknown-distro notices window `label` shows, with their button counts, once one is there; none when none comes, for the row's comparison to hold. */
export async function unknownNotices(
  label: string,
): Promise<Array<{message: string; buttons: number}>> {
  let facts: Array<{message: string; buttons: number}> = [];
  await waitFor(
    `the unknown-distro notice in ${label}`,
    async () => {
      facts = (await toastFacts(label).catch(() => []))
        .filter(each => each.message.startsWith('Unknown distro'))
        .map(each => ({message: each.message, buttons: each.buttons.length}));
      return facts.length > 0;
    },
    120_000,
  ).catch(() => undefined);
  return facts;
}

/**
 * The WSL log of window `name`, as WSL: Show Log replays it into the terminal: the lines it adds to the launch's copy of the
 * terminal, since the log reaches the copy only once its terminal is shown.
 */
export async function wslLogOf(name: string): Promise<string[]> {
  const mark = wslTerminalText().length;
  await inWindow(name, 'remote-wsl.showLog').catch(() => undefined);
  await waitFor(
    `the WSL log of window ${name}`,
    () => Promise.resolve(wslTerminalText().length > mark),
    30_000,
  ).catch(() => undefined);
  return wslTerminalText()
    .slice(mark)
    .split('\r\n')
    .filter(line => line !== '');
}

/** What a read of window `label`'s folder through the distro ends in, tried for two minutes: `read`, or the last failure. */
export async function folderRead(label: string): Promise<string> {
  let read = 'never tried';
  await waitFor(
    `window ${label} to read its folder through the distro`,
    async () => {
      read = await inWindow(label, 'acceptance.agent.statFolder').then(
        () => 'read',
        (caught: unknown) =>
          caught instanceof Error ? caught.message : String(caught),
      );
      return read === 'read';
    },
    120_000,
  ).catch(() => undefined);
  return read;
}
