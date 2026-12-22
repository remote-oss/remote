import {deepStrictEqual} from 'node:assert';
import {displayTargetOf} from '../../src/relays/host-display.ts';

describe('the X server a host display names (F-1008 BR-14)', () => {
  it('F-1008 AC-1, AC-34: `:<n>` and `:<n>.<screen>` name the local display’s socket', () => {
    deepStrictEqual([':0', ':7', ':0.0', ':12.1'].map(displayTargetOf), [
      {kind: 'unix', path: '/tmp/.X11-unix/X0'},
      {kind: 'unix', path: '/tmp/.X11-unix/X7'},
      {kind: 'unix', path: '/tmp/.X11-unix/X0'},
      {kind: 'unix', path: '/tmp/.X11-unix/X12'},
    ]);
  });

  it('F-1008 AC-23: `<host>:<n>` and `<host>:<n>.<screen>` name port 6000 + n of the host', () => {
    deepStrictEqual(
      ['127.0.0.1:47', 'localhost:47.0', '172.17.0.1:48'].map(displayTargetOf),
      [
        {kind: 'tcp', host: '127.0.0.1', port: 6047},
        {kind: 'tcp', host: 'localhost', port: 6047},
        {kind: 'tcp', host: '172.17.0.1', port: 6048},
      ],
    );
  });

  it('F-1008 AC-34: the path of a socket that ends in `:<n>` names that socket', () => {
    deepStrictEqual(
      displayTargetOf('/private/tmp/com.apple.launchd.AbC/org.xquartz:0'),
      {kind: 'unix', path: '/private/tmp/com.apple.launchd.AbC/org.xquartz:0'},
    );
  });

  it('a text that is none of the forms names no server', () => {
    deepStrictEqual(
      ['', 'garbage', ':', ':x', 'host:', 'host:1:2'].map(displayTargetOf),
      [undefined, undefined, undefined, undefined, undefined, undefined],
    );
  });
});
