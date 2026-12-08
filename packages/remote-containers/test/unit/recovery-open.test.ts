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
import {openRecoveryContainer} from '../../src/volumes/recovery-open.ts';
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

/** What the opener did in a window of authority `remoteAuthority`: the picks, the editor calls and the log. */
async function openedFrom(remoteAuthority: string | undefined): Promise<{
  calls: string[];
  logLines: string[];
  levels: string[];
}> {
  const sink = new MemorySink();
  const calls: string[] = [];
  await openRecoveryContainer({
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
    remoteAuthority,
    recordPick: volumeName => {
      calls.push(`pick ${volumeName}`);
      return Promise.resolve();
    },
    openFolder: uri => {
      calls.push(`open ${uri}`);
      return Promise.resolve();
    },
    reloadWindow: () => {
      calls.push('reload');
      return Promise.resolve();
    },
  });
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
