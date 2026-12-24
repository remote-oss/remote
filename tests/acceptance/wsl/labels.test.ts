/**
 * @fileoverview The labels of WSL windows (F-6205 AC-2, AC-3, AC-4, AC-13, F-6203 AC-24, F-6701 AC-28, card #2388): the
 * remote indicator and its hover, the formatters core caches for every listed distro, and the Open Recent entry of a
 * folder in a distro.
 */

import {deepStrictEqual} from 'node:assert';
import {listedDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {startInWindow, waitFor, windowState} from '../windows/harness.ts';
import {openAddress} from '../windows/explorer-folders.ts';
import {cachedLabelFormatters} from '../windows/global-state.ts';
import {
  allQuickPickRows,
  pressEscape,
  statusItem,
} from '../windows/renderer.ts';
import {CONNECT_MILLISECONDS, pickedInto} from './picker-support.ts';
import {
  closedQuietly,
  distros,
  indicatorFor,
  indicatorOf,
  inDistro,
} from './wsl-windows-support.ts';

/** The command that opens a window on a distro the user picks. */
const CONNECT_NEW_WINDOW = 'remote-wsl.connectUsingDistroInNewWindow';

/** The text and the hover of the remote indicator of window `name`. */
async function indicatorReading(
  name: string,
): Promise<{text: string; hover: string}> {
  const {text, hover} = await statusItem(name, 'status.host');
  return {text, hover};
}

describe('the labels of WSL windows (card #2388, F-6205, F-6203)', function () {
  this.timeout(900_000);

  it('F-6205 AC-2, AC-3, F-6701 AC-28 (w31-indicator): a window connected to a WSL 2 distro reads "WSL: <distro>" with no host part, and its hover reads "Running in <distro> (WSL 2)"', async () => {
    const {ubuntu2} = distros();
    const opened = await pickedInto('local', CONNECT_NEW_WINDOW, ubuntu2);
    try {
      const reading = await indicatorReading(opened);
      deepStrictEqual(
        [
          reading.text.includes(indicatorFor(ubuntu2)),
          reading.text.includes('@'),
          reading.hover,
        ],
        [true, false, `Running in ${ubuntu2} (WSL 2)`],
      );
    } finally {
      await closedQuietly(opened);
    }
  });

  it('F-6205 AC-4 (w31-wsl1): a window connected to a WSL 1 distro reads "WSL: <distro>" as for WSL 2, and its hover reads "Running in <distro> (WSL 1)"', async () => {
    const {ubuntu1} = distros();
    const opened = await pickedInto('local', CONNECT_NEW_WINDOW, ubuntu1);
    try {
      const reading = await indicatorReading(opened);
      deepStrictEqual(
        [reading.text.includes(indicatorFor(ubuntu1)), reading.hover],
        [true, `Running in ${ubuntu1} (WSL 1)`],
      );
    } finally {
      await closedQuietly(opened);
    }
  });

  it('F-6205 AC-13 (w31-all-distros): as ruling-2384-no-priority has it, once a window has connected, the profile caches a formatter for every distro WSL lists, with the label, the separator, the tildify flag, the suffix and the tooltip by the distro’s version (a priority is not sent)', async () => {
    const {ubuntu2} = distros();
    const listed = listedDistros(
      wslText(runCommand('wsl.exe', ['-l', '-v']).stdout),
    );
    const opened = await pickedInto('local', CONNECT_NEW_WINDOW, ubuntu2);
    await closedQuietly(opened);
    await waitFor(
      'the cached formatters of every listed distro',
      () => {
        const cached = cachedLabelFormatters().map(each => each.authority);
        return Promise.resolve(
          listed.every(distro => cached.includes(`wsl+${distro.name}`)),
        );
      },
      60_000,
    );
    const cached = cachedLabelFormatters();
    function plain(text: string | undefined): string | undefined {
      return text?.replaceAll('\\', '');
    }
    deepStrictEqual(
      listed.map(distro => {
        const formatting = cached.find(
          each => each.authority === `wsl+${distro.name}`,
        )?.formatting;
        return [
          formatting?.label,
          formatting?.separator,
          formatting?.tildify,
          plain(formatting?.workspaceSuffix),
          plain(formatting?.workspaceTooltip),
        ];
      }),
      listed.map(distro => [
        '${path}',
        '/',
        true,
        `WSL: ${distro.name}`,
        `Running in ${distro.name} (WSL ${distro.version})`,
      ]),
    );
  });

  it('F-6203 AC-24 (w31-recent-label): a folder opened in a WSL window is listed by File: Open Recent as "<folder name> [WSL: <distro>]" with the tildified parent as description', async () => {
    const {ubuntu2, user} = distros();
    const folder = `/home/${user}/f6203/proj`;
    inDistro(ubuntu2, 'mkdir', '-p', folder);
    const window = 'proj';
    try {
      await openAddress(`vscode-remote://wsl+${ubuntu2}${folder}`, window);
      await waitFor(
        `window ${window} to connect to ${ubuntu2}`,
        async () =>
          (await windowState(window)).remoteName === 'wsl' &&
          (await indicatorOf(window)).includes(indicatorFor(ubuntu2)),
        CONNECT_MILLISECONDS,
      );
      await startInWindow(window, 'workbench.action.openRecent');
      const label = `proj [WSL: ${ubuntu2}]`;
      let entry: {label: string; description: string} | undefined;
      await waitFor(
        'the recent entry of the folder',
        async () => {
          entry = (await allQuickPickRows(window)).find(
            each => each.label === label,
          );
          return entry !== undefined;
        },
        30_000,
      );
      await pressEscape(window);
      deepStrictEqual([entry?.label, entry?.description], [label, '~/f6203']);
    } finally {
      await closedQuietly(window);
    }
  });
});
