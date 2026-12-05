/**
 * @fileoverview The history the stand-in companion answers with, as the view renders it (card coverage-122, F-5104
 * AC-26 and AC-27): a stored key that names a configured alias exactly and one that differs from it only in case, and
 * the rows of the table of unusual paths beside a host whose 60 entries must all be listed. The stand-in answers the
 * history, so the rows hold what the real companion never sends; what the view then renders is the explorer's own.
 */

import {deepStrictEqual} from 'node:assert';
import {inWindow, setStandInModes, waitFor} from '../windows/harness.ts';
import {pageOf, rowTooltip, viewRows} from '../windows/renderer.ts';
import {dispatchAt, evaluateAt} from '../windows/page-protocol.ts';
import {VIEW} from '../windows/explorer-rows.ts';
import {folderRowsOf, foldersSettled} from '../windows/explorer-folders.ts';

/** The launch's first window and the view it shows. */
const LOCAL = 'local';

/** The interface version the explorer speaks, which the stand-in's answers carry. */
const VERSION = {major: 1, minor: 0};

/** The host of the table row, and the host of the 60-entry row: one host each, so the two reads stay apart. */
const TABLE_HOST = 'c122-table-host';
const SIXTY_HOST = 'c122-sixty-host';

// The twelve entries of the table, in the order the row seeds them: each a path, the label and the description the
// table gives it.
const TABLE: ReadonlyArray<
  readonly [path: string, label: string, description: string]
> = [
  ['/', '', '/'],
  ['/tmp/trailing/', '', '/tmp/trailing/'],
  ['', '', '/'],
  ['~/tilde', 'tilde', '/~/tilde'],
  ['C:\\Users\\x\\proj', 'proj', 'c:\\Users\\x\\proj'],
  ['c:/Users/x/fwd', 'fwd', 'c:/Users/x/fwd'],
  ['/srv/ünïcødé/Ω', 'Ω', '/srv/ünïcødé/Ω'],
  ['/home/x/with space', 'with space', '/home/x/with space'],
  ['/srv/proj.code-workspace', 'proj (Workspace)', '/srv/proj.code-workspace'],
  ['/w/UP.CODE-WORKSPACE', 'UP.CODE-WORKSPACE', '/w/UP.CODE-WORKSPACE'],
  [
    '/w/Mixed.Code-Workspace',
    'Mixed.Code-Workspace',
    '/w/Mixed.Code-Workspace',
  ],
  ['/w/.code-workspace', '.code-workspace', '/w/.code-workspace'],
];

/** The 60 paths of the second host, in the order the row seeds them. */
const SIXTY: string[] = [];
for (let position = 0; position < 60; position += 1) {
  SIXTY.push(`/srv/sixty/${String(position).padStart(2, '0')}`);
}

/** The rows the pane of the view shows, with the index the list gives each: the virtualised list's own numbering. */
interface DrawnRow {
  index: string;
  level: number;
  label: string;
  description: string;
}

/** Reads the rows of the view in window `name`, as the list draws them: their index, level, label and description. */
async function drawnRows(name: string): Promise<DrawnRow[]> {
  const page = await pageOf(name);
  return (
    (await evaluateAt<DrawnRow[] | null>(
      page,
      name,
      `(() => {
        const pane = [...document.querySelectorAll('.pane')].find(pane => pane.querySelector('.pane-header .title')?.textContent === ${JSON.stringify(VIEW)});
        return [...(pane?.querySelectorAll('[role="treeitem"]') ?? [])].map(entry => ({
          index: entry.getAttribute('data-index') ?? '',
          level: Number(entry.getAttribute('aria-level') ?? '0'),
          label: entry.querySelector('.label-name')?.textContent ?? '',
          description: entry.querySelector('.label-description')?.textContent ?? '',
        }));
      })()`,
    )) ?? []
  );
}

/**
 * The tooltip the editor draws for the row at `data-index` `index` of the view of window `name`, read while the mouse
 * rests on the row; the mouse is moved away again and the hover is given time to clear. The exported reader keys a row
 * by its label, and three rows of the table share the empty label, so this one keys by the row's own index.
 */
