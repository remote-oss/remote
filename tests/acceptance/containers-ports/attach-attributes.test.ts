/**
 * @fileoverview F-0602 AC-23 (card #4348): the `label`, `protocol`, `requireLocalPort` and `elevateIfNeeded` of an
 * attach file's port attributes act as the same attributes of devcontainer.json do (F-1101). Each case attaches to a
 * container whose attach file carries the attribute and reads what the F-1101 row of that attribute reads.
 */

import {deepStrictEqual} from 'node:assert';
import {
  attachedWithFile,
  closedWindowsBut,
  leftAttachRow,
  machineSettingOf,
  removeGroup,
} from '../windows/attach-support.ts';
import {forwardByHand} from '../windows/forward-support.ts';
import {
  containersLogStampedSince,
  openWindowNames,
  rendererLines,
  settingIn,
} from '../windows/harness.ts';
import {
  answerDialog,
  editorTabs,
  portRowAction,
  portsRows,
  rememberPage,
  waitForDialog,
} from '../windows/renderer.ts';
import {
  clientRefusesAPortOf,
  freePort,
  isSubstituteFor,
  listenInTerminal,
  localPortOf,
  NO_PROMPTS,
  occupy,
  portsOf,
  promptsSince,
  rowsWhen,
  showPorts,
  watchPrompts,
} from './ports-support.ts';
import {installBrowser, openedUrls} from '../windows/web-ui-support.ts';

const NAME = 'c4348-attrs';
const GROUP = 'attrs';

/** The machine settings the attach file's attributes reach the window as. */
const PORTS_SETTING = 'remote.portsAttributes';
const OTHER_SETTING = 'remote.otherPortsAttributes';

/** How long after its start a window's tunnel model may show the could-not-be-used dialog again (core's 10 s), plus a margin. */
const MISMATCH_COOLDOWN_MILLISECONDS = 12_000;

/** The line the connect logs when it has written the entries that hold `requireLocalPort` back into the machine settings. */
const RESTORED_LINE = 'port attributes: requireLocalPort restored for';

/** When window `window`'s renderer log began, which stands for the creation of its tunnel model. */
function windowStartOf(window: string): number {
  const first = rendererLines(window).find(line => line !== '') ?? '';
  const started = Date.parse(first.slice(0, 23));
  if (Number.isNaN(started)) {
    throw new Error(`the renderer log of ${window} begins with "${first}"`);
  }
  return started;
}

/** When the last restore of `requireLocalPort` after `since` was logged, or nothing when there was none: the log is the launch's, which holds the earlier windows' lines. */
function restoredAt(since: number): number | undefined {
  const times = containersLogStampedSince(0)
    .filter(each => each.includes(RESTORED_LINE))
    .map(each => Date.parse(each.slice(0, 24)))
    .filter(time => time >= since);
  return times.at(-1);
}

/** When the last connect after `since` logged that it had resolved the remote, which is when its window is connected. */
function connectedAt(since: number): number | undefined {
  const times = containersLogStampedSince(0)
    .filter(each => /\] Resolving Remote: \d+ ms$/.test(each))
    .map(each => Date.parse(each.slice(0, 24)))
    .filter(time => time >= since);
  return times.at(-1);
}

/** `time` counted from `start`, or nothing when there is no time. */
function afterwards(
  time: number | undefined,
  start: number,
): number | undefined {
  return time === undefined ? undefined : time - start;
}

