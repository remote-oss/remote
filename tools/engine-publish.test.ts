import {deepStrictEqual} from 'node:assert';
import {enginePublication} from '../tests/acceptance/windows/engine-publish.ts';

describe('where a second engine is published (card #4613)', () => {
  it("#4613: on a Windows runner the daemon is bound to the WSL distro's own address and reached there", () => {
    deepStrictEqual(enginePublication('172.28.80.2', undefined, '2375'), {
      address: '172.28.80.2',
      publish: '172.28.80.2::2375',
    });
  });

  it('#4613: elsewhere the daemon is bound to the loopback address and reached there', () => {
    deepStrictEqual(enginePublication(undefined, undefined, '2376'), {
      address: '127.0.0.1',
      publish: '127.0.0.1::2376',
    });
  });

  it('#4613: a fixed host port is bound on the same address, never on every interface', () => {
    deepStrictEqual(
      [
        enginePublication('172.28.80.2', 23750, '2375').publish,
        enginePublication(undefined, 23760, '2376').publish,
      ],
      ['172.28.80.2:23750:2375', '127.0.0.1:23760:2376'],
    );
  });
});
