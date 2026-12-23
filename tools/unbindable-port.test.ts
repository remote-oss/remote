import {deepStrictEqual} from 'node:assert';
import {
  exclusionParameters,
  unbindablePort,
  type PortMachine,
} from '../tests/acceptance/windows/unbindable-port.ts';

/** A machine of `platform` whose free port is 50123, and the commands it was given. */
function machineOf(platform: string): {machine: PortMachine; runs: string[]} {
  const runs: string[] = [];
  return {
    machine: {
      platform,
      freePort: () => Promise.resolve(50123),
      run: (program, parameters) => {
        runs.push([program, ...parameters].join(' '));
        return Promise.resolve();
      },
    },
    runs,
  };
}

describe('a port that nobody listens on and the user cannot bind (#5197)', () => {
  it('#5197: on Linux and macOS it is port 80, and nothing is run to make or give it back', async () => {
    const seen = await Promise.all(
      ['linux', 'darwin'].map(async platform => {
        const {machine, runs} = machineOf(platform);
        const unbindable = await unbindablePort(machine);
        await unbindable.release();
        return [unbindable.port, runs];
      }),
    );
    deepStrictEqual(seen, [
      [80, []],
      [80, []],
    ]);
  });

  it('#5197: on Windows it is a free port put in an excluded range until it is given back', async () => {
    const {machine, runs} = machineOf('win32');
    const unbindable = await unbindablePort(machine);
    const made = [...runs];
    await unbindable.release();
    deepStrictEqual(
      [unbindable.port, made, runs.slice(made.length)],
      [
        50123,
        [`netsh ${exclusionParameters('add', 50123).join(' ')}`],
        [`netsh ${exclusionParameters('delete', 50123).join(' ')}`],
      ],
    );
  });

  it('#5197: the netsh parameters name the one TCP port and the active store', () => {
    deepStrictEqual(exclusionParameters('add', 50123), [
      'interface',
      'ipv4',
      'add',
      'excludedportrange',
      'protocol=tcp',
      'startport=50123',
      'numberofports=1',
      'store=active',
    ]);
  });

  it('#5197: on Windows a failed exclusion fails the call', async () => {
    const failing: PortMachine = {
      platform: 'win32',
      freePort: () => Promise.resolve(50123),
      run: () => Promise.reject(new Error('netsh failed')),
    };
    const outcome = await unbindablePort(failing).then(
      () => 'made',
      (caught: unknown) => (caught as Error).message,
    );
    deepStrictEqual(outcome, 'netsh failed');
  });
});
