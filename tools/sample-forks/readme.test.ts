import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {forkReadme, OPEN_VSX_PAGE, SAMPLE_LABELS} from './readme.ts';

/** Upstream's README of each sample, by the sample's name, as it was when the forks were made. */
const TEST_DATA = path.join(import.meta.dirname, 'test-data');

/** The sha256 of each fork's README on 2026-12-04, which ansible-owner's script made from upstream's. */
const FORK_DIGESTS: ReadonlyMap<string, string> = new Map([
  ['cpp', '8f66f3e4c1fc495fecd0ef2e8d0c211618e55202b7a4e732359e00f7330e6482'],
  ['go', '6995d5eff6844a2551bf35fe959a0b9a93fe3c5ed6a994c14ebfd422ce48694a'],
  ['java', '750ae64a947bad2bd3d658ea549744e6545c2ec1660386df8a95ea2acfc650a6'],
  [
    'dotnet',
    '33f946602fdf7e7f4dad421a4bd78447461613cd2ae3b22c22dfd5d5df63f3c2',
  ],
  ['node', '319acc6f26b40978a9332ec22b4a9ee72dbc858b9a2751b943dc29dd7288a022'],
  ['php', '5b3ace1b27ecf0647f811ca0a42b48abd92cf61b4696e083a1fe74d4d5c9b7f9'],
  [
    'python',
    '3dcc6059fc1187664ec0e7e55a794e3eb62bbb882fd5d7e04d206f2e0d1f8192',
  ],
  ['rust', 'c3de6bb4285452fbb696c7c5384868025afdede5a5a7c271ecf20bc5fec05ec5'],
]);

/** A first paragraph that counts as the credit, so that a row reads the other rules alone. */
const CREDITED = 'This repository is a fork of upstream.\n\n';

/** The sha256 of `text`'s UTF-8 bytes. */
function digestOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Upstream's README of `language`, from the test data. */
function upstreamReadme(language: string): string {
  return readFileSync(path.join(TEST_DATA, `${language}.md`), 'utf8');
}

