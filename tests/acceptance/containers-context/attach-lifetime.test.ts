import {deepStrictEqual} from 'node:assert';
import {connect} from 'node:net';
import path from 'node:path';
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
  variable,
  waitFor,
} from '../windows/harness.ts';
import {portIn} from '../windows/page-list.ts';
import {pressEscape, rememberPage} from '../windows/renderer.ts';

const GROUP = 'c-5774';

/** How long a container that a leaving window would stop is given to stop: its stop starts within 15 s of the close. */
const LATER_MILLISECONDS = 40_000;

/** How long the editor has to exit once its last window is closed, in milliseconds. */
const EXIT_MILLISECONDS = 60_000;

/** Whether the editor answers on its debugging port, which it does not once it has exited. */
function editorListens(): Promise<boolean> {
  const port = portIn(
    path.join(variable('HARNESS_USER_DATA'), 'DevToolsActivePort'),
  );
  if (port === undefined) {
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      resolve(false);
    });
  });
}

/**
 * Closes the launch's own window, then the attached window `window`, which is then the only one, so that the editor
 * quits, and waits for it to have exited on its own; an editor that stays fails the row.
 */
async function quitByClosing(window: string): Promise<void> {
  await closeWindow('local');
  await closeWindow(window);
  await waitFor(
    'the editor to exit once its last window is closed',
    async () => !(await editorListens()),
    EXIT_MILLISECONDS,
  );
}

/** Whether the editor of the launch has exited, so that the next row needs it started again. */
let editorQuit = false;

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
    if (editorQuit) {
      editorQuit = false;
      await relaunchEditor({}, 'the editor is started again after its quit');
      await rememberPage('local');
    }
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

  it('F-0502 AC-22 (c-5774-attach-quit): the only window of the editor attached to a plain container is closed, the editor quits, and the container is running 40 s after the exit, with no shutdown monitor phase in the attach log', async () => {
    deepStrictEqual(
      await lifetimeAfter('c5774-quit', async window => {
        editorQuit = true;
        await quitByClosing(window);
      }),
      {status: 'running', monitorLines: []},
    );
  });
});
