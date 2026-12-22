import {deepStrictEqual} from 'node:assert';
import {
  allowedRedirectHosts,
  clientArchiveFileName,
  REFERENCE_LAYOUT_APPLICATION_NAMES,
  keepsReferenceLayout,
  REFERENCE_UPDATE_HOST,
  referenceServerArchiveName,
  volumeServerFolder,
} from '../../src/index.ts';
import {updateServicePlatform} from '../../src/product-table.ts';

describe('reference-layout application names (card product-01 table)', () => {
  it('REFERENCE_LAYOUT_APPLICATION_NAMES is the two names, frozen', () => {
    deepStrictEqual(
      [
        REFERENCE_LAYOUT_APPLICATION_NAMES,
        Object.isFrozen(REFERENCE_LAYOUT_APPLICATION_NAMES),
      ],
      [['code', 'code-insiders'], true],
    );
  });

  it("keepsReferenceLayout('code') and ('code-insiders') -> true", () => {
    deepStrictEqual(
      [keepsReferenceLayout('code'), keepsReferenceLayout('code-insiders')],
      [true, true],
    );
  });

  it("keepsReferenceLayout('codium'), ('code-oss'), ('Code') and ('') -> false", () => {
    deepStrictEqual(
      [
        keepsReferenceLayout('codium'),
        keepsReferenceLayout('code-oss'),
        keepsReferenceLayout('Code'),
        keepsReferenceLayout(''),
      ],
      [false, false, false, false],
    );
  });

  it("volumeServerFolder('code') and ('code-insiders') -> the shared folder", () => {
    deepStrictEqual(
      [volumeServerFolder('code'), volumeServerFolder('code-insiders')],
      ['vscode-server', 'vscode-server'],
    );
  });

  it("volumeServerFolder('codium') and ('synthetic-editor') -> the editor's own folder", () => {
    deepStrictEqual(
      [volumeServerFolder('codium'), volumeServerFolder('synthetic-editor')],
      ['codium-server', 'synthetic-editor-server'],
    );
  });
});

describe('the hosts a download may be redirected to', () => {
  it('release assets of github.com come from two other hosts', () => {
    deepStrictEqual(allowedRedirectHosts('github.com'), [
      'objects.githubusercontent.com',
      'release-assets.githubusercontent.com',
    ]);
  });

  it('the source host is matched in any letter case', () => {
    deepStrictEqual(allowedRedirectHosts('GitHub.com').length, 2);
  });

  it('a source with no entry may not be redirected to another host', () => {
    deepStrictEqual(allowedRedirectHosts('download.example.invalid'), []);
  });
});

describe('the client’s archive file name (F-0503 BR-5, #4730)', () => {
  it('the update service’s platform token is linux-alpine for Alpine on x64 and the two names joined by a dash for every other pair', () => {
    deepStrictEqual(
      [
        ['alpine', 'x64'],
        ['alpine', 'arm64'],
        ['linux', 'x64'],
      ].map(([operatingSystem = '', architecture = '']) =>
        updateServicePlatform(operatingSystem, architecture),
      ),
      ['linux-alpine', 'alpine-arm64', 'linux-x64'],
    );
  });

  it('the file name is vscode-server, the token and the quality for every product but stable', () => {
    deepStrictEqual(
      [
        clientArchiveFileName('alpine', 'x64', 'stable'),
        clientArchiveFileName('alpine', 'arm64', 'insider'),
        clientArchiveFileName('linux', 'x64', 'insider'),
      ],
      [
        'vscode-server-linux-alpine.tar.gz',
        'vscode-server-alpine-arm64-insider.tar.gz',
        'vscode-server-linux-x64-insider.tar.gz',
      ],
    );
  });
});

describe('the reference update host and its server archive name (F-7902 rule 4)', () => {
  it('F-7902 rule 4: the reference update host is update.code.visualstudio.com', () => {
    deepStrictEqual(REFERENCE_UPDATE_HOST, 'update.code.visualstudio.com');
  });

  it('F-7902 rule 4: the archive name is vscode-server, the quality and the platform, with unknown for no quality', () => {
    deepStrictEqual(
      [
        referenceServerArchiveName('stable', 'linux-x64'),
        referenceServerArchiveName('insider', 'linux-arm64'),
        referenceServerArchiveName(undefined, 'linux-alpine'),
      ],
      [
        'vscode-server-stable-linux-x64.tar.gz',
        'vscode-server-insider-linux-arm64.tar.gz',
        'vscode-server-unknown-linux-alpine.tar.gz',
      ],
    );
  });
});
