/**
 * @fileoverview The Dev Containers log terminal of a local window (card #2093, F-0104): "Show Container Log" opens the
 * terminal "Dev Containers" focused, showing the activation's log from its first line; running it again makes no
 * second terminal.
 */

import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  containersLog,
  devContainerFolder,
  inWindow,
  isTrusted,
  terminalNames,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  notifications,
  terminalFocused,
  terminalText,
} from '../windows/renderer.ts';

/** The command of "Dev Containers: Show Container Log". */
const REVEAL = 'remote-containers.revealLogTerminal';

/** How the reopen notification of a folder with a configuration starts: the window shows it by itself, and the command is not what shows it. */
const REOPEN_OFFER = 'Folder contains a Dev Container configuration file.';

/** What the log terminal's first line says of the extension, whatever the version. */
const BANNER = /Dev Containers \S+ in /u;

describe('the Dev Containers log terminal (card #2093, F-0104)', function () {
  this.timeout(600_000);

  it('F-0104 AC-1, AC-3 (c186-reveal): Show Container Log in a trusted local window opens the terminal Dev Containers focused with the activation’s log from its first line and no notification, and running it again makes no second terminal', async () => {
    const window = await openFolderWindow(devContainerFolder('c186-reveal'));
    try {
      const trusted = await isTrusted(window);
      await inWindow(window, REVEAL);
      await waitFor(
        'the Dev Containers terminal focused',
        async () => await terminalFocused(window),
        30_000,
      ).catch(async (caught: unknown) => {
        throw new Error(
          `${String(caught)}; trusted ${String(trusted)}, terminals ${JSON.stringify(await terminalNames(window))}, the log's last lines ${JSON.stringify(containersLog().slice(-12))}`,
          {cause: caught},
        );
      });
      await waitFor(
        'the activation’s banner in the terminal',
        async () => BANNER.test(await terminalText(window)),
        60_000,
      );
      const first = {
        names: await terminalNames(window),
        focused: await terminalFocused(window),
        banner: BANNER.test(await terminalText(window)),
        notices: (await notifications(window)).filter(
          text => !text.startsWith(REOPEN_OFFER),
        ),
      };
      await inWindow(window, REVEAL);
      const second = {
        names: await terminalNames(window),
        focused: await terminalFocused(window),
      };
      deepStrictEqual(
        {trusted, first, second},
        {
          trusted: true,
          first: {
            names: ['Dev Containers'],
            focused: true,
            banner: true,
            notices: [],
          },
          second: {names: ['Dev Containers'], focused: true},
        },
      );
    } finally {
      await closeWindow(window).catch(() => undefined);
    }
  });
});
