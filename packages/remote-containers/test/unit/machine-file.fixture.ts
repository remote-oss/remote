import type {ScriptAnswer} from 'lib-host/testing/recording-channel';

/** An answer to the reading script, which prints the file's base64 as one line, or nothing for a missing file. */
export function reading(text: string | undefined, status = 0): ScriptAnswer {
  return {
    interpreter: 'posixShell',
    matches: script => script.includes('base64 <'),
    lines: text === undefined ? [] : [Buffer.from(text).toString('base64')],
    ending: {kind: 'exit', status},
  };
}
