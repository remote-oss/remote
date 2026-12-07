import {deepStrictEqual} from 'node:assert';
import {statusNumberOf} from 'lib-ssh';
import {serverStartHint} from '../../src/diagnostics/server-start-hint.ts';

describe('the hint of a server start that failed (card #3878)', () => {
  const hint = serverStartHint(template => template);

  it('F-2409 AC-18: the status is ServerFailedToStart, number 17, with the classified error’s message, STR:S135 as its details, no mitigation and no resource', () => {
    deepStrictEqual(
      [
        hint.status,
        statusNumberOf(hint.status),
        hint.message,
        hint.details,
        hint.mitigations,
        hint.resources,
      ],
      [
        'ServerFailedToStart',
        17,
        'Error: ServerFailedToStart',
        {text: 'The VS Code Server failed to start'},
        [],
        [],
      ],
    );
  });
});
