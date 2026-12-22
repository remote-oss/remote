import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  clearRecoveryNotice,
  RECOVERY_NOTICE_KEY,
  type RecoveryNoticePorts,
  resetRecoveryNotice,
  showRecoveryNotice,
} from '../../src/volumes/recovery-notice.ts';

const NOTICE =
  "This is a recovery container that allows you to edit your Dockerfile. Use 'Reopen in Container' to retry.";

/** The notice over a store that holds `stored`, with the user answering `answer`; what it showed and did is recorded. */
function sceneOf(stored: unknown, answer: string | undefined) {
  const store = new Map<string, unknown>([[RECOVERY_NOTICE_KEY, stored]]);
  const calls: string[] = [];
  const ports: RecoveryNoticePorts = {
    global: {
      get: key => store.get(key),
      update: (key, value) => {
        store.set(key, value);
        return Promise.resolve();
      },
    },
    show: (message, buttons) => {
      calls.push(`show ${message} | ${buttons.join(' | ')}`);
      return Promise.resolve(answer);
    },
    reopen: () => {
      calls.push('reopen');
      return Promise.resolve();
    },
    translate: template => template,
    logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
  };
  return {ports, calls, stored: () => store.get(RECOVERY_NOTICE_KEY)};
}

describe('the recovery notice (card #4403, F-0410 AC-16, AC-17, AC-18, AC-31)', () => {
  it('F-0410 AC-16: the notice says what a recovery container is for, with Reopen in Container first and Don’t Show Again second', async () => {
    const scene = sceneOf(undefined, undefined);
    await showRecoveryNotice(scene.ports, 'data');
    deepStrictEqual(scene.calls, [
      `show ${NOTICE} | Reopen in Container | Don't Show Again`,
    ]);
  });

  it('F-0410 AC-16: Reopen in Container reopens and stops nothing; dismissing the notice does nothing at all', async () => {
    const reopened = sceneOf(undefined, 'Reopen in Container');
    await showRecoveryNotice(reopened.ports, 'data');
    const dismissed = sceneOf(undefined, undefined);
    await showRecoveryNotice(dismissed.ports, 'data');
    deepStrictEqual(
      [reopened.calls.at(-1), reopened.stored(), dismissed.stored()],
      ['reopen', undefined, undefined],
    );
  });

  it('F-0410 AC-17: Don’t Show Again stops the notice for that volume alone, and the next connect of it shows nothing', async () => {
    const scene = sceneOf(['other'], "Don't Show Again");
    await showRecoveryNotice(scene.ports, 'data');
    await showRecoveryNotice(scene.ports, 'data');
    await showRecoveryNotice(scene.ports, 'other');
    deepStrictEqual(
      [scene.stored(), scene.calls.length],
      [['other', 'data'], 1],
    );
  });

  it('F-0410 AC-17: Don’t Show Again twice for one volume keeps one name', async () => {
    const scene = sceneOf(['data'], "Don't Show Again");
    await showRecoveryNotice(scene.ports, 'other');
    await clearRecoveryNotice(scene.ports.global, 'other');
    await showRecoveryNotice(scene.ports, 'other');
    deepStrictEqual(scene.stored(), ['data', 'other']);
  });

  it('F-0410 AC-17: a new clone into a volume clears its name alone; a volume that was not stopped is left as it is', async () => {
    const scene = sceneOf(['data', 'other'], undefined);
    await clearRecoveryNotice(scene.ports.global, 'data');
    const first = scene.stored();
    await clearRecoveryNotice(scene.ports.global, 'absent');
    deepStrictEqual([first, scene.stored()], [['other'], ['other']]);
  });

  it('F-0410 AC-18: the reset shows the notice again for every volume, and with nothing stopped it changes nothing', async () => {
    const scene = sceneOf(['data', 'other'], undefined);
    await resetRecoveryNotice(scene.ports.global);
    const after = scene.stored();
    await resetRecoveryNotice(scene.ports.global);
    await showRecoveryNotice(scene.ports, 'data');
    deepStrictEqual(
      [after, scene.stored(), scene.calls.length],
      [undefined, undefined, 1],
    );
  });

  it('a stored value that is no list of names counts as none, and its other entries are dropped', async () => {
    const wrong = sceneOf('data', "Don't Show Again");
    await showRecoveryNotice(wrong.ports, 'data');
    const mixed = sceneOf([1, 'data'], undefined);
    await showRecoveryNotice(mixed.ports, 'data');
    deepStrictEqual(
      [wrong.stored(), wrong.calls.length, mixed.calls.length],
      [['data'], 1, 0],
    );
  });
});
