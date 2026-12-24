import {deepStrictEqual} from 'node:assert';
import {
  PODMAN_MACHINE_LIST,
  PODMAN_MACHINE_START,
  podmanMachineStateOf,
} from '../../src/engine/podman-machine.ts';

/** The text `podman machine list --format json` prints for `machines`. */
function listOf(...machines: unknown[]): string {
  return JSON.stringify(machines);
}

describe('the Podman machine facts (card #5640, F-0202 6.4 step 2)', () => {
  it('F-0202 AC-72: the machine is the default one, whatever the others are', () => {
    deepStrictEqual(
      podmanMachineStateOf(
        listOf(
          {Name: 'other', Default: false, Running: true},
          {Name: 'podman-machine-default', Default: true, Running: false},
        ),
      ),
      'stopped',
    );
  });

  it('F-0202 AC-72: with no default, the only machine is the machine', () => {
    deepStrictEqual(
      podmanMachineStateOf(
        listOf({Name: 'only', Default: false, Running: false}),
      ),
      'stopped',
    );
  });

  it('F-0202 AC-72: a machine that runs is running', () => {
    deepStrictEqual(
      podmanMachineStateOf(listOf({Name: 'one', Default: true, Running: true})),
      'running',
    );
  });

  it('F-0202 AC-72: no machine, several with no default, an entry with no boolean Running, text that is not JSON and JSON that is not a list give none', () => {
    deepStrictEqual(
      [
        podmanMachineStateOf('[]'),
        podmanMachineStateOf(
          listOf({Running: false, Default: false}, {Running: false}),
        ),
        podmanMachineStateOf(listOf({Name: 'one', Default: true})),
        podmanMachineStateOf(listOf({Default: true, Running: 'false'})),
        podmanMachineStateOf('not json'),
        podmanMachineStateOf('{"Running": false}'),
        podmanMachineStateOf(''),
      ],
      [
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('F-0202 AC-72: the commands are the list as JSON and the start of the default machine, which names no machine', () => {
    deepStrictEqual(
      [[...PODMAN_MACHINE_LIST], [...PODMAN_MACHINE_START]],
      [
        ['machine', 'list', '--format', 'json'],
        ['machine', 'start'],
      ],
    );
  });
});
