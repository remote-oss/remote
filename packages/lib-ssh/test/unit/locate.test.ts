import {deepStrictEqual, strictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  candidates,
  judge,
  scpProgram,
  settingOutcome,
  VERSION_ARGUMENTS,
  windowsBundled,
} from '../../src/index.ts';
import type {ClientCandidate, ClientPlatform} from '../../src/index.ts';

/** The environment of a row: the search path and the Program Files folder, each empty when unset. */
function makeEnv(
  searchPath: string,
  programFilesFolder: string,
  systemRootFolder = '',
) {
  return {searchPath, programFilesFolder, systemRootFolder};
}

/** A candidate the row names. */
function makeCandidate(program: string, origin: ClientCandidate['origin']) {
  return {program, origin};
}

/** A file check that holds exactly `files`, as the disk of a Windows row. */
function onDisk(...files: string[]): (file: string) => boolean {
  return file => files.includes(file);
}

/** The text the worker's own ssh -V printed. */
function recordedBanner(): string {
  const fixture = JSON.parse(
    readFileSync(
      new URL('../fixtures/banners/recorded.json', import.meta.url),
      'utf8',
    ),
  ) as {source: string; text: string};
  return fixture.text;
}

describe('candidates (the programs to try, in order)', () => {
  it('F-2101.BR-1: an empty setting looks up the bare name on the path', () => {
    deepStrictEqual(
      candidates('', makeEnv('/usr/bin:/bin', ''), 'linux', onDisk()),
      [{program: 'ssh', origin: 'path'}],
    );
  });

  it('F-2101.BR-1: a setting leads, then the path lookup', () => {
    deepStrictEqual(
      candidates(
        '/opt/ssh/bin/ssh',
        makeEnv('/usr/bin', ''),
        'linux',
        onDisk(),
      ),
      [
        {program: '/opt/ssh/bin/ssh', origin: 'setting'},
        {program: 'ssh', origin: 'path'},
      ],
    );
  });

  it('F-2101.BR-1: the bare name on macOS', () => {
    deepStrictEqual(
      candidates('', makeEnv('/usr/bin', ''), 'macOS', onDisk()),
      [{program: 'ssh', origin: 'path'}],
    );
  });

  it('F-2101.BR-1: the windows name and the Git for Windows place', () => {
    deepStrictEqual(
      candidates(
        '',
        makeEnv('C:\\Windows\\System32', 'C:\\Program Files'),
        'windows',
        onDisk('C:\\Windows\\System32\\ssh.exe'),
      ),
      [
        {program: 'C:\\Windows\\System32\\ssh.exe', origin: 'path'},
        {
          program: 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
          origin: 'gitForWindows',
        },
      ],
    );
  });

  it('F-2101.BR-1: a windows setting leads, then the two lookups', () => {
    const list = candidates(
      'C:\\x\\ssh.exe',
      makeEnv('C:\\Windows\\System32', 'C:\\Program Files'),
      'windows',
      onDisk('C:\\Windows\\System32\\ssh.exe'),
    );
    deepStrictEqual(list, [
      {program: 'C:\\x\\ssh.exe', origin: 'setting'},
      {program: 'C:\\Windows\\System32\\ssh.exe', origin: 'path'},
      {
        program: 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
        origin: 'gitForWindows',
      },
    ]);
  });

  const SETTINGS = [
    '~/bin/ssh',
    '$HOME/ssh',
    'ssh-custom',
    'C:\\Program Files\\OpenSSH\\ssh.exe',
    '   ',
  ] as const;
  for (const setting of SETTINGS) {
    it(`F-2101.BR-2: a setting of ${setting} leads, as written`, () => {
      const list = candidates(
        setting,
        makeEnv('/usr/bin', ''),
        'linux',
        onDisk(),
      );
      deepStrictEqual(list[0], {program: setting, origin: 'setting'});
    });
  }

  it('F-2101.BR-1 (lead 2026-10-07): an empty environment gives no candidate', () => {
    deepStrictEqual(candidates('', makeEnv('', ''), 'linux', onDisk()), []);
  });

  it('F-2101.BR-1 (lead 2026-10-07): a Program Files folder alone gives the Git place', () => {
    deepStrictEqual(
      candidates('', makeEnv('', 'D:\\Apps'), 'windows', onDisk()),
      [{program: 'D:\\Apps\\Git\\usr\\bin\\ssh.exe', origin: 'gitForWindows'}],
    );
  });

  it('F-2101.BR-1 (lead 2026-10-07): a windows search path alone gives the name', () => {
    deepStrictEqual(
      candidates(
        '',
        makeEnv('C:\\Windows', ''),
        'windows',
        onDisk('C:\\Windows\\ssh.exe'),
      ),
      [{program: 'C:\\Windows\\ssh.exe', origin: 'path'}],
    );
  });
});

