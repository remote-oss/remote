import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {volumeWindowUriOf} from '../../src/volumes/clone-command.ts';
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
  return {calls, logLines: sink.lines.map(line => line.message)};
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
    deepStrictEqual(results, [
      {calls: [], logLines: ['the window is no clone in a volume to recover']},
      {calls: [], logLines: ['the window is no clone in a volume to recover']},
      {calls: [], logLines: ['the window is no clone in a volume to recover']},
    ]);
  });
});
