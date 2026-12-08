import {deepStrictEqual} from 'node:assert';
import {displayKindsOf} from '../../src/relays/display-kinds.ts';

const PORTS = {
  connect: () => Promise.reject(new Error('unused')),
  unreachable: () => undefined,
};

/** The kinds a request gives, by their names. */
function kindsOf(
  display: string | undefined,
  containerEnv: Record<string, unknown> = {},
): string[] {
  return displayKindsOf({display, containerEnv, ports: PORTS}).map(
    each => each.kind,
  );
}

describe('the display relay kinds of a connection (F-1008)', () => {
  it('F-1008 AC-1: a host with a display gets the x11 kind', () => {
    deepStrictEqual(kindsOf(':0'), ['x11']);
  });

  it('F-1008 AC-4, AC-36: a host with no display, or an empty one, gets none', () => {
    deepStrictEqual([kindsOf(undefined), kindsOf('')], [[], []]);
  });

  it('F-1008 AC-7, AC-28: a configuration that sets the container’s own DISPLAY, a literal or a resolved host value, gets none', () => {
    deepStrictEqual(
      [kindsOf(':0', {DISPLAY: ':5'}), kindsOf(':0', {DISPLAY: ':0'})],
      [[], []],
    );
  });

  it('F-1008 AC-32: a configuration that sets DISPLAY to the empty text, or sets other variables only, still gets x11', () => {
    deepStrictEqual(
      [kindsOf(':0', {DISPLAY: ''}), kindsOf(':0', {OTHER: ':5'})],
      [['x11'], ['x11']],
    );
  });
});
