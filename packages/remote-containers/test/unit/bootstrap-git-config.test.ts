import {deepStrictEqual} from 'node:assert';
import {RecordingChannel} from 'lib-host/testing/recording-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {stagedGitConfig} from '../../src/volumes/bootstrap-git-config.ts';
import type {HostGitConfig} from '../../src/personalization/git-config-copy.ts';

const NEVER = new AbortController().signal;

const INSTEAD_OF =
  '[url "https://example.test/"]\n\tinsteadOf = git@example.test:\n[core]\n\teditor = vim\n';

/** A host whose main Git file holds `text`, or that fails to give its sources. */
function hostOf(text: string | undefined): HostGitConfig {
  return {
    home: '/host/home',
    windows: false,
    sources: () =>
      text === undefined
        ? Promise.reject(new Error('no sources'))
        : Promise.resolve({
            main: {kind: 'read', file: '/host/file', bytes: Buffer.from(text)},
            xdgFile: {kind: 'absent'},
          }),
    allowedSignersFile: () => Promise.resolve(undefined),
    readAllowList: () => Promise.resolve(undefined),
  };
}

/** A bootstrap container's channel: root's home is `/root`, it has `git`, and the write ends well. */
function bootstrapChannel(): RecordingChannel {
  return new RecordingChannel({
    identity: 'bootstrap',
    platformHint: 'linux',
    scripts: [
      {
        interpreter: 'posixShell',
        matches: script => script.includes('home='),
        lines: ['home=/root', 'git=1'],
        ending: {kind: 'exit', status: 0},
      },
      {
        interpreter: 'posixShell',
        matches: () => true,
        lines: ['wrote main'],
        ending: {kind: 'exit', status: 0},
      },
    ],
  });
}

/** Stages `host` over `channel` with the copy on or off, and what the log said at warn. */
async function staged(
  channel: RecordingChannel,
  host: HostGitConfig,
  enabled = true,
): Promise<string[]> {
  const sink = new MemorySink();
  await stagedGitConfig({
    enabled,
    channel,
    host,
    logger: createLogger(sink, {minimumLevel: () => 'trace'}),
    cancellation: NEVER,
  });
  return sink.lines
    .filter(line => line.level === 'warn')
    .map(line => line.message);
}

/** The write script's run of `channel`: the home it was told and the file lines it was given, decoded. */
function writeOf(channel: RecordingChannel): {
  home: string | undefined;
  main: string | undefined;
} {
  const written = channel.calls.find(
    call =>
      call.operation === 'runScript' && call.request.script.includes('put() {'),
  );
  if (written?.operation !== 'runScript') {
    return {home: undefined, main: undefined};
  }
  const text =
    written.request.input.kind === 'text' ? written.request.input.text : '';
  const encoded = /^main (\S+)$/m.exec(text)?.[1];
  return {
    home: written.request.environment.REMOTE_OSS_HOME,
    main:
      encoded === undefined
        ? undefined
        : Buffer.from(encoded, 'base64').toString(),
  };
}

describe('the host’s Git configuration staged into the bootstrap container (card #2088 part F, #4661)', () => {
  it('F-1001, F-0704 5.0 step 6: the host’s main file is written under root’s home, with the copy’s own transformation', async () => {
    const channel = bootstrapChannel();
    await staged(channel, hostOf(INSTEAD_OF));
    deepStrictEqual(writeOf(channel), {
      home: '/root',
      main: '[url "https://example.test/"]\n\tinsteadOf = git@example.test:\n',
    });
  });

  it('F-1001 AC-5: with dev.containers.copyGitConfig off, the bootstrap is not touched', async () => {
    const channel = bootstrapChannel();
    await staged(channel, hostOf(INSTEAD_OF), false);
    deepStrictEqual(channel.calls, []);
  });

  it('F-1001 BR-8: a host whose files cannot be given is logged at warn, and the staging ends without rejecting', async () => {
    deepStrictEqual(await staged(bootstrapChannel(), hostOf(undefined)), [
      'the Git configuration was not staged into the bootstrap container: Error: no sources',
    ]);
  });
});
