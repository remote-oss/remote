/**
 * @fileoverview prerelease-vsix: what a VSIX's own `extension.vsixmanifest` says about its channel, and the two checks
 * that read it before an upload (ADR-0017, decisions 3 and 4). A pre-release VSIX must carry the pre-release property
 * (`PRERELEASE_PROPERTY`) with the value `true`, which `vsce package --pre-release` writes (ovsx 1.4.0
 * ignores `--pre-release` for a prebuilt VSIX, so the flag can't be added at upload), and the version the run computed.
 * A release VSIX, which `publish.yml` uploads, must carry no such property and no odd minor above 0.1: odd minors are
 * the pre-releases', and 0.1 is the one odd-minor release line.
 *
 *     node tools/prerelease-vsix.ts pre-release <vsix> <version> [<sha256>]   prerelease.yml, before any upload
 *     node tools/prerelease-vsix.ts release <vsix>                           publish.yml, before the upload
 *
 * Each prints the VSIX's sha256 when it passes, or fails naming what is wrong. With `<sha256>`, the VSIX's own must
 * equal it: the publish job checks the file it downloaded against the one the build job recorded.
 *
 * It imports only Node's own modules and `repository.ts`, so publish.yml runs it from a sparse checkout without an
 * install.
 */

import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {isMainModule, messageOf} from './repository.ts';

/** The manifest property that marks a VSIX as a pre-release (vsce 2.26.0's `toVsixManifest`). */
export const PRERELEASE_PROPERTY = 'Microsoft.VisualStudio.Code.PreRelease';

/** The VSIX's own manifest, at the root of the archive. */
const VSIX_MANIFEST = 'extension.vsixmanifest';

/** The zip records' signatures (APPNOTE 4.3.7, 4.3.12, 4.3.16). */
const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;

/** The end record's fixed size, and the longest comment that may follow it. */
const END_RECORD_SIZE = 22;
const LONGEST_COMMENT = 0xffff;

/** The compression methods a VSIX's entries use: stored, and deflated. */
const STORED = 0;
const DEFLATED = 8;

/** Where the end-of-central-directory record of `archive` starts; throws when there is none. */
function endRecordOf(archive: Buffer): number {
  const lowest = Math.max(
    0,
    archive.length - END_RECORD_SIZE - LONGEST_COMMENT,
  );
  for (
    let position = archive.length - END_RECORD_SIZE;
    position >= lowest;
    position -= 1
  ) {
    if (archive.readUInt32LE(position) === END_OF_CENTRAL_DIRECTORY) {
      return position;
    }
  }
  throw new Error('no zip end-of-central-directory record');
}

/** The bytes of the entry at the local header `offset` of `archive`, `size` bytes long, packed with `method`. */
function entryBytes(
  archive: Buffer,
  offset: number,
  size: number,
  method: number,
  name: string,
): Buffer {
  if (archive.readUInt32LE(offset) !== LOCAL_HEADER) {
    throw new Error(`${name}'s local header is missing`);
  }
  const start =
    offset +
    30 +
    archive.readUInt16LE(offset + 26) +
    archive.readUInt16LE(offset + 28);
  if (start + size > archive.length) {
    throw new Error(`${name} runs past the end of the archive`);
  }
  const data = archive.subarray(start, start + size);
  if (method === STORED) {
    return data;
  }
  if (method === DEFLATED) {
    return inflateRawSync(data);
  }
  throw new Error(`${name} is packed with method ${String(method)}`);
}

/**
 * The content of the entry `name` in the zip `archive`, read through its central directory, or undefined when it has
 * none. Throws for a damaged archive, or for an entry that is listed twice, since a reader could then take either.
 */
export function zipEntry(archive: Buffer, name: string): Buffer | undefined {
  const endRecord = endRecordOf(archive);
  const count = archive.readUInt16LE(endRecord + 10);
  let offset = archive.readUInt32LE(endRecord + 16);
  const found: Buffer[] = [];
  for (let index = 0; index < count; index += 1) {
    if (archive.readUInt32LE(offset) !== CENTRAL_HEADER) {
      throw new Error('the zip central directory is damaged');
    }
    const nameLength = archive.readUInt16LE(offset + 28);
    const entryName = archive.toString(
      'utf8',
      offset + 46,
      offset + 46 + nameLength,
    );
    if (entryName === name) {
      found.push(
        entryBytes(
          archive,
          archive.readUInt32LE(offset + 42),
          archive.readUInt32LE(offset + 20),
          archive.readUInt16LE(offset + 10),
          name,
        ),
      );
    }
    offset +=
      46 +
      nameLength +
      archive.readUInt16LE(offset + 30) +
      archive.readUInt16LE(offset + 32);
  }
  if (found.length > 1) {
    throw new Error(`the archive lists ${name} ${String(found.length)} times`);
  }
  return found[0];
}

