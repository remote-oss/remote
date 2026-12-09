/**
 * @fileoverview F-0205's questions with a Docker engine reached over SSH (card #3605): the box that asks, and what the
 * window remembers of the answers. The engine is the run's SSH Docker host (`sshEngine`), whose `engine-pw` account
 * takes a password only.
 */

import {deepStrictEqual} from 'node:assert';
import {
  dockerWith,
  lists,
  refresh,
  sshClientEnvironment,
  sshEngine,
  type SshEngine,
} from '../windows/engine-fixture.ts';
import {runScopedName, waitFor} from '../windows/harness.ts';
import {
  answerInputBox,
  dialogOf,
  inputBoxOf,
  quickPickFacts,
  toastDetails,
} from '../windows/renderer.ts';

const PASSWORD = 'engine-password';

/** The account the box asks the password of. */
const USER = 'engine-pw';

describe('F-0205, the questions of an engine reached over SSH (card #3605)', function () {
  this.timeout(900_000);
  let engine: SshEngine;
  const context = runScopedName('c205-pw');

  before(async () => {
    engine = await sshEngine({password: PASSWORD});
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      context,
      '--docker',
      `host=${engine.address('engine-pw')}`,
    );
  });

  afterEach(async () => {
    await dockerWith({}, 'context', 'use', 'default').catch(() => undefined);
  });

  after(async () => {
    await dockerWith({}, 'context', 'rm', '--force', context).catch(
      () => undefined,
    );
    await engine.stop();
  });

  it('F-0205 AC-3, AC-4 (c205-password-box): with an ssh:// context whose account takes a password made current, a refresh opens an input box with the SSH client’s question, masked, and the right password lists the engine’s container with no further box', async () => {
    await dockerWith({}, 'context', 'use', context);
    await refresh('local');
    await waitFor(
      'the password box',
      async () => (await inputBoxOf('local')) !== undefined,
      60_000,
    );
    const shown = await inputBoxOf('local');
    const titleButtons = (await quickPickFacts('local'))?.titleButtons;
    await answerInputBox('local', PASSWORD);
    const listed = await lists(engine.marker);
    deepStrictEqual(
      {
        shown,
        titleButtons,
        listed,
        again: (await inputBoxOf('local')) !== undefined,
        dialog: (await dialogOf('local')) !== undefined,
        toasts: (await toastDetails('local')).length,
      },
      {
        shown: {
          placeholder: '',
          value: '',
          masked: true,
          title: '',
          message: `${USER}@127.0.0.1's password:  (Press 'Enter' to confirm or 'Escape' to cancel)`,
          items: 0,
        },
        titleButtons: [],
        listed: true,
        again: false,
        dialog: false,
        toasts: 0,
      },
    );
  });
});
