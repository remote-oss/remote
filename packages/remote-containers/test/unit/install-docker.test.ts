import {deepStrictEqual} from 'node:assert';
import path from 'node:path';
import {ENGINE_LINKS} from '../../src/surfaces/engine-dialogs.ts';
import {failureOf} from './failure-of.fixture.ts';
import {
  type InstallerRun,
  installDocker,
  installerOf,
  type InstallPorts,
  questionIn,
  type QuestionWindow,
} from '../../src/engine/install-docker.ts';

/** What the command asked of its surroundings, in order. */
type Call = [string, ...unknown[]];

/** How the scripted surroundings answer. */
interface Script {
  platform: string;
  architecture?: string;
  resolves?: boolean;
  /** The button the reinstall question gives, in order. */
  asked?: Array<string | undefined>;
  /** The button of each error notification, in order. */
  pressed?: Array<string | undefined>;
  downloadFails?: Error;
  /** The run the Windows installer gives. */
  exit?: Promise<number>;
  openFails?: boolean;
}

/** The surroundings of a run, and what they saw. */
function sceneOf(script: Script) {
  const calls: Call[] = [];
  let runs = 0;
  const asked = [...(script.asked ?? [])];
  const pressed = [...(script.pressed ?? [])];
  const ports: InstallPorts = {
    platform: script.platform,
    architecture: script.architecture ?? 'x64',
    storageFolder: path.join('storage', 'docker'),
    dockerResolves: () => {
      calls.push(['resolves']);
      return Promise.resolve(script.resolves ?? false);
    },
    openExternal: address => {
      calls.push(['open', address]);
      return script.openFails === true
        ? Promise.reject(new Error('no browser'))
        : Promise.resolve(undefined);
    },
    withProgress: async (title, work) => {
      calls.push(['progress', title]);
      const result = await work();
      calls.push(['progress ended']);
      return result;
    },
    inform: message => {
      calls.push(['inform', message]);
    },
    fail: (message, buttons) => {
      calls.push(['fail', message, [...buttons]]);
      return Promise.resolve(pressed.shift());
    },
    question: (message, buttons) => {
      calls.push(['question', message, [...buttons]]);
      return Promise.resolve(asked.shift());
    },
    download: (address, destination) => {
      calls.push(['download', address, destination]);
      return script.downloadFails === undefined
        ? Promise.resolve()
        : Promise.reject(script.downloadFails);
    },
    startInstaller: file => {
      calls.push(['start', file]);
      const running: InstallerRun = {
        exited: script.exit ?? Promise.resolve(0),
      };
      return Promise.resolve(running);
    },
    openDiskImage: (file, taskName) => {
      calls.push(['image', file, taskName]);
      return Promise.resolve();
    },
    report: line => {
      calls.push(['report', line]);
    },
    translate: template => template,
    uniqueName: () => {
      runs += 1;
      return `cycle-${String(runs)}`;
    },
    join: (folder, file) => path.join(folder, file),
  };
  return {ports, calls};
}

/** Lets the notifications that follow the installer's end come. */
async function settled(): Promise<void> {
  await new Promise(resolve => setImmediate(resolve));
}

const WINDOWS_FILE = path.join(
  'storage',
  'docker',
  'cycle-1',
  'DockerDesktopInstaller.exe',
);
const MAC_FILE = path.join('storage', 'docker', 'cycle-1', 'Docker.dmg');
const WINDOWS_PAGE =
  'https://docs.docker.com/desktop/setup/install/windows-install/';
const MAC_PAGE = 'https://docs.docker.com/desktop/setup/install/mac-install/';
const MAC_DOWNLOAD_PAGE = 'https://www.docker.com/products/docker-desktop';

describe('the installers of Install Docker (card containers-201)', () => {
  it('F-0203 AC-2: each platform and CPU has its installer from Docker, with a fixed file name', () => {
    deepStrictEqual(
      [
        ['win32', 'x64'],
        ['win32', 'arm64'],
        ['darwin', 'x64'],
        ['darwin', 'arm64'],
        ['win32', 'ia32'],
      ].map(([platform, architecture]) => {
        const plan = installerOf(platform ?? '', architecture ?? '');
        return [plan?.url, plan?.fileName];
      }),
      [
        [
          'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe',
          'DockerDesktopInstaller.exe',
        ],
        [
          'https://desktop.docker.com/win/main/arm64/Docker%20Desktop%20Installer.exe',
          'DockerDesktopInstaller.exe',
        ],
        ['https://desktop.docker.com/mac/main/amd64/Docker.dmg', 'Docker.dmg'],
        ['https://desktop.docker.com/mac/main/arm64/Docker.dmg', 'Docker.dmg'],
        [
          'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe',
          'DockerDesktopInstaller.exe',
        ],
      ],
    );
  });

  it('F-0203 AC-7: Linux has no installer', () => {
    deepStrictEqual(installerOf('linux', 'x64'), undefined);
  });

  it('F-0203 AC-4, AC-13, AC-28: the pages the failures offer are Docker’s own, one for each platform', () => {
    deepStrictEqual(
      [installerOf('win32', 'x64'), installerOf('darwin', 'arm64')].map(
        plan => [plan?.manualLink, plan?.instructionLink],
      ),
      [
        [WINDOWS_PAGE, WINDOWS_PAGE],
        [MAC_DOWNLOAD_PAGE, MAC_PAGE],
      ],
    );
  });
});

