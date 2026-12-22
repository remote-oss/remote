import {deepStrictEqual} from 'node:assert';
import {createDistroInventory, createWslRunner} from 'lib-wsl';
import {
  type FakeRun,
  fakeWsl,
  utf16Output,
  utf8Output,
} from 'lib-wsl/testing/fake-wsl';
import {
  askReinstall,
  findDocker,
  type DistroStepsPorts,
  installMissingDistro,
  validateDistro,
} from '../../../src/wsl-install/existing-docker.ts';

const NEVER = new AbortController().signal;

const LIST = `  NAME            STATE           VERSION\r
* Ubuntu          Running         2\r
`;
const LIST_WSL1 = `  NAME            STATE           VERSION\r
* Ubuntu          Running         1\r
`;
const LIST_DASH = `  NAME            STATE           VERSION\r
* -odd            Running         2\r
`;
const UBUNTU_RELEASE =
  'PRETTY_NAME="Ubuntu 24.04"\nNAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\n';
const UBUNTU_ONLY_RELEASE = 'ID=ubuntu\n';
const DEBIAN_RELEASE = 'ID=debian\n';
const DERIVED_RELEASE = 'NAME="Pop"\nID=pop\nID_LIKE="ubuntu debian"\n';
const ALPINE_RELEASE = 'NAME="Alpine"\nID=alpine\n';

/** What each program of `wsl.exe` gives; one not named is the healthy machine. */
interface Machine {
  terminal?: {kind: 'exited'; status: number | undefined} | {kind: 'cancelled'};
  list?: FakeRun;
  osRelease?: FakeRun;
  user?: FakeRun;
  docker?: FakeRun;
}

/** A management run that prints `text` as `wsl.exe` does. */
function managing(text: string, status = 0): FakeRun {
  return {kind: 'exits', stdout: utf16Output(text), status};
}

/** A program of the distro that prints `text`. */
function printing(text: string, status = 0): FakeRun {
  return {kind: 'exits', stdout: utf8Output(text), status};
}

/** The ports over a fake `wsl.exe` of `machine`, with what the steps told the user. */
function portsOver(machine: Machine) {
  const fake = fakeWsl(specification => {
    const verb = specification.programArguments.join(' ');
    if (verb === '--list --verbose') {
      return machine.list ?? managing(LIST);
    }
    if (verb.endsWith('--exec cat /etc/os-release')) {
      return machine.osRelease ?? printing(UBUNTU_RELEASE);
    }
    if (verb.endsWith('--exec id -un')) {
      return machine.user ?? printing('selene\n');
    }
    if (verb.endsWith('--exec sh -c command -v docker')) {
      return machine.docker ?? printing('/usr/bin/docker\n');
    }
    return {kind: 'exits', status: 0};
  });
  const runner = createWslRunner(fake);
  const told: string[] = [];
  const terminalRuns: Array<readonly string[]> = [];
  const ports: DistroStepsPorts = {
    runner,
    inventory: createDistroInventory({runner, windowsBuild: 26_100}),
    progress: (text: string) => told.push(text),
    environment: {SystemRoot: 'D:\\W'},
    terminal: (argv: readonly string[]) => {
      terminalRuns.push(argv);
      return Promise.resolve(machine.terminal ?? {kind: 'exited', status: 0});
    },
    translate: (template: string) => template,
  };
  return {fake, told, terminalRuns, ports};
}

/** The programs the fake was asked to run, one line each. */
function verbsOf(fake: ReturnType<typeof fakeWsl>): string[] {
  return fake.started.map(each => each.programArguments.join(' '));
}

