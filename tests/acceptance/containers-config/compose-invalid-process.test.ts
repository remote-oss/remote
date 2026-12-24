/**
 * @fileoverview F-0413 AC-57's process-environment case (card #5898): the launch's editor starts with
 * `COMPOSE_PROJECT_NAME` in its own environment, holding a name that is not valid, and the connect of a plain Compose
 * folder fails with the generic dialog and leaves nothing. Two launches run this file, one for each value.
 */

import {deepStrictEqual} from 'node:assert';
import {composeFolder} from '../windows/compose-support.ts';
import {failedConnectOf, GENERIC_DIALOG} from '../windows/compose-invalid.ts';

/** The values of the process variable the two launches give the editor. */
const INVALID_VALUES = ['F0413 Proc.Caps', 'F0413ProcCaps'];

describe('a Compose project name that is not valid in the editor’s environment (card #5898)', function () {
  this.timeout(900_000);

  it('F-0413 AC-57 (c5898-invalid-process): a process-level COMPOSE_PROJECT_NAME that is not valid fails the connect of a plain Compose folder with the generic dialog within a few seconds and creates no container, network or derived image', async () => {
    const folder = composeFolder({
      name: 'c5898-process',
      place: 'devcontainer',
    });
    deepStrictEqual(
      [
        INVALID_VALUES.includes(process.env.COMPOSE_PROJECT_NAME ?? ''),
        ...(await failedConnectOf(folder)),
      ],
      [true, GENERIC_DIALOG, false, [], false],
    );
  });
});