describe('Install Docker on Linux (card containers-201)', () => {
  it('F-0203 AC-7, AC-18, AC-23, AC-27: it opens Docker’s install page and does nothing else, as often as it runs, whether the CLI resolves or not', async () => {
    const resolving = sceneOf({platform: 'linux', resolves: true});
    const missing = sceneOf({platform: 'linux', resolves: false});
    await installDocker(resolving.ports);
    await installDocker(resolving.ports);
    await installDocker(missing.ports);
    deepStrictEqual(
      [resolving.calls, missing.calls],
      [
        [
          ['open', ENGINE_LINKS.install],
          ['open', ENGINE_LINKS.install],
        ],
        [['open', ENGINE_LINKS.install]],
      ],
    );
  });

  it('F-0203 AC-7: a platform with no installer of its own takes the same route', async () => {
    const scene = sceneOf({platform: 'freebsd'});
    await installDocker(scene.ports);
    deepStrictEqual(scene.calls, [['open', ENGINE_LINKS.install]]);
  });
});

describe('Install Docker on Windows (card containers-201)', () => {
  it('F-0203 AC-2, AC-3, AC-25, AC-29, AC-39: with no Docker it shows S155 while the installer downloads into the storage, logs the file it starts, and shows S340 once it runs', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: new Promise(() => undefined),
    });
    await installDocker(scene.ports);
    deepStrictEqual(scene.calls, [
      ['resolves'],
      ['progress', 'Downloading Docker installer...'],
      [
        'download',
        'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe',
        WINDOWS_FILE,
      ],
      ['progress ended'],
      ['report', `starting the Docker Desktop installer ${WINDOWS_FILE}`],
      ['start', WINDOWS_FILE],
      [
        'inform',
        'The Docker Desktop installation is started. Complete the installation and then start Docker Desktop.',
      ],
    ]);
  });

  it('F-0203 AC-2: an ARM machine downloads the ARM installer', async () => {
    const scene = sceneOf({
      platform: 'win32',
      architecture: 'arm64',
      exit: new Promise(() => undefined),
    });
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.find(call => call[0] === 'download')?.[1],
      'https://desktop.docker.com/win/main/arm64/Docker%20Desktop%20Installer.exe',
    );
  });

  it('F-0203 AC-31: an installer that exits with 0 adds S141 with nothing in it, beside S340', async () => {
    const scene = sceneOf({platform: 'win32', exit: Promise.resolve(0)});
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'inform').map(call => call[1]),
      [
        'The Docker Desktop installation is started. Complete the installation and then start Docker Desktop.',
        'Docker has been installed. ',
      ],
    );
  });

  it('F-0203 AC-4, AC-5, AC-30: an installer that exits with another code adds S137 with the process, its code and an empty error line, and the one button, which opens the instructions', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: Promise.resolve(3),
      pressed: ['Install Instruction'],
    });
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'fail' || call[0] === 'open'),
      [
        [
          'fail',
          `Docker Desktop installation failed. (Process '"${WINDOWS_FILE}"' exited with code 3\nError: )`,
          ['Install Instruction'],
        ],
        ['open', WINDOWS_PAGE],
      ],
    );
  });

  it('F-0203 AC-16: two runs that overlap each download into a folder of their own and start their own file', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: new Promise(() => undefined),
    });
    await Promise.all([installDocker(scene.ports), installDocker(scene.ports)]);
    deepStrictEqual(
      [
        scene.calls.filter(call => call[0] === 'download').map(call => call[2]),
        scene.calls.filter(call => call[0] === 'start').map(call => call[1]),
      ],
      [
        [
          path.join(
            'storage',
            'docker',
            'cycle-1',
            'DockerDesktopInstaller.exe',
          ),
          path.join(
            'storage',
            'docker',
            'cycle-2',
            'DockerDesktopInstaller.exe',
          ),
        ],
        [
          path.join(
            'storage',
            'docker',
            'cycle-1',
            'DockerDesktopInstaller.exe',
          ),
          path.join(
            'storage',
            'docker',
            'cycle-2',
            'DockerDesktopInstaller.exe',
          ),
        ],
      ],
    );
  });

  it('F-0203 AC-4: S137 left alone opens nothing', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: Promise.resolve(1),
      pressed: [undefined],
    });
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'open'),
      [],
    );
  });

  it('F-0203 AC-4: an installer that cannot start adds S137 with the reason', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: Promise.reject(new Error('spawn EACCES')),
      pressed: [undefined],
    });
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(
      scene.calls.find(call => call[0] === 'fail')?.[1],
      `Docker Desktop installation failed. (spawn EACCES)`,
    );
  });

  it('F-0203 AC-4: a reason that is no Error is told as written', async () => {
    const scene = sceneOf({
      platform: 'win32',
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row is a reason that is no Error
      exit: Promise.reject('stopped'),
      pressed: [undefined],
    });
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(
      scene.calls.find(call => call[0] === 'fail')?.[1],
      `Docker Desktop installation failed. (stopped)`,
    );
  });

  it('F-0203 AC-4: a page that cannot be opened after S137 is logged as written, whether the reason is an Error or not, and nothing is left unhandled', async () => {
    const reports: unknown[] = [];
    for (const refusal of [new Error('no browser'), 'no browser at all']) {
      const scene = sceneOf({
        platform: 'win32',
        exit: Promise.resolve(2),
        pressed: ['Install Instruction'],
      });
      scene.ports.openExternal = () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row is a reason that is no Error as well
        Promise.reject(refusal);
      await installDocker(scene.ports);
      await settled();
      reports.push(
        scene.calls.find(
          call =>
            call[0] === 'report' &&
            String(call[1]).includes('could not be reported'),
        )?.[1],
      );
    }
    deepStrictEqual(reports, [
      'the end of the Docker installer could not be reported: no browser',
      'the end of the Docker installer could not be reported: no browser at all',
    ]);
  });

  it('F-0203 AC-32: with the CLI resolving, a modal asks to reinstall before anything is downloaded, with Reinstall first and Cancel second', async () => {
    const scene = sceneOf({
      platform: 'win32',
      resolves: true,
      asked: ['Cancel'],
    });
    await installDocker(scene.ports);
    deepStrictEqual(scene.calls, [
      ['resolves'],
      [
        'question',
        'Docker Desktop is already installed. Would you like to reinstall?',
        ['Reinstall', 'Cancel'],
      ],
    ]);
  });

  it('F-0203 AC-33: Cancel closes the question with no notification and nothing downloaded or started', async () => {
    const scene = sceneOf({
      platform: 'win32',
      resolves: true,
      asked: ['Cancel'],
    });
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.filter(call =>
        ['progress', 'download', 'start', 'inform', 'fail'].includes(call[0]),
      ),
      [],
    );
  });

  it('F-0203 AC-33: a question dismissed is a Cancel', async () => {
    const scene = sceneOf({
      platform: 'win32',
      resolves: true,
      asked: [undefined],
    });
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'download'),
      [],
    );
  });

  it('F-0203 AC-34: Reinstall runs the whole flow, from S155 to S340', async () => {
    const scene = sceneOf({
      platform: 'win32',
      resolves: true,
      asked: ['Reinstall'],
      exit: new Promise(() => undefined),
    });
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.map(call => call[0]),
      [
        'resolves',
        'question',
        'progress',
        'download',
        'progress ended',
        'report',
        'start',
        'inform',
      ],
    );
  });

  it('F-0203 AC-40: a CLI that does not resolve is no installed Docker, so no question comes', async () => {
    const scene = sceneOf({
      platform: 'win32',
      resolves: false,
      exit: new Promise(() => undefined),
    });
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'question'),
      [],
    );
  });

  it('F-0203 AC-13: a failed download logs, offers S156 with Download, opens Docker’s page for it, and fails the command with S156', async () => {
    const scene = sceneOf({
      platform: 'win32',
      downloadFails: new Error('unreachable'),
      pressed: ['Download'],
    });
    const failure = await failureOf(installDocker(scene.ports));
    await settled();
    deepStrictEqual(
      [failure, scene.calls.slice(1)],
      [
        'Downloading the Docker Desktop installer failed. Do you want to manually download and install?',
        [
          ['progress', 'Downloading Docker installer...'],
          [
            'download',
            'https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe',
            WINDOWS_FILE,
          ],
          [
            'report',
            'the Docker installer could not be downloaded: unreachable',
          ],
          [
            'fail',
            'Downloading the Docker Desktop installer failed. Do you want to manually download and install?',
            ['Download'],
          ],
          ['open', WINDOWS_PAGE],
        ],
      ],
    );
  });

  it('F-0203 AC-13, AC-28: the Download button of S156 opens Docker’s page for the platform, and a notification left alone opens nothing', async () => {
    const opened: unknown[] = [];
    for (const [platform, pressed] of [
      ['win32', 'Download'],
      ['win32', undefined],
      ['darwin', 'Download'],
    ] as const) {
      const scene = sceneOf({
        platform,
        downloadFails: new Error('unreachable'),
        pressed: [pressed],
      });
      const failure = await failureOf(installDocker(scene.ports));
      await settled();
      opened.push([
        failure === 'no failure',
        scene.calls.filter(call => call[0] === 'open'),
      ]);
    }
    deepStrictEqual(opened, [
      [false, [['open', WINDOWS_PAGE]]],
      [false, []],
      [false, [['open', MAC_DOWNLOAD_PAGE]]],
    ]);
  });

  it('F-0203 AC-13: a failure that is no Error is logged as written', async () => {
    const scene = sceneOf({platform: 'win32', pressed: [undefined]});
    scene.ports.download = () =>
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row is a reason that is no Error
      Promise.reject('offline');
    const failure = await failureOf(installDocker(scene.ports));
    deepStrictEqual(
      [
        failure === 'no failure',
        scene.calls.find(call => call[0] === 'report'),
      ],
      [
        false,
        ['report', 'the Docker installer could not be downloaded: offline'],
      ],
    );
  });

  it('F-0203 AC-16, AC-17: two runs are two cycles, each with its own download and nothing remembered', async () => {
    const scene = sceneOf({
      platform: 'win32',
      exit: new Promise(() => undefined),
    });
    await installDocker(scene.ports);
    await installDocker(scene.ports);
    deepStrictEqual(
      scene.calls.filter(call => call[0] === 'download').length,
      2,
    );
  });
});

