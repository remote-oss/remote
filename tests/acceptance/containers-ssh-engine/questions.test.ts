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
import {VIEW} from '../windows/dev-containers-view.ts';
import {runScopedName, waitFor} from '../windows/harness.ts';
import {passphrase} from '../windows/key-windows.ts';
import {
  answerInputBox,
  dialogOf,
  inputBoxOf,
  pressEscape,
  quickPickFacts,
  toastDetails,
  welcomeText,
} from '../windows/renderer.ts';

const PASSWORD = 'engine-password';

/** The account the box asks the password of. */
const USER = 'engine-pw';

/** The words of the welcome content of a listing that failed, and of the one that asks for SSH credentials. */
const GENERIC_WELCOME = 'installing Docker';
const CREDENTIALS_WELCOME = 'to provide SSH credentials';

/** Waits for the box the SSH client's question opens, and gives what it shows. */
async function boxOpened(): Promise<
  NonNullable<Awaited<ReturnType<typeof inputBoxOf>>>
> {
  await waitFor(
    'the SSH question’s box',
    async () => (await inputBoxOf('local')) !== undefined,
    60_000,
  );
  const shown = await inputBoxOf('local');
  if (shown === undefined) {
    throw new Error('the box closed before it was read');
  }
  return shown;
}

/** Waits until no box of the SSH client's question is open. */
async function boxGone(): Promise<void> {
  await waitFor(
    'the SSH question’s box to close',
    async () => (await inputBoxOf('local')) === undefined,
    60_000,
  );
}

/** Waits until the view's welcome content holds `words`, with no refresh of its own. */
async function welcomeHolds(
  words: string,
  milliseconds = 60_000,
): Promise<void> {
  await waitFor(
    `the view's welcome content to hold ${words}`,
    async () => ((await welcomeText('local', VIEW)) ?? '').includes(words),
    milliseconds,
  );
}

/** What of this feature is on the screen besides the view: an input box, a dialog, notifications. */
async function surface(): Promise<{
  inputBox: boolean;
  dialog: boolean;
  toasts: number;
}> {
  return {
    inputBox: (await inputBoxOf('local')) !== undefined,
    dialog: (await dialogOf('local')) !== undefined,
    toasts: (await toastDetails('local')).length,
  };
}

