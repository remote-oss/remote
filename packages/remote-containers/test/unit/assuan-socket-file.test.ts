import {deepStrictEqual} from 'node:assert';
import {assuanTargetOf} from '../../src/relays/assuan-socket-file.ts';

const NONCE = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');

describe('the socket files of GnuPG on Windows (F-1004, brief-personalization §2)', () => {
  it('F-1004 AC-26: the Assuan file of Gpg4win is a port, a line feed and a 16-byte nonce, which the client sends first, and nothing of the answer is skipped', () => {
    const target = assuanTargetOf(
      Buffer.concat([Buffer.from('53412\n'), NONCE]),
      4242,
    );
    deepStrictEqual(target, {port: 53412, handshake: NONCE, skip: 0});
  });

  it('F-1004 AC-26: the Cygwin file of Git Bash names a port and a cookie of four words, which the client sends in little-endian order with its own process, user and group numbers, and the 28 bytes of the answer are skipped', () => {
    const target = assuanTargetOf(
      Buffer.from(
        '!<socket >63488 s 44693F4F-E2572CA5-537862AB-248DFDEF\u0000',
      ),
      0x01020304,
    );
    deepStrictEqual(
      [target?.port, target?.handshake.toString('hex'), target?.skip],
      [
        63488,
        `4f3f6944a52c57e2ab627853effd8d2404030201${'00000000'.repeat(2)}`,
        28,
      ],
    );
  });

  it('F-1004 AC-26: a file that names no port, no line feed, a nonce of another size or no agent at all names nothing', () => {
    deepStrictEqual(
      [
        Buffer.from('53412'),
        Buffer.concat([Buffer.from('0\n'), NONCE]),
        Buffer.concat([Buffer.from('65536\n'), NONCE]),
        Buffer.concat([Buffer.from('port\n'), NONCE]),
        Buffer.concat([Buffer.from('53412\n'), NONCE.subarray(1)]),
        Buffer.from('!<socket >0 s 44693F4F-E2572CA5-537862AB-248DFDEF'),
        Buffer.from(''),
      ].map(contents => assuanTargetOf(contents, 1)),
      [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });
});