describe("the sample forks' README (#3971)", () => {
  it("makes each of the eight forks' README from upstream's, byte for byte", () => {
    deepStrictEqual(
      new Map(
        [...SAMPLE_LABELS.keys()].map(language => [
          language,
          digestOf(forkReadme(language, upstreamReadme(language))),
        ]),
      ),
      FORK_DIGESTS,
    );
  });

  it('gives its own output again when applied to it, for each of the eight', () => {
    deepStrictEqual(
      new Map(
        [...SAMPLE_LABELS.keys()].map(language => [
          language,
          digestOf(
            forkReadme(
              language,
              forkReadme(language, upstreamReadme(language)),
            ),
          ),
        ]),
      ),
      FORK_DIGESTS,
    );
  });

  it('puts the credit first, naming the upstream repository and the sample, with a blank line after it', () => {
    strictEqual(
      forkReadme('dotnet', '# Sample\n'),
      'This repository is a fork of [microsoft/vscode-remote-try-dotnet](https://github.com/microsoft/vscode-remote-try-dotnet), ' +
        'kept as the ".NET" sample of remote-oss\'s Dev Containers extension (Dev Containers: Try a Dev Container ' +
        "Sample...). The original's license and copyright notices apply unchanged.\n\n# Sample\n",
    );
  });

  it('adds no second credit to a README that starts with one', () => {
    strictEqual(
      forkReadme('go', `${CREDITED}# Sample\n`),
      `${CREDITED}# Sample\n`,
    );
  });

  it("removes each line that opens the editor on one of upstream's remote extensions, with the blank line before it, a line of spaces counting as blank", () => {
    strictEqual(
      forkReadme(
        'go',
        `${CREDITED}Intro\n \t\n[![Open](badge)](vscode://ms-vscode-remote.remote-containers/cloneInVolume?url=x)\nNext\n`,
      ),
      `${CREDITED}Intro\nNext\n`,
    );
  });

  it('keeps the line before a removed line when it is not blank', () => {
    strictEqual(
      forkReadme(
        'go',
        `${CREDITED}Intro\n[Open](vscode://ms-vscode-remote.remote-containers/x)\nNext\n`,
      ),
      `${CREDITED}Intro\nNext\n`,
    );
  });

  it('removes one blank line before a removed line, and no more', () => {
    strictEqual(
      forkReadme(
        'go',
        `${CREDITED}Intro\n\n\n[Open](vscode://ms-vscode-remote.remote-ssh/x)\nNext\n`,
      ),
      `${CREDITED}Intro\n\nNext\n`,
    );
  });

  it("leads each link to upstream's remote documentation or remote extensions to our extension on Open VSX", () => {
    strictEqual(
      forkReadme(
        'go',
        [
          `${CREDITED}[a](https://aka.ms/vscode-remote/containers/getting-started)`,
          '[b](http://aka.ms/vscode-remote/containers)',
          '[c](https://code.visualstudio.com/docs/remote/ssh)',
          '[d](https://code.visualstudio.com/docs/devcontainers/containers#_quick-start)',
          '[e](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers)',
          '[f](https://aka.ms/vscode-remote)',
          '',
        ].join('\n'),
      ),
      [
        `${CREDITED}[a](${OPEN_VSX_PAGE})`,
        `[b](${OPEN_VSX_PAGE})`,
        `[c](${OPEN_VSX_PAGE})`,
        `[d](${OPEN_VSX_PAGE})`,
        `[e](${OPEN_VSX_PAGE})`,
        `[f](${OPEN_VSX_PAGE})`,
        '',
      ].join('\n'),
    );
  });

  it('ends a rewritten link at a space, a closing bracket, an angle bracket or a quote', () => {
    strictEqual(
      forkReadme(
        'go',
        `${CREDITED}a https://aka.ms/vscode-remote/a b (https://aka.ms/vscode-remote/b) [https://aka.ms/vscode-remote/c] ` +
          '<https://aka.ms/vscode-remote/d> "https://aka.ms/vscode-remote/e" \'https://aka.ms/vscode-remote/f\'\n',
      ),
      `${CREDITED}a ${OPEN_VSX_PAGE} b (${OPEN_VSX_PAGE}) [${OPEN_VSX_PAGE}] <${OPEN_VSX_PAGE}> "${OPEN_VSX_PAGE}" ` +
        `'${OPEN_VSX_PAGE}'\n`,
    );
  });

  it('leaves every other link and line as it was', () => {
    const others = [
      `${CREDITED}[a](https://code.visualstudio.com/docs/editor/intro)`,
      '[b](https://marketplace.visualstudio.com/items?itemName=ms-python.python)',
      '[c](https://aka.ms/vscode-docs)',
      '[d](https://github.com/microsoft/vscode-remote-try-go)',
      '[e](vscode://ms-python.python)',
      '[f](vscode://ms-vscode-remote-extras.sample)',
      '',
    ].join('\n');
    strictEqual(forkReadme('go', others), others);
  });

  it('keeps CRLF in the credit and every line of a README that has one, and a lone LF inside a line', () => {
    strictEqual(
      forkReadme(
        'rust',
        '# Sample\r\n\r\n[Open](vscode://ms-vscode-remote.remote-containers/x)\r\nOne\nTwo\r\n',
      ),
      'This repository is a fork of [microsoft/vscode-remote-try-rust](https://github.com/microsoft/vscode-remote-try-rust), ' +
        'kept as the "Rust" sample of remote-oss\'s Dev Containers extension (Dev Containers: Try a Dev Container ' +
        "Sample...). The original's license and copyright notices apply unchanged.\r\n\r\n# Sample\r\nOne\nTwo\r\n",
    );
  });

  it('refuses a language that is not one of the sample forks', () => {
    throws(
      () => forkReadme('ruby', '# Sample\n'),
      /^Error: ruby is not one of the sample forks$/,
    );
  });
});
