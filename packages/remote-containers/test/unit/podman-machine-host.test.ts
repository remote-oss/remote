import {deepStrictEqual} from 'node:assert';
import {desktopDataOf} from '../../src/engine/docker-desktop.ts';
import {
  type PodmanHost,
  podmanPortsOf,
  podmanPortsOver,
} from '../../src/engine/podman-machine-host.ts';

const NEVER_ABORTED = new AbortController().signal;
const STOPPED = '[{"Name":"m","Default":true,"Running":false}]';
const RUNNING = '[{"Name":"m","Default":true,"Running":true}]';

/** A host whose list answers `listing` (none for a failing one), and the commands it was asked to run. */
function hostOf(platform: string, listing: string | undefined) {
  const commands: string[][] = [];
  const host: PodmanHost = {
    platform,
    run: (program, parameters) => {
      commands.push([program, ...parameters]);
      return Promise.resolve(listing);
    },
    startDetached: (program, parameters) => {
      commands.push([program, ...parameters]);
      return Promise.resolve();
    },
  };
  return {host, commands};
}

describe('the Podman machine on a host (card #5640, F-0202 6.4 step 2)', () => {
  it('F-0202 AC-72: on macOS and Windows a stopped machine is stopped, the list is asked as JSON of the program the check ran, and the start names no machine', async () => {
    const seen: unknown[] = [];
    for (const platform of ['darwin', 'win32']) {
      const {host, commands} = hostOf(platform, STOPPED);
      const ports = podmanPortsOver(host, '/opt/bin/podman');
      seen.push([
        await ports?.stopped(NEVER_ABORTED),
        await ports?.start(),
        commands,
      ]);
    }
    const commands = [
      ['/opt/bin/podman', 'machine', 'list', '--format', 'json'],
      ['/opt/bin/podman', 'machine', 'start'],
    ];
    deepStrictEqual(seen, [
      [true, undefined, commands],
      [true, undefined, commands],
    ]);
  });

  it('F-0202 AC-72: the Podman machine on macOS and on Windows is re-checked six times when it already runs and for five minutes when the check starts it, while Docker Desktop on macOS keeps six after its own start', () => {
    const bounds = ['darwin', 'win32'].map(
      platform =>
        podmanPortsOver(hostOf(platform, STOPPED).host, 'podman')?.schedule
          .rechecks,
    );
    const machine = {
      running: {kind: 'count', limit: 6},
      started: {kind: 'time', limit: 300_000},
    };
    deepStrictEqual(
      [bounds, desktopDataOf('darwin')?.rechecks.started],
      [[machine, machine], {kind: 'count', limit: 6}],
    );
  });

  it('F-0202 AC-72: a machine that runs is not stopped and is running, and a list that fails is neither', async () => {
    const running = podmanPortsOver(hostOf('darwin', RUNNING).host, 'podman');
    const failing = podmanPortsOver(hostOf('darwin', undefined).host, 'podman');
    deepStrictEqual(
      [
        await running?.stopped(NEVER_ABORTED),
        await running?.running(),
        await failing?.stopped(NEVER_ABORTED),
        await failing?.running(),
      ],
      [false, true, false, false],
    );
  });

  it('F-0202 AC-72: on Linux, and on a host with no table, there are no ports, so no machine argv is ever run', () => {
    const linux = hostOf('linux', STOPPED);
    deepStrictEqual(
      [
        podmanPortsOver(linux.host, 'podman'),
        podmanPortsOver(hostOf('freebsd', STOPPED).host, 'podman'),
        linux.commands,
      ],
      [undefined, undefined, []],
    );
  });

  it('F-0202 AC-72: the ports of this machine exist on macOS and Windows and not on Linux', () => {
    deepStrictEqual(
      [
        podmanPortsOf('darwin', 'podman') === undefined,
        podmanPortsOf('win32', 'podman') === undefined,
        podmanPortsOf('linux', 'podman') === undefined,
      ],
      [false, false, true],
    );
  });
});
