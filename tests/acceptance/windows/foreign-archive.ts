/**
 * @fileoverview What the rows of F-2406 need to turn the run's own server archive into one for another architecture (card
 * #2948): which entry of its listing is the `node` program, the machine an ELF header must name instead of this one, the
 * header with that machine, and the archive's own tar stream with that machine written into its `node` file and nothing
 * else changed (card #5563). It imports nothing from the harness, so that the tools project can test it.
 */

/** The offset of the two bytes of an ELF header that name its machine. */
export const ELF_MACHINE_OFFSET = 18;

/** The machine of ELF headers for x86-64 and for AArch64, as the two little-endian bytes the header holds. */
const X86_64_MACHINE = Buffer.from([0x3e, 0x00]);
const AARCH64_MACHINE = Buffer.from([0xb7, 0x00]);

/** The machine bytes that name the architecture this machine is not: AArch64 on an x64 machine, else x86-64. */
export function otherMachine(architecture: string): Buffer {
  return architecture === 'x64' ? AARCH64_MACHINE : X86_64_MACHINE;
}

/** `header`, the start of an ELF file, with its machine field set to `machine`; fails naming the reason for a file that is no little-endian ELF. */
export function withElfMachine(header: Buffer, machine: Buffer): Buffer {
  if (
    header.length < ELF_MACHINE_OFFSET + 2 ||
    header.subarray(0, 4).toString('latin1') !== '\u007fELF'
  ) {
    throw new Error('the file does not start with an ELF header');
  }
  if (header[5] !== 1) {
    throw new Error(
      'the ELF file is not little-endian, so its machine field is not these two bytes',
    );
  }
  const patched = Buffer.from(header);
  machine.copy(patched, ELF_MACHINE_OFFSET);
  return patched;
}

/** The entry of a `tar -t` listing that is the file `node`, as it is listed; fails naming how many entries match unless exactly one does. */
export function nodeEntryOf(listing: readonly string[]): string {
  const entries = listing
    .map(line => line.trim())
    .filter(line => line !== '' && !line.endsWith('/'))
    .filter(line => (line.split('/').at(-1) ?? '') === 'node');
  if (entries.length !== 1) {
    throw new Error(
      `the archive lists ${String(entries.length)} entries named node, and the row needs exactly one: ${JSON.stringify(entries)}`,
    );
  }
  return entries[0] ?? '';
}

/** The size of a tar block: a header takes one, and a file's bytes are padded to a whole number of them. */
const BLOCK_BYTES = 512;

/** The offsets and lengths of the fields of a tar header that the search reads. */
const NAME_FIELD = {start: 0, length: 100};
const SIZE_FIELD = {start: 124, length: 12};
const TYPE_OFFSET = 156;
const PREFIX_FIELD = {start: 345, length: 155};

/** The text of the field of `header`, up to its first NUL byte. */
function fieldOf(
  header: Buffer,
  field: {start: number; length: number},
): string {
  const bytes = header.subarray(field.start, field.start + field.length);
  const end = bytes.indexOf(0);
  return bytes.subarray(0, end === -1 ? bytes.length : end).toString('utf8');
}

/** The path a pax extended header's records give the entry after it, or none. */
function paxPathOf(records: Buffer): string | undefined {
  let position = 0;
  while (position < records.length) {
    const space = records.indexOf(0x20, position);
    const length = Number(records.subarray(position, space).toString('latin1'));
    const record = records
      .subarray(space + 1, position + length - 1)
      .toString('utf8');
    if (record.startsWith('path=')) {
      return record.slice('path='.length);
    }
    position += length;
  }
  return undefined;
}

/** `name` without its leading `./`, the form in which the two sides of a comparison meet. */
function plainName(name: string): string {
  return name.replace(/^\.\//u, '');
}

/** The offset in `stream` of the first byte of the file `entry`; fails naming the entry when the archive holds no such file. */
function dataOffsetOf(stream: Buffer, entry: string): number {
  let position = 0;
  let longName: string | undefined;
  let paxPath: string | undefined;
  while (position + BLOCK_BYTES <= stream.length) {
    const header = stream.subarray(position, position + BLOCK_BYTES);
    if (header.every(byte => byte === 0)) {
      break;
    }
    const size = Number.parseInt(fieldOf(header, SIZE_FIELD).trim() || '0', 8);
    const type = String.fromCharCode(header[TYPE_OFFSET] ?? 0);
    const dataStart = position + BLOCK_BYTES;
    const data = stream.subarray(dataStart, dataStart + size);
    if (type === 'L') {
      longName = fieldOf(data, {start: 0, length: data.length});
    } else if (type === 'x') {
      paxPath = paxPathOf(data);
    } else if (type !== 'g') {
      const prefix = fieldOf(header, PREFIX_FIELD);
      const written = fieldOf(header, NAME_FIELD);
      const name =
        paxPath ??
        longName ??
        (prefix === '' ? written : `${prefix}/${written}`);
      if (
        (type === '0' || type === '\0') &&
        plainName(name) === plainName(entry)
      ) {
        return dataStart;
      }
      longName = undefined;
      paxPath = undefined;
    }
    position = dataStart + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
  }
  throw new Error(`the archive holds no file ${entry}`);
}

/**
 * `stream`, an uncompressed tar stream, with the machine field of the ELF file `entry` set to `machine` and every other
 * byte as it was, the headers with their modes included. It works on the stream itself, so that no client's `tar` and
 * no client's file system decides what modes the archive carries (a Windows client keeps none when it unpacks one).
 */
export function withEntryElfMachine(
  stream: Buffer,
  entry: string,
  machine: Buffer,
): Buffer {
  const start = dataOffsetOf(stream, entry);
  const patched = Buffer.from(stream);
  withElfMachine(
    patched.subarray(start, start + ELF_MACHINE_OFFSET + 2),
    machine,
  ).copy(patched, start);
  return patched;
}