/** What a VSIX manifest says about the channel: its identity's version, and its pre-release property's value. */
export interface ChannelFacts {
  version: string | undefined;
  preRelease: string | undefined;
}

/** The attributes of one XML start tag's text, by name. */
function attributesOf(startTag: string): Map<string, string> {
  return new Map(
    [...startTag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)].map(
      match => [String(match[1]), String(match[2])] as const,
    ),
  );
}

/** The channel facts of the VSIX manifest `manifestXml`: the `Identity` element's `Version`, and the property's `Value`. */
export function channelFactsOf(manifestXml: string): ChannelFacts {
  const identity = /<Identity\b[^>]*>/.exec(manifestXml);
  const property = [...manifestXml.matchAll(/<Property\b[^>]*>/g)]
    .map(match => attributesOf(match[0]))
    .find(attributes => attributes.get('Id') === PRERELEASE_PROPERTY);
  return {
    version:
      identity === null ? undefined : attributesOf(identity[0]).get('Version'),
    preRelease: property?.get('Value'),
  };
}

/** What is wrong with a pre-release VSIX whose manifest says `facts`, for the computed `version`; none when it passes. */
export function preReleaseProblems(
  facts: ChannelFacts,
  version: string,
): string[] {
  return [
    ...(facts.preRelease === 'true'
      ? []
      : [
          `the manifest's ${PRERELEASE_PROPERTY} is ${facts.preRelease === undefined ? 'missing' : `"${facts.preRelease}"`}, not "true"`,
        ]),
    ...(facts.version === version
      ? []
      : [`the manifest's version is ${String(facts.version)}, not ${version}`]),
  ];
}

/** What is wrong with a release VSIX whose manifest says `facts`; none when `publish.yml` may upload it. */
export function releaseProblems(facts: ChannelFacts): string[] {
  const parts = /^(\d+)\.(\d+)\.\d+$/.exec(facts.version ?? '');
  const major = Number(parts?.[1]);
  const minor = Number(parts?.[2]);
  return [
    ...(facts.preRelease === undefined
      ? []
      : [
          `the manifest carries ${PRERELEASE_PROPERTY}: a pre-release, which prerelease.yml publishes`,
        ]),
    ...(parts === null
      ? [
          `the manifest's version ${String(facts.version)} is not major.minor.patch`,
        ]
      : minor % 2 === 1 && (major > 0 || minor > 1)
        ? [
            `the manifest's version ${String(facts.version)} has an odd minor above 0.1, which only pre-releases take`,
          ]
        : []),
  ];
}

/** The sha256 of `bytes`, in hex. */
export function sha256Of(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** The channel facts of the VSIX file `file`; throws when it has no manifest or isn't a zip. */
export function vsixChannelFacts(file: string): ChannelFacts {
  const manifest = zipEntry(readFileSync(file), VSIX_MANIFEST);
  if (manifest === undefined) {
    throw new Error(`${file} holds no ${VSIX_MANIFEST}`);
  }
  return channelFactsOf(manifest.toString('utf8'));
}

/**
 * The problems of the command line `commandArguments` (after the script's name) and the VSIX it names, with the
 * VSIX's sha256 when there are none.
 */
export function checkCommand(commandArguments: readonly string[]): {
  problems: string[];
  sha256?: string;
} {
  const [mode, file, version, expected] = commandArguments;
  if (
    file === undefined ||
    (mode === 'pre-release' && version === undefined) ||
    (mode !== 'pre-release' && mode !== 'release')
  ) {
    return {
      problems: [
        'usage: prerelease-vsix.ts pre-release <vsix> <version> [<sha256>] | release <vsix>',
      ],
    };
  }
  let facts: ChannelFacts;
  let sha256: string;
  try {
    facts = vsixChannelFacts(file);
    sha256 = sha256Of(readFileSync(file));
  } catch (error) {
    return {problems: [`${file}: ${messageOf(error)}`]};
  }
  const problems = (
    mode === 'release'
      ? releaseProblems(facts)
      : [
          ...preReleaseProblems(facts, String(version)),
          ...(expected === undefined || expected === sha256
            ? []
            : [
                `its sha256 is ${sha256}, not ${expected}, the one the build recorded`,
              ]),
        ]
  ).map(problem => `${file}: ${problem}`);
  return problems.length === 0 ? {problems, sha256} : {problems};
}

if (isMainModule(import.meta.url)) {
  const {problems, sha256} = checkCommand(process.argv.slice(2));
  for (const problem of problems) {
    console.error(`prerelease-vsix: ${problem}`);
  }
  if (sha256 !== undefined) {
    console.log(sha256);
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
