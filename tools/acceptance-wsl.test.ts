import {deepStrictEqual} from 'node:assert';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  listedDistros,
  MINIROOTFS,
  prepareRunDistros,
  runDistros,
  staleDistros,
  sweepRunDistros,
  UBUNTU_ROOTFS,
  wslText,
} from './acceptance-wsl.ts';
import type {CommandResult} from './command-runner.ts';

/** wsl.exe's text as it reaches Node without WSL_UTF8: UTF-16LE read as UTF-8, a NUL after each character. */
function utf16(text: string): string {
  return Buffer.from(text, 'utf16le').toString('utf8');
}

/**
 * A command runner that records each call and answers from `answers`: by the call's whole argument list, else by its
 * first two arguments.
 */
function recording(answers: Readonly<Record<string, CommandResult>> = {}): {
  calls: string[][];
  command: (
    program: string,
    programArguments: readonly string[],
  ) => CommandResult;
} {
  const calls: string[][] = [];
  return {
    calls,
    command: (program, programArguments) => {
      calls.push([program, ...programArguments]);
      const key = `${programArguments[0] ?? ''} ${programArguments[1] ?? ''}`;
      return (
        answers[programArguments.join(' ')] ??
        answers[key] ?? {status: 0, stdout: '', stderr: ''}
      );
    },
  };
}

const ROOTFS = Buffer.from('a minirootfs');
const PINNED = {
  url: 'https://example.invalid/minirootfs.tar.gz',
  sha256: createHash('sha256').update(ROOTFS).digest('hex'),
};
const UBUNTU = Buffer.from('an Ubuntu root file');
const PINNED_UBUNTU = {
  url: 'https://example.invalid/ubuntu.tar.gz',
  sha256: createHash('sha256').update(UBUNTU).digest('hex'),
};
const ROOT_FILES = {alpine: PINNED, ubuntu: PINNED_UBUNTU};

/** The download of `url`: the minirootfs's bytes, or the Ubuntu root file's. */
function fetchPinned(url: string): Promise<Uint8Array> {
  return Promise.resolve(url === PINNED.url ? ROOTFS : UBUNTU);
}

/** What `wsl.exe -d <name> --exec id -un` answers for the run's Ubuntu two once their default user is set. */
const STARTS_AS_USER: Readonly<Record<string, CommandResult>> = {
  '-d acceptance-r-ubuntu2': {status: 0, stdout: 'wsluser\n', stderr: ''},
  '-d acceptance-r-ubuntu1': {status: 0, stdout: 'wsluser\n', stderr: ''},
};

/** The script the run's Ubuntu two run as root, written out here so that a change to it shows. */
const USER_SCRIPT =
  "for u in $(getent passwd 1000 | cut -d: -f1); do userdel -r $u || exit 1; done && useradd --create-home --uid 1000 --shell /bin/bash wsluser && printf '\\n[user]\\ndefault=wsluser\\n' >> /etc/wsl.conf";

/** The call that turns cloud-init off in Ubuntu distro `name`. */
function cloudInitOff(name: string): string[] {
  return [
    'wsl.exe',
    '-d',
    name,
    '-u',
    'root',
    '--exec',
    'touch',
    '/etc/cloud/cloud-init.disabled',
  ];
}

/** The call that runs {@link USER_SCRIPT} in Ubuntu distro `name`. */
function userScript(name: string): string[] {
  return [
    'wsl.exe',
    '-d',
    name,
    '-u',
    'root',
    '--exec',
    'sh',
    '-c',
    USER_SCRIPT,
  ];
}

/** The unregister calls of a run whose four imports all happened. */
const UNREGISTER_ALL = [
  ['wsl.exe', '--unregister', 'acceptance-r-wsl2'],
  ['wsl.exe', '--unregister', 'acceptance-r-wsl1'],
  ['wsl.exe', '--unregister', 'acceptance-r-ubuntu2'],
  ['wsl.exe', '--unregister', 'acceptance-r-ubuntu1'],
];

/** The calls that give Ubuntu distro `name` its default user and check it. */
function userCalls(name: string): string[][] {
  return [
    cloudInitOff(name),
    ['wsl.exe', '--terminate', name],
    userScript(name),
    ['wsl.exe', '--terminate', name],
    ['wsl.exe', '-d', name, '--exec', 'id', '-un'],
    ['wsl.exe', '--terminate', name],
  ];
}

/** What a preparation that fails gives: its error's message. */
function failureOf(prepared: Promise<unknown>): Promise<string> {
  return prepared.then(
    () => 'prepared',
    (error: unknown) => (error instanceof Error ? error.message : 'other'),
  );
}

