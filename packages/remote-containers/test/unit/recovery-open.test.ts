import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  uniqueVolumeTargetOf,
  volumeWindowUriOf,
} from '../../src/volumes/clone-command.ts';
import {
  type CloneOrigin,
  type CloneSource,
  cloneSourceOf,
} from '../../src/volumes/clone-source.ts';
import {pullRequestTextOf} from '../../src/volumes/pull-request-url.ts';
import {uniqueVolumeName} from '../../src/volumes/volume-name.ts';
import {
  openRecoveryContainer,
  recoveryRetryUriOf,
} from '../../src/volumes/recovery-open.ts';
import {
  type DevContainerVolume,
  volumePayloadOf,
} from '../../src/volumes/volume-payload.ts';

const CLONE: DevContainerVolume = {
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: 'r-volume',
  folder: 'r',
  cloneInfo: {urlToClone: 'https://github.com/o/r', ref: 'main'},
  inspectVolume: false,
};

const RECOVERY: DevContainerVolume = {
  kind: 'volume',
  repositoryPath: 'https://github.com/o/r',
  volumeName: 'r-volume',
  folder: 'r',
  inspectVolume: true,
  recovery: true,
};

/** What the opener did in a window of authority `remoteAuthority` that failed with the attempt's log `logFile`: the picks, the editor calls and the log. */
async function openedFrom(
  remoteAuthority: string | undefined,
  logFile?: string,
  keepRefusal?: Error | string,
): Promise<{
  calls: string[];
  logLines: string[];
  levels: string[];
}> {
  const sink = new MemorySink();
  const calls: string[] = [];
  await openRecoveryContainer(
    {
      logger: createLogger(sink, {minimumLevel: () => 'info'}),
      remoteAuthority,
      recordPick: volumeName => {
        calls.push(`pick ${volumeName}`);
        return Promise.resolve();
      },
      keepLog: (volumeName, file) => {
        calls.push(`log ${volumeName} ${file}`);
        return keepRefusal === undefined
          ? Promise.resolve()
          : // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the row feeds a rejection that is not an Error
            Promise.reject(keepRefusal);
      },
      openFolder: uri => {
        calls.push(`open ${uri}`);
        return Promise.resolve();
      },
      reloadWindow: () => {
        calls.push('reload');
        return Promise.resolve();
      },
    },
    logFile,
  );
  return {
    calls,
    logLines: sink.lines.map(line => line.message),
    levels: sink.lines.map(line => line.level),
  };
}

