import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  openVsxAddressOf,
  PINNED_EXTENSIONS,
  pinnedExtensionFilesOf,
  pinnedExtensionsLine,
  type PinnedExtensions,
  pinOf,
} from './acceptance-pinned-extensions.ts';
import {messageOf} from './repository.ts';

/** The bytes the rows serve for the pinned file, and a pin that matches them. */
const VSIX_BYTES = 'the pinned VSIX';

/** The sha256 of `text`. */
function sha256Of(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const PINS: PinnedExtensions = new Map([
  ['publisher.tool', {version: '1.2.3', sha256: sha256Of(VSIX_BYTES)}],
]);

/** A download that records each address and answers `served`. */
function recording(
  asked: string[],
  served = VSIX_BYTES,
): (address: string) => Promise<Uint8Array> {
  return address => {
    asked.push(address);
    return Promise.resolve(new TextEncoder().encode(served));
  };
}

/** What `pending` rejects with, as its message; empty when it resolves. */
async function failure(pending: Promise<unknown>): Promise<string> {
  try {
    await pending;
    return '';
  } catch (caught) {
    return messageOf(caught);
  }
}

describe('the pinned extensions (#3826)', () => {
  let folder = '';

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'acceptance-pinned-'));
  });

  afterEach(() => {
    rmSync(folder, {recursive: true, force: true});
  });

  it('#3826: Container Tools is pinned to one Open VSX release, by its version and its VSIX file’s sha256', () => {
    deepStrictEqual(
      {
        extensionIds: [...PINNED_EXTENSIONS.keys()],
        pinned: pinOf('ms-azuretools.vscode-containers'),
        address: openVsxAddressOf('ms-azuretools.vscode-containers', '2.4.5'),
      },
      {
        extensionIds: ['ms-azuretools.vscode-containers'],
        pinned: {
          version: '2.4.5',
          sha256:
            '2682ba725c8017867f8e90d7b7737946fa0bb6a897f9011db690917d7bc449f2',
        },
        address:
          'https://open-vsx.org/api/ms-azuretools/vscode-containers/2.4.5/file/ms-azuretools.vscode-containers-2.4.5.vsix',
      },
    );
  });

  it('#3826: an extension that has no pin is refused, naming the pinned ones', () => {
    let message = '';
    try {
      pinOf('other.tool', PINS);
    } catch (caught) {
      message = messageOf(caught);
    }
    deepStrictEqual(
      message,
      'other.tool is not a pinned extension; the pinned ones are publisher.tool',
    );
  });

  it('#3826: a missing file is downloaded from Open VSX, checked and kept in the cache under its id and version', async () => {
    const asked: string[] = [];
    const files = await pinnedExtensionFilesOf(
      folder,
      ['publisher.tool'],
      recording(asked),
      PINS,
    );
    const file = path.join(folder, 'publisher.tool-1.2.3.vsix');
    deepStrictEqual(
      {files: [...files], asked, bytes: readFileSync(file, 'utf8')},
      {
        files: [['publisher.tool', file]],
        asked: [
          'https://open-vsx.org/api/publisher/tool/1.2.3/file/publisher.tool-1.2.3.vsix',
        ],
        bytes: VSIX_BYTES,
      },
    );
  });

  it('#3826: a cached file that matches its sha256 is kept, with no download', async () => {
    const asked: string[] = [];
    writeFileSync(path.join(folder, 'publisher.tool-1.2.3.vsix'), VSIX_BYTES);
    await pinnedExtensionFilesOf(
      folder,
      ['publisher.tool'],
      recording(asked),
      PINS,
    );
    deepStrictEqual(asked.length, 0);
  });

  it('#3826: a cached file that does not match is downloaded again and replaced', async () => {
    const asked: string[] = [];
    const file = path.join(folder, 'publisher.tool-1.2.3.vsix');
    writeFileSync(file, 'a broken download');
    await pinnedExtensionFilesOf(
      folder,
      ['publisher.tool'],
      recording(asked),
      PINS,
    );
    deepStrictEqual(
      {asked: asked.length, bytes: readFileSync(file, 'utf8')},
      {asked: 1, bytes: VSIX_BYTES},
    );
  });

  it('#3826: a download that does not match the pin is refused and not written', async () => {
    const message = await failure(
      pinnedExtensionFilesOf(
        folder,
        ['publisher.tool'],
        recording([], 'another release'),
        PINS,
      ),
    );
    deepStrictEqual(
      {message, cached: readdirSync(folder)},
      {
        message:
          'publisher.tool 1.2.3 from https://open-vsx.org/api/publisher/tool/1.2.3/file/publisher.tool-1.2.3.vsix does not match its pinned sha256',
        cached: [],
      },
    );
  });

  it('#3826: an extension two launches install is fetched once', async () => {
    const asked: string[] = [];
    const files = await pinnedExtensionFilesOf(
      folder,
      ['publisher.tool', 'publisher.tool'],
      recording(asked),
      PINS,
    );
    deepStrictEqual(
      {files: files.size, asked: asked.length},
      {files: 1, asked: 1},
    );
  });

  it('#3826: the line after a launch’s own names each pinned extension’s id, version and sha256', () => {
    deepStrictEqual(
      pinnedExtensionsLine('tools', ['publisher.tool'], PINS),
      `acceptance: tools installs publisher.tool 1.2.3 (Open VSX, sha256 ${sha256Of(VSIX_BYTES)})`,
    );
  });
});
