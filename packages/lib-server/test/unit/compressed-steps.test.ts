import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {UNDECODED_SCRIPT_STATUS} from 'lib-host';
import {probe, RESULT_BEGIN, RESULT_END, runStep} from '../../src/index.ts';
import {parametersFor, single} from './fake-host.ts';

const NEVER_CANCELLED = new AbortController().signal;

/** The facts of a probe of a Linux host; `tools` are the tool facts, each `yes` or `no`. */
function probeBlock(...tools: string[]): string[] {
  return [
    RESULT_BEGIN,
    'status=Ok',
    'host.os=linux',
    'host.arch=x64',
    'host.libc=glibc',
    ...tools.map(tool => `host.tool.${tool}`),
    RESULT_END,
  ];
}

/** A channel that answers its calls in order with `answers`, each a block of lines, and then with plain blocks. */
function channelOf(
  answers: ReadonlyArray<readonly string[]>,
  platform: 'linux' | 'windows' = 'linux',
  later: {lines: readonly string[]; status: number} = {
    lines: [RESULT_BEGIN, 'status=Ok', RESULT_END],
    status: 0,
  },
): RecordingChannel {
  const interpreter = platform === 'windows' ? 'powershell' : 'posixShell';
  return new RecordingChannel({
    identity: 'h',
    platformHint: platform,
    scripts: [
      ...answers.map(lines => ({lines, status: 0})),
      ...Array.from({length: 8}, () => later),
    ].map(({lines, status}): ScriptAnswer => ({
      interpreter,
      matches: () => true,
      lines,
      ending: {kind: 'exit', status},
    })),
  });
}

/** The lines the log receives from `step`, run on a host that has `gzip` and answers it with `later`. */
async function loggedFor(
  tools: string,
  later: {lines: readonly string[]; status: number},
): Promise<string[]> {
  const channel = channelOf([probeBlock(tools)], 'linux', later);
  await probe(channel, parametersFor(), NEVER_CANCELLED);
  const logged: string[] = [];
  await runStep(channel, single('start'), parametersFor(), {
    cancellation: NEVER_CANCELLED,
    onLine: line => logged.push(line),
  });
  return logged;
}

/** Whether each of `steps` is asked to go compressed, when run on `channel` after the probe `tools`. */
async function compressedAfter(
  channel: RecordingChannel,
  steps: ReadonlyArray<Parameters<typeof single>[0]>,
): Promise<Array<boolean | undefined>> {
  const flags: Array<boolean | undefined> = [];
  for (const step of steps) {
    await runStep(channel, single(step), parametersFor(), {
      cancellation: NEVER_CANCELLED,
    });
    const call = channel.calls.at(-1);
    flags.push(
      call?.operation === 'runScript' ? call.request.compressed : undefined,
    );
  }
  return flags;
}

describe('the steps sent compressed (card #6010)', () => {
  it('a host that reported gzip gets the start and the clean-up script compressed', async () => {
    const channel = channelOf([probeBlock('gzip=yes', 'tar=yes')]);
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    deepStrictEqual(await compressedAfter(channel, ['start', 'cleanup']), [
      true,
      true,
    ]);
  });

  it('the probe and every other step go as they are, though the host has gzip', async () => {
    const channel = channelOf([probeBlock('gzip=yes')]);
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    deepStrictEqual(
      await compressedAfter(channel, [
        'probe',
        'install',
        'installExtensions',
        'kill',
        'heldServer',
      ]),
      [undefined, undefined, undefined, undefined, undefined],
    );
  });

  it('a host that reported no gzip gets plain scripts', async () => {
    const channel = channelOf([probeBlock('gzip=no', 'tar=yes')]);
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    deepStrictEqual(await compressedAfter(channel, ['start', 'cleanup']), [
      undefined,
      undefined,
    ]);
  });

  it('a host whose probe has not run gets plain scripts', async () => {
    deepStrictEqual(
      await compressedAfter(channelOf([]), ['start', 'cleanup']),
      [undefined, undefined],
    );
  });

  it('a later probe of the same channel that finds no gzip takes the compression back', async () => {
    const channel = channelOf([probeBlock('gzip=yes'), probeBlock('gzip=no')]);
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    deepStrictEqual(await compressedAfter(channel, ['start']), [undefined]);
  });

  it('a host that runs PowerShell is never asked for a compressed script', async () => {
    const channel = channelOf([probeBlock('gzip=yes')], 'windows');
    await probe(channel, parametersFor(), NEVER_CANCELLED);
    deepStrictEqual(await compressedAfter(channel, ['cleanup']), [undefined]);
  });

  describe('a script the host could not decode', () => {
    const NOTHING_RAN = {lines: [], status: UNDECODED_SCRIPT_STATUS};

    it('is logged with its step and status, when the run ended with that status and no block', async () => {
      deepStrictEqual(await loggedFor('gzip=yes', NOTHING_RAN), [
        'the host could not decode the compressed start script (status 125)',
      ]);
    });

    it('is not logged for a script that was sent as it is', async () => {
      deepStrictEqual(await loggedFor('gzip=no', NOTHING_RAN), []);
    });

    it('is not logged for another status, which is the script’s own', async () => {
      deepStrictEqual(await loggedFor('gzip=yes', {lines: [], status: 1}), []);
    });

    it('is not logged when the script printed its block', async () => {
      deepStrictEqual(
        await loggedFor('gzip=yes', {
          lines: [RESULT_BEGIN, 'status=Ok', RESULT_END],
          status: UNDECODED_SCRIPT_STATUS,
        }),
        [RESULT_BEGIN, 'status=Ok', RESULT_END],
      );
    });
  });
});