describe('F-0205, the questions of an engine reached over SSH (card #3605)', function () {
  this.timeout(900_000);
  /** The engine the answered questions are asked of, and the one whose question is declined: the window remembers an answer per engine. */
  let engine: SshEngine;
  let declining: SshEngine;
  let emptied: SshEngine;
  let escaped: SshEngine;
  const context = runScopedName('c205-pw');
  const passphraseContext = runScopedName('c205-enc');
  const keyContext = runScopedName('c205-key');
  const wrongContext = runScopedName('c205-pw2');
  const decliningContext = runScopedName('c205-pw-declined');
  const emptyContext = runScopedName('c205-pw-empty');
  const escapeContext = runScopedName('c205-enc-escaped');

  before(async () => {
    engine = await sshEngine({password: PASSWORD});
    declining = await sshEngine({password: PASSWORD});
    emptied = await sshEngine({password: PASSWORD});
    escaped = await sshEngine({password: PASSWORD});
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      context,
      '--docker',
      `host=${engine.address('engine-pw')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      passphraseContext,
      '--docker',
      `host=${engine.address('engine-enc')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      wrongContext,
      '--docker',
      `host=${engine.address('engine-pw2')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      decliningContext,
      '--docker',
      `host=${declining.address('engine-pw')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      emptyContext,
      '--docker',
      `host=${emptied.address('engine-pw')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      escapeContext,
      '--docker',
      `host=${escaped.address('engine-enc')}`,
    );
    await dockerWith(
      sshClientEnvironment(),
      'context',
      'create',
      keyContext,
      '--docker',
      `host=${engine.address('engine')}`,
    );
  });

  afterEach(async () => {
    await dockerWith({}, 'context', 'use', 'default').catch(() => undefined);
  });

  after(async () => {
    await dockerWith(
      {},
      'context',
      'rm',
      '--force',
      context,
      passphraseContext,
      keyContext,
      wrongContext,
      decliningContext,
      emptyContext,
      escapeContext,
    ).catch(() => undefined);
    await escaped.stop();
    await emptied.stop();
    await declining.stop();
    await engine.stop();
  });

  it('F-0205 AC-3, AC-4 (c205-password-box): with an ssh:// context whose account takes a password made current, a refresh opens an input box with the SSH client’s question, masked, and the right password lists the engine’s container with no further box', async () => {
    await dockerWith({}, 'context', 'use', context);
    const refreshed = refresh('local');
    await waitFor(
      'the password box',
      async () => (await inputBoxOf('local')) !== undefined,
      60_000,
    );
    const shown = await inputBoxOf('local');
    const titleButtons = (await quickPickFacts('local'))?.titleButtons;
    await answerInputBox('local', PASSWORD);
    await refreshed;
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

  it('F-0205 AC-5 (c205-passphrase-box): with an ssh:// context whose only identity is an encrypted key made current, a refresh opens a masked box with the SSH client’s passphrase question, and the right passphrase lists the engine’s container with no further box', async () => {
    await dockerWith({}, 'context', 'use', passphraseContext);
    const refreshed = refresh('local');
    const shown = await boxOpened();
    await answerInputBox('local', passphrase());
    await refreshed;
    const listed = await lists(engine.marker);
    deepStrictEqual(
      {
        masked: shown.masked,
        question:
          /^Enter passphrase for key '.*id_passphrase': {2}\(Press 'Enter' to confirm or 'Escape' to cancel\)$/u.test(
            shown.message,
          ),
        listed,
        ...(await surface()),
      },
      {
        masked: true,
        question: true,
        listed: true,
        inputBox: false,
        dialog: false,
        toasts: 0,
      },
    );
  });

  it('F-0205 AC-11 (c205-wrong-passive): a wrong password answered in the box opens no second box, and the view shows the welcome content of a listing that failed, with no dialog or notification', async () => {
    await dockerWith({}, 'context', 'use', wrongContext);
    const refreshed = refresh('local');
    await boxOpened();
    await answerInputBox('local', 'not-the-password');
    await refreshed;
    await boxGone();
    await welcomeHolds(GENERIC_WELCOME);
    deepStrictEqual(await surface(), {
      inputBox: false,
      dialog: false,
      toasts: 0,
    });
  });

  it('F-0205 AC-11 (c205-empty-passive): an empty password answered in the box opens no second box, and the view shows the welcome content of a listing that failed, with no dialog or notification', async () => {
    await dockerWith({}, 'context', 'use', emptyContext);
    const refreshed = refresh('local');
    await boxOpened();
    await answerInputBox('local', '');
    await refreshed;
    await boxGone();
    await welcomeHolds(GENERIC_WELCOME);
    deepStrictEqual(await surface(), {
      inputBox: false,
      dialog: false,
      toasts: 0,
    });
  });

  it('F-0205 AC-19 (c205-passphrase-escape): Escape on the passphrase box shows the welcome content of a listing that failed, with no dialog or notification', async () => {
    await dockerWith({}, 'context', 'use', escapeContext);
    const refreshed = refresh('local');
    await boxOpened();
    await pressEscape('local');
    await refreshed;
    await boxGone();
    await welcomeHolds(GENERIC_WELCOME);
    deepStrictEqual(await surface(), {
      inputBox: false,
      dialog: false,
      toasts: 0,
    });
  });

  it('F-0205 AC-47, AC-19, AC-26 (c205-switch-back): Escape on the password box shows the welcome content of a listing that failed and a Refresh meeting the same question opens no box; then, with a working context current, a switch of the Docker context back to the declined one outside the editor shows "Refresh to provide SSH credentials." within 5 seconds, with no box, dialog or notification', async () => {
    await dockerWith({}, 'context', 'use', decliningContext);
    await welcomeHolds(CREDENTIALS_WELCOME);
    const refreshed = refresh('local');
    await boxOpened();
    await pressEscape('local');
    await refreshed;
    await boxGone();
    await welcomeHolds(GENERIC_WELCOME);
    const afterEscape = await surface();
    await refresh('local');
    await new Promise(resolve => setTimeout(resolve, 5000));
    const afterRefresh = await surface();
    const stayed = ((await welcomeText('local', VIEW)) ?? '').includes(
      GENERIC_WELCOME,
    );
    await dockerWith({}, 'context', 'use', keyContext);
    const working = await lists(engine.marker);
    await dockerWith({}, 'context', 'use', decliningContext);
    const switched = Date.now();
    await welcomeHolds(CREDENTIALS_WELCOME, 5000);
    deepStrictEqual(
      {
        afterEscape,
        afterRefresh,
        stayed,
        working,
        within: Date.now() - switched < 5000,
        last: await surface(),
      },
      {
        afterEscape: {inputBox: false, dialog: false, toasts: 0},
        afterRefresh: {inputBox: false, dialog: false, toasts: 0},
        stayed: true,
        working: true,
        within: true,
        last: {inputBox: false, dialog: false, toasts: 0},
      },
    );
  });
});
