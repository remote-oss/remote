import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connectedToContainer,
  devContainerFolder,
  inWindow,
  openWindowNames,
  recentlyOpenedIn,
  waitFor,
  windowState,
} from '../windows/harness.ts';
import {openFolderWindow, removeContainers} from '../windows/folder-windows.ts';

/** The base name of a window's folder, which the window is named by. */
function nameOf(folder: string): string {
  return folder.slice(folder.lastIndexOf('/') + 1);
}

/** The folder `target` as the editor marshals a `Uri`, which the window's agent makes a real `Uri` of before it runs the command. */
function uriOf(target: string): unknown {
  return {$mid: 1, scheme: 'file', path: target};
}

/**
 * Runs Open Folder in Container in a local window of the folder `label`, with `given` and `options` for its arguments,
 * and gives what happened: whether the calling window is still open and local, and the windows that opened. The container window of the target is connected and closed before it returns.
 */
async function openedWith(
  label: string,
  given: (target: string) => unknown,
  options: unknown,
): Promise<{
  callerOpen: boolean;
  callerRemote: string | null | undefined;
  opened: string[];
  /** How many entries of File: Open Recent name the target. */
  recent: number;
}> {
  const target = devContainerFolder(`${label}-target`, {name: label});
  const caller = await openFolderWindow(devContainerFolder(`${label}-host`));
  const before = openWindowNames();
  const running = inWindow(
    caller,
    'remote-containers.openFolder',
    given(target),
    options,
  );
  running.catch(() => undefined);
  const targetWindow = nameOf(target);
  try {
    await waitFor(
      'the target window',
      () => Promise.resolve(openWindowNames().includes(targetWindow)),
      300_000,
    );
    await connectedToContainer(targetWindow);
    const callerOpen = openWindowNames().includes(caller);
    return {
      callerOpen,
      callerRemote: callerOpen
        ? (await windowState(caller)).remoteName
        : undefined,
      opened: openWindowNames().filter(each => !before.includes(each)),
      recent: (await recentlyOpenedIn(targetWindow)).filter(entry =>
        entry.uri.includes(targetWindow),
      ).length,
    };
  } finally {
    await closeWindow(targetWindow).catch(() => undefined);
    await closeWindow(caller).catch(() => undefined);
    await removeContainers(target);
  }
}

describe('Open Folder in Container with a folder and options (card #5718, F-0109)', function () {
  this.timeout(900_000);

  it('F-0109 AC-31, BR-8 (c5718-folder-new): a folder given as a Uri, with forceNewWindow in the second argument, opens its container in a new window and leaves the calling window local', async () => {
    const result = await openedWith('c5718-folder-new', uriOf, {
      forceNewWindow: true,
    });
    deepStrictEqual(
      [result.callerOpen, result.callerRemote, result.opened],
      [true, null, ['c5718-folder-new-target']],
    );
  });

  it('F-0109 AC-31 (c5718-folder-reuse): forceReuseWindow wins over forceNewWindow, so the calling window is the one that opens the container', async () => {
    const result = await openedWith('c5718-folder-reuse', uriOf, {
      forceNewWindow: true,
      forceReuseWindow: true,
    });
    deepStrictEqual(
      [result.callerOpen, result.opened],
      [false, ['c5718-folder-reuse-target']],
    );
  });

  it('F-0109 AC-31 (c5718-recent): noRecentEntry, in the second argument after a Uri or merged into an object with a path, keeps the container window’s folder out of Open Recent, and without it the folder is listed', async () => {
    const listed = [];
    for (const [label, given, options] of [
      ['c5718-recent-second', uriOf, {noRecentEntry: true}],
      [
        'c5718-recent-merged',
        (target: string) => ({path: target, noRecentEntry: true}),
        undefined,
      ],
      ['c5718-recent-plain', (target: string) => ({path: target}), undefined],
    ] as const) {
      listed.push((await openedWith(label, given, options)).recent);
    }
    deepStrictEqual(
      listed.map(count => count > 0),
      [false, false, true],
    );
  });
});