describe('Install Docker on macOS (card containers-201)', () => {
  it('F-0203 AC-2, AC-3, AC-12, AC-38: it downloads the disk image, opens it as the task S139, and then shows S340; nothing follows and no question comes', async () => {
    const scene = sceneOf({
      platform: 'darwin',
      architecture: 'arm64',
      resolves: true,
    });
    await installDocker(scene.ports);
    await settled();
    deepStrictEqual(scene.calls, [
      ['progress', 'Downloading Docker installer...'],
      [
        'download',
        'https://desktop.docker.com/mac/main/arm64/Docker.dmg',
        MAC_FILE,
      ],
      ['progress ended'],
      ['image', MAC_FILE, 'Docker Install'],
      [
        'inform',
        'The Docker Desktop installation is started. Complete the installation and then start Docker Desktop.',
      ],
    ]);
  });

  it('F-0203 AC-26: each run downloads and opens its own image', async () => {
    const scene = sceneOf({platform: 'darwin'});
    await installDocker(scene.ports);
    await installDocker(scene.ports);
    deepStrictEqual(scene.calls.filter(call => call[0] === 'image').length, 2);
  });
});

describe('the reinstall question of Install Docker (card #4963, F-0203 AC-32)', () => {
  /** A window that records the dialog it was asked for and presses `pressed` in it. */
  function windowPressing(pressed: string | undefined): {
    window: QuestionWindow;
    shown: unknown[][];
  } {
    const shown: unknown[][] = [];
    return {
      shown,
      window: {
        showInformationMessage: (...shownWith) => {
          shown.push(['information', ...shownWith]);
          return Promise.resolve(
            pressed === undefined ? undefined : {title: pressed},
          );
        },
      },
    };
  }

  it('F-0203 AC-32: the question is core’s modal information message, with the first button primary and the last the close affordance, and gives the title pressed', async () => {
    const {window, shown} = windowPressing('Reinstall');
    const answer = await questionIn(window, 'Question?', [
      'Reinstall',
      'Cancel',
    ]);
    deepStrictEqual(
      [answer, shown],
      [
        'Reinstall',
        [
          [
            'information',
            'Question?',
            {modal: true},
            {title: 'Reinstall', isCloseAffordance: false},
            {title: 'Cancel', isCloseAffordance: true},
          ],
        ],
      ],
    );
  });

  it('F-0203 AC-32: closing the dialog gives no answer', async () => {
    const {window} = windowPressing(undefined);
    deepStrictEqual(
      await questionIn(window, 'Question?', ['Reinstall', 'Cancel']),
      undefined,
    );
  });
});
