import {deepStrictEqual} from 'node:assert';
import {
  HOLDER_SCRIPT,
  holderInvocation,
  unbindablePort,
  type PortMachine,
} from '../tests/acceptance/windows/unbindable-port.ts';

/** A machine of `platform` whose free port is 50123, and what it was asked to hold and to give back. */
function machineOf(platform: string): {machine: PortMachine; calls: string[]} {
  const calls: string[] = [];
  return {
    machine: {
      platform,
      freePort: () => Promise.resolve(50123),
      hold: port => {
        calls.push(`hold ${String(port)}`);
        return Promise.resolve(() => {
          calls.push(`release ${String(port)}`);
          return Promise.resolve();
        });
      },
    },
    calls,
  };
}

describe('a port that nobody listens on and the user cannot bind (#5197)', () => {
  it('#5197: on Linux and macOS it is port 80, and nothing is held or given back', async () => {
    const seen = await Promise.all(
      ['linux', 'darwin'].map(async platform => {
        const {machine, calls} = machineOf(platform);
        const unbindable = await unbindablePort(machine);
        await unbindable.release();
        return [unbindable.port, calls];
      }),
    );
    deepStrictEqual(seen, [
      [80, []],
      [80, []],
    ]);
  });

  it('#5804: on Windows it is a free port, held until it is given back, and given back once', async () => {
    const {machine, calls} = machineOf('win32');
    const unbindable = await unbindablePort(machine);
    const held = [...calls];
    await unbindable.release();
    deepStrictEqual(
      [unbindable.port, held, calls.slice(held.length)],
      [50123, ['hold 50123'], ['release 50123']],
    );
  });

  it('#5804: on Windows a port that cannot be held fails the call', async () => {
    const failing: PortMachine = {
      platform: 'win32',
      freePort: () => Promise.resolve(50123),
      hold: () => Promise.reject(new Error('the port 50123 could not be held')),
    };
    const outcome = await unbindablePort(failing).then(
      () => 'made',
      (caught: unknown) => (caught as Error).message,
    );
    deepStrictEqual(outcome, 'the port 50123 could not be held');
  });

  it('#5804: the holder is Windows PowerShell running the script, with the port in its environment', () => {
    const {program, parameters, environment} = holderInvocation(50123);
    deepStrictEqual(
      [
        program,
        parameters.slice(0, 3),
        Buffer.from(parameters[3] ?? '', 'base64').toString('utf16le'),
        parameters.length,
        environment,
      ],
      [
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand'],
        HOLDER_SCRIPT,
        4,
        {HOLD_PORT: '50123'},
      ],
    );
  });

  it('#5804: the script binds both loopbacks with exclusive use and never listens', () => {
    deepStrictEqual(
      [
        HOLDER_SCRIPT.includes(
          '[Net.IPAddress]::Loopback, [Net.IPAddress]::IPv6Loopback',
        ),
        HOLDER_SCRIPT.includes('$socket.ExclusiveAddressUse = $true'),
        HOLDER_SCRIPT.includes('$socket.Bind('),
        HOLDER_SCRIPT.includes('Listen('),
      ],
      [true, true, true, false],
    );
  });
});
