import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';

const TEXT = readFileSync(
  path.join(import.meta.dirname, '..', '..', 'README.md'),
  'utf8',
);

/** The statements the README must carry, each as the sentence it says. */
const REQUIRED: readonly string[] = [
  "the project's host agent",
  "serves a service other than the project's relay",
  "built against the project's host agent (remote-server)",
  'outside the Windows dev tunnels group policy set',
  "relay's domain and by the editor's own extension policies",
  'stays inactive',
  'one warning at every window start and extension-host restart',
  'install this extension directly',
  'collects no telemetry',
  'MIT',
  'https://github.com/remote-oss/remote/issues',
  'https://github.com/remote-oss/remote',
];

describe('the README of Remote - Tunnels (tunnels.package)', () => {
  it('carries every statement of its outline: the host agent, the relay, the coexistence advice, the administrators and the help links', () => {
    deepStrictEqual(
      REQUIRED.filter(sentence => !TEXT.includes(sentence)),
      [],
    );
  });

  it("names no other publisher's extension name, publisher name or extension id", () => {
    deepStrictEqual(
      {
        publisherId: /ms-vscode(-remote)?\./u.test(TEXT),
        publisherName: /Microsoft/iu.test(TEXT),
      },
      {publisherId: false, publisherName: false},
    );
  });

  it('links no private repository: the remote-server repository is internal, so no link may name it', () => {
    deepStrictEqual(TEXT.includes('remote-oss/remote-server'), false);
  });
});
