import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  LISTEN_ANYWHERE_SCRIPT,
  LISTEN_REACHABLE_SCRIPT,
} from '../../src/pipeline/tunnel-step.ts';
import {describeHostScriptRuns} from '../../../../tools/host-script-runs.ts';

const PORT = 41873;
const HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';

/** The IPv4 loopback, the IPv4 wildcard and a routed address, as `/proc/net/tcp` writes them (the bytes reversed). */
const LOOPBACK = '0100007F';
const WILDCARD = '00000000';
const ROUTED = '0501A8C0';

/** The IPv6 wildcard, the IPv6 loopback, the IPv4-mapped loopback and a link-local address, as `/proc/net/tcp6` writes them. */
const WILDCARD_6 = '00000000000000000000000000000000';
const LOOPBACK_6 = '00000000000000000000000001000000';
const MAPPED_LOOPBACK = '0000000000000000FFFF00000100007F';
const LINK_LOCAL = '000080FE00000000000000000000A0B0';

/** A row of a `/proc/net/tcp` table: a socket on `address` and `port` in `state` (0A listens, 01 is established). */
function tableRow(address: string, port: number, state = '0A'): string {
  return `   0: ${address}:${port.toString(16).toUpperCase().padStart(4, '0')} 00000000:0000 ${state} 00000000:00000000 00:00000000 00000000  1000        0 12345 1 0000000000000000 100 0 0 10 0`;
}

/** What the script says with the kernel's tables holding `ipv4Table` and `ipv6Table`; a table of `undefined` is a file that is not there. */
function says(
  script: string,
  ipv4Table: string[] | undefined,
  ipv6Table: string[] | undefined,
  port = PORT,
): string {
  const folder = mkdtempSync(path.join(tmpdir(), 'listen-script-'));
  try {
    const files = {
      ipv4: path.join(folder, 'tcp'),
      ipv6: path.join(folder, 'tcp6'),
    };
    if (ipv4Table !== undefined) {
      writeFileSync(files.ipv4, [HEADER, ...ipv4Table, ''].join('\n'));
    }
    if (ipv6Table !== undefined) {
      writeFileSync(files.ipv6, [HEADER, ...ipv6Table, ''].join('\n'));
    }
    const replaced = script
      .replaceAll('/proc/net/tcp6', files.ipv6)
      .replaceAll('/proc/net/tcp', files.ipv4);
    return execFileSync('sh', ['-c', replaced], {
      env: {...process.env, SERVER_PORT: String(port)},
      encoding: 'utf8',
    }).trim();
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** What the script that asks about the addresses the loopback reaches says with the tables `ipv4Table` and `ipv6Table`. */
function reaches(
  ipv4Table: string[] | undefined,
  ipv6Table: string[] | undefined,
  port = PORT,
): string {
  return says(LISTEN_REACHABLE_SCRIPT, ipv4Table, ipv6Table, port);
}

/** What the script that asks about any address says with the tables `ipv4Table` and `ipv6Table`. */
function anywhere(
  ipv4Table: string[] | undefined,
  ipv6Table: string[] | undefined,
  port = PORT,
): string {
  return says(LISTEN_ANYWHERE_SCRIPT, ipv4Table, ipv6Table, port);
}

describeHostScriptRuns(
  'the script that asks whether the server listens where the relay reaches it (card #3806)',
  () => {
    it('F-2104 AC-48: a listener on the IPv4 loopback or the IPv4 wildcard is one the forward reaches', () => {
      deepStrictEqual(
        [
          reaches([tableRow(LOOPBACK, PORT)], []),
          reaches([tableRow(WILDCARD, PORT)], []),
          reaches([tableRow(ROUTED, PORT), tableRow(LOOPBACK, PORT)], []),
        ],
        [
          'remote-oss-listening=yes',
          'remote-oss-listening=yes',
          'remote-oss-listening=yes',
        ],
      );
    });

    it('F-2104 AC-48: a listener on the routed address alone, which is what remote.SSH.bindHost makes, is not counted', () => {
      deepStrictEqual(
        [
          reaches([tableRow(ROUTED, PORT)], []),
          reaches([tableRow(ROUTED, PORT)], [tableRow(LINK_LOCAL, PORT)]),
        ],
        ['remote-oss-listening=no', 'remote-oss-listening=no'],
      );
    });

    it('F-2104 AC-48: in the IPv6 table the wildcard and the IPv4-mapped loopback are reached, the IPv6 loopback and another address are not', () => {
      deepStrictEqual(
        [
          reaches([], [tableRow(WILDCARD_6, PORT)]),
          reaches([], [tableRow(MAPPED_LOOPBACK, PORT)]),
          reaches([], [tableRow(LOOPBACK_6, PORT)]),
          reaches([], [tableRow(LINK_LOCAL, PORT)]),
        ],
        [
          'remote-oss-listening=yes',
          'remote-oss-listening=yes',
          'remote-oss-listening=no',
          'remote-oss-listening=no',
        ],
      );
    });

    it('F-2104 AC-48: another port, a socket that does not listen, and a table that is not there are not the server listening', () => {
      deepStrictEqual(
        [
          reaches([tableRow(LOOPBACK, PORT + 1)], []),
          reaches([tableRow(LOOPBACK, PORT, '01')], []),
          reaches([], [tableRow(WILDCARD_6, PORT, '06')]),
          reaches(undefined, undefined),
        ],
        [
          'remote-oss-listening=no',
          'remote-oss-listening=no',
          'remote-oss-listening=no',
          'remote-oss-listening=no',
        ],
      );
    });

    it('F-2104 AC-48: the script that asks whether the server is up at all counts a listener on any address, and still not another port or state', () => {
      deepStrictEqual(
        [
          anywhere([tableRow(ROUTED, PORT)], []),
          anywhere([], [tableRow(LOOPBACK_6, PORT)]),
          anywhere([], [tableRow(LINK_LOCAL, PORT)]),
          anywhere([tableRow(ROUTED, PORT + 1)], []),
          anywhere([tableRow(ROUTED, PORT, '01')], []),
          anywhere(undefined, undefined),
        ],
        [
          'remote-oss-listening=yes',
          'remote-oss-listening=yes',
          'remote-oss-listening=yes',
          'remote-oss-listening=no',
          'remote-oss-listening=no',
          'remote-oss-listening=no',
        ],
      );
    });
  },
);
