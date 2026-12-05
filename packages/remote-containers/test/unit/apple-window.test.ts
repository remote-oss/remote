import {deepStrictEqual} from 'node:assert';
import {decodeAuthority} from 'lib-authority';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {appleLabelOf} from '../../src/attach/apple-label.ts';
import {
  applePayloadOf,
  appleTargetOf,
  applePickKeyOf,
  invalidAppleMemberOf,
} from '../../src/attach/apple-payload.ts';
import {appleWindowOpenerOf} from '../../src/attach/apple-window.ts';

const WEB_TARGET = {name: 'web-1', image: 'docker.io/library/nginx:1'};

describe('the window of an Apple container (card #3033)', () => {
  it('F-0605 AC-14: the label is the name and the image reference in parentheses', () => {
    deepStrictEqual(
      [appleLabelOf(WEB_TARGET), appleLabelOf({name: 'bare', image: ''})],
      ['web-1 (docker.io/library/nginx:1)', 'bare'],
    );
  });

  it('F-0605 AC-14: a payload names the container and is read back, and the pick key is the name', () => {
    const payload = applePayloadOf(WEB_TARGET);
    deepStrictEqual(
      [appleTargetOf(payload), applePickKeyOf(WEB_TARGET)],
      [WEB_TARGET, '["apple","web-1"]'],
    );
  });

  it('F-0605 AC-14: a payload that is not a target is refused with the step that refused it', () => {
    function hexOf(text: string): string {
      return Buffer.from(text).toString('hex');
    }
    deepStrictEqual(
      [
        appleTargetOf('zz'),
        appleTargetOf(hexOf('{not json')),
        appleTargetOf(hexOf('[1]')),
        appleTargetOf(hexOf('{"name":1,"image":"a"}')),
        appleTargetOf(hexOf('{"name":"-x","image":"a"}')),
        appleTargetOf(hexOf('{"name":"x","image":"a\\u0001"}')),
      ],
      [
        {malformed: 'hex'},
        {malformed: 'json'},
        {malformed: 'shape'},
        {malformed: 'shape'},
        {malformed: 'invalid', member: 'name'},
        {malformed: 'invalid', member: 'image'},
      ],
    );
  });

  it('F-0605 AC-14: the names the program may be given', () => {
    deepStrictEqual(
      ['web', 'a.b_c-d', '_x', '', '-x', '.x', 'a b', 'a/b'].map(name =>
        invalidAppleMemberOf({name, image: ''}),
      ),
      [undefined, undefined, undefined, 'name', 'name', 'name', 'name', 'name'],
    );
  });

  it('F-0605 AC-14: the pick is recorded, the label registered and a new window opens on the apple-container authority', async () => {
    const steps: Array<[string, string]> = [];
    const open = appleWindowOpenerOf({
      registerLabel: (decoded, suffix) => {
        steps.push(['label', `${decoded.family} ${suffix}`]);
      },
      recordPick: key => {
        steps.push(['pick', key]);
        return Promise.resolve();
      },
      openWindow: authority => {
        const decoded = decodeAuthority(authority);
        steps.push([
          'open',
          'family' in decoded ? decoded.family : 'undecoded',
        ]);
        return Promise.resolve({kind: 'opened'});
      },
      logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
    });
    await open(WEB_TARGET);
    deepStrictEqual(steps, [
      ['label', 'apple-container web-1 (docker.io/library/nginx:1)'],
      ['pick', '["apple","web-1"]'],
      ['open', 'apple-container'],
    ]);
  });

  it('F-0605 AC-14: a window the editor refuses is logged', async () => {
    const sink = new MemorySink();
    const open = appleWindowOpenerOf({
      registerLabel: () => undefined,
      recordPick: () => Promise.resolve(),
      openWindow: () =>
        Promise.resolve({kind: 'rejected', reason: 'no command'}),
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
    });
    await open(WEB_TARGET);
    deepStrictEqual(
      sink.lines.map(line => `${line.level}: ${line.message}`),
      ['warn: Attach to Running Apple Container was refused: no command'],
    );
  });
});
