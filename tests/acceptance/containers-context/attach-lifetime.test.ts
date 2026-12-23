import {deepStrictEqual} from 'node:assert';
import {
  attachedToIn,
  docker,
  removeGroup,
  started,
} from '../windows/attach-support.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {
  closeWindow,
  containersLog,
  containersLogSince,
  relaunchEditor,
} from '../windows/harness.ts';
import {pressEscape, rememberPage} from '../windows/renderer.ts';

const GROUP = 'c-5774';

/** How long a container that a leaving window would stop is given to stop: its stop starts within 15 s of the close. */
const LATER_MILLISECONDS = 40_000;

/** What of a container's life a row reads: its engine status, and the attach's log lines of a shutdown monitor. */
interface Lifetime {
  status: string;
  monitorLines: string[];
}

/**
 * Attaches a new window to the plain running container `name`, makes it leave with `leave`, waits 40 s, and reads the
 * container's status and the lines of a shutdown monitor that the Dev Containers log gained since before the attach.
 */
async function lifetimeAfter(
  name: string,
  leave: (window: string) => Promise<void>,
): Promise<Lifetime> {
  await started(name, GROUP);
  const mark = containersLog().length;
  const window = await attachedToIn(GROUP, name);
  await leave(window);
  await new Promise(resolve => setTimeout(resolve, LATER_MILLISECONDS));
  return {
    status: await docker('inspect', '-f', '{{.State.Status}}', name),
    monitorLines: containersLogSince(mark).filter(line =>
      /shutdown monitor/iu.test(line),
    ),
  };
}

describe('An attached plain container keeps running (card #5774, F-0502)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(async () => {
    await pressEscape('local').catch(() => undefined);
    await setUserSetting('dev.containers.dockerPath', undefined);
    await removeGroup(GROUP);
  });

  it('F-0502 AC-22 (c-5774-attach-close): a window attached to a plain container that is closed leaves the container running 40 s later, and the attach log has no shutdown monitor phase', async () => {
    deepStrictEqual(await lifetimeAfter('c5774-close', closeWindow), {
      status: 'running',
      monitorLines: [],
    });
  });

  it('F-0502 AC-22 (c-5774-attach-quit): a window attached to a plain container that the editor quits with leaves the container running 40 s later, and the attach log has no shutdown monitor phase', async () => {
    deepStrictEqual(
      await lifetimeAfter('c5774-quit', async () => {
        await relaunchEditor(
          {},
          'the editor quits with an attached window open',
        );
      }),
      {status: 'running', monitorLines: []},
    );
  });
});
