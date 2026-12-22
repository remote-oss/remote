/**
 * @fileoverview hostListeningAddresses against each platform's listing: the program it runs and the addresses it
 * gives, in the order the listing writes them.
 */

import {deepStrictEqual, rejects} from 'node:assert';
import {
  hostListeningAddresses,
  type ListingRunner,
} from '../tests/acceptance/windows/host-listeners.ts';

const SS_LISTING = `State  Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 0      4096       0.0.0.0:22        0.0.0.0:*
LISTEN 0      511      127.0.0.1:8000      0.0.0.0:*
LISTEN 0      511          [::1]:8000         [::]:*
`;

const DOUBLED_SS_LISTING = `State  Recv-Q Send-Q Local Address:Port Peer Address:Port
LISTEN 0      4096       0.0.0.0:22        0.0.0.0:*
LISTEN 0      4096       0.0.0.0:22        0.0.0.0:*
`;

const NETSTAT_TCP = `Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012
  TCP    127.0.0.1:8000         0.0.0.0:0              LISTENING       4242
  TCP    127.0.0.1:50000        127.0.0.1:50001        ESTABLISHED     4242
`;

const NETSTAT_TCP6 = `Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    [::]:135               [::]:0                 LISTENING       1012
  TCP    [::1]:8000             [::]:0                 LISTENING       4242
`;

const NETSTAT_DARWIN = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)
tcp4       0      0  127.0.0.1.8000         *.*                    LISTEN
tcp4       0      0  *.22                   *.*                    LISTEN
tcp6       0      0  ::1.8000               *.*                    LISTEN
tcp6       0      0  *.5000                 *.*                    LISTEN
tcp4       0      0  127.0.0.1.50000        127.0.0.1.50001        ESTABLISHED
`;

const NETSTAT_TCP_DUP = `Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1012
  TCP    127.0.0.1:8000         0.0.0.0:0              LISTENING       4242
`;

const NETSTAT_TCP6_DUP = `Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    [::1]:8000             [::]:0                 LISTENING       4242
`;

/** A runner that gives the output it was told for each program's arguments and records every call it was asked. */
function fakeRunner(outputs: Array<[readonly string[], string]>): {
  calls: Array<[string, readonly string[]]>;
  runner: ListingRunner;
} {
  const calls: Array<[string, readonly string[]]> = [];
  function runner(file: string, argv: readonly string[]): Promise<string> {
    calls.push([file, [...argv]]);
    const match = outputs.find(
      ([given]) =>
        given.length === argv.length &&
        given.every((part, index) => part === argv[index]),
    );
    if (match === undefined) {
      return Promise.reject(
        new Error(`no listing for ${file} ${argv.join(' ')}`),
      );
    }
    return Promise.resolve(match[1]);
  }
  return {calls, runner};
}

describe('hostListeningAddresses', () => {
  it('linux: ss -ltn, the 4th field of every line after the first', async () => {
    const {calls, runner} = fakeRunner([[['-ltn'], SS_LISTING]]);
    deepStrictEqual(
      [await hostListeningAddresses('linux', runner), calls],
      [['0.0.0.0:22', '127.0.0.1:8000', '[::1]:8000'], [['ss', ['-ltn']]]],
    );
  });

  it('win32: netstat for TCP and TCPv6, the 2nd field of every LISTENING row', async () => {
    const {calls, runner} = fakeRunner([
      [['-ano', '-p', 'TCP'], NETSTAT_TCP],
      [['-ano', '-p', 'TCPv6'], NETSTAT_TCP6],
    ]);
    deepStrictEqual(
      [await hostListeningAddresses('win32', runner), calls],
      [
        ['0.0.0.0:135', '127.0.0.1:8000', '[::]:135', '[::1]:8000'],
        [
          ['netstat', ['-ano', '-p', 'TCP']],
          ['netstat', ['-ano', '-p', 'TCPv6']],
        ],
      ],
    );
  });

  it('darwin: netstat -anv, the local field with its last dot made a colon, tcp6 bracketed', async () => {
    const {calls, runner} = fakeRunner([
      [['-anv', '-p', 'tcp'], NETSTAT_DARWIN],
    ]);
    deepStrictEqual(
      [await hostListeningAddresses('darwin', runner), calls],
      [
        ['127.0.0.1:8000', '0.0.0.0:22', '[::1]:8000', '0.0.0.0:5000'],
        [['netstat', ['-anv', '-p', 'tcp']]],
      ],
    );
  });

  it('another platform: rejects with the platform named, and runs nothing', async () => {
    function runner(): Promise<string> {
      return Promise.reject(new Error('no program on this platform'));
    }
    await rejects(
      hostListeningAddresses('aix', runner),
      (error: Error) =>
        error.message === 'no listing of listening ports on aix',
    );
  });

  it('two equal lines give one address', async () => {
    const {runner} = fakeRunner([[['-ltn'], DOUBLED_SS_LISTING]]);
    deepStrictEqual(await hostListeningAddresses('linux', runner), [
      '0.0.0.0:22',
    ]);
  });

  it('the win32 parse dedupes an address its listings give twice', async () => {
    const {runner} = fakeRunner([
      [['-ano', '-p', 'TCP'], NETSTAT_TCP_DUP],
      [['-ano', '-p', 'TCPv6'], NETSTAT_TCP6_DUP],
    ]);
    deepStrictEqual(await hostListeningAddresses('win32', runner), [
      '0.0.0.0:135',
      '127.0.0.1:8000',
      '[::1]:8000',
    ]);
  });
});