async function rowTooltipAt(name: string, index: string): Promise<string> {
  const page = await pageOf(name);
  const point = await (async () => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const found = await evaluateAt<{x: number; y: number} | null>(
        page,
        name,
        `(() => {
          const pane = [...document.querySelectorAll('.pane')].find(pane => pane.querySelector('.pane-header .title')?.textContent === ${JSON.stringify(VIEW)});
          const row = [...(pane?.querySelectorAll('[role="treeitem"]') ?? [])].find(entry => entry.getAttribute('data-index') === ${JSON.stringify(index)});
          if (row === undefined) {
            return null;
          }
          const box = row.getBoundingClientRect();
          return {x: box.x + box.width / 2, y: box.y + box.height / 2};
        })()`,
      );
      if (found !== null) {
        return found;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `the row at index ${index} of ${VIEW} in window ${name} never drew`,
        );
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  })();
  await dispatchAt(page, name, [
    {
      method: 'Input.dispatchMouseEvent',
      params: {type: 'mouseMoved', ...point},
    },
  ]);
  await new Promise(resolve => setTimeout(resolve, 300));
  const deadline = Date.now() + 4_000;
  let text = '';
  while (text === '' && Date.now() < deadline) {
    text = await evaluateAt<string>(
      page,
      name,
      "document.querySelector('.monaco-hover .monaco-hover-content')?.textContent ?? ''",
    );
    if (text === '') {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }
  // The mouse leaves the row and the hover is given time to clear, so the next hover starts clean.
  await dispatchAt(page, name, [
    {
      method: 'Input.dispatchMouseEvent',
      params: {type: 'mouseMoved', x: 1, y: 1},
    },
  ]);
  const cleared = Date.now() + 2_000;
  while (Date.now() < cleared) {
    const left = await evaluateAt<string>(
      page,
      name,
      "document.querySelector('.monaco-hover .monaco-hover-content')?.textContent ?? ''",
    );
    if (left === '') {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return text;
}

describe('the history the stand-in answers with, as the view renders it (card coverage-122, F-5104)', function () {
  this.timeout(300_000);

  it('F-5104 AC-26 (c122-alias-match): a stored key stands only under the alias it names exactly, and a key that differs from one only in case stands nowhere', async () => {
    setStandInModes({
      'remote-internal.getConfiguredHostnames': {
        answer: {
          interfaceVersion: VERSION,
          hostnames: ['alias-one', 'alias-two'],
        },
      },
      'remote-internal.getSshFoldersHistory': {
        answer: {
          interfaceVersion: VERSION,
          hosts: [
            {
              hostKey: 'alias-two',
              entries: [{path: '/srv/alias-two/only', kind: 'folder'}],
            },
            {
              hostKey: 'C122-ALIAS-ONE',
              entries: [
                {path: '/srv/case-key/one', kind: 'folder'},
                {path: '/srv/case-key/two', kind: 'folder'},
              ],
            },
          ],
        },
      },
    });
    await inWindow(LOCAL, 'remoteTargets.focus');
    await inWindow(LOCAL, 'remote-explorer.refresh');
    await waitFor(
      'the two alias rows of the SSH group',
      async () =>
        ((await viewRows(LOCAL, VIEW)) ?? []).filter(entry => entry.level === 2)
          .length === 2,
      60_000,
    );
    // The host rows are exactly the two configured aliases, in the answer's order: the case-differing key names no row.
    const hosts = ((await viewRows(LOCAL, VIEW)) ?? [])
      .filter(entry => entry.level === 2)
      .map(entry => entry.label);
    // The entries stand only under the second alias's row and nowhere else; the case-differing key's entries stand
    // nowhere: no host row shows them.
    const shown = await Promise.all(
      hosts.map(async host =>
        (await folderRowsOf(LOCAL, host)).map(entry => entry.description),
      ),
    );
    const caseKeyShown = shown
      .flat()
      .filter(description => description.startsWith('/srv/case-key/'));
    deepStrictEqual(
      {hosts, aliasOneRows: shown[0], aliasTwoRows: shown[1], caseKeyShown},
      {
        hosts: ['alias-one', 'alias-two'],
        aliasOneRows: [],
        aliasTwoRows: ['/srv/alias-two/only'],
        caseKeyShown: [],
      },
    );
  });

  it('F-5104 AC-27 (c122-table): the twelve rows of the table show its labels, descriptions and tooltips, and 60 entries under one host are all listed', async () => {
    setStandInModes({
      'remote-internal.getConfiguredHostnames': {
        answer: {interfaceVersion: VERSION, hostnames: [TABLE_HOST]},
      },
      'remote-internal.getSshFoldersHistory': {
        answer: {
          interfaceVersion: VERSION,
          hosts: [
            {
              hostKey: TABLE_HOST,
              entries: TABLE.map(([path]) => ({path, kind: 'folder'})),
            },
          ],
        },
      },
    });
    await inWindow(LOCAL, 'remoteTargets.focus');
    await inWindow(LOCAL, 'remote-explorer.refresh');
    await foldersSettled(
      LOCAL,
      TABLE_HOST,
      TABLE.map(([, , description]) => description),
    );
    // The drawn rows carry the table's labels and descriptions, in the seeded order.
    const entries = (await drawnRows(LOCAL)).filter(each => each.level === 3);
    const tableRows = entries.map(({label, description}) => [
      label,
      description,
    ]);
    // Every row's tooltip is the table's path on the host, read while the mouse rests on the row: the three rows that
    // share the empty label are keyed by the list's own index, the rest by their label.
    const tooltips: string[] = [];
    for (const [position, [, label]] of TABLE.entries()) {
      const drawn = entries[position];
      if (drawn === undefined) {
        throw new Error(
          `the view drew ${String(entries.length)} rows for ${String(TABLE.length)} table entries`,
        );
      }
      tooltips.push(
        label === ''
          ? await rowTooltipAt(LOCAL, drawn.index)
          : await rowTooltip(LOCAL, VIEW, label),
      );
    }
    // The second host lists all 60 of its entries, in the seeded order.
    setStandInModes({
      'remote-internal.getConfiguredHostnames': {
        answer: {interfaceVersion: VERSION, hostnames: [SIXTY_HOST]},
      },
      'remote-internal.getSshFoldersHistory': {
        answer: {
          interfaceVersion: VERSION,
          hosts: [
            {
              hostKey: SIXTY_HOST,
              entries: SIXTY.map(path => ({path, kind: 'folder'})),
            },
          ],
        },
      },
    });
    await inWindow(LOCAL, 'remote-explorer.refresh');
    await foldersSettled(LOCAL, SIXTY_HOST, SIXTY);
    const sixtyRows = (await folderRowsOf(LOCAL, SIXTY_HOST)).length;
    deepStrictEqual(
      {tableRows, tooltips, sixtyRows},
      {
        tableRows: TABLE.map(([, label, description]) => [label, description]),
        tooltips: TABLE.map(
          ([, , description]) => `'${description}' on ${TABLE_HOST}`,
        ),
        sixtyRows: 60,
      },
    );
  });
});
