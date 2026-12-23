import {deepStrictEqual} from 'node:assert';
import {
  ELF_MACHINE_OFFSET,
  nodeEntryOf,
  otherMachine,
  withElfMachine,
  withEntryElfMachine,
} from '../tests/acceptance/windows/foreign-archive.ts';

/** The start of a little-endian x86-64 ELF file: the magic, class, data, version, padding and the machine. */
function elfHeader(machine: number[]): Buffer {
  const header = Buffer.alloc(64);
  header.write('\u007fELF', 0, 'latin1');
  header[4] = 2;
  header[5] = 1;
  header[6] = 1;
  header[ELF_MACHINE_OFFSET] = machine[0] ?? 0;
  header[ELF_MACHINE_OFFSET + 1] = machine[1] ?? 0;
  return header;
}

/** One tar entry: a ustar header of `name` (with `prefix` in its prefix field), `content` padded to whole blocks. */
function tarEntry(
  name: string,
  content: Buffer,
  options: {type?: string; mode?: string; prefix?: string} = {},
): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, 'latin1');
  header.write(options.mode ?? '0000644', 100, 'latin1');
  header.write(
    `${content.length.toString(8).padStart(11, '0')}\0`,
    124,
    'latin1',
  );
  header.write(options.type ?? '0', 156, 'latin1');
  header.write('ustar\0', 257, 'latin1');
  header.write(options.prefix ?? '', 345, 'latin1');
  header.fill(0x20, 148, 156);
  const checksum = header.reduce((total, byte) => total + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512);
  return Buffer.concat([header, content, padding]);
}

/** The pax records that hold `text` as one record: its length in decimal, a space, the text and a newline. */
function paxRecords(text: string): Buffer {
  const body = ` ${text}\n`;
  let length = body.length + 1;
  while (String(length).length + body.length !== length) {
    length = String(length).length + body.length;
  }
  return Buffer.from(`${String(length)}${body}`);
}

/** A tar stream of `entries` and its two zero blocks. */
function tarOf(entries: Buffer[]): Buffer {
  return Buffer.concat([...entries, Buffer.alloc(1024)]);
}

/** The message of the failure `action` ends with, or `none`. */
function failureOf(action: () => unknown): string {
  try {
    action();
    return 'none';
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught);
  }
}