describe('the distro steps of Install Docker in WSL (card #4911, F-0204)', () => {
  it('F-0204 AC-10: a missing distro is installed by wsl.exe --install -d Ubuntu in the terminal, then the list is read, and the user is told S207 then S222 and the default distro is found', async () => {
    const {fake, ports, told, terminalRuns} = portsOver({});
    deepStrictEqual(
      [
        await installMissingDistro(ports, NEVER),
        terminalRuns,
        verbsOf(fake),
        told,
      ],
      [
        {kind: 'found', name: 'Ubuntu'},
        [['D:\\W\\System32\\wsl.exe', '--install', '-d', 'Ubuntu']],
        ['--list --verbose'],
        [
          'Installing WSL distribution.',
          'Listing installed WSL distributions.',
        ],
      ],
    );
  });

  it('F-0204 AC-10: how the terminal process ended does not decide: an exit status, none, or a failure still lets the list say whether a distro came of it', async () => {
    const seen = [];
    for (const status of [0, 1, undefined]) {
      const {ports} = portsOver({terminal: {kind: 'exited', status}});
      seen.push(await installMissingDistro(ports, NEVER));
    }
    deepStrictEqual(seen, [
      {kind: 'found', name: 'Ubuntu'},
      {kind: 'found', name: 'Ubuntu'},
      {kind: 'found', name: 'Ubuntu'},
    ]);
  });

  it('F-0204 AC-10: no distro in the list after the terminal ended stops with S234, and a name that starts with a dash stops with S123', async () => {
    const seen = [];
    for (const list of [managing('', -1), managing(LIST_DASH)]) {
      seen.push(await installMissingDistro(portsOver({list}).ports, NEVER));
    }
    deepStrictEqual(seen, [
      {kind: 'stopped', message: 'No WSL distro found after install.'},
      {kind: 'stopped', message: 'Distro must not start with a dash: -odd'},
    ]);
  });

  it('F-0204 AC-10: a terminal that is cancelled ends the step as cancelled and the list is not read; a cancellation while the list is read does too', async () => {
    const controller = new AbortController();
    controller.abort();
    const cancelledTerminal = portsOver({terminal: {kind: 'cancelled'}});
    deepStrictEqual(
      [
        await installMissingDistro(cancelledTerminal.ports, NEVER),
        cancelledTerminal.fake.started.length,
        await installMissingDistro(portsOver({}).ports, controller.signal),
      ],
      [{kind: 'cancelled'}, 0, {kind: 'cancelled'}],
    );
  });

  it('F-0204 AC-11: a distro under WSL 2 with a supported identity and a regular user is valid after S284, whether its identity is ubuntu, debian, or an ID_LIKE word', async () => {
    const seen = [];
    for (const release of [
      UBUNTU_RELEASE,
      UBUNTU_ONLY_RELEASE,
      DEBIAN_RELEASE,
      DERIVED_RELEASE,
    ]) {
      const {ports, told} = portsOver({osRelease: printing(release)});
      seen.push([
        await validateDistro(ports, 'Ubuntu', 'existing', NEVER),
        told,
      ]);
    }
    deepStrictEqual(
      seen,
      Array.from({length: 4}, () => [
        {kind: 'valid', name: 'Ubuntu'},
        ['Reading distribution information.'],
      ]),
    );
  });

  it('F-0204 AC-11: a distro under WSL 1 stops with S105 when it was there and S341 when it was installed, before any program runs in it', async () => {
    const seen = [];
    for (const origin of ['existing', 'installed'] as const) {
      const {fake, ports} = portsOver({list: managing(LIST_WSL1)});
      seen.push([
        await validateDistro(ports, 'Ubuntu', origin, NEVER),
        verbsOf(fake).filter(verb => verb.includes('--exec')),
      ]);
    }
    deepStrictEqual(seen, [
      [
        {
          kind: 'stopped',
          message: 'Default distro is not using WSL version 2.',
        },
        [],
      ],
      [{kind: 'stopped', message: 'The WSL distro is running with WSL 1.'}, []],
    ]);
  });

  it('F-0204 AC-11: a distro that the list does not hold counts as not under WSL 2', async () => {
    deepStrictEqual(
      await validateDistro(portsOver({}).ports, 'Other', 'existing', NEVER),
      {kind: 'stopped', message: 'Default distro is not using WSL version 2.'},
    );
  });

  it('F-0204 AC-11: an identity that is neither ubuntu nor debian stops with S384 naming the distro, and the default user is not read', async () => {
    const {fake, ports} = portsOver({osRelease: printing(ALPINE_RELEASE)});
    deepStrictEqual(
      [
        await validateDistro(ports, 'Ubuntu', 'existing', NEVER),
        verbsOf(fake).some(verb => verb.endsWith('--exec id -un')),
      ],
      [
        {kind: 'stopped', message: 'Unsupported WSL distribution: Ubuntu'},
        false,
      ],
    );
  });

  it('F-0204 AC-11: a default user that is root stops with S106', async () => {
    deepStrictEqual(
      await validateDistro(
        portsOver({user: printing('root\n')}).ports,
        'Ubuntu',
        'installed',
        NEVER,
      ),
      {
        kind: 'stopped',
        message: 'Default user in WSL is root, requiring a regular user.',
      },
    );
  });

  it('F-0204 AC-11: the identity read as root, and the user read as the default user, are the programs run', async () => {
    const {fake, ports} = portsOver({});
    await validateDistro(ports, 'Ubuntu', 'existing', NEVER);
    deepStrictEqual(
      verbsOf(fake).filter(verb => verb.includes('--exec')),
      [
        '-d Ubuntu -u root --exec cat /etc/os-release',
        '-d Ubuntu --exec id -un',
      ],
    );
  });

  it('F-0204 AC-11: a read that cannot start or ends in failure fails with its detail, for the identity and for the user', async () => {
    const seen = [];
    for (const machine of [
      {osRelease: {kind: 'failsToStart', error: {message: 'gone'}} as const},
      {osRelease: printing('', 1)},
      {user: printing('', 2)},
    ] satisfies Machine[]) {
      seen.push(
        await validateDistro(
          portsOver(machine).ports,
          'Ubuntu',
          'existing',
          NEVER,
        ),
      );
    }
    deepStrictEqual(
      seen.map(outcome => outcome.kind === 'failed' && outcome.detail),
      [
        'reading /etc/os-release: spawnFailed: gone',
        'reading /etc/os-release ended with status 1',
        'reading the default user ended with status 2',
      ],
    );
  });

  it('F-0204 AC-11: an unreadable list fails, and a cancellation ends as cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    deepStrictEqual(
      [
        (
          await validateDistro(
            portsOver({list: managing('broken', 3)}).ports,
            'Ubuntu',
            'existing',
            NEVER,
          )
        ).kind,
        (
          await validateDistro(
            portsOver({}).ports,
            'Ubuntu',
            'existing',
            controller.signal,
          )
        ).kind,
      ],
      ['failed', 'cancelled'],
    );
  });

  it('F-0204 AC-9: Docker is found at the path the default user resolves, and not found when the lookup prints nothing', async () => {
    const seen = [];
    for (const docker of [
      printing('/usr/bin/docker\n'),
      printing('', 1),
      printing('', 0),
    ]) {
      seen.push(
        await findDocker(portsOver({docker}).ports.runner, 'Ubuntu', NEVER),
      );
    }
    deepStrictEqual(seen, [
      {kind: 'present', path: '/usr/bin/docker'},
      {kind: 'absent'},
      {kind: 'absent'},
    ]);
  });

  it('F-0204 AC-9: a lookup that cannot start fails, and a cancellation ends as cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const broken = portsOver({
      docker: {kind: 'failsToStart', error: {message: 'gone'}},
    });
    deepStrictEqual(
      [
        (await findDocker(broken.ports.runner, 'Ubuntu', NEVER)).kind,
        (
          await findDocker(
            portsOver({}).ports.runner,
            'Ubuntu',
            controller.signal,
          )
        ).kind,
      ],
      ['failed', 'cancelled'],
    );
  });

  it('F-0204 AC-9: the question is S142 with the path as its detail and Reinstall before Cancel, and only Reinstall goes on', async () => {
    const asked: unknown[] = [];
    const answers: Array<string | undefined> = [
      'Reinstall',
      'Cancel',
      undefined,
    ];
    const seen = [];
    for (const answer of answers) {
      seen.push(
        await askReinstall(
          {
            translate: template => template,
            question: (message, detail, buttons) => {
              asked.push([message, detail, buttons]);
              return Promise.resolve(answer);
            },
          },
          '/usr/bin/docker',
        ),
      );
    }
    deepStrictEqual(
      [seen, asked[0]],
      [
        ['reinstall', 'cancel', 'cancel'],
        [
          'Docker is already installed in WSL.',
          'Path: /usr/bin/docker',
          ['Reinstall', 'Cancel'],
        ],
      ],
    );
  });
});