describe('Edit devcontainer.json in Recovery Container from a failing volume window (#4664)', () => {
  it('F-0410 AC-16: a clone window records the pick and opens the recovery container’s window', async () => {
    const recoveryUri = volumeWindowUriOf(RECOVERY);
    deepStrictEqual(
      (await openedFrom(`dev-container+${volumePayloadOf(CLONE)}`)).calls,
      ['pick r-volume', `open ${recoveryUri}`],
    );
  });

  it('F-0410 AC-16 (c5965-recovery-hop): a clone window on another host opens the recovery container’s window through the same host', async () => {
    deepStrictEqual(
      (
        await openedFrom(
          `dev-container+${volumePayloadOf(CLONE)}@ssh-remote+devbox`,
        )
      ).calls,
      [
        'pick r-volume',
        `open ${volumeWindowUriOf(RECOVERY, 'ssh-remote+devbox')}`,
      ],
    );
  });

  it('#4664: the recovery window itself records the pick again and reloads, since core only focuses a window asked to open its own folder', async () => {
    deepStrictEqual(
      await openedFrom(`dev-container+${volumePayloadOf(RECOVERY)}`),
      {
        calls: ['pick r-volume', 'reload'],
        logLines: [
          'the recovery container of the volume r-volume is set up again',
        ],
        levels: ['info'],
      },
    );
  });

  it('F-0410 AC-16: the attempt’s log is left for the recovery window of the volume right after the pick, before the folder opens or the window reloads', async () => {
    const log = '/logs/dev-containers-attempt-1.log';
    const recoveryUri = volumeWindowUriOf(RECOVERY);
    deepStrictEqual(
      [
        (await openedFrom(`dev-container+${volumePayloadOf(CLONE)}`, log))
          .calls,
        (await openedFrom(`dev-container+${volumePayloadOf(RECOVERY)}`, log))
          .calls,
      ],
      [
        ['pick r-volume', `log r-volume ${log}`, `open ${recoveryUri}`],
        ['pick r-volume', `log r-volume ${log}`, 'reload'],
      ],
    );
  });

  it('F-0410 AC-16: a log that cannot be left is a warning, and the recovery window still opens', async () => {
    const opened = await openedFrom(
      `dev-container+${volumePayloadOf(CLONE)}`,
      '/logs/a.log',
      new Error('disk full'),
    );
    deepStrictEqual(
      [opened.calls.at(-1), opened.logLines, opened.levels],
      [
        `open ${volumeWindowUriOf(RECOVERY)}`,
        [
          'the log of the attempt could not be kept for the recovery window: disk full',
        ],
        ['warn'],
      ],
    );
  });

  it('F-0410 AC-16: a log refused with a text that is not an error is warned by that text', async () => {
    deepStrictEqual(
      (
        await openedFrom(
          `dev-container+${volumePayloadOf(CLONE)}`,
          '/logs/a.log',
          'quota',
        )
      ).logLines,
      [
        'the log of the attempt could not be kept for the recovery window: quota',
      ],
    );
  });

  it('#4664: a window that is no clone in a volume, or whose source is refused, records nothing and opens nothing', async () => {
    const refused = {...CLONE, repositoryPath: '-oProxyCommand=x'};
    const results = await Promise.all([
      openedFrom(undefined),
      openedFrom('ssh-remote+host'),
      openedFrom(`dev-container+${volumePayloadOf(refused)}`),
    ]);
    const refusal = {
      calls: [],
      logLines: ['the window is no clone in a volume to recover'],
      levels: ['error'],
    };
    deepStrictEqual(results, [refusal, refusal, refusal]);
  });

  it('F-0410 AC-14, #4664: every clone window that offers the button, typed, from a link or a pull request, records the pick of the volume its clone named and opens its recovery window', async () => {
    function sourceOf(text: string, origin: CloneOrigin): CloneSource {
      const source = cloneSourceOf(text, origin);
      if ('refused' in source) {
        throw new Error(`${text} is refused`);
      }
      return source;
    }
    function pullRequestSourceOf(text: string): CloneSource {
      const named = pullRequestTextOf(text);
      if (named === undefined) {
        throw new Error(`${text} is no pull request address`);
      }
      return {
        ...sourceOf(
          `https://github.com/${named.owner}/${named.repository}`,
          'link',
        ),
        repositoryPath: named.typed,
        pullRequestId: named.segment,
      };
    }
    const sources = [
      sourceOf('https://github.com/o/r', 'typed'),
      sourceOf('https://github.com/o/r/tree/feature/x', 'typed'),
      sourceOf('git@example.com:o/r.git', 'typed'),
      sourceOf('https://github.com/o/r', 'link'),
      pullRequestSourceOf('https://github.com/o/r/pull/5'),
    ];
    const opened = await Promise.all(
      sources.map(async source => {
        const window = uniqueVolumeTargetOf(source, {});
        const {calls} = await openedFrom(
          `dev-container+${volumePayloadOf(window)}`,
        );
        return calls[0];
      }),
    );
    deepStrictEqual(
      opened,
      sources.map(source => `pick ${uniqueVolumeName(source)}`),
    );
  });
});

describe('the window a build retried from a recovery window opens (card #5965)', () => {
  const RETRY: DevContainerVolume = {...RECOVERY, inspectVolume: false};
  delete RETRY.recovery;

  it('F-0410 AC-19 (c5965-retry-hop): the volume’s own folder, through the recovery window’s outer hop when it has one', () => {
    const payload = volumePayloadOf(RECOVERY);
    deepStrictEqual(
      [
        recoveryRetryUriOf(`dev-container+${payload}`),
        recoveryRetryUriOf(`dev-container+${payload}@ssh-remote+devbox`),
      ],
      [volumeWindowUriOf(RETRY), volumeWindowUriOf(RETRY, 'ssh-remote+devbox')],
    );
  });

  it('F-0410 AC-19 (c5965-retry-hop): a window that is no recovery window retries nothing', () => {
    deepStrictEqual(
      [
        recoveryRetryUriOf(`dev-container+${volumePayloadOf(CLONE)}`),
        recoveryRetryUriOf('ssh-remote+devbox'),
        recoveryRetryUriOf(undefined),
      ],
      [undefined, undefined, undefined],
    );
  });
});
