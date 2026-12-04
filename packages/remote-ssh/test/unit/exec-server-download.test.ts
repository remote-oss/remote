import {deepStrictEqual} from 'node:assert';
import type {TransferPhase} from 'lib-server';
import {connect, type ConnectOptions} from '../../src/pipeline/connect.ts';
import type {ConnectSteps} from '../../src/pipeline/steps.ts';
import {INPUT, setup, steps, type Recording} from './pipeline.fixture.ts';

const STAGES: readonly TransferPhase[] = [
  {kind: 'downloading'},
  {kind: 'progress', step: 'download', percent: 40},
  {kind: 'copying'},
  {kind: 'installing'},
];

const LOCAL_STAGES: readonly TransferPhase[] = [
  {kind: 'downloadingLocally'},
  {kind: 'progress', step: 'download', percent: 100},
  {kind: 'copying'},
];

/** Steps whose transfer reports `stages`, then ends as `outcome`. */
function transferring(
  recording: Recording,
  stages: readonly TransferPhase[],
  outcome: Awaited<ReturnType<ConnectSteps['transfer']>>,
): ConnectSteps {
  return steps(recording, {
    transfer: (input, lease, host, plan, onPhase) => {
      for (const stage of stages) {
        onPhase(stage);
      }
      return Promise.resolve(outcome);
    },
  });
}

const DOWNLOAD_KINDS: readonly string[] = [
  'downloading',
  'downloadingLocally',
  'copyingWithScp',
  'installing',
  'serverDownloadPercent',
];

const TRANSFERRED = {
  kind: 'transferred',
  installFolder: '/home/dev/.server',
} as const;

const FAILED = {
  kind: 'failed',
  failure: {kind: 'serverDownload', cause: 'downloadFailed', status: 404},
} as const;

/** One connect over a direct install, with the options changed by `adjust`. */
async function installing(
  stages: readonly TransferPhase[],
  outcome: Awaited<ReturnType<ConnectSteps['transfer']>>,
  adjust: (options: ConnectOptions) => ConnectOptions = options => options,
) {
  const {recording, options} = setup();
  const result = await connect(
    INPUT,
    transferring(recording, stages, outcome),
    adjust(options),
  );
  return {recording, result};
}

describe('F-2403 AC-3, AC-4, AC-8, AC-25 (card #4014): the exec server mode shows the download of its own install', () => {
  it('a host download goes to the download notification, which closes once the server has started', async () => {
    const {recording} = await installing(STAGES, TRANSFERRED);
    deepStrictEqual(recording.downloads, [
      'downloading',
      'progress',
      'copying',
      'installing',
      'end',
    ]);
  });

  it('a host download leaves the setup toast without a download step', async () => {
    const {recording} = await installing(STAGES, TRANSFERRED);
    deepStrictEqual(
      recording.phases.filter(phase => DOWNLOAD_KINDS.includes(phase.kind)),
      [],
    );
  });

  it('a local download goes to the download notification from its first stage', async () => {
    const {recording} = await installing(LOCAL_STAGES, TRANSFERRED);
    deepStrictEqual(recording.downloads.slice(0, 1), ['downloadingLocally']);
  });

  it('the notification is closed before the failure of the download is returned', async () => {
    const {recording, result} = await installing(STAGES, FAILED);
    deepStrictEqual(
      [
        recording.downloads.at(-1),
        'kind' in result ? result.kind : 'connected',
      ],
      ['end', 'serverDownload'],
    );
  });

  it('the notification is closed when the connect is cancelled', async () => {
    const cancelling = new AbortController();
    const {recording} = await installing(STAGES, TRANSFERRED, options => ({
      ...options,
      cancellation: cancelling.signal,
    }));
    cancelling.abort();
    const {recording: aborted} = await installing(
      STAGES,
      TRANSFERRED,
      options => ({...options, cancellation: AbortSignal.abort()}),
    );
    deepStrictEqual(
      [recording.downloads.at(-1), aborted.downloads],
      ['end', []],
    );
  });

  it('without the exec server the notification is not made and the toast shows the download steps', async () => {
    const {recording} = await installing(STAGES, TRANSFERRED, options => ({
      ...options,
      useExecServer: false,
    }));
    deepStrictEqual(
      [
        recording.downloads,
        recording.phases
          .map(phase => phase.kind)
          .filter(kind => DOWNLOAD_KINDS.includes(kind)),
      ],
      [
        [],
        [
          'downloading',
          'serverDownloadPercent',
          'copyingWithScp',
          'installing',
        ],
      ],
    );
  });

  it('the notification is closed when the transfer throws', async () => {
    const {recording, options} = setup();
    await connect(
      INPUT,
      steps(recording, {
        transfer: (input, lease, host, plan, onPhase) => {
          onPhase({kind: 'downloading'});
          return Promise.reject(new Error('the channel broke'));
        },
      }),
      options,
    ).catch(() => undefined);
    deepStrictEqual(recording.downloads, ['downloading', 'end']);
  });
});
