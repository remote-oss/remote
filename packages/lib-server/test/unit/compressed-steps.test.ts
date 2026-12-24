import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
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
): RecordingChannel {
  const interpreter = platform === 'windows' ? 'powershell' : 'posixShell';
  const plain = [RESULT_BEGIN, 'status=Ok', RESULT_END];
  return new RecordingChannel({
    identity: 'h',
    platformHint: platform,
    scripts: [...answers, ...Array.from({length: 8}, () => plain)].map(
      (lines): ScriptAnswer => ({
        interpreter,
        matches: () => true,
        lines,
        ending: {kind: 'exit', status: 0},
      }),
    ),
  });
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
});
