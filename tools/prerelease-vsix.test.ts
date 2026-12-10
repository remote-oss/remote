import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {crc32, deflateRawSync} from 'node:zlib';
import {
  channelFactsOf,
  checkCommand,
  PRERELEASE_PROPERTY,
  preReleaseProblems,
  releaseProblems,
  sha256Of,
  zipEntry,
} from './prerelease-vsix.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

/** One entry of a test archive: its name, its text, and whether it is stored rather than deflated. */
interface Entry {
  name: string;
  text: string;
  stored?: boolean;
}

/** A zip archive of `entries`, as vsce's zip library lays one out: local headers, then the central directory. */
function zipOf(entries: readonly Entry[], comment = ''): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const content = Buffer.from(entry.text);
    const method = entry.stored === true ? 0 : 8;
    const data = method === 0 ? content : deflateRawSync(content);
    const name = Buffer.from(entry.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(content), 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(directory.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Buffer.concat([...locals, directory, endRecord, Buffer.from(comment)]);
}

/** A VSIX manifest as vsce 2.26.0 writes one, at `version`, with the pre-release property when `preRelease` is given. */
function manifestXml(version: string, preRelease?: string): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">',
    '  <Metadata>',
    `    <Identity Language="en-US" Id="remote-ssh" Version="${version}" Publisher="remote-oss" />`,
    '    <Properties>',
    '      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.125.0" />',
    ...(preRelease === undefined
      ? []
      : [
          `      <Property Id="${PRERELEASE_PROPERTY}" Value="${preRelease}" />`,
        ]),
    '    </Properties>',
    '  </Metadata>',
    '</PackageManifest>',
  ].join('\n');
}

