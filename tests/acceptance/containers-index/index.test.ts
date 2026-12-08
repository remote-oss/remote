import {deepStrictEqual} from 'node:assert';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import path from 'node:path';
import {openFolderWindow} from '../windows/folder-windows.ts';
import {
  closeWindow,
  inWindow,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {
  dialogText,
  pressEscape,
  quickPickFacts,
  quickPickOf,
  waitForDialog,
} from '../windows/renderer.ts';

const COMMAND = 'remote-containers.createDevContainerFile';

/** Which way the launch's catalogue fails: `broken` is an index that does not parse, `down` a dropped connection. */
const CASE = variable('HARNESS_INDEX_CASE');

/** The modal the wizard shows when the catalogue cannot be had, and what the window shows besides it, for an empty folder. */
async function failureOf(
  name: string,
): Promise<{said: string | undefined; pick: unknown; written: boolean}> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'authoring', name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  const window = await openFolderWindow(folder);
  try {
    inWindow(window, COMMAND).catch(() => undefined);
    await waitForDialog(window, 120_000);
    const said = await dialogText(window);
    const pick = await quickPickOf(window);
    await pressEscape(window);
    return {
      said,
      pick,
      written: existsSync(path.join(folder, '.devcontainer')),
    };
  } finally {
    await closeWindow(window).catch(() => undefined);
  }
}

/** The address in the `proxy` launch that no resolver knows: only a proxy that is asked for it can have it. */
const PROXIED_HOST = 'catalogue.invalid';

/** A proxy of the run that tunnels a `CONNECT` for `PROXIED_HOST` to the download host and refuses any other, and the targets it was asked for. */
async function tunnelingProxy(): Promise<{
  port: number;
  asked: string[];
  stop(): void;
}> {
  const downloads = new URL(variable('HARNESS_DOWNLOADS_LOCAL'));
  const asked: string[] = [];
  const proxy = createServer();
  proxy.on('connect', (request, client) => {
    asked.push(request.url ?? '');
    if (!(request.url ?? '').startsWith(`${PROXIED_HOST}:`)) {
      client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      return;
    }
    const host = connect(Number(downloads.port), downloads.hostname, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      host.pipe(client);
      client.pipe(host);
    });
    host.on('error', () => client.destroy());
    client.on('error', () => host.destroy());
  });
  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const address = proxy.address();
  return {
    port: typeof address === 'object' && address !== null ? address.port : 0,
    asked,
    stop: () => {
      proxy.closeAllConnections();
      proxy.close();
    },
  };
}

/** Whether the wizard's first screen opens in a window on an empty folder, and whether it wrote anything. */
async function openedWizard(
  name: string,
): Promise<{opened: boolean; written: boolean}> {
  const folder = path.join(variable('HARNESS_RUN_FOLDER'), 'authoring', name);
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
  const window = await openFolderWindow(folder);
  try {
    inWindow(window, COMMAND).catch(() => undefined);
    const opened = await waitFor(
      'the location pick or the failure dialog',
      async () =>
        (await quickPickFacts(window)) !== undefined ||
        (await dialogText(window)) !== undefined,
      120_000,
    ).then(async () => (await quickPickFacts(window)) !== undefined);
    await pressEscape(window);
    return {opened, written: existsSync(path.join(folder, '.devcontainer'))};
  } finally {
    await closeWindow(window).catch(() => undefined);
  }
}

describe('the wizard when the template catalogue cannot be had (card containers-80)', function () {
  this.timeout(600_000);

  if (CASE === 'down') {
    it('F-0801 AC-35, F-0802 AC-37 (index-down-part): an index whose connection is dropped shows the modal with the connection’s cause, no screen, and writes nothing, through the palette', async () => {
      const failed = await failureOf('index-down');
      deepStrictEqual(
        [
          failed.said?.includes(
            "The list of dev container templates couldn't be downloaded: fetch failed",
          ),
          failed.pick,
          failed.written,
        ],
        [true, undefined, false],
      );
    });
  }

  if (CASE === 'down') {
    it('F-0807 AC-57 (c150-index-down): Configure Container Features with a catalogue that cannot be had shows the error with the cause, opens no pick and leaves the configuration as it was', async () => {
      const folder = path.join(
        variable('HARNESS_RUN_FOLDER'),
        'authoring',
        'c150-index-down',
      );
      rmSync(folder, {recursive: true, force: true});
      mkdirSync(path.join(folder, '.devcontainer'), {recursive: true});
      const file = path.join(folder, '.devcontainer', 'devcontainer.json');
      writeFileSync(file, '{\n    "image": "x"\n}\n');
      const window = await openFolderWindow(folder);
      try {
        inWindow(window, 'remote-containers.configureContainerFeatures').catch(
          () => undefined,
        );
        const dialog = await waitForDialog(window, 120_000);
        const pick = await quickPickOf(window);
        await pressEscape(window);
        deepStrictEqual(
          [
            dialog.message,
            dialog.details.includes('fetch failed'),
            pick,
            readFileSync(file, 'utf8'),
          ],
          [
            "Command 'Dev Containers: Configure Container Features...' resulted in an error",
            true,
            undefined,
            '{\n    "image": "x"\n}\n',
          ],
        );
      } finally {
        await closeWindow(window).catch(() => undefined);
      }
    });
  }

  if (CASE === 'broken') {
    it('containers-80: an index that does not parse shows the modal with the parser’s cause, no screen, and writes nothing', async () => {
      const failed = await failureOf('index-broken');
      deepStrictEqual(
        [
          failed.said?.includes(
            "couldn't be downloaded: Unexpected end of JSON input",
          ),
          failed.pick,
          failed.written,
        ],
        [true, undefined, false],
      );
    });
  }

  if (CASE === 'proxy') {
    it('card #4841 (index-proxy): an index at an address no resolver knows is had through the http.proxy setting: the proxy is asked once for that host, the location pick opens and nothing is written', async () => {
      const proxy = await tunnelingProxy();
      try {
        await keepingSettings(async () => {
          await userSettings({
            'http.proxy': `http://127.0.0.1:${String(proxy.port)}`,
          });
          deepStrictEqual(
            [
              await openedWizard('index-proxy'),
              proxy.asked.filter(target => target.startsWith(PROXIED_HOST)),
            ],
            [{opened: true, written: false}, [`${PROXIED_HOST}:80`]],
          );
        });
      } finally {
        proxy.stop();
      }
    });

    it('card #4841 (index-no-proxy): the same index with no http.proxy setting cannot be had: the modal names the connection’s cause, no screen opens and nothing is written, so the row above proves the proxy', async () => {
      const failed = await failureOf('index-no-proxy');
      deepStrictEqual(
        [
          failed.said?.includes(
            "The list of dev container templates couldn't be downloaded: fetch failed",
          ),
          failed.pick,
          failed.written,
        ],
        [true, undefined, false],
      );
    });
  }
});