describe('the ssh programs of a Windows client are absolute paths (card #5278, ADR-0018)', () => {
  const PATH_ENV = makeEnv('C:\\a', '');

  it('c5278-setting: remote.SSH.path set to an absolute path is the first candidate, as written', () => {
    deepStrictEqual(
      candidates('C:\\Tools\\ssh.exe', PATH_ENV, 'windows', onDisk())[0],
      {program: 'C:\\Tools\\ssh.exe', origin: 'setting'},
    );
  });

  it('c5278-setting-name: a bare name in the setting is the file PATH holds', () => {
    deepStrictEqual(
      candidates('ssh', PATH_ENV, 'windows', onDisk('C:\\a\\ssh.exe'))[0],
      {program: 'C:\\a\\ssh.exe', origin: 'setting'},
    );
  });

  it('c5278-setting-relative: a relative setting gives no candidate and is named as refused, while PATH and Git for Windows still follow', () => {
    const environment = makeEnv('C:\\a', 'C:\\Program Files');
    const files = onDisk('C:\\a\\ssh.exe');
    deepStrictEqual(
      [
        candidates('.\\ssh.exe', environment, 'windows', files).map(
          each => each.origin,
        ),
        settingOutcome('.\\ssh.exe', environment, 'windows', files),
        settingOutcome('', environment, 'windows', files),
      ],
      [['path', 'gitForWindows'], {kind: 'relative'}, undefined],
    );
  });

  it('c5278-no-path-candidate: a PATH without ssh gives no path candidate, and Git for Windows still follows', () => {
    deepStrictEqual(
      candidates('', makeEnv('C:\\a', 'D:\\Apps'), 'windows', onDisk()),
      [
        {
          program: 'D:\\Apps\\Git\\usr\\bin\\ssh.exe',
          origin: 'gitForWindows',
        },
      ],
    );
  });

  it('c5278-current-folder: the current folder is never a candidate, though PATH names it', () => {
    deepStrictEqual(
      candidates(
        '',
        makeEnv('.;C:\\b', ''),
        'windows',
        onDisk('.\\ssh.exe', 'C:\\b\\ssh.exe'),
      ),
      [{program: 'C:\\b\\ssh.exe', origin: 'path'}],
    );
  });

  it('c5278-scp: scp is beside the ssh found on PATH', () => {
    strictEqual(
      scpProgram(makeCandidate('C:\\b\\ssh.exe', 'path'), 'windows'),
      'C:\\b\\scp.exe',
    );
  });
});

describe('VERSION_ARGUMENTS (the one check argument)', () => {
  it('F-2101.BR-3: the check runs -V', () => {
    deepStrictEqual([...VERSION_ARGUMENTS], ['-V']);
  });
});

describe('judge (whether a banner accepts a candidate)', () => {
  const BANNERS = [
    'OpenSSH_9.6p1 Ubuntu-3ubuntu13, OpenSSL 3.0.13 30 Jan 2024',
    'openssh_9.0p1',
    'OpenSSH_for_Windows_9.5p1, LibreSSL 3.8.2',
    'OpenSSH_6.5p1, OpenSSL 1.0.1 14 Mar 2012',
  ] as const;
  for (const banner of BANNERS) {
    it(`F-2101.BR-4: the banner ${banner.slice(0, 24)} is accepted`, () => {
      strictEqual(judge(0, banner), true);
    });
  }

  it('F-2101.BR-4: the recorded banner is accepted', () => {
    strictEqual(judge(0, recordedBanner()), true);
  });

  it('F-2101.Q2: an empty output is rejected', () => {
    strictEqual(judge(0, ''), false);
  });

  const STATUSES: Array<[string, number | undefined]> = [
    ['a non-zero exit', 1],
    ['a 255 exit', 255],
    ['an unstarted program', undefined],
    ['an unstarted program with empty output', undefined],
  ];
  for (const [label, status] of STATUSES) {
    it(`F-2101.BR-5: ${label} is rejected`, () => {
      strictEqual(judge(status, 'OpenSSH_9.6p1'), false);
    });
  }

  const NON_OPENSHELL_BANNERS: Array<[string, string]> = [
    ['Plink: Release 0.80', 'a plink banner'],
    ['ssh: command not found', 'a not-found line'],
    ['Open SSH 9', 'a spaced name'],
    [' \n', 'a single blank and line end'],
  ];
  for (const [banner, label] of NON_OPENSHELL_BANNERS) {
    it(`F-2101.BR-5: ${label} is rejected`, () => {
      strictEqual(judge(0, banner), false);
    });
  }
});

