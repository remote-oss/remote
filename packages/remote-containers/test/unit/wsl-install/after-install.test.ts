import {deepStrictEqual} from 'node:assert';
import {createDistroInventory, createWslRunner} from 'lib-wsl';
import {type FakeRun, fakeWsl, utf16Output} from 'lib-wsl/testing/fake-wsl';
import {
  checkWsl,
  distroArgumentOf,
  recheckAfterDistroInstall,
  recheckAfterPlatformInstall,
  type WslChecksPorts,
} from '../../../src/wsl-install/after-install.ts';

const NEVER = new AbortController().signal;

const LIST = `  NAME            STATE           VERSION\r
* Ubuntu          Running         2\r
  Debian          Stopped         1\r
`;

const LIST_NO_DEFAULT = `  NAME            STATE           VERSION\r
  Debian          Stopped         1\r
  Ubuntu          Running         2\r
`;

const LIST_DEFAULT_SECOND = `  NAME            STATE           VERSION\r
  Debian          Stopped         1\r
* Ubuntu          Running         2\r
`;

const STATUS = 'Default Distribution: Ubuntu\r\nWSL version: 2.4.8.0\r\n';
const VERSION = 'WSL version: 2.6.1.0\r\nKernel version: 6.6.87.2\r\n';

const S402 =
  'WSL version 2 is required to run Docker and that is only available since Windows build 19041.';
const S400 = 'WSL is not installed. Please install WSL manually and retry.';
const S020 =
  "A required feature is missing. Please reboot your machine to finalize the WSL setup if you haven't done so yet.";
const S401 = 'WSL not found after install.';
const S234 = 'No WSL distro found after install.';

/** What each verb of `wsl.exe` gives; a verb not named is the machine that has WSL and the distros of `LIST`. */
interface Machine {
  status?: FakeRun;
  version?: FakeRun;
  list?: FakeRun;
}

/** A run that prints `text` with `status`, as `wsl.exe` does. */
function printing(text: string, status = 0): FakeRun {
  return {kind: 'exits', stdout: utf16Output(text), status};
}

/** The machine where WSL is not installed: its status run fails with 50, as the observed machine did. */
const NO_WSL: Machine = {status: printing('WSL is not installed.', 50)};

/** The ports over a fake `wsl.exe` of `machine`, with what the checks told the user. */
function portsOver(
  machine: Machine,
  options: {
    windowsBuild?: number | undefined;
    rebootRequested?: boolean;
    without?: 'wsl.exe' | 'systemRoot';
  } = {},
) {
  const fake = fakeWsl(
    specification => {
      const verb = specification.programArguments.join(' ');
      if (verb === '--status') {
        return machine.status ?? printing(STATUS);
      }
      if (verb === '--version') {
        return machine.version ?? printing(VERSION);
      }
      if (verb === '--list --verbose') {
        return machine.list ?? printing(LIST);
      }
      return {kind: 'exits', status: 0};
    },
    options.without === 'systemRoot' ? {systemRoot: undefined} : {},
  );
  if (options.without === 'wsl.exe') {
    fake.local.delete('C:\\Windows\\System32\\wsl.exe');
  }
  const runner = createWslRunner(fake);
  const told: string[] = [];
  const ports: WslChecksPorts = {
    runner,
    inventory: createDistroInventory({
      runner,
      windowsBuild: options.windowsBuild,
    }),
    windowsBuild: 'windowsBuild' in options ? options.windowsBuild : 26_100,
    rebootRequested: () => options.rebootRequested === true,
    progress: text => told.push(text),
    translate: template => template,
  };
  return {fake, ports, told};
}

/** The verbs of `wsl.exe` the fake was asked for, in order. */
function verbsOf(fake: ReturnType<typeof fakeWsl>): string[] {
  return fake.started.map(each => each.programArguments.join(' '));
}

