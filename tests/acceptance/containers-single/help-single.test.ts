/**
 * @fileoverview The "Help and feedback" section with a single remote extension (card #3984): when this extension is the
 * only one whose `remoteHelp` the window accepts, a window with no remote connection opens the section's link rows
 * directly — the same three links and the same empty-description Issue Reporter as a dev-container window (F-0105 AC-15) —
 * because core shows its pick only when more than one contribution is accepted ([oss] remote.ts:343), and the row asserts
 * that precondition through the window's agent, so a window that accepted a second contributor goes red at the assert
 * (the launch with the real remote-ssh installed, whose mutation the card names). The criterion's Given puts the folder
 * window in Restricted Mode: the launch holds workspace trust on with core's startup prompt off, and the row reads
 * `vscode.workspace.isTrusted` through the window's agent as part of its precondition.
 */

import {deepStrictEqual} from 'node:assert';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  isTrusted,
  remoteHelpContributors,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {emptyLocalWindow} from '../windows/window-states.ts';
import {
  activateHelpPanelRow,
  closeIssueReporter,
  focusWindow,
  issueReporterForm,
  issueReporterWindows,
  type IssueReporterForm,
} from '../windows/renderer.ts';
import {
  helpLinksOf,
  rowOpened,
  sameUrl,
  sectionExpanded,
  sectionOf,
} from '../windows/help-section.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

/** The reimplementation's own links (the reference's `aka.ms` values are reference data, not asserted). */
const LINKS = helpLinksOf('remote-containers');

/** What the row checks of one window's Report Issue row. */
interface ReporterFacts {
  opened: string[];
  source: string;
  extension: string;
  emptyDescription: boolean;
}

/** The facts the row collects, by window kind. */
const facts: Record<'folder' | 'none', ReporterFacts> = {
  folder: {
    opened: [],
    source: '',
    extension: '',
    emptyDescription: false,
  },
  none: {
    opened: [],
    source: '',
    extension: '',
    emptyDescription: false,
  },
};

/** A folder of the run named `label`, with no files. */
function plainFolder(label: string): string {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), label);
  mkdirSync(folder, {recursive: true});
  return folder;
}

describe('the Help and feedback section with one remote extension (card #3984)', function () {
  this.timeout(900_000);

  it("F-0105 AC-15 (c218-single): in a plain local folder window in Restricted Mode and in a window with no folder, where this extension alone contributes remoteHelp, the section's three link rows each open the reimplementation's own link directly and its Report Issue row opens the Issue Reporter for Dev Containers with an empty description — the same as a dev-container window, because with nothing to choose between core's pick never shows", async () => {
    const kinds = [
      ['folder', () => openFolderWindow(plainFolder('c218-single-folder'))],
      ['none', emptyLocalWindow],
    ] as const;
    for (const [kind, open] of kinds) {
      const name = await open();
      try {
        await focusWindow(name);
        await sectionOf(name);
        await sectionExpanded(name);
        // The Given names the folder window's state — it is in Restricted Mode — so the window reads its workspace
        // untrusted; a window with no folder open is trusted by core's default.
        const trusted = await isTrusted(name);
        const expectedTrust = kind !== 'folder';
        if (trusted !== expectedTrust) {
          throw new Error(
            `the ${kind} window reads isTrusted ${String(trusted)}, not ${String(
              expectedTrust,
            )}`,
          );
        }
        // The precondition of the direct open: core shows its pick only when more than one contribution is
        // accepted, so this window must hold exactly one, this extension (the click's behavior, [oss] remote.ts:343).
        const contributors = await remoteHelpContributors(name);
        if (
          contributors.length !== 1 ||
          contributors[0] !== 'remote-oss.remote-containers'
        ) {
          throw new Error(
            `the ${kind} window accepted the remoteHelp contributions of ${JSON.stringify(
              contributors,
            )}, not this extension alone`,
          );
        }
        for (const [rowLabel, url] of [
          ['Get Started', LINKS.getStarted],
          ['Read Documentation', LINKS.documentation],
          ['Review Issues', LINKS.issues],
        ] as const) {
          installBrowser();
          const opened = await rowOpened(name, rowLabel);
          if (!sameUrl(opened, url)) {
            throw new Error(
              `the ${rowLabel} row of the ${kind} window opened ${opened}, not ${url}`,
            );
          }
        }
        // The Report Issue row opens the Issue Reporter preset to Dev Containers, with no description of its own.
        installBrowser();
        await activateHelpPanelRow(name, 'Report Issue');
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
        facts[kind] = {
          opened: openedUrls(),
          source: settled.source,
          extension: settled.extension ?? '',
          emptyDescription: settled.body === undefined || settled.body === '',
        };
      } finally {
        await closeIssueReporter().catch(() => undefined);
        await closeWindow(name).catch(() => undefined);
      }
    }
    deepStrictEqual(facts, {
      folder: {
        opened: [],
        source: 'A VSCodium extension',
        extension: 'Dev Containers',
        emptyDescription: true,
      },
      none: {
        opened: [],
        source: 'A VSCodium extension',
        extension: 'Dev Containers',
        emptyDescription: true,
      },
    });
  });
});
