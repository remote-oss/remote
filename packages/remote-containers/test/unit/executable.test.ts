import {deepStrictEqual} from 'node:assert';
import {
  engineBaseOf,
  executableOf,
  type ProgramSearch,
} from '../../src/engine/executable.ts';

/** A Windows client whose `PATH` is the one folder `C:\D`, which holds `docker.exe` and `docker-compose.exe`. */
const WINDOWS_SEARCH: ProgramSearch = {
  environment: {PATH: 'C:\\D'},
  lookup: {
    windows: true,
    isFile: file =>
      file === 'C:\\D\\docker.exe' || file === 'C:\\D\\docker-compose.exe',
  },
};

describe('the executable of dev.containers.dockerPath', () => {
  for (const [value, base, expected] of [
    ['docker', undefined, {kind: 'spawn', file: 'docker'}],
    ['/usr/bin/docker', undefined, {kind: 'spawn', file: '/usr/bin/docker'}],
    ['tools/dk', '/w', {kind: 'spawn', file: '/w/tools/dk'}],
    ['./tools/dk', '/w', {kind: 'spawn', file: '/w/tools/dk'}],
    ['tools/dk', undefined, {kind: 'notFound', relative: true}],
    ['~/bin/dk', undefined, {kind: 'spawn', file: '~/bin/dk'}],
    ['$HOME/bin/dk', undefined, {kind: 'spawn', file: '$HOME/bin/dk'}],
    [
      '/usr/bin/docker --debug',
      undefined,
      {kind: 'spawn', file: '/usr/bin/docker --debug'},
    ],
    ['', undefined, {kind: 'spawn', file: 'docker'}],
    [5, undefined, {kind: 'spawn', file: 'docker'}],
  ] as const) {
    it(`F-0201 BR-1: ${JSON.stringify(value)} with base ${String(base)} is ${JSON.stringify(expected)}`, () => {
      const written =
        typeof value === 'string' && value !== '' ? value : 'docker';
      deepStrictEqual(executableOf(value, base, 'linux'), {
        ...expected,
        written,
      });
    });
  }
});

describe('the base of a relative dockerPath (card containers-142, F-0201 AC-55)', () => {
  it('F-0201 AC-55: the window’s first folder is the base only once the window is trusted, and a relative value then names a program only then', () => {
    const folder = '/work/proj';
    deepStrictEqual(
      [
        engineBaseOf({folder, trusted: true}),
        engineBaseOf({folder, trusted: false}),
        engineBaseOf({folder: undefined, trusted: true}),
        executableOf(
          'tools/dk',
          engineBaseOf({folder, trusted: false}),
          'linux',
        ).kind,
        executableOf('tools/dk', engineBaseOf({folder, trusted: true}), 'linux')
          .kind,
        executableOf(
          '/opt/docker',
          engineBaseOf({folder, trusted: false}),
          'linux',
        ).kind,
        executableOf('docker', engineBaseOf({folder, trusted: false}), 'linux')
          .kind,
      ],
      [
        '/work/proj',
        undefined,
        undefined,
        'notFound',
        'spawn',
        'spawn',
        'spawn',
      ],
    );
  });
});

