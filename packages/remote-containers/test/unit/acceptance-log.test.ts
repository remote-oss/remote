import {deepStrictEqual} from 'node:assert';
import {AppendedText} from 'lib-log/testing/noting-channels';
import {containersAcceptanceSink} from '../../src/acceptance-log.ts';

const CONTAINERS_LOG = '/run/containers.log';

const LINE = {
  level: 'info',
  scope: ['setup'],
  message: 'banner',
  time: Date.UTC(2026, 10, 1, 12, 0, 0),
} as const;

describe('the Dev Containers log for the harness (card containers-37)', () => {
  it('with the switch on and the containers variable set, each line goes to that file as the log shows it, its controls escaped', () => {
    const files = new AppendedText();
    const [sink] = containersAcceptanceSink(
      {
        REMOTE_OSS_ACCEPTANCE: '1',
        REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG: CONTAINERS_LOG,
      },
      files.append,
    );
    sink?.write(LINE);
    sink?.write({...LINE, scope: [], message: 'a\u001bb'});
    deepStrictEqual(
      [...files.appended],
      [
        [
          CONTAINERS_LOG,
          '2026-11-01T12:00:00.000Z [info] setup: banner\n2026-11-01T12:00:00.000Z [info] a\\u{1b}b\n',
        ],
      ],
    );
  });

  it('a copy that cannot be written drops its line without a throw', () => {
    const [sink] = containersAcceptanceSink(
      {
        REMOTE_OSS_ACCEPTANCE: '1',
        REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG: CONTAINERS_LOG,
      },
      () => {
        throw new Error('held by another process');
      },
    );
    deepStrictEqual(sink?.write(LINE), undefined);
  });

  it('with the switch off, with the variable unset, or with only Remote - SSH’s variable set, there is no sink', () => {
    const files = new AppendedText();
    deepStrictEqual(
      [
        containersAcceptanceSink(
          {REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG: CONTAINERS_LOG},
          files.append,
        ),
        containersAcceptanceSink({REMOTE_OSS_ACCEPTANCE: '1'}, files.append),
        containersAcceptanceSink(
          {
            REMOTE_OSS_ACCEPTANCE: '1',
            REMOTE_OSS_ACCEPTANCE_LOG: '/run/log.txt',
          },
          files.append,
        ),
      ],
      [[], [], []],
    );
  });
});