describe('the checks of Install Docker in WSL (card #4909, F-0204)', () => {
  it('F-0204 AC-18: a Windows build older than the first with WSL 2 stops with the build named, before any check runs, and the first build with it and a build that is not known go on', async () => {
    const seen = [];
    for (const windowsBuild of [18_362, 19_040, 19_041, undefined]) {
      const {fake, ports, told} = portsOver({}, {windowsBuild});
      seen.push([
        await checkWsl(ports, NEVER),
        verbsOf(fake).length > 0,
        told.length > 0,
      ]);
    }
    deepStrictEqual(seen, [
      [{kind: 'stopped', message: S402}, false, false],
      [{kind: 'stopped', message: S402}, false, false],
      [{kind: 'ready', wslVersion: '2.6.1.0'}, true, true],
      [{kind: 'ready', wslVersion: '2.6.1.0'}, true, true],
    ]);
  });

  it('F-0204 AC-15: a wsl.exe that cannot be found, whether its file is missing or the system root is not set, stops with the manual-install text and starts nothing, and does not go on to the install', async () => {
    const seen = [];
    for (const without of ['wsl.exe', 'systemRoot'] as const) {
      const {fake, ports} = portsOver(NO_WSL, {without});
      seen.push([await checkWsl(ports, NEVER), fake.started.length]);
    }
    deepStrictEqual(seen, [
      [{kind: 'stopped', message: S400}, 0],
      [{kind: 'stopped', message: S400}, 0],
    ]);
  });

  it('F-0204 AC-13 (from scratch): with WSL there, the checks read its status, its distros and its version, tell the user S063 then S062, and make no install; run twice they ask the same again', async () => {
    const {fake, ports, told} = portsOver({});
    const first = await checkWsl(ports, NEVER);
    const asked = verbsOf(fake);
    const second = await checkWsl(ports, NEVER);
    deepStrictEqual(
      [
        first,
        second,
        asked,
        verbsOf(fake).slice(asked.length),
        told,
        verbsOf(fake).some(verb => verb.includes('--install')),
      ],
      [
        {kind: 'ready', wslVersion: '2.6.1.0'},
        {kind: 'ready', wslVersion: '2.6.1.0'},
        ['--status', '--list --verbose', '--version'],
        ['--status', '--list --verbose', '--version'],
        [
          'Checking if WSL is installed.',
          'Checking WSL version.',
          'Checking if WSL is installed.',
          'Checking WSL version.',
        ],
        false,
      ],
    );
  });

  it('F-0204 AC-13: a wsl.exe that has no version verb, or whose version run fails, leaves the version the status gave', async () => {
    const seen = [];
    for (const version of [
      printing('Invalid command line argument: --version', 1),
      {kind: 'failsToStart', error: {message: 'gone'}} as const,
    ]) {
      const {ports} = portsOver({version});
      seen.push(await checkWsl(ports, NEVER));
    }
    deepStrictEqual(seen, [
      {kind: 'ready', wslVersion: '2.4.8.0'},
      {kind: 'ready', wslVersion: '2.4.8.0'},
    ]);
  });

  it('F-0204 AC-13: WSL that is there with no distro needs a distro and not the platform install, and WSL that is absent needs the platform install', async () => {
    const noDistro = portsOver({list: printing('', -1)});
    const absent = portsOver(NO_WSL);
    deepStrictEqual(
      [
        await checkWsl(noDistro.ports, NEVER),
        await checkWsl(absent.ports, NEVER),
      ],
      [{kind: 'installDistro'}, {kind: 'installPlatform'}],
    );
  });

  it('F-0204 AC-8: WSL that is still absent after the reboot was asked for stops with S020 and does not install again, WSL that is there goes on whatever was asked, and nothing asked installs', async () => {
    const stillAbsent = portsOver(NO_WSL, {rebootRequested: true});
    const there = portsOver({}, {rebootRequested: true});
    const notAsked = portsOver(NO_WSL, {rebootRequested: false});
    deepStrictEqual(
      [
        await checkWsl(stillAbsent.ports, NEVER),
        (await checkWsl(there.ports, NEVER)).kind,
        (await checkWsl(notAsked.ports, NEVER)).kind,
      ],
      [{kind: 'stopped', message: S020}, 'ready', 'installPlatform'],
    );
  });

  it('F-0204: a cancellation during the checks ends them as cancelled, and starts no further run', async () => {
    const controller = new AbortController();
    controller.abort();
    const {fake, ports} = portsOver({});
    deepStrictEqual(
      [await checkWsl(ports, controller.signal), fake.started.length],
      [{kind: 'cancelled'}, 0],
    );
  });

  it('F-0204 AC-16: WSL that still cannot be found after the install stops with S401, and WSL that is there, with or without a distro, is found', async () => {
    const seen = [];
    for (const machine of [NO_WSL, {}, {list: printing('', -1)}]) {
      seen.push(
        await recheckAfterPlatformInstall(portsOver(machine).ports, NEVER),
      );
    }
    deepStrictEqual(seen, [
      {kind: 'stopped', message: S401},
      {kind: 'found'},
      {kind: 'found'},
    ]);
  });

  it('F-0204 AC-17: a distro list with none after the install, or that cannot be read, stops with S234, and the default distro, wherever it is listed, or the first when none is marked, is the one found', async () => {
    const seen = [];
    for (const machine of [
      {list: printing('', -1)},
      {list: printing('broken', 3)},
      {},
      {list: printing(LIST_NO_DEFAULT)},
      {list: printing(LIST_DEFAULT_SECOND)},
    ]) {
      seen.push(
        await recheckAfterDistroInstall(portsOver(machine).ports, NEVER),
      );
    }
    deepStrictEqual(seen, [
      {kind: 'stopped', message: S234},
      {kind: 'stopped', message: S234},
      {kind: 'found', name: 'Ubuntu'},
      {kind: 'found', name: 'Debian'},
      {kind: 'found', name: 'Ubuntu'},
    ]);
  });

  it('F-0204 AC-17: a cancellation while the distros are read ends as cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    deepStrictEqual(
      await recheckAfterDistroInstall(portsOver({}).ports, controller.signal),
      {kind: 'cancelled'},
    );
  });

  it('F-0204 AC-16: a cancellation while WSL is looked for again ends as cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    deepStrictEqual(
      await recheckAfterPlatformInstall(portsOver({}).ports, controller.signal),
      {kind: 'cancelled'},
    );
  });

  it('F-0204 AC-19: a distro name that starts with a dash stops with the name in S123 and is not an argument, and any other name is the argument', () => {
    const {ports} = portsOver({});
    deepStrictEqual(
      ['-d', '--all', 'Ubuntu', 'a-b', ''].map(name =>
        distroArgumentOf(name, ports),
      ),
      [
        {kind: 'stopped', message: 'Distro must not start with a dash: -d'},
        {kind: 'stopped', message: 'Distro must not start with a dash: --all'},
        {kind: 'argument', name: 'Ubuntu'},
        {kind: 'argument', name: 'a-b'},
        {kind: 'argument', name: ''},
      ],
    );
  });
});
