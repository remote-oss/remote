/**
 * @fileoverview ubuntu-mirror: which mirrors the acceptance hosts' Ubuntu images may build from, and the runner's own
 * read from its apt sources (#3406).
 */

import {deepStrictEqual} from 'node:assert';
import {hostMirrorArguments} from './acceptance-run.ts';
import {
  officialUbuntuMirror,
  runnerUbuntuMirror,
  sourceUris,
} from './ubuntu-mirror.ts';

/** A runner's deb822 sources, as GitHub's hosted Ubuntu 24.04 runners write them. */
const AZURE_SOURCES = [
  'Types: deb',
  'URIs: http://azure.archive.ubuntu.com/ubuntu/',
  'Suites: noble noble-updates noble-backports',
  'Components: main universe restricted multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
  '',
  'Types: deb',
  'URIs: http://azure.archive.ubuntu.com/ubuntu/',
  'Suites: noble-security',
  'Components: main universe restricted multiverse',
  'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg',
].join('\n');

/** A reader of the given files, standing in for the runner's file system. */
function filesOf(
  files: Readonly<Record<string, string>>,
): (file: string) => string | undefined {
  return file => files[file];
}

describe('officialUbuntuMirror (#3406)', () => {
  it('#3406: Canonical mirrors and <name>.archive.ubuntu.com hosts are taken, as <scheme>://<host>/<archive>', () => {
    deepStrictEqual(
      [
        'http://archive.ubuntu.com/ubuntu/',
        'http://security.ubuntu.com/ubuntu',
        'http://ports.ubuntu.com/ubuntu-ports/',
        'http://azure.archive.ubuntu.com/ubuntu/',
        'https://us.archive.ubuntu.com/ubuntu',
      ].map(address => officialUbuntuMirror(address)),
      [
        'http://archive.ubuntu.com/ubuntu',
        'http://security.ubuntu.com/ubuntu',
        'http://ports.ubuntu.com/ubuntu-ports',
        'http://azure.archive.ubuntu.com/ubuntu',
        'https://us.archive.ubuntu.com/ubuntu',
      ],
    );
  });

  it('#3406: another host, a look-alike host, another scheme, a user, a port, a query or another path is refused', () => {
    deepStrictEqual(
      [
        'http://mirror.example.com/ubuntu/',
        'http://archive.ubuntu.com.example.com/ubuntu/',
        'http://example.com/archive.ubuntu.com/ubuntu/',
        'http://a.b.archive.ubuntu.com/ubuntu/',
        'ftp://archive.ubuntu.com/ubuntu/',
        'http://user@archive.ubuntu.com/ubuntu/',
        'http://archive.ubuntu.com:8080/ubuntu/',
        'http://archive.ubuntu.com/ubuntu/?mirror=1',
        'http://archive.ubuntu.com/debian/',
        'http://archive.ubuntu.com/ubuntu-ports/',
        'not a URL',
      ].map(address => officialUbuntuMirror(address)),
      Array.from({length: 11}, () => undefined),
    );
  });
});

describe('sourceUris (#3406)', () => {
  it('#3406: the URIs of deb822 fields and of one-line deb lines, options included, and no deb-src or comment', () => {
    deepStrictEqual(
      sourceUris(
        [
          'URIs: http://a.archive.ubuntu.com/ubuntu/ http://b.archive.ubuntu.com/ubuntu/',
          'deb http://archive.ubuntu.com/ubuntu/ noble main',
          'deb [arch=amd64 signed-by=/k.gpg] http://us.archive.ubuntu.com/ubuntu noble main',
          'deb-src http://archive.ubuntu.com/ubuntu/ noble main',
          '# deb http://old.example.com/ubuntu noble main',
        ].join('\n'),
      ),
      [
        'http://a.archive.ubuntu.com/ubuntu/',
        'http://b.archive.ubuntu.com/ubuntu/',
        'http://archive.ubuntu.com/ubuntu/',
        'http://us.archive.ubuntu.com/ubuntu',
      ],
    );
  });
});

describe('runnerUbuntuMirror (#3406)', () => {
  it("#3406: a hosted runner's deb822 sources give its Azure mirror", () => {
    deepStrictEqual(
      runnerUbuntuMirror(
        filesOf({'/etc/apt/sources.list.d/ubuntu.sources': AZURE_SOURCES}),
      ),
      'http://azure.archive.ubuntu.com/ubuntu',
    );
  });

  it('#3406: a one-line list is read when there is no deb822 file, and security.ubuntu.com is passed over', () => {
    deepStrictEqual(
      runnerUbuntuMirror(
        filesOf({
          '/etc/apt/sources.list':
            'deb http://security.ubuntu.com/ubuntu jammy-security main\ndeb http://gb.archive.ubuntu.com/ubuntu jammy main\n',
        }),
      ),
      'http://gb.archive.ubuntu.com/ubuntu',
    );
  });

  it('#3406: a custom mirror, security.ubuntu.com alone, or no sources at all give none', () => {
    deepStrictEqual(
      [
        runnerUbuntuMirror(
          filesOf({
            '/etc/apt/sources.list.d/ubuntu.sources':
              'URIs: http://apt.internal.example.com/ubuntu/\n',
          }),
        ),
        runnerUbuntuMirror(
          filesOf({
            '/etc/apt/sources.list':
              'deb http://security.ubuntu.com/ubuntu noble-security main\n',
          }),
        ),
        runnerUbuntuMirror(filesOf({})),
      ],
      [undefined, undefined, undefined],
    );
  });
});

describe('hostMirrorArguments (#3406)', () => {
  it('#3406: an Ubuntu base gets UBUNTU_MIRROR when there is a mirror; Alpine, Debian and no mirror get none', () => {
    deepStrictEqual(
      [
        hostMirrorArguments(
          'ubuntu-26.04',
          'http://azure.archive.ubuntu.com/ubuntu',
        ),
        hostMirrorArguments(
          'ubuntu-18.04',
          'http://azure.archive.ubuntu.com/ubuntu',
        ),
        hostMirrorArguments('alpine', 'http://azure.archive.ubuntu.com/ubuntu'),
        hostMirrorArguments(
          'debian-12',
          'http://azure.archive.ubuntu.com/ubuntu',
        ),
        hostMirrorArguments('ubuntu-26.04', undefined),
      ],
      [
        ['--build-arg', 'UBUNTU_MIRROR=http://azure.archive.ubuntu.com/ubuntu'],
        ['--build-arg', 'UBUNTU_MIRROR=http://azure.archive.ubuntu.com/ubuntu'],
        [],
        [],
        [],
      ],
    );
  });
});