describe('the wsl launch’s distros (card #2355)', () => {
  let runFolder: string;

  beforeEach(() => {
    runFolder = mkdtempSync(path.join(tmpdir(), 'wsl-distros-'));
  });

  afterEach(() => {
    rmSync(runFolder, {recursive: true, force: true});
  });

  it('#2355, #5231: a run’s own distros are named after it, the installed one is the job’s Ubuntu, and the user of the run’s Ubuntu two is wsluser', () => {
    deepStrictEqual(runDistros('43563264896-1-windows'), {
      installed: 'Ubuntu-24.04',
      wsl2: 'acceptance-43563264896-1-windows-wsl2',
      wsl1: 'acceptance-43563264896-1-windows-wsl1',
      ubuntu2: 'acceptance-43563264896-1-windows-ubuntu2',
      ubuntu1: 'acceptance-43563264896-1-windows-ubuntu1',
      user: 'wsluser',
    });
  });

  it('#2355: wsl.exe’s list reads the same as UTF-16LE with a byte-order mark and CR LF as it does as UTF-8, with the default marked', () => {
    const table =
      '  NAME            STATE           VERSION\n* Ubuntu-24.04    Running         2\n  acceptance-r-wsl1   Stopped     1\n\n';
    const expected = [
      {name: 'Ubuntu-24.04', version: '2', isDefault: true},
      {name: 'acceptance-r-wsl1', version: '1', isDefault: false},
    ];
    deepStrictEqual(
      [
        listedDistros(
          wslText(
            utf16(String.fromCharCode(0xfeff) + table.replaceAll('\n', '\r\n')),
          ),
        ),
        listedDistros(wslText(table)),
      ],
      [expected, expected],
    );
  });

  it('#2355: only a distro whose name starts with acceptance- counts as a run’s', () => {
    deepStrictEqual(
      staleDistros([
        {name: 'Ubuntu-24.04', version: '2', isDefault: true},
        {name: 'acceptance-r-wsl2', version: '2', isDefault: false},
        {name: 'my-acceptance-distro', version: '2', isDefault: false},
      ]),
      ['acceptance-r-wsl2'],
    );
  });

  it('#2355: a client that is not Windows is refused before anything is downloaded or imported', async () => {
    const world = recording();
    const downloads: string[] = [];
    const refused = await prepareRunDistros(
      world.command,
      'linux',
      runFolder,
      'r',
      ROOT_FILES,
      url => {
        downloads.push(url);
        return Promise.resolve(ROOTFS);
      },
      () => undefined,
    ).then(
      () => 'prepared',
      (error: unknown) => (error instanceof Error ? error.message : 'other'),
    );
    deepStrictEqual(
      [refused, downloads, world.calls],
      [
        "the wsl launch needs a Windows client with WSL; this run's client is linux",
        [],
        [],
      ],
    );
  });

  it('#2355, #5231: a minirootfs or an Ubuntu root file whose digest is not its pin is refused before any import', async () => {
    const world = recording();
    const refusals = [
      await failureOf(
        prepareRunDistros(
          world.command,
          'win32',
          runFolder,
          'r',
          {...ROOT_FILES, alpine: {...PINNED, sha256: 'ab'.repeat(32)}},
          fetchPinned,
          () => undefined,
        ),
      ),
      await failureOf(
        prepareRunDistros(
          world.command,
          'win32',
          runFolder,
          'r',
          {...ROOT_FILES, ubuntu: {...PINNED_UBUNTU, sha256: 'ab'.repeat(32)}},
          fetchPinned,
          () => undefined,
        ),
      ),
    ];
    deepStrictEqual(
      [refusals.map(refused => refused.includes('not its pin')), world.calls],
      [[true, true], []],
    );
  });

  it('#2355, #5231: the minirootfs and the Ubuntu root file are imported at WSL 2 and WSL 1 into the run folder, the Ubuntu two start as wsluser, and the unregister step removes all four', async () => {
    const world = recording(STARTS_AS_USER);
    const prepared = await prepareRunDistros(
      world.command,
      'win32',
      runFolder,
      'r',
      ROOT_FILES,
      fetchPinned,
      () => undefined,
    );
    const folder = path.join(runFolder, 'wsl');
    const alpine = path.join(folder, 'alpine-minirootfs.tar.gz');
    const ubuntu = path.join(folder, 'ubuntu-rootfs.tar.gz');
    const prepareCalls = [...world.calls];
    await prepared.unregister();
    function imported(name: string, rootfs: string, version: string): string[] {
      return [
        'wsl.exe',
        '--import',
        name,
        path.join(folder, name),
        rootfs,
        '--version',
        version,
      ];
    }
    deepStrictEqual(
      {
        distros: prepared.distros,
        files: [alpine, ubuntu].map(file =>
          existsSync(file) ? readFileSync(file).toString() : '',
        ),
        prepareCalls,
        unregisters: world.calls.slice(prepareCalls.length),
      },
      {
        distros: runDistros('r'),
        files: ['a minirootfs', 'an Ubuntu root file'],
        prepareCalls: [
          imported('acceptance-r-wsl2', alpine, '2'),
          imported('acceptance-r-wsl1', alpine, '1'),
          imported('acceptance-r-ubuntu2', ubuntu, '2'),
          imported('acceptance-r-ubuntu1', ubuntu, '1'),
          ...userCalls('acceptance-r-ubuntu2'),
          ...userCalls('acceptance-r-ubuntu1'),
        ],
        unregisters: [
          ['wsl.exe', '--unregister', 'acceptance-r-wsl2'],
          ['wsl.exe', '--unregister', 'acceptance-r-wsl1'],
          ['wsl.exe', '--unregister', 'acceptance-r-ubuntu2'],
          ['wsl.exe', '--unregister', 'acceptance-r-ubuntu1'],
        ],
      },
    );
  });

  it('#5231: an Ubuntu distro that still starts as another user fails the run, naming that user, and every distro imported is unregistered', async () => {
    const world = recording({
      ...STARTS_AS_USER,
      '-d acceptance-r-ubuntu1': {status: 0, stdout: 'root\n', stderr: ''},
    });
    const failed = await failureOf(
      prepareRunDistros(
        world.command,
        'win32',
        runFolder,
        'r',
        ROOT_FILES,
        fetchPinned,
        () => undefined,
      ),
    );
    deepStrictEqual(
      [failed, world.calls.slice(-5)],
      [
        'acceptance-r-ubuntu1 starts as "root", not wsluser, after its /etc/wsl.conf names wsluser the default',
        [
          ['wsl.exe', '-d', 'acceptance-r-ubuntu1', '--exec', 'id', '-un'],
          ['wsl.exe', '--unregister', 'acceptance-r-wsl2'],
          ['wsl.exe', '--unregister', 'acceptance-r-wsl1'],
          ['wsl.exe', '--unregister', 'acceptance-r-ubuntu2'],
          ['wsl.exe', '--unregister', 'acceptance-r-ubuntu1'],
        ],
      ],
    );
  });

  it('#5231: turning cloud-init off that fails fails the run with its words, before the distro is ended or its user script runs, and every distro imported is unregistered', async () => {
    const world = recording({
      [cloudInitOff('acceptance-r-ubuntu2').slice(1).join(' ')]: {
        status: 1,
        stdout: '',
        stderr:
          "touch: cannot touch '/etc/cloud/cloud-init.disabled': Read-only file system",
      },
    });
    const failed = await failureOf(
      prepareRunDistros(
        world.command,
        'win32',
        runFolder,
        'r',
        ROOT_FILES,
        fetchPinned,
        () => undefined,
      ),
    );
    deepStrictEqual(
      [
        failed.endsWith(
          "failed (1): touch: cannot touch '/etc/cloud/cloud-init.disabled': Read-only file system",
        ),
        world.calls.slice(4),
      ],
      [true, [cloudInitOff('acceptance-r-ubuntu2'), ...UNREGISTER_ALL]],
    );
  });

  it('#5231: a user script that fails fails the run with its words, after cloud-init is off and the distro ended but before it is ended again or asked its user, and every distro imported is unregistered', async () => {
    const world = recording({
      [userScript('acceptance-r-ubuntu2').slice(1).join(' ')]: {
        status: 1,
        stdout: '',
        stderr: 'useradd: cannot lock /etc/passwd',
      },
    });
    const failed = await failureOf(
      prepareRunDistros(
        world.command,
        'win32',
        runFolder,
        'r',
        ROOT_FILES,
        fetchPinned,
        () => undefined,
      ),
    );
    deepStrictEqual(
      [
        failed.endsWith('failed (1): useradd: cannot lock /etc/passwd'),
        world.calls.slice(4),
      ],
      [
        true,
        [
          cloudInitOff('acceptance-r-ubuntu2'),
          ['wsl.exe', '--terminate', 'acceptance-r-ubuntu2'],
          userScript('acceptance-r-ubuntu2'),
          ...UNREGISTER_ALL,
        ],
      ],
    );
  });

  it('#2355: a WSL 1 import that fails unregisters the WSL 2 distro already imported, and the run fails with the import’s error', async () => {
    const world = recording({
      '--import acceptance-r-wsl1': {
        status: 1,
        stdout: '',
        stderr: 'WSL 1 is not supported',
      },
    });
    const failed = await failureOf(
      prepareRunDistros(
        world.command,
        'win32',
        runFolder,
        'r',
        ROOT_FILES,
        fetchPinned,
        () => undefined,
      ),
    );
    deepStrictEqual(
      [
        failed.includes('WSL 1 is not supported'),
        world.calls.map(call => call.slice(1, 3)),
      ],
      [
        true,
        [
          ['--import', 'acceptance-r-wsl2'],
          ['--import', 'acceptance-r-wsl1'],
          ['--unregister', 'acceptance-r-wsl2'],
        ],
      ],
    );
  });

  it('#2355: an unregister that fails is reported with wsl.exe’s words and does not throw, so the run’s later stops still run', async () => {
    const world = recording({
      ...STARTS_AS_USER,
      '--unregister acceptance-r-wsl2': {
        status: 1,
        stdout: '',
        stderr: utf16('The distribution is busy.\r\n'),
      },
    });
    const lines: string[] = [];
    const prepared = await prepareRunDistros(
      world.command,
      'win32',
      runFolder,
      'r',
      ROOT_FILES,
      fetchPinned,
      line => {
        lines.push(line);
      },
    );
    await prepared.unregister();
    deepStrictEqual(lines, [
      'acceptance: wsl.exe --unregister acceptance-r-wsl2 failed (1): The distribution is busy.',
    ]);
  });

  it('#2355: the clean-up unregisters the distros its run left on Windows and names, but keeps, another run’s', () => {
    const world = recording({
      '-l -v': {
        status: 0,
        stdout: utf16(
          '  NAME   STATE   VERSION\r\n* Ubuntu-24.04   Running   2\r\n  acceptance-r-wsl1   Stopped   1\r\n  acceptance-r2-wsl2   Stopped   2\r\n',
        ),
        stderr: '',
      },
    });
    const lines: string[] = [];
    deepStrictEqual(
      [
        sweepRunDistros(world.command, 'win32', 'r', line => {
          lines.push(line);
        }),
        world.calls,
        lines,
      ],
      [
        ['acceptance-r-wsl1'],
        [
          ['wsl.exe', '-l', '-v'],
          ['wsl.exe', '--unregister', 'acceptance-r-wsl1'],
        ],
        [
          'acceptance: unregistered acceptance-r-wsl1, a WSL distro this run left',
          'acceptance: the WSL distros of other runs stay: acceptance-r2-wsl2 (wsl.exe --unregister <name> removes one)',
        ],
      ],
    );
  });

  it('#2355: the clean-up does nothing on a Windows client that lists no distro, nor on another platform', () => {
    const empty = recording({
      '-l -v': {
        status: 4294967295,
        stdout: utf16(
          'Windows Subsystem for Linux has no installed distributions.\r\n',
        ),
        stderr: '',
      },
    });
    const elsewhere = recording();
    const lines: string[] = [];
    function report(line: string): void {
      lines.push(line);
    }
    deepStrictEqual(
      [
        sweepRunDistros(empty.command, 'win32', 'r', report),
        empty.calls,
        sweepRunDistros(elsewhere.command, 'linux', 'r', report),
        elsewhere.calls,
        lines,
      ],
      [[], [['wsl.exe', '-l', '-v']], [], [], []],
    );
  });

  it('#5231: the pinned Ubuntu root file is the 24.04 LTS amd64 one of Ubuntu’s dated WSL release 20240423, by the digest of that release’s SHA256SUMS', () => {
    deepStrictEqual(UBUNTU_ROOTFS, {
      url: 'https://cloud-images.ubuntu.com/wsl/releases/24.04/20240423/ubuntu-noble-wsl-amd64-24.04lts.rootfs.tar.gz',
      sha256:
        '2a790896740b14d637dbdc583cce1ba081ac53b9e9cdb46dc09a2f73abbd9934',
    });
  });

  it('#2355: the pinned minirootfs is #2348’s Alpine 3.24.4, by its digest', () => {
    deepStrictEqual(MINIROOTFS, {
      url: 'https://dl-cdn.alpinelinux.org/alpine/v3.24/releases/x86_64/alpine-minirootfs-3.24.4-x86_64.tar.gz',
      sha256:
        'cdaa38cb8de3537967ee5b6c9b6cd00cc962da2b018e6eea48696bb274923012',
    });
  });
});
