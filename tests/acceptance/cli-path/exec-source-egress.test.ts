/**
 * @fileoverview Where the CLI's server comes from when the server source is on the run's download host (F-3902 rule 5
 * (i)): the host asks the download host for the server, and no connection leaves the host for a public address: every
 * one is turned to the download host's TLS listener, which logs the names it is asked for.
 */

import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {keepingSettings} from '../windows/tunnel-support.ts';
import {onHostAs, variable} from '../windows/harness.ts';
import {execConnect} from './exec-layout.ts';

/** The setting that names the server's source. */
const TEMPLATE_SETTING = 'remote.SSH.serverDownloadUrlTemplate';

/** The hosts a server archive comes from when the CLI uses its own source: the update service and the release's. */
const ARCHIVE_HOSTS = [
  'update.code.visualstudio.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
];

/** The lines of one of the download host's logs. */
function linesOf(logVariable: string): string[] {
  return readFileSync(variable(logVariable), 'utf8')
    .split('\n')
    .filter(line => line !== '');
}

/** The rule that turns the host's connections to a public address on the port of HTTPS to the download host's TLS listener. */
function turnedToDownloadHost(gateway: string, port: string): string {
  return `OUTPUT -p tcp --dport 443 ! -o lo ! -d 172.16.0.0/12 -j DNAT --to-destination ${gateway}:${port}`;
}

describe('the server source of an exec-mode connect (card #4052, F-3902 rule 5 (i))', function () {
  this.timeout(600_000);

  it('F-3902 AC-19 (c4052-egress): the host asks the download host for the server and makes no TLS connection to a public host of the server archive', async () => {
    const seen = await keepingSettings(async () => {
      const gateway = (
        await onHostAs(
          'root',
          'sh',
          '-c',
          "getent hosts update.code.visualstudio.com | cut -d' ' -f1",
        )
      ).trim();
      const rule = turnedToDownloadHost(
        gateway,
        new URL(variable('HARNESS_DOWNLOADS_HTTPS')).port,
      );
      await onHostAs('root', 'sh', '-c', `iptables -t nat -I ${rule}`);
      try {
        const marks = {
          requests: linesOf('HARNESS_DOWNLOADS_LOG').length,
          handshakes: linesOf('HARNESS_DOWNLOADS_TLS_LOG').length,
        };
        await execConnect('c4052-egress', 'c4052-egress', {
          [TEMPLATE_SETTING]:
            `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` +
            '${os}-${arch}/${commit}',
        });
        return {
          server: linesOf('HARNESS_DOWNLOADS_LOG')
            .slice(marks.requests)
            .some(line => (line.split(' ')[2] ?? '').startsWith('/ok/')),
          archiveHosts: linesOf('HARNESS_DOWNLOADS_TLS_LOG')
            .slice(marks.handshakes)
            .map(line => line.split(' ').pop() ?? '')
            .filter(name => ARCHIVE_HOSTS.includes(name)),
        };
      } finally {
        await onHostAs('root', 'sh', '-c', `iptables -t nat -D ${rule}`).catch(
          () => undefined,
        );
      }
    });
    deepStrictEqual(seen, {server: true, archiveHosts: []});
  });
});
