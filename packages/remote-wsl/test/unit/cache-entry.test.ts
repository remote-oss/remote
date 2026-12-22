import {deepStrictEqual, strictEqual} from 'node:assert';
import {cacheEntryName, cacheFolderOf} from '../../src/server/cache-entry.ts';

const HOME = 'C:\\Users\\u';

describe('the entry name of the server cache of WSL (F-7902 rule 4)', () => {
  it('F-7902 rule 4: the update host’s name is the reference’s, with the client’s quality and the probe’s platform', () => {
    strictEqual(
      cacheEntryName(
        'https://update.code.visualstudio.com/commit:abc/server-linux-x64/stable',
        'linux-x64',
        'stable',
      ),
      'vscode-server-stable-linux-x64.tar.gz',
    );
  });

  it('F-7902 rule 4: another host’s name is the platform and the file name, which keeps its .tar.gz', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/a/server.tar.gz',
        'linux-arm64',
        'stable',
      ),
      'linux-arm64-server.tar.gz',
    );
  });

  it('F-7902 rule 4: a file name ending in .tgz gets no .tar.gz', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/a/server.tgz',
        'linux-x64',
        'stable',
      ),
      'linux-x64-server.tgz',
    );
  });

  it('F-7902 rule 4: a file name with no archive suffix gets .tar.gz', () => {
    strictEqual(
      cacheEntryName('https://example.test/a/server', 'linux-x64', 'stable'),
      'linux-x64-server.tar.gz',
    );
  });

  it('F-7902 rule 4: a trailing slash leaves the last non-empty segment as the file name', () => {
    strictEqual(
      cacheEntryName('https://example.test/a/b/', 'linux-x64', 'stable'),
      'linux-x64-b.tar.gz',
    );
  });

  it('F-7902 rule 4: a URL with no path segment uses its host name', () => {
    strictEqual(
      cacheEntryName('https://example.test/', 'linux-x64', 'stable'),
      'linux-x64-example.test.tar.gz',
    );
  });

  it('F-7902 rule 4: the query is never read', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/a/s.tar.gz?x=../../y',
        'linux-x64',
        'stable',
      ),
      'linux-x64-s.tar.gz',
    );
  });

  it('F-7902 rule 4: %2e%2e as the whole segment is removed by the URL parser as a dot segment, so the host name is the file name', () => {
    strictEqual(
      cacheEntryName('https://example.test/a/%2e%2e', 'linux-x64', 'stable'),
      'linux-x64-example.test.tar.gz',
    );
  });

  it('F-7902 rule 4: a space of the file name, percent-encoded, becomes _', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/my%20server.tar.gz',
        'linux-x64',
        'stable',
      ),
      'linux-x64-my_server.tar.gz',
    );
  });

  it('F-7902 rule 4: a malformed escape keeps the raw segment, whose % becomes _', () => {
    strictEqual(
      cacheEntryName('https://example.test/a%zz', 'linux-x64', 'stable'),
      'linux-x64-a_zz.tar.gz',
    );
  });

  it('F-7902 rule 4: a drive letter and a percent-encoded backslash become _', () => {
    strictEqual(
      cacheEntryName('https://example.test/C:%5Cwin', 'linux-x64', 'stable'),
      'linux-x64-C__win.tar.gz',
    );
  });

  it('F-7902 rule 4: an encoded NUL becomes _', () => {
    strictEqual(
      cacheEntryName('https://example.test/a%00b', 'linux-x64', 'stable'),
      'linux-x64-a_b.tar.gz',
    );
  });

  it('F-7902 rule 4: the update host with no quality names it unknown', () => {
    strictEqual(
      cacheEntryName(
        'https://update.code.visualstudio.com/commit:abc/server-linux-x64/stable',
        'linux-x64',
        undefined,
      ),
      'vscode-server-unknown-linux-x64.tar.gz',
    );
  });

  it('F-7902 rule 4: the alpine token is kept in the name of another host', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/a/s.tar.gz',
        'linux-alpine',
        'stable',
      ),
      'linux-alpine-s.tar.gz',
    );
  });

  it('F-7902 rule 4: a segment of .. followed by a name is kept as characters of the name, with no separator', () => {
    const name = cacheEntryName(
      'https://example.test/a/..x',
      'linux-x64',
      'stable',
    );
    deepStrictEqual(
      [name, name.includes('/') || name.includes('\\')],
      ['linux-x64-..x.tar.gz', false],
    );
  });

  it('F-7902 rule 4: an encoded ../..\\evil as the segment gives a name with every / and \\ replaced by _', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/a/%2e%2e%2f..%5cevil',
        'linux-x64',
        'stable',
      ),
      'linux-x64-.._.._evil.tar.gz',
    );
  });

  it('F-7902 rule 4: a character outside the ASCII set becomes one _ per UTF-16 code unit', () => {
    strictEqual(
      cacheEntryName(
        'https://example.test/%F0%9F%99%82.tgz',
        'linux-x64',
        'stable',
      ),
      'linux-x64-__.tgz',
    );
  });
});

describe('the cache folder of a client of the server cache of WSL (F-7902 rule 4, ADR-0006 decision 4)', () => {
  it('F-7902 rule 4: a code client has the quality and the commit under the cache folder', () => {
    strictEqual(
      cacheFolderOf(HOME, {
        applicationName: 'code',
        quality: 'stable',
        commit: 'c1',
      }),
      'C:\\Users\\u\\vscode-remote-wsl\\stable\\c1',
    );
  });

  it('F-7902 rule 4: a code-insiders client has the quality and the commit under the cache folder', () => {
    strictEqual(
      cacheFolderOf(HOME, {
        applicationName: 'code-insiders',
        quality: 'insider',
        commit: 'c1',
      }),
      'C:\\Users\\u\\vscode-remote-wsl\\insider\\c1',
    );
  });

  it('F-7902 AC-34, rule 4: another client has its application name above the quality', () => {
    strictEqual(
      cacheFolderOf(HOME, {
        applicationName: 'codium',
        quality: 'stable',
        commit: 'c1',
      }),
      'C:\\Users\\u\\vscode-remote-wsl\\codium\\stable\\c1',
    );
  });

  it('F-7902 rule 4: a client with no quality has the folder unknown', () => {
    strictEqual(
      cacheFolderOf(HOME, {
        applicationName: 'codium',
        quality: undefined,
        commit: 'c1',
      }),
      'C:\\Users\\u\\vscode-remote-wsl\\codium\\unknown\\c1',
    );
  });
});
