import {deepStrictEqual} from 'node:assert';
import {
  failFrom,
  hostPathOf,
  operationsOf,
  type HostChannel,
} from '../../src/index.ts';
import {RecordingChannel} from '../../src/testing/recording-channel.ts';

describe('failFrom (host channel contract: original message as detail)', () => {
  it('keeps the message of a caught Error', () => {
    deepStrictEqual(failFrom('spawnFailed', new Error('ssh: not found')), {
      kind: 'failed',
      failure: {kind: 'spawnFailed', detail: 'ssh: not found'},
    });
  });

  it('keeps the text of a caught value that is not an Error', () => {
    deepStrictEqual(failFrom('copyFailed', 'scp: permission denied'), {
      kind: 'failed',
      failure: {kind: 'copyFailed', detail: 'scp: permission denied'},
    });
  });
});

describe('hostPathOf (client file read in place on the host)', () => {
  const channel = new RecordingChannel({
    identity: 'distro',
    platformHint: 'linux',
    hostPaths: new Map([
      ['C:\\temp\\server.tar.gz', '/mnt/c/temp/server.tar.gz'],
    ]),
  });

  function withoutOperation(): HostChannel {
    return {
      runScript: channel.runScript.bind(channel),
      copyToHost: channel.copyToHost.bind(channel),
      identity: () => 'host',
      platformHint: () => 'linux',
    };
  }

  it('returns the path the channel gives', async () => {
    deepStrictEqual(
      await hostPathOf(channel, 'C:\\temp\\server.tar.gz'),
      '/mnt/c/temp/server.tar.gz',
    );
  });

  it('returns none for a file the channel has no path for', async () => {
    deepStrictEqual(await hostPathOf(channel, '/elsewhere'), undefined);
  });

  it('returns none for a channel without the operation', async () => {
    deepStrictEqual(await hostPathOf(withoutOperation(), '/any'), undefined);
  });

  it('returns none when the channel fails to answer', async () => {
    const failing: HostChannel = {
      ...withoutOperation(),
      clientPathOnHost: () => Promise.reject(new Error('wslpath: not found')),
    };
    deepStrictEqual(await hostPathOf(failing, '/any'), undefined);
  });
});

describe('operationsOf (the operations of a channel other than runScript)', () => {
  it('answers from a channel whose methods are on its prototype', async () => {
    const forwarded = operationsOf(
      new RecordingChannel({
        identity: 'distro',
        platformHint: 'linux',
        hostPaths: new Map([['C:\\temp\\a.tar.gz', '/mnt/c/temp/a.tar.gz']]),
      }),
    );
    deepStrictEqual(
      [
        forwarded.identity(),
        forwarded.platformHint(),
        await forwarded.clientPathOnHost?.('C:\\temp\\a.tar.gz'),
      ],
      ['distro', 'linux', '/mnt/c/temp/a.tar.gz'],
    );
  });

  it('hands a copy to the channel with the request as it came and returns its outcome', async () => {
    const channel = new RecordingChannel({
      identity: 'distro',
      platformHint: 'linux',
      copies: [{matches: () => true, ending: {kind: 'copied'}}],
    });
    const request = {
      localFile: 'a.tar.gz',
      remotePath: '/tmp/a.tar.gz',
      cancellation: new AbortController().signal,
    };
    const outcome = await operationsOf(channel).copyToHost(request);
    deepStrictEqual(
      [outcome, channel.calls],
      [{kind: 'copied'}, [{operation: 'copyToHost', request}]],
    );
  });

  it('has no runScript of its own', () => {
    deepStrictEqual(
      Object.keys(
        operationsOf(
          new RecordingChannel({identity: 'distro', platformHint: 'linux'}),
        ),
      ).sort(),
      ['clientPathOnHost', 'copyToHost', 'identity', 'platformHint'],
    );
  });
});
