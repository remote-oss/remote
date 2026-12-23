import {deepStrictEqual} from 'node:assert';
import {
  daemonDownText,
  type DesktopData,
  desktopDataOf,
  mayRecheck,
  recheckBoundOf,
  shouldStartDesktop,
} from '../../src/engine/docker-desktop.ts';

/** The data of a host that has some. */
function dataOf(platform: string): DesktopData {
  const data = desktopDataOf(platform);
  if (data === undefined) {
    throw new Error(`${platform} has start data`);
  }
  return data;
}

describe('Docker Desktop on each host (card containers-200, §1)', () => {
  it('F-0202 BR-9: macOS has start data: the application in /Applications, started in the background through open, its process listed by pgrep', () => {
    const data = desktopDataOf('darwin');
    deepStrictEqual(
      [
        data?.installation,
        data?.start,
        data?.listing,
        data?.recheckIntervalMilliseconds,
      ],
      [
        {kind: 'file', path: '/Applications/Docker.app'},
        {
          program: '/usr/bin/open',
          parameters: ['--background', '-a', 'Docker'],
        },
        {
          program: '/usr/bin/pgrep',
          parameters: ['-lx', 'Docker Desktop'],
          processName: 'Docker Desktop',
        },
        5000,
      ],
    );
  });

  it('F-0202 BR-9: Windows has start data: the installed executable is the start, its process listed by tasklist', () => {
    const data = desktopDataOf('win32');
    deepStrictEqual(
      [data?.installation, data?.start, data?.listing],
      [
        {
          kind: 'file',
          path: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
        },
        {
          program: 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
          parameters: [],
        },
        {
          program: 'C:\\Windows\\System32\\tasklist.exe',
          parameters: [
            '/FI',
            'IMAGENAME eq Docker Desktop.exe',
            '/FO',
            'CSV',
            '/NH',
          ],
          processName: 'Docker Desktop.exe',
        },
      ],
    );
  });

  it('F-0202 BR-9, AC-7: a host that is not macOS, Windows or Linux has no start data, and a name that is only on the table’s prototype is none either', () => {
    deepStrictEqual(
      ['freebsd', '', 'toString', '__proto__'].map(desktopDataOf),
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-0202 AC-70: Linux has start data: the unit listing tells it is installed, the user service is started and its state read through systemctl, and a start that took this check waits five minutes', () => {
    const data = dataOf('linux');
    deepStrictEqual(
      [data.installation, data.start, data.listing, recheckBoundOf(data, true)],
      [
        {
          kind: 'listing',
          program: 'systemctl',
          parameters: ['--user', 'list-unit-files', 'docker-desktop.service'],
          text: 'docker-desktop.service',
        },
        {
          program: 'systemctl',
          parameters: ['--user', 'start', 'docker-desktop'],
        },
        {
          program: 'systemctl',
          parameters: ['--user', 'is-active', 'docker-desktop'],
          processName: 'active',
        },
        {kind: 'time', limit: 300_000},
      ],
    );
  });

  it('F-0202 AC-69 (c5623-no-privileged): every program Linux runs is systemctl, given --user first, so that no start is privileged and none touches the system service', () => {
    const data = dataOf('linux');
    const argvs = [
      data.installation.kind === 'listing'
        ? [data.installation.program, ...data.installation.parameters]
        : [],
      [data.start.program, ...data.start.parameters],
      [data.listing.program, ...data.listing.parameters],
    ];
    deepStrictEqual(
      argvs.map(argv => argv.slice(0, 2)),
      [
        ['systemctl', '--user'],
        ['systemctl', '--user'],
        ['systemctl', '--user'],
      ],
    );
  });

  it('F-0202 BR-12: the two error texts of the CLI mean the daemon is not up, in any letter case, and no other text does', () => {
    deepStrictEqual(
      [
        'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
        'error during connect: failed to connect to the docker API at npipe:////./pipe/docker_engine',
        'CANNOT CONNECT TO THE DOCKER DAEMON',
        'permission denied while trying to connect to the Docker daemon socket',
        'command not found',
        '',
      ].map(daemonDownText),
      [true, true, true, false, false, false],
    );
  });

  it('F-0202 BR-12, BR-14, AC-64: a failed check starts Docker Desktop only with start data, Docker Desktop as the provider in use and the daemon-down error, and no other provider in use is the reason to start it', () => {
    const data = desktopDataOf('darwin');
    const down = 'Cannot connect to the Docker daemon';
    deepStrictEqual(
      [
        shouldStartDesktop(data, 'dockerDesktop', down),
        shouldStartDesktop(undefined, 'dockerDesktop', down),
        shouldStartDesktop(data, 'none', down),
        shouldStartDesktop(data, 'dockerDesktop', 'permission denied'),
        shouldStartDesktop(data, 'podman', down),
        shouldStartDesktop(data, 'rancher', down),
        shouldStartDesktop(data, 'dockerDesktopLinux', down),
        shouldStartDesktop(dataOf('linux'), 'dockerDesktopLinux', down),
        shouldStartDesktop(dataOf('linux'), 'none', down),
      ],
      [true, false, false, false, false, false, true, true, false],
    );
  });

  it('F-0202 BR-13, AC-24, AC-56: macOS waits for six re-checks, and Windows for six when the application was running and for five minutes when this check started it', () => {
    const macData = dataOf('darwin');
    const windows = dataOf('win32');
    deepStrictEqual(
      [
        recheckBoundOf(macData, true),
        recheckBoundOf(macData, false),
        recheckBoundOf(windows, false),
        recheckBoundOf(windows, true),
      ],
      [
        {kind: 'count', limit: 6},
        {kind: 'count', limit: 6},
        {kind: 'count', limit: 6},
        {kind: 'time', limit: 300_000},
      ],
    );
  });

  it('F-0202 6.2: a count allows exactly its limit of re-checks, whatever time has gone', () => {
    const sixChecks = {kind: 'count', limit: 6} as const;
    deepStrictEqual(
      [0, 5, 6, 7].map(done => mayRecheck(sixChecks, done, 10_000_000)),
      [true, true, false, false],
    );
  });

  it('F-0202 AC-56: a time allows a re-check up to five minutes after the start and none after, whatever the count', () => {
    const minutes = {kind: 'time', limit: 300_000} as const;
    deepStrictEqual(
      [0, 299_999, 300_000, 300_001].map(elapsed =>
        mayRecheck(minutes, 1000, elapsed),
      ),
      [true, true, true, false],
    );
  });
});
