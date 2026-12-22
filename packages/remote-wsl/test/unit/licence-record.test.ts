import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {
  readLicenceRecord,
  writeLicenceRecord,
} from '../../src/server/licence-record.ts';

const NEVER = new AbortController().signal;
const INSTALL_DIR = '/home/u/.vscode-server/bin/abc';
const PATH = `${INSTALL_DIR}/licence-accepted`;

/** A channel whose one script answers with `lines` and ends as `ending`. */
function channelOf(
  lines: readonly string[],
  ending: ScriptAnswer['ending'],
): RecordingChannel {
  return new RecordingChannel({
    identity: 'Ubuntu',
    platformHint: 'linux',
    scripts: [{interpreter: 'posixShell', matches: () => true, lines, ending}],
  });
}

describe('the licence record of a server in the distro (card #5228, F-6304 BR-15)', () => {
  it('F-6304 BR-15 (con8-licence-path): the record is <installDir>/licence-accepted for any install folder the server reports, with nothing assumed of its form', async () => {
    const folders = [
      '/home/u/.vscode-server/bin/abc',
      '/srv/odd place/x-1700000000000',
      '/home/u/.codium-server/bin/def',
    ];
    const seen: unknown[] = [];
    for (const folder of folders) {
      const channel = channelOf(['absent'], {kind: 'exit', status: 0});
      await readLicenceRecord(channel, folder, NEVER);
      const [call] = channel.calls;
      seen.push(call?.operation === 'runScript' && call.request.environment);
    }
    deepStrictEqual(
      seen,
      folders.map(folder => ({RECORD: `${folder}/licence-accepted`})),
    );
  });

  it('F-6304 BR-15 (con8-licence-read): a record that is there is present, one that is not is absent, and the run passes the path as a variable, with no input', async () => {
    const present = channelOf(['present'], {kind: 'exit', status: 0});
    const absent = channelOf(['absent'], {kind: 'exit', status: 0});
    const results = [
      await readLicenceRecord(present, INSTALL_DIR, NEVER),
      await readLicenceRecord(absent, INSTALL_DIR, NEVER),
    ];
    const [call] = present.calls;
    deepStrictEqual(
      [
        results,
        call?.operation === 'runScript' && [
          call.request.environment,
          call.request.input,
          call.request.interpreter,
        ],
      ],
      [
        ['present', 'absent'],
        [{RECORD: PATH}, {kind: 'text', text: ''}, 'posixShell'],
      ],
    );
  });

  it('F-6304 BR-15 (con8-licence-unreadable): a file that cannot be read, a script that fails, an answer that is neither word and a channel that fails are all unreadable', async () => {
    const scenes = [
      channelOf(['unreadable'], {kind: 'exit', status: 0}),
      channelOf(['present'], {kind: 'exit', status: 1}),
      channelOf(['something else'], {kind: 'exit', status: 0}),
      channelOf([], {kind: 'exit', status: 0}),
      channelOf([], {
        kind: 'fail',
        failure: {kind: 'channelClosed', detail: 'gone'},
      }),
    ];
    const results: string[] = [];
    for (const scene of scenes) {
      results.push(await readLicenceRecord(scene, INSTALL_DIR, NEVER));
    }
    deepStrictEqual(results, Array(5).fill('unreadable'));
  });

  it('F-6304 BR-15 (con8-licence-no-folder): with no install folder a read says absent and a write logs one line, and neither runs anything on the channel', async () => {
    const channel = channelOf(['present'], {kind: 'exit', status: 0});
    const logged: string[] = [];
    const read = await readLicenceRecord(channel, '', NEVER);
    await writeLicenceRecord(channel, '', line => logged.push(line), NEVER);
    deepStrictEqual(
      [read, logged, channel.calls.length],
      [
        'absent',
        [
          'the licence record was not written: the server reported no install folder',
        ],
        0,
      ],
    );
  });

  it('F-6304 BR-15 (con8-licence-write): the write makes the file at the path and logs nothing when it works', async () => {
    const channel = channelOf([], {kind: 'exit', status: 0});
    const logged: string[] = [];
    await writeLicenceRecord(
      channel,
      INSTALL_DIR,
      line => logged.push(line),
      NEVER,
    );
    const [call] = channel.calls;
    deepStrictEqual(
      [
        logged,
        call?.operation === 'runScript' && [
          call.request.script,
          call.request.environment,
        ],
      ],
      [[], [': > "$RECORD"', {RECORD: PATH}]],
    );
  });

  it('F-6304 BR-15 (con8-licence-write-fails): a write that fails or whose script ends with a status is logged with the path and the reason, and never thrown', async () => {
    const failing = channelOf([], {
      kind: 'fail',
      failure: {kind: 'spawnFailed', detail: 'no wsl'},
    });
    const refused = channelOf([], {kind: 'exit', status: 1});
    const logged: string[] = [];
    await writeLicenceRecord(
      failing,
      INSTALL_DIR,
      line => logged.push(line),
      NEVER,
    );
    await writeLicenceRecord(
      refused,
      INSTALL_DIR,
      line => logged.push(line),
      NEVER,
    );
    deepStrictEqual(logged, [
      `the licence record ${PATH} was not written (spawnFailed: no wsl)`,
      `the licence record ${PATH} was not written (the script ended with 1)`,
    ]);
  });
});
