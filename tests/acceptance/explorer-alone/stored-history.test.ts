/**
 * @fileoverview The stored folder history when Remote - SSH is absent (card coverage-122, F-5104 AC-32): a history
 * file the absent extension left on disk feeds no row of the view.
 */

import {deepStrictEqual} from 'node:assert';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {inWindow, variable} from '../windows/harness.ts';
import {titleAction, viewRows} from '../windows/renderer.ts';
import {VIEW} from '../windows/explorer-rows.ts';
import {HISTORY_FOLDER} from '../windows/stored-history.ts';

/** The launch's first window and the view it shows. */
const LOCAL = 'local';

describe('the stored folder history with Remote - SSH absent (card coverage-122, F-5104)', function () {
  this.timeout(120_000);

  it('F-5104 AC-32 (c2241-alone-history): with Remote - SSH absent and its history still stored, the view shows no folder row', async () => {
    const file = path.join(
      variable('HARNESS_USER_DATA'),
      ...HISTORY_FOLDER,
      `${randomUUID()}.json`,
    );
    mkdirSync(path.dirname(file), {recursive: true});
    const moment = Date.now();
    writeFileSync(
      file,
      JSON.stringify({
        events: [
          {
            host: 'harness',
            entry: {path: '/home/harness/c2241-alone', kind: 'folder'},
            kind: 'opened',
            time: moment,
          },
          {
            host: 'harness',
            entry: {
              path: '/home/harness/c2241-alone.code-workspace',
              kind: 'workspace',
            },
            kind: 'opened',
            time: moment + 1,
          },
        ],
      }),
    );
    try {
      await inWindow(LOCAL, 'workbench.view.remote');
      await titleAction(LOCAL, VIEW, 'Refresh');
      await new Promise(resolve => setTimeout(resolve, 2_000));
      const labels = ((await viewRows(LOCAL, VIEW)) ?? []).map(
        entry => entry.label,
      );
      deepStrictEqual(
        {
          sshRow: labels.includes('SSH'),
          folder: labels.includes('c2241-alone'),
          workspace: labels.includes('c2241-alone (Workspace)'),
          stored: existsSync(file),
        },
        {sshRow: false, folder: false, workspace: false, stored: true},
      );
    } finally {
      rmSync(file, {force: true});
    }
  });
});