describe('scpProgram (the scp beside an accepted ssh)', () => {
  const NON_WINDOWS: Array<[string, ClientPlatform, string]> = [
    ['/opt/ssh/bin/ssh', 'linux', '/opt/ssh/bin/scp'],
    ['/opt/s/ssh', 'macOS', '/opt/s/scp'],
  ];
  for (const [program, platform, expected] of NON_WINDOWS) {
    it(`F-2405.BR-6: ${program} on ${platform} takes the scp beside it`, () => {
      strictEqual(
        scpProgram(makeCandidate(program, 'setting'), platform),
        expected,
      );
    });
  }

  const BARE_NAMES: Array<[string, ClientCandidate['origin']]> = [
    ['ssh', 'path'],
    ['ssh-custom', 'setting'],
  ];
  for (const [program, origin] of BARE_NAMES) {
    it(`F-2405.BR-6: the bare ${program} looks up scp on the path`, () => {
      strictEqual(scpProgram(makeCandidate(program, origin), 'linux'), 'scp');
    });
  }

  const WINDOWS: Array<[string, ClientCandidate['origin'], string]> = [
    ['C:\\Tools\\OpenSSH\\ssh.exe', 'setting', 'C:\\Tools\\OpenSSH\\scp.exe'],
    ['C:\\b\\ssh.exe', 'path', 'C:\\b\\scp.exe'],
    [
      'C:\\Program Files\\Git\\usr\\bin\\ssh.exe',
      'gitForWindows',
      'C:\\Program Files\\Git\\usr\\bin\\scp.exe',
    ],
  ];
  for (const [program, origin, expected] of WINDOWS) {
    it(`F-2405.BR-6: ${program} on windows takes ${expected}`, () => {
      strictEqual(
        scpProgram(makeCandidate(program, origin), 'windows'),
        expected,
      );
    });
  }
});

describe('the Windows-bundled client (card #4300)', () => {
  const SYSTEM_ROOT = 'C:\\Windows';
  const BUNDLED = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
  const GIT_SSH = 'C:\\Program Files\\Git\\usr\\bin\\ssh.exe';
  const SEARCH_PATH = 'C:\\Windows\\System32;C:\\Windows\\System32\\OpenSSH';

  /** The answer of a file check that finds exactly `files`. */
  function existing(...files: string[]): (file: string) => boolean {
    return file => files.includes(file);
  }

  it('F-2101.AC-22: the first ssh.exe on the search path being the one under SystemRoot is the bundled client', () => {
    strictEqual(
      windowsBundled(
        makeCandidate('ssh.exe', 'path'),
        makeEnv(SEARCH_PATH, '', SYSTEM_ROOT),
        'windows',
        existing(BUNDLED),
      ),
      true,
    );
  });

  it('F-2101.AC-22: the letter case and a trailing separator do not matter', () => {
    const results = [
      ['c:\\windows', 'C:\\WINDOWS\\SYSTEM32\\OPENSSH\\ssh.exe'],
      ['C:\\Windows\\', 'C:\\Windows\\System32\\OpenSSH\\ssh.exe'],
    ].map(([root, found]) =>
      windowsBundled(
        makeCandidate('ssh.exe', 'path'),
        makeEnv('C:\\Windows\\System32\\OpenSSH\\', '', root ?? ''),
        'windows',
        file => file.toLowerCase() === found?.toLowerCase(),
      ),
    );
    deepStrictEqual(results, [true, true]);
  });

  it('F-2101.AC-22: an ssh.exe earlier on the search path that is not the bundled one makes the client not bundled', () => {
    strictEqual(
      windowsBundled(
        makeCandidate('ssh.exe', 'path'),
        makeEnv(
          `C:\\Program Files\\Git\\usr\\bin;${SEARCH_PATH}`,
          '',
          SYSTEM_ROOT,
        ),
        'windows',
        existing(GIT_SSH, BUNDLED),
      ),
      false,
    );
  });

  it('F-2101.AC-23: a setting path, Git for Windows, an unknown SystemRoot, a missing file and another platform are never bundled', () => {
    const environment = makeEnv(SEARCH_PATH, '', SYSTEM_ROOT);
    deepStrictEqual(
      [
        windowsBundled(
          makeCandidate('ssh.exe', 'setting'),
          environment,
          'windows',
          existing(BUNDLED),
        ),
        windowsBundled(
          makeCandidate(GIT_SSH, 'gitForWindows'),
          environment,
          'windows',
          existing(GIT_SSH, BUNDLED),
        ),
        windowsBundled(
          makeCandidate('ssh.exe', 'path'),
          makeEnv(SEARCH_PATH, '', ''),
          'windows',
          existing(BUNDLED),
        ),
        windowsBundled(
          makeCandidate('ssh.exe', 'path'),
          environment,
          'windows',
          existing(),
        ),
        windowsBundled(
          makeCandidate('ssh', 'path'),
          environment,
          'linux',
          existing(BUNDLED),
        ),
        windowsBundled(
          makeCandidate('ssh', 'path'),
          environment,
          'macOS',
          existing(BUNDLED),
        ),
      ],
      [false, false, false, false, false, false],
    );
  });
});