describe('the executable of dev.containers.dockerComposePath', () => {
  it('F-0201 AC-55: with a Windows folder as the base, a value with a backslash is relative to it, as one with a slash is, and a drive path is spawned as written, a rooted one with no drive is refused, and a bare name is the file the PATH holds', () => {
    const base = 'c:\\Users\\u\\proj';
    const values = [
      'tools\\dk.exe',
      'tools/dk.exe',
      'C:\\Program Files\\Docker\\docker.exe',
      'C:/docker/docker.exe',
      '\\tools\\dk.exe',
      'docker',
    ];
    deepStrictEqual(
      values.map(value =>
        executableOf(value, base, 'win32', 'docker', WINDOWS_SEARCH),
      ),
      [
        {
          kind: 'spawn',
          file: 'c:\\Users\\u\\proj\\tools\\dk.exe',
          written: 'tools\\dk.exe',
        },
        {
          kind: 'spawn',
          file: 'c:\\Users\\u\\proj\\tools\\dk.exe',
          written: 'tools/dk.exe',
        },
        {
          kind: 'spawn',
          file: 'C:\\Program Files\\Docker\\docker.exe',
          written: 'C:\\Program Files\\Docker\\docker.exe',
        },
        {
          kind: 'spawn',
          file: 'C:/docker/docker.exe',
          written: 'C:/docker/docker.exe',
        },
        {kind: 'notFound', written: '\\tools\\dk.exe', relative: true},
        {kind: 'spawn', file: 'C:\\D\\docker.exe', written: 'docker'},
      ],
    );
  });

  it("F-0201 AC-55: in a Windows UI a POSIX folder, such as a WSL folder, is the base by its own host's rules, and a backslash there is part of a bare name", () => {
    deepStrictEqual(
      [
        executableOf('tools/dk', '/home/u/proj', 'win32'),
        executableOf('tools\\dk', '/home/u/proj', 'win32'),
      ],
      [
        {kind: 'spawn', file: '/home/u/proj/tools/dk', written: 'tools/dk'},
        {kind: 'spawn', file: 'tools\\dk', written: 'tools\\dk'},
      ],
    );
  });

  it('F-0201 AC-55: with no base, a value is read by the rules of the platform the program runs on: relative there, it names no program', () => {
    const values = [
      'tools\\dk.exe',
      'tools/dk',
      'C:/docker/docker.exe',
      'C:\\docker\\docker.exe',
      '/usr/bin/docker',
      'docker',
    ];
    deepStrictEqual(
      ['win32', 'linux', 'darwin'].map(platform =>
        values.map(
          value =>
            executableOf(value, undefined, platform, 'docker', WINDOWS_SEARCH)
              .kind,
        ),
      ),
      [
        ['notFound', 'notFound', 'spawn', 'spawn', 'notFound', 'spawn'],
        ['spawn', 'notFound', 'notFound', 'spawn', 'spawn', 'spawn'],
        ['spawn', 'notFound', 'notFound', 'spawn', 'spawn', 'spawn'],
      ],
    );
  });

  it('F-0201 AC-44: an empty or absent value names the default program given, and a written one is itself', () => {
    deepStrictEqual(
      [
        executableOf('', undefined, 'linux', 'docker-compose'),
        executableOf(undefined, undefined, 'linux', 'docker-compose'),
        executableOf('tools/dc', '/w', 'linux', 'docker-compose'),
      ],
      [
        {kind: 'spawn', file: 'docker-compose', written: 'docker-compose'},
        {kind: 'spawn', file: 'docker-compose', written: 'docker-compose'},
        {kind: 'spawn', file: '/w/tools/dc', written: 'tools/dc'},
      ],
    );
  });
});

describe('the executable on a Windows client (ADR-0018, card #5279)', () => {
  it('F-0201 AC-55 (windows-search): a bare name is the file the PATH holds, an absolute path is as given, a relative path names no program and says so, and a name not on the PATH names none and does not', () => {
    deepStrictEqual(
      ['docker', 'C:\\X\\docker.exe', '.\\docker.exe', 'other'].map(value =>
        executableOf(value, undefined, 'win32', 'docker', WINDOWS_SEARCH),
      ),
      [
        {kind: 'spawn', file: 'C:\\D\\docker.exe', written: 'docker'},
        {
          kind: 'spawn',
          file: 'C:\\X\\docker.exe',
          written: 'C:\\X\\docker.exe',
        },
        {kind: 'notFound', written: '.\\docker.exe', relative: true},
        {kind: 'notFound', written: 'other'},
      ],
    );
  });

  it('F-0201 AC-55 (windows-search): off Windows the value is as written, a bare name included', () => {
    deepStrictEqual(
      ['linux', 'darwin'].map(platform =>
        executableOf('docker', undefined, platform, 'docker', WINDOWS_SEARCH),
      ),
      [
        {kind: 'spawn', file: 'docker', written: 'docker'},
        {kind: 'spawn', file: 'docker', written: 'docker'},
      ],
    );
  });
});
