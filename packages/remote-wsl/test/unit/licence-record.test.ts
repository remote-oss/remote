import {deepStrictEqual} from 'node:assert';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';
import {
  licenceRecordPathOf,
  readLicenceRecord,
  writeLicenceRecord,
} from '../../src/server/licence-record.ts';

const NEVER = new AbortController().signal;
const COMMIT = 'c'.repeat(40);
const PATH = `/home/u/.vscode-server/bin/${COMMIT}/licence-accepted`;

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
  it('F-6304 BR-15 (con8-licence-path): the record is in the server’s own folder, <home>/<serverDataFolderName>/bin/<commit>/licence-accepted', () => {
    deepStrictEqual(
      [
        licenceRecordPathOf(
          '/home/u',
          {applicationName: 'code', serverDataFolderName: '.vscode-server'},
          COMMIT,
        ),
        licenceRecordPathOf('/home/u', {applicationName: 'codium'}, COMMIT),
      ],
      [PATH, `/home/u/.codium-server/bin/${COMMIT}/licence-accepted`],
    );
  });

  it('F-6304 BR-15 (con8-licence-read): a record that is there is present, one that is not is absent, and the run passes the path as a variable, with no input', async () => {
    const present = channelOf(['present'], {kind: 'exit', status: 0});
    const absent = channelOf(['absent'], {kind: 'exit', status: 0});
    const results = [
      await readLicenceRecord(present, PATH, NEVER),
      await readLicenceRecord(absent, PATH, NEVER),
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
      results.push(await readLicenceRecord(scene, PATH, NEVER));
    }
    deepStrictEqual(results, Array(5).fill('unreadable'));
  });

  it('F-6304 BR-15 (con8-licence-write): the write makes the file at the path and logs nothing when it works', async () => {
    const channel = channelOf([], {kind: 'exit', status: 0});
    const logged: string[] = [];
    await writeLicenceRecord(channel, PATH, line => logged.push(line), NEVER);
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
    await writeLicenceRecord(failing, PATH, line => logged.push(line), NEVER);
    await writeLicenceRecord(refused, PATH, line => logged.push(line), NEVER);
    deepStrictEqual(logged, [
      `the licence record ${PATH} was not written (spawnFailed: no wsl)`,
      `the licence record ${PATH} was not written (the script ended with 1)`,
    ]);
  });
});