describe('prerelease-vsix (ADR-0017)', () => {
  let workspace: TemporaryWorkspace;

  beforeEach(() => {
    workspace = new TemporaryWorkspace('prerelease-vsix');
  });

  afterEach(() => {
    workspace.remove();
  });

  /** Writes the zip of `entries` to `file` in the workspace, and gives its path. */
  function writeZip(file: string, entries: readonly Entry[]): string {
    const full = path.join(workspace.root, file);
    writeFileSync(full, zipOf(entries));
    return full;
  }

  /** Writes a VSIX holding `manifest` as its extension.vsixmanifest, and gives its path. */
  function writeVsix(file: string, manifest: string): string {
    return writeZip(file, [
      {name: '[Content_Types].xml', text: '<Types />', stored: true},
      {name: 'extension.vsixmanifest', text: manifest},
      {name: 'extension/package.json', text: '{}'},
    ]);
  }

  describe('zipEntry', () => {
    it('reads a deflated and a stored entry through the central directory, past a trailing comment', () => {
      const archive = zipOf(
        [
          {name: 'a.txt', text: 'stored text', stored: true},
          {name: 'extension.vsixmanifest', text: 'deflated text'},
        ],
        'a comment',
      );
      deepStrictEqual(
        [
          zipEntry(archive, 'a.txt')?.toString(),
          zipEntry(archive, 'extension.vsixmanifest')?.toString(),
          zipEntry(archive, 'extension/extension.vsixmanifest'),
        ],
        ['stored text', 'deflated text', undefined],
      );
    });

    it('refuses an entry listed twice, since a reader could take either', () => {
      throws(
        () =>
          zipEntry(
            zipOf([
              {name: 'extension.vsixmanifest', text: 'one'},
              {name: 'extension.vsixmanifest', text: 'two'},
            ]),
            'extension.vsixmanifest',
          ),
        /lists extension.vsixmanifest 2 times/,
      );
    });

    it('refuses what is no zip, a damaged central directory, a missing local header, a cut entry and another method', () => {
      const archive = zipOf([{name: 'm', text: 'manifest', stored: true}]);
      const directoryAt = archive.readUInt32LE(archive.length - 22 + 16);
      const damagedDirectory = Buffer.from(archive);
      damagedDirectory.writeUInt32LE(0, directoryAt);
      const noLocalHeader = Buffer.from(archive);
      noLocalHeader.writeUInt32LE(0, 0);
      const cutShort = Buffer.from(archive);
      cutShort.writeUInt32LE(0xffff, directoryAt + 20);
      const otherMethod = Buffer.from(archive);
      otherMethod.writeUInt16LE(12, directoryAt + 10);
      const messages = [
        Buffer.from('not a zip at all, but long enough to search'),
        damagedDirectory,
        noLocalHeader,
        cutShort,
        otherMethod,
      ].map(bytes => {
        try {
          zipEntry(bytes, 'm');
          return 'no error';
        } catch (error) {
          return (error as Error).message;
        }
      });
      deepStrictEqual(messages, [
        'no zip end-of-central-directory record',
        'the zip central directory is damaged',
        "m's local header is missing",
        'm runs past the end of the archive',
        'm is packed with method 12',
      ]);
    });
  });

  describe('the channel facts and the two checks', () => {
    it('reads the identity version and the property value, whatever the attribute order', () => {
      deepStrictEqual(
        [
          channelFactsOf(manifestXml('0.3.2026120306', 'true')),
          channelFactsOf(
            `<Identity Version="0.2.0" Id="x"/><Property Value="false" Id="${PRERELEASE_PROPERTY}"/>`,
          ),
          channelFactsOf('<PackageManifest />'),
        ],
        [
          {version: '0.3.2026120306', preRelease: 'true'},
          {version: '0.2.0', preRelease: 'false'},
          {version: undefined, preRelease: undefined},
        ],
      );
    });

    it('passes a pre-release with the property "true" at the computed version, and names each other case', () => {
      deepStrictEqual(
        [
          preReleaseProblems(
            {version: '0.3.2026120306', preRelease: 'true'},
            '0.3.2026120306',
          ),
          preReleaseProblems(
            {version: '0.3.2026120306', preRelease: undefined},
            '0.3.2026120306',
          ),
          preReleaseProblems(
            {version: '0.3.2026120305', preRelease: 'false'},
            '0.3.2026120306',
          ),
        ],
        [
          [],
          [`the manifest's ${PRERELEASE_PROPERTY} is missing, not "true"`],
          [
            `the manifest's ${PRERELEASE_PROPERTY} is "false", not "true"`,
            "the manifest's version is 0.3.2026120305, not 0.3.2026120306",
          ],
        ],
      );
    });

    it("the mirror check passes releases on even minors and 0.1, and refuses the property, odd minors above 0.1 and a version that isn't plain", () => {
      deepStrictEqual(
        ['0.1.1', '0.2.0', '1.0.0', '0.3.2026120306', '1.1.0', '0.2.0-rc.1']
          .map(version => releaseProblems({version, preRelease: undefined}))
          .concat([releaseProblems({version: '0.2.0', preRelease: 'true'})]),
        [
          [],
          [],
          [],
          [
            "the manifest's version 0.3.2026120306 has an odd minor above 0.1, which only pre-releases take",
          ],
          [
            "the manifest's version 1.1.0 has an odd minor above 0.1, which only pre-releases take",
          ],
          ["the manifest's version 0.2.0-rc.1 is not major.minor.patch"],
          [
            `the manifest carries ${PRERELEASE_PROPERTY}: a pre-release, which prerelease.yml publishes`,
          ],
        ],
      );
    });
  });

  describe('the command', () => {
    it('passes a pre-release VSIX and gives its sha256, and checks it against the one the build recorded', () => {
      const vsix = writeVsix('pre.vsix', manifestXml('0.3.2026120306', 'true'));
      const {sha256} = checkCommand(['pre-release', vsix, '0.3.2026120306']);
      deepStrictEqual(
        [
          sha256?.length,
          checkCommand(['pre-release', vsix, '0.3.2026120306', String(sha256)]),
          checkCommand(['pre-release', vsix, '0.3.2026120306', 'f'.repeat(64)])
            .problems,
        ],
        [
          64,
          {problems: [], sha256},
          [
            `${vsix}: its sha256 is ${String(sha256)}, not ${'f'.repeat(64)}, the one the build recorded`,
          ],
        ],
      );
    });

    it('refuses a pre-release VSIX in the release check, and passes a release VSIX there', () => {
      const preRelease = writeVsix(
        'pre.vsix',
        manifestXml('0.3.2026120306', 'true'),
      );
      const release = writeVsix('release.vsix', manifestXml('0.2.0'));
      deepStrictEqual(
        [
          checkCommand(['release', preRelease]).problems,
          checkCommand(['release', release]).problems,
          checkCommand(['pre-release', release, '0.2.0']).problems,
        ],
        [
          [
            `${preRelease}: the manifest carries ${PRERELEASE_PROPERTY}: a pre-release, which prerelease.yml publishes`,
            `${preRelease}: the manifest's version 0.3.2026120306 has an odd minor above 0.1, which only pre-releases take`,
          ],
          [],
          [
            `${release}: the manifest's ${PRERELEASE_PROPERTY} is missing, not "true"`,
          ],
        ],
      );
    });

    it('names a file that is missing or holds no manifest, and a wrong command line', () => {
      const missing = path.join(workspace.root, 'missing.vsix');
      const noManifest = writeZip('nomanifest.vsix', [
        {name: 'extension/package.json', text: '{}'},
      ]);
      deepStrictEqual(
        [
          checkCommand(['release', missing]).problems.map(problem =>
            problem.slice(0, `${missing}: ENOENT`.length),
          ),
          checkCommand(['release', noManifest]).problems,
          checkCommand(['pre-release', noManifest]).problems,
          checkCommand(['other', noManifest]).problems,
          checkCommand([]).problems,
        ],
        [
          [`${missing}: ENOENT`],
          [`${noManifest}: ${noManifest} holds no extension.vsixmanifest`],
          [
            'usage: prerelease-vsix.ts pre-release <vsix> <version> [<sha256>] | release <vsix>',
          ],
          [
            'usage: prerelease-vsix.ts pre-release <vsix> <version> [<sha256>] | release <vsix>',
          ],
          [
            'usage: prerelease-vsix.ts pre-release <vsix> <version> [<sha256>] | release <vsix>',
          ],
        ],
      );
    });

    it('runs as a script: prints the sha256 and exits 0, or names the problem and exits 1', () => {
      const preRelease = writeVsix(
        'pre.vsix',
        manifestXml('0.3.2026120306', 'true'),
      );
      /** Runs the script with `commandArguments`. */
      function runScript(commandArguments: string[]) {
        return spawnSync(
          process.execPath,
          [
            path.join(REPOSITORY_ROOT, 'tools', 'prerelease-vsix.ts'),
            ...commandArguments,
          ],
          {encoding: 'utf8'},
        );
      }
      const passed = runScript(['pre-release', preRelease, '0.3.2026120306']);
      const refused = runScript(['release', preRelease]);
      deepStrictEqual(
        [
          passed.status,
          passed.stdout.trim().length,
          refused.status,
          refused.stderr.split('\n')[0],
        ],
        [
          0,
          64,
          1,
          `prerelease-vsix: ${preRelease}: the manifest carries ${PRERELEASE_PROPERTY}: a pre-release, which prerelease.yml publishes`,
        ],
      );
    });
  });

  it('the sha256 is the hex digest of the bytes', () => {
    strictEqual(
      sha256Of(Buffer.from('abc')),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