describe('the server archive of another architecture (card #2948, F-2406 AC-13)', () => {
  it('#2948: the machine to write is AArch64 on an x64 machine and x86-64 on any other', () => {
    deepStrictEqual(
      [otherMachine('x64'), otherMachine('arm64'), otherMachine('arm')].map(
        bytes => [...bytes],
      ),
      [
        [0xb7, 0x00],
        [0x3e, 0x00],
        [0x3e, 0x00],
      ],
    );
  });

  it('#2948: an ELF header gets the other machine in the two bytes at offset 18 and nothing else changes', () => {
    const header = elfHeader([0x3e, 0x00]);
    const patched = withElfMachine(header, otherMachine('x64'));
    const changed = [...patched].flatMap((byte, index) =>
      byte === header[index] ? [] : [index],
    );
    deepStrictEqual(
      [[...patched.subarray(18, 20)], changed, [...header.subarray(18, 20)]],
      [[0xb7, 0x00], [18], [0x3e, 0x00]],
    );
  });

  it('#2948, negative: a file that is no ELF, a big-endian one or one cut short is refused, naming why', () => {
    const bigEndian = elfHeader([0x3e, 0x00]);
    bigEndian[5] = 2;
    function refused(header: Buffer): string {
      return failureOf(() => withElfMachine(header, otherMachine('x64')));
    }
    deepStrictEqual(
      [
        refused(Buffer.from('#!/bin/sh\n'.repeat(8))),
        refused(bigEndian),
        refused(elfHeader([0x3e, 0x00]).subarray(0, 12)),
      ],
      [
        'the file does not start with an ELF header',
        'the ELF file is not little-endian, so its machine field is not these two bytes',
        'the file does not start with an ELF header',
      ],
    );
  });

  it('#2948: the node entry is found at the root of the archive or inside a top folder, and exactly one is needed', () => {
    deepStrictEqual(
      [
        nodeEntryOf(['bin/', 'node', 'bin/server.sh']),
        nodeEntryOf([
          './top/',
          './top/node',
          './top/node_modules/x',
          './top/out/main.js',
        ]),
        failureOf(() => nodeEntryOf(['a/node', 'b/node'])).slice(0, 38),
        failureOf(() => nodeEntryOf(['a/nodes', 'a/x'])).slice(0, 38),
      ],
      [
        'node',
        './top/node',
        'the archive lists 2 entries named node',
        'the archive lists 0 entries named node',
      ],
    );
  });

  it('#5563: the archive’s own stream gets the other machine in the node file and no other byte changes (x86-64 and AArch64 differ in the first byte of the machine field), so every mode stays', () => {
    const stream = tarOf([
      tarEntry('./top/', Buffer.alloc(0), {type: '5', mode: '0000755'}),
      tarEntry('./top/node', elfHeader([0x3e, 0x00]), {mode: '0000755'}),
      tarEntry('./top/launcher', Buffer.from('#!/bin/sh\n'), {mode: '0000755'}),
    ]);
    const patched = withEntryElfMachine(
      stream,
      './top/node',
      otherMachine('x64'),
    );
    const changed = [...patched].flatMap((byte, index) =>
      byte === stream[index] ? [] : [index],
    );
    deepStrictEqual(
      [changed, patched.length],
      [[1024 + ELF_MACHINE_OFFSET], stream.length],
    );
  });

  it('#5563: the node file is found by its name with or without a leading ./, in the prefix field, after a GNU long name and after a pax path, and a global header is skipped', () => {
    const longName = `top/${'deep/'.repeat(30)}node`;
    function foundIn(entries: Buffer[], entry: string): number {
      const stream = tarOf(entries);
      const patched = withEntryElfMachine(stream, entry, otherMachine('x64'));
      return [...patched].findIndex((byte, index) => byte !== stream[index]);
    }
    const binary = elfHeader([0x3e, 0x00]);
    deepStrictEqual(
      [
        foundIn([tarEntry('top/node', binary)], './top/node'),
        foundIn([tarEntry('node', binary, {prefix: 'top'})], 'top/node'),
        foundIn(
          [
            tarEntry('././@LongLink', Buffer.from(`${longName}\0`), {
              type: 'L',
            }),
            tarEntry('truncated', binary),
          ],
          longName,
        ),
        foundIn(
          [
            tarEntry('pax', paxRecords(`path=${longName}`), {type: 'x'}),
            tarEntry('truncated', binary),
          ],
          longName,
        ),
        foundIn(
          [
            tarEntry('global', paxRecords('comment=x'), {type: 'g'}),
            tarEntry('top/node', binary),
          ],
          'top/node',
        ),
      ],
      [512 + 18, 512 + 18, 1024 + 512 + 18, 1024 + 512 + 18, 1024 + 512 + 18],
    );
  });

  it('#5563, negative: an archive without the file, with the name only on a directory, or whose file is no ELF is refused, naming why', () => {
    const binary = elfHeader([0x3e, 0x00]);
    function refused(entries: Buffer[], entry: string): string {
      return failureOf(() =>
        withEntryElfMachine(tarOf(entries), entry, otherMachine('x64')),
      );
    }
    deepStrictEqual(
      [
        refused([tarEntry('top/other', binary)], 'top/node'),
        refused(
          [tarEntry('top/node', Buffer.alloc(0), {type: '5'})],
          'top/node',
        ),
        refused(
          [tarEntry('top/node', Buffer.from('#!/bin/sh\n'.repeat(8)))],
          'top/node',
        ),
        refused([], 'top/node'),
      ],
      [
        'the archive holds no file top/node',
        'the archive holds no file top/node',
        'the file does not start with an ELF header',
        'the archive holds no file top/node',
      ],
    );
  });
});
