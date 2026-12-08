import {type ChannelFailure} from 'lib-host';
import {
  RecordingChannel,
  type ScriptAnswer,
} from 'lib-host/testing/recording-channel';

/** An answer to the reading script, which prints the file's base64 as one line, or nothing for a missing file. */
export function reading(text: string | undefined, status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('base64 <'),
    lines: text === undefined ? [] : [Buffer.from(text).toString('base64')],
    ending: {kind: 'exit', status},
  };
}

/** The reading's answer for a folder whose marker is there. */
export const MARKED: ScriptAnswer = {
  interpreter: 'posixShell',
  matches: script => script.includes('base64 <'),
  lines: ['marker:present'],
  ending: {kind: 'exit', status: 0},
};

/** A channel of a fake host `c1` that runs `scripts` on it. */
export function channelOf(...scripts: ScriptAnswer[]): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts,
  });
}

/** The scripts the channel runs, and the text each was given. */
export function ranOf(channel: RecordingChannel): {
  scripts: string[];
  texts: string[];
} {
  const requests = channel.calls.flatMap(call =>
    call.operation === 'runScript' ? [call.request] : [],
  );
  return {
    scripts: requests.map(request => request.script),
    texts: requests.map(request =>
      request.input.kind === 'text' ? request.input.text : '',
    ),
  };
}

/** An answer whose script fails to run on the channel: the failure's detail is all it gives. */
export function failing(matches: (script: string) => boolean): ScriptAnswer {
  const failure: ChannelFailure = {kind: 'spawnFailed', detail: 'no exec'};
  return {
    interpreter: 'posixShell',
    matches,
    lines: [],
    ending: {kind: 'fail', failure},
  };
}
