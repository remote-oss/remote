import {deepStrictEqual} from 'node:assert';
import {createServer, type Server} from 'node:http';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type DownloadResult, downloadPortOf} from 'lib-server';
import {
  OVERRIDE_POLICIES,
  profileOf,
  resolveServerArchive,
  userRedirectHosts,
} from 'lib-product';

const ARCHIVE = 'the archive\n';

const SETTING_KEY = 'remote.serverDownloadRedirectHosts';

/** Starts a server on every address of this machine that answers each request with `answer`; its port. */
function listening(
  answer: Parameters<typeof createServer>[1],
): Promise<{server: Server; port: number}> {
  return new Promise(resolve => {
    const server = createServer(answer);
    server.listen(0, () => {
      resolve({server, port: (server.address() as AddressInfo).port});
    });
  });
}

describe('the redirect hosts of the user’s setting on a real download (card #3738)', function () {
  this.timeout(60_000);
  let archiveServer: Server;
  let templateServer: Server;
  let folder = '';
  let address = '';

  before(async () => {
    folder = mkdtempSync(path.join(tmpdir(), 'redirect-hosts-'));
    const archives = await listening((request, response) => {
      response.writeHead(200, {'Content-Length': String(ARCHIVE.length)});
      response.end(ARCHIVE);
    });
    archiveServer = archives.server;
    const templates = await listening((request, response) => {
      response.writeHead(302, {
        location: `http://localhost:${String(archives.port)}/archive`,
      });
      response.end();
    });
    templateServer = templates.server;
    address = `http://127.0.0.1:${String(templates.port)}`;
  });

  after(() => {
    archiveServer.close();
    templateServer.close();
    rmSync(folder, {recursive: true, force: true});
  });

  /** Downloads the archive of a product whose template is the redirecting server, with `listed` as the user's setting. */
  async function downloadWith(
    listed: unknown,
    destination = path.join(folder, 'archive'),
  ): Promise<DownloadResult> {
    const profile = profileOf(
      JSON.stringify({
        applicationName: 'codium',
        commit: 'abc123',
        quality: 'stable',
        version: '1.0.0',
        release: '1',
        serverDownloadUrlTemplate: `${address}/\${os}-\${arch}-\${commit}.tar.gz`,
      }),
    );
    const policy = OVERRIDE_POLICIES['remote-containers'];
    if (policy === undefined) {
      throw new Error('no override policy for remote-containers');
    }
    const resolution = resolveServerArchive(
      profile,
      {operatingSystem: 'linux', architecture: 'x64'},
      policy,
      undefined,
      {hosts: userRedirectHosts(listed).hosts, settingKey: SETTING_KEY},
    );
    if (resolution.kind !== 'resolved') {
      throw new Error(`no source: ${JSON.stringify(resolution)}`);
    }
    return downloadPortOf((url, init) => fetch(url, init)).download({
      address: resolution.address,
      destination,
      cancellation: new AbortController().signal,
      redirect: resolution.redirect,
      authorizationFor: () => undefined,
      onPercent: () => undefined,
      deadlineMilliseconds: 20_000,
      stallMilliseconds: 10_000,
      maximumBytes: 1_000_000,
    });
  }

  it('a redirect to a host that is not allowed is refused, and the refusal names the setting', async () => {
    deepStrictEqual(await downloadWith([]), {
      kind: 'failed',
      detail: `redirected to localhost (not in the product's hosts or ${SETTING_KEY})`,
    });
  });

  it('a redirect to a host the user lists, in any letter case, is followed and the archive is written', async () => {
    const destination = path.join(folder, 'followed');
    const outcome = await downloadWith(['Localhost'], destination);
    deepStrictEqual(
      [
        outcome.kind,
        outcome.kind === 'downloaded' ? readFileSync(destination, 'utf8') : '',
      ],
      ['downloaded', ARCHIVE],
    );
  });

  it('an entry that is not a host name lists nothing: the redirect is still refused', async () => {
    deepStrictEqual((await downloadWith(['http://localhost'])).kind, 'failed');
  });
});