/** When window `window` first reads `requireLocalPort` for the other ports, with what it read last: no time when it never did in 30 s. */
async function otherPortsValueIn(
  window: string,
): Promise<{time: number | undefined; value: unknown}> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await settingIn(window, OTHER_SETTING);
    if (JSON.stringify(value) === '{"requireLocalPort":true}') {
      return {time: Date.now(), value};
    }
    if (Date.now() > deadline) {
      return {time: undefined, value};
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

describe('the port attributes of an attach file act as the configuration’s (card #4348, F-0602 AC-23)', function () {
  this.timeout(600_000);

  before(() => rememberPage('local'));

  afterEach(leftAttachRow);

  /** Attaches to a container whose attach file is `file`, runs `body` on it, and closes the windows and the container. */
  async function attached<Result>(
    file: Readonly<Record<string, unknown>>,
    body: (attachment: {
      window: string;
      containerId: string;
    }) => Promise<Result>,
    opened?: (window: string) => Promise<void>,
  ): Promise<Result> {
    const open = openWindowNames();
    try {
      return await body(await attachedWithFile(NAME, GROUP, [], file, opened));
    } finally {
      await closedWindowsBut(open);
      await removeGroup(GROUP);
    }
  }

  it('F-0602 AC-23 (c4348-label): a label on a declared port is the row from the connect, and a listener changes the process, not the label', async () => {
    const port = await freePort();
    const column = `Application (${String(port)})`;
    await attached(
      {
        forwardPorts: [port],
        portsAttributes: {
          [String(port)]: {label: 'Application', onAutoForward: 'notify'},
        },
      },
      async ({window, containerId}) => {
        const attributes = await machineSettingOf(NAME, PORTS_SETTING);
        await showPorts(window);
        const before = portsOf(
          await rowsWhen(window, shown => portsOf(shown).includes(column)),
        ).sort();
        await listenInTerminal(window, containerId, port);
        await rowsWhen(window, shown =>
          shown.some(each => each.runningProcess !== ''),
        );
        await new Promise(resolve => setTimeout(resolve, 3000));
        await showPorts(window);
        const rows = await rowsWhen(window, shown => shown.length > 0);
        deepStrictEqual(
          [
            attributes,
            before,
            portsOf(rows),
            rows.some(each => each.runningProcess !== ''),
          ],
          [
            {[String(port)]: {label: 'Application', onAutoForward: 'notify'}},
            [column],
            [column],
            true,
          ],
        );
      },
    );
  });

  it('F-0602 AC-23 (c4348-protocol): Open in Browser on a port with protocol https opens the https scheme', async () => {
    const port = await freePort();
    installBrowser();
    await attached(
      {
        forwardPorts: [port],
        portsAttributes: {[String(port)]: {protocol: 'https'}},
      },
      async ({window}) => {
        const attributes = await machineSettingOf(NAME, PORTS_SETTING);
        await showPorts(window);
        await rowsWhen(window, shown => shown.length > 0);
        await portRowAction(window, String(port), 'Open in Browser');
        await new Promise(resolve => setTimeout(resolve, 15_000));
        deepStrictEqual(
          {
            attributes,
            opens: openedUrls(),
            tabs: (await editorTabs(window))
              .map(entry => entry.label)
              .filter(label => label.startsWith('localhost:')),
          },
          {
            attributes: {[String(port)]: {protocol: 'https'}},
            opens: [`https://localhost:${String(port)}/`],
            tabs: [],
          },
        );
      },
    );
  });

  it('F-0602 AC-23 (c4348-require-local-1): a manually forwarded port whose local port is taken shows the core could-not-be-used modal with OK only, and the row takes the fallback local port', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {otherPortsAttributes: {requireLocalPort: true}},
        async ({window}) => {
          const attributes = await machineSettingOf(
            NAME,
            OTHER_SETTING,
            value => JSON.stringify(value) === '{"requireLocalPort":true}',
          );
          // Core shows this dialog at most once in 10 s, counted from when the window's tunnel model began, so a forward
          // made in the first seconds of the window gets the fallback port and no dialog.
          const began = windowStartOf(window);
          const own = await otherPortsValueIn(window);
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.max(0, began + MISMATCH_COOLDOWN_MILLISECONDS - Date.now()),
            ),
          );
          const forwarded = Date.now();
          const connected = connectedAt(began);
          const restoredByForward = restoredAt(began);
          await forwardByHand(window, port);
          const dialog = await waitForDialog(window, 30_000).catch(
            () => undefined,
          );
          if (dialog !== undefined) {
            await answerDialog(window, 'OK');
          }
          const local = await localPortOf(window, port);
          console.log(
            `c4348-times-1 ${JSON.stringify({
              connected: afterwards(connected, began),
              restoredByForward: afterwards(restoredByForward, began),
              restoredByNow: afterwards(restoredAt(began), began),
              restoredStampByNow:
                restoredAt(began) === undefined
                  ? undefined
                  : new Date(restoredAt(began) ?? 0).toISOString(),
              windowValue: afterwards(own.time, began),
              windowValueRead: own.value,
              forwarded: forwarded - began,
              dialogShown: dialog !== undefined,
            })}`,
          );
          const entry = (
            await rowsWhen(window, shown =>
              shown.some(each => each.port === String(port)),
            )
          ).find(each => each.port === String(port));
          const message =
            dialog === undefined ? undefined : dialog.message + dialog.details;
          // The spec (6.3 step 3) records the rendering with or without the spaces between the three sentences.
          const expected =
            `Local port ${String(port)} could not be used for forwarding to remote port ${String(port)}` +
            `.This usually happens when there is already another process using local port ${String(port)}` +
            `.Port number ${String(local)} has been used instead.`;
          try {
            deepStrictEqual(
              {
                attributes,
                buttons: dialog?.buttons ?? [],
                message:
                  message === undefined
                    ? undefined
                    : message.replace(/\. /g, '.'),
                fallbackTaken: local !== port,
                origin: entry?.origin,
              },
              {
                attributes: {requireLocalPort: true},
                buttons: ['OK'],
                message: expected,
                fallbackTaken: true,
                origin: 'User Forwarded',
              },
            );
          } catch (error) {
            throw new Error(
              `${String(error)}; counted from the window's start: ${JSON.stringify(
                {
                  connected:
                    connected === undefined ? undefined : connected - began,
                  restoredByForward:
                    restoredByForward === undefined
                      ? undefined
                      : restoredByForward - began,
                  restoredByNow: afterwards(restoredAt(began), began),
                  windowValue:
                    own.time === undefined ? undefined : own.time - began,
                  windowValueRead: own.value,
                  forwarded: forwarded - began,
                },
              )}`,
              {cause: error},
            );
          }
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-require-local-2): a manually forwarded port whose local port is taken shows the core could-not-be-used modal with OK only, and the row takes the fallback local port', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {otherPortsAttributes: {requireLocalPort: true}},
        async ({window}) => {
          const attributes = await machineSettingOf(
            NAME,
            OTHER_SETTING,
            value => JSON.stringify(value) === '{"requireLocalPort":true}',
          );
          // Core shows this dialog at most once in 10 s, counted from when the window's tunnel model began, so a forward
          // made in the first seconds of the window gets the fallback port and no dialog.
          const began = windowStartOf(window);
          const own = await otherPortsValueIn(window);
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.max(0, began + MISMATCH_COOLDOWN_MILLISECONDS - Date.now()),
            ),
          );
          const forwarded = Date.now();
          const connected = connectedAt(began);
          const restoredByForward = restoredAt(began);
          await forwardByHand(window, port);
          const dialog = await waitForDialog(window, 30_000).catch(
            () => undefined,
          );
          if (dialog !== undefined) {
            await answerDialog(window, 'OK');
          }
          const local = await localPortOf(window, port);
          console.log(
            `c4348-times-2 ${JSON.stringify({
              connected: afterwards(connected, began),
              restoredByForward: afterwards(restoredByForward, began),
              restoredByNow: afterwards(restoredAt(began), began),
              restoredStampByNow:
                restoredAt(began) === undefined
                  ? undefined
                  : new Date(restoredAt(began) ?? 0).toISOString(),
              windowValue: afterwards(own.time, began),
              windowValueRead: own.value,
              forwarded: forwarded - began,
              dialogShown: dialog !== undefined,
            })}`,
          );
          const entry = (
            await rowsWhen(window, shown =>
              shown.some(each => each.port === String(port)),
            )
          ).find(each => each.port === String(port));
          const message =
            dialog === undefined ? undefined : dialog.message + dialog.details;
          // The spec (6.3 step 3) records the rendering with or without the spaces between the three sentences.
          const expected =
            `Local port ${String(port)} could not be used for forwarding to remote port ${String(port)}` +
            `.This usually happens when there is already another process using local port ${String(port)}` +
            `.Port number ${String(local)} has been used instead.`;
          try {
            deepStrictEqual(
              {
                attributes,
                buttons: dialog?.buttons ?? [],
                message:
                  message === undefined
                    ? undefined
                    : message.replace(/\. /g, '.'),
                fallbackTaken: local !== port,
                origin: entry?.origin,
              },
              {
                attributes: {requireLocalPort: true},
                buttons: ['OK'],
                message: expected,
                fallbackTaken: true,
                origin: 'User Forwarded',
              },
            );
          } catch (error) {
            throw new Error(
              `${String(error)}; counted from the window's start: ${JSON.stringify(
                {
                  connected:
                    connected === undefined ? undefined : connected - began,
                  restoredByForward:
                    restoredByForward === undefined
                      ? undefined
                      : restoredByForward - began,
                  restoredByNow: afterwards(restoredAt(began), began),
                  windowValue:
                    own.time === undefined ? undefined : own.time - began,
                  windowValueRead: own.value,
                  forwarded: forwarded - began,
                },
              )}`,
              {cause: error},
            );
          }
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-require-local-3): a manually forwarded port whose local port is taken shows the core could-not-be-used modal with OK only, and the row takes the fallback local port', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {otherPortsAttributes: {requireLocalPort: true}},
        async ({window}) => {
          const attributes = await machineSettingOf(
            NAME,
            OTHER_SETTING,
            value => JSON.stringify(value) === '{"requireLocalPort":true}',
          );
          // Core shows this dialog at most once in 10 s, counted from when the window's tunnel model began, so a forward
          // made in the first seconds of the window gets the fallback port and no dialog.
          const began = windowStartOf(window);
          const own = await otherPortsValueIn(window);
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.max(0, began + MISMATCH_COOLDOWN_MILLISECONDS - Date.now()),
            ),
          );
          const forwarded = Date.now();
          const connected = connectedAt(began);
          const restoredByForward = restoredAt(began);
          await forwardByHand(window, port);
          const dialog = await waitForDialog(window, 30_000).catch(
            () => undefined,
          );
          if (dialog !== undefined) {
            await answerDialog(window, 'OK');
          }
          const local = await localPortOf(window, port);
          console.log(
            `c4348-times-3 ${JSON.stringify({
              connected: afterwards(connected, began),
              restoredByForward: afterwards(restoredByForward, began),
              restoredByNow: afterwards(restoredAt(began), began),
              restoredStampByNow:
                restoredAt(began) === undefined
                  ? undefined
                  : new Date(restoredAt(began) ?? 0).toISOString(),
              windowValue: afterwards(own.time, began),
              windowValueRead: own.value,
              forwarded: forwarded - began,
              dialogShown: dialog !== undefined,
            })}`,
          );
          const entry = (
            await rowsWhen(window, shown =>
              shown.some(each => each.port === String(port)),
            )
          ).find(each => each.port === String(port));
          const message =
            dialog === undefined ? undefined : dialog.message + dialog.details;
          // The spec (6.3 step 3) records the rendering with or without the spaces between the three sentences.
          const expected =
            `Local port ${String(port)} could not be used for forwarding to remote port ${String(port)}` +
            `.This usually happens when there is already another process using local port ${String(port)}` +
            `.Port number ${String(local)} has been used instead.`;
          try {
            deepStrictEqual(
              {
                attributes,
                buttons: dialog?.buttons ?? [],
                message:
                  message === undefined
                    ? undefined
                    : message.replace(/\. /g, '.'),
                fallbackTaken: local !== port,
                origin: entry?.origin,
              },
              {
                attributes: {requireLocalPort: true},
                buttons: ['OK'],
                message: expected,
                fallbackTaken: true,
                origin: 'User Forwarded',
              },
            );
          } catch (error) {
            throw new Error(
              `${String(error)}; counted from the window's start: ${JSON.stringify(
                {
                  connected:
                    connected === undefined ? undefined : connected - began,
                  restoredByForward:
                    restoredByForward === undefined
                      ? undefined
                      : restoredByForward - began,
                  restoredByNow: afterwards(restoredAt(began), began),
                  windowValue:
                    own.time === undefined ? undefined : own.time - began,
                  windowValueRead: own.value,
                  forwarded: forwarded - began,
                },
              )}`,
              {cause: error},
            );
          }
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-require-local-4): a manually forwarded port whose local port is taken shows the core could-not-be-used modal with OK only, and the row takes the fallback local port', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {otherPortsAttributes: {requireLocalPort: true}},
        async ({window}) => {
          const attributes = await machineSettingOf(
            NAME,
            OTHER_SETTING,
            value => JSON.stringify(value) === '{"requireLocalPort":true}',
          );
          // Core shows this dialog at most once in 10 s, counted from when the window's tunnel model began, so a forward
          // made in the first seconds of the window gets the fallback port and no dialog.
          const began = windowStartOf(window);
          const own = await otherPortsValueIn(window);
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.max(0, began + MISMATCH_COOLDOWN_MILLISECONDS - Date.now()),
            ),
          );
          const forwarded = Date.now();
          const connected = connectedAt(began);
          const restoredByForward = restoredAt(began);
          await forwardByHand(window, port);
          const dialog = await waitForDialog(window, 30_000).catch(
            () => undefined,
          );
          if (dialog !== undefined) {
            await answerDialog(window, 'OK');
          }
          const local = await localPortOf(window, port);
          console.log(
            `c4348-times-4 ${JSON.stringify({
              connected: afterwards(connected, began),
              restoredByForward: afterwards(restoredByForward, began),
              restoredByNow: afterwards(restoredAt(began), began),
              restoredStampByNow:
                restoredAt(began) === undefined
                  ? undefined
                  : new Date(restoredAt(began) ?? 0).toISOString(),
              windowValue: afterwards(own.time, began),
              windowValueRead: own.value,
              forwarded: forwarded - began,
              dialogShown: dialog !== undefined,
            })}`,
          );
          const entry = (
            await rowsWhen(window, shown =>
              shown.some(each => each.port === String(port)),
            )
          ).find(each => each.port === String(port));
          const message =
            dialog === undefined ? undefined : dialog.message + dialog.details;
          // The spec (6.3 step 3) records the rendering with or without the spaces between the three sentences.
          const expected =
            `Local port ${String(port)} could not be used for forwarding to remote port ${String(port)}` +
            `.This usually happens when there is already another process using local port ${String(port)}` +
            `.Port number ${String(local)} has been used instead.`;
          try {
            deepStrictEqual(
              {
                attributes,
                buttons: dialog?.buttons ?? [],
                message:
                  message === undefined
                    ? undefined
                    : message.replace(/\. /g, '.'),
                fallbackTaken: local !== port,
                origin: entry?.origin,
              },
              {
                attributes: {requireLocalPort: true},
                buttons: ['OK'],
                message: expected,
                fallbackTaken: true,
                origin: 'User Forwarded',
              },
            );
          } catch (error) {
            throw new Error(
              `${String(error)}; counted from the window's start: ${JSON.stringify(
                {
                  connected:
                    connected === undefined ? undefined : connected - began,
                  restoredByForward:
                    restoredByForward === undefined
                      ? undefined
                      : restoredByForward - began,
                  restoredByNow: afterwards(restoredAt(began), began),
                  windowValue:
                    own.time === undefined ? undefined : own.time - began,
                  windowValueRead: own.value,
                  forwarded: forwarded - began,
                },
              )}`,
              {cause: error},
            );
          }
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-require-local-5): a manually forwarded port whose local port is taken shows the core could-not-be-used modal with OK only, and the row takes the fallback local port', async () => {
    const port = await freePort();
    const release = await occupy(port);
    try {
      await attached(
        {otherPortsAttributes: {requireLocalPort: true}},
        async ({window}) => {
          const attributes = await machineSettingOf(
            NAME,
            OTHER_SETTING,
            value => JSON.stringify(value) === '{"requireLocalPort":true}',
          );
          // Core shows this dialog at most once in 10 s, counted from when the window's tunnel model began, so a forward
          // made in the first seconds of the window gets the fallback port and no dialog.
          const began = windowStartOf(window);
          const own = await otherPortsValueIn(window);
          await new Promise(resolve =>
            setTimeout(
              resolve,
              Math.max(0, began + MISMATCH_COOLDOWN_MILLISECONDS - Date.now()),
            ),
          );
          const forwarded = Date.now();
          const connected = connectedAt(began);
          const restoredByForward = restoredAt(began);
          await forwardByHand(window, port);
          const dialog = await waitForDialog(window, 30_000).catch(
            () => undefined,
          );
          if (dialog !== undefined) {
            await answerDialog(window, 'OK');
          }
          const local = await localPortOf(window, port);
          console.log(
            `c4348-times-5 ${JSON.stringify({
              connected: afterwards(connected, began),
              restoredByForward: afterwards(restoredByForward, began),
              restoredByNow: afterwards(restoredAt(began), began),
              restoredStampByNow:
                restoredAt(began) === undefined
                  ? undefined
                  : new Date(restoredAt(began) ?? 0).toISOString(),
              windowValue: afterwards(own.time, began),
              windowValueRead: own.value,
              forwarded: forwarded - began,
              dialogShown: dialog !== undefined,
            })}`,
          );
          const entry = (
            await rowsWhen(window, shown =>
              shown.some(each => each.port === String(port)),
            )
          ).find(each => each.port === String(port));
          const message =
            dialog === undefined ? undefined : dialog.message + dialog.details;
          // The spec (6.3 step 3) records the rendering with or without the spaces between the three sentences.
          const expected =
            `Local port ${String(port)} could not be used for forwarding to remote port ${String(port)}` +
            `.This usually happens when there is already another process using local port ${String(port)}` +
            `.Port number ${String(local)} has been used instead.`;
          try {
            deepStrictEqual(
              {
                attributes,
                buttons: dialog?.buttons ?? [],
                message:
                  message === undefined
                    ? undefined
                    : message.replace(/\. /g, '.'),
                fallbackTaken: local !== port,
                origin: entry?.origin,
              },
              {
                attributes: {requireLocalPort: true},
                buttons: ['OK'],
                message: expected,
                fallbackTaken: true,
                origin: 'User Forwarded',
              },
            );
          } catch (error) {
            throw new Error(
              `${String(error)}; counted from the window's start: ${JSON.stringify(
                {
                  connected:
                    connected === undefined ? undefined : connected - began,
                  restoredByForward:
                    restoredByForward === undefined
                      ? undefined
                      : restoredByForward - began,
                  restoredByNow: afterwards(restoredAt(began), began),
                  windowValue:
                    own.time === undefined ? undefined : own.time - began,
                  windowValueRead: own.value,
                  forwarded: forwarded - began,
                },
              )}`,
              {cause: error},
            );
          }
        },
      );
    } finally {
      await release();
    }
  });

  it('F-0602 AC-23 (c4348-elevate): with elevateIfNeeded on privileged ports, neither the declared batch nor the manual path prompts, and both fall back to an unprivileged local port', async function () {
    if (!(await clientRefusesAPortOf([81, 82]))) {
      // The host binds every port here, so the condition cannot be made.
      this.skip();
    }
    let mark = 0;
    await attached(
      {
        forwardPorts: [81],
        portsAttributes: {'81': {elevateIfNeeded: true}},
        otherPortsAttributes: {elevateIfNeeded: true},
      },
      async ({window}) => {
        const attributes = [
          await machineSettingOf(NAME, PORTS_SETTING),
          await machineSettingOf(NAME, OTHER_SETTING),
        ];
        await showPorts(window);
        await rowsWhen(window, shown => shown.length > 0);
        // The manual forward answers its box with keys that would close a dialog the declared batch left open.
        const declaredBatch = await promptsSince(window, mark);
        await forwardByHand(window, 82);
        await rowsWhen(window, shown => shown.length > 1);
        deepStrictEqual(
          [
            attributes,
            declaredBatch,
            await isSubstituteFor(81, await localPortOf(window, 81)),
            await isSubstituteFor(82, await localPortOf(window, 82)),
            await promptsSince(window, mark),
            (await portsRows(window)).map(shown => shown.origin).sort(),
          ],
          [
            [{'81': {elevateIfNeeded: true}}, {elevateIfNeeded: true}],
            NO_PROMPTS,
            true,
            true,
            // The one quick input is the Forward a Port box that the manual forward itself opens.
            {...NO_PROMPTS, quickInputs: ['']},
            ['Dev Containers', 'User Forwarded'],
          ],
        );
      },
      async window => {
        mark = await watchPrompts(window);
      },
    );
  });
});
