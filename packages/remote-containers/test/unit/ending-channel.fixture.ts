import {
  RecordingChannel,
  type ScriptEnding,
} from 'lib-host/testing/recording-channel';

/** A channel whose first `count` scripts, whatever they are, print `lines` and end as `ending`. */
export function endingChannel(
  ending: ScriptEnding,
  lines: string[] = [],
  count = 1,
): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: Array.from({length: count}, () => ({
      interpreter: 'posixShell' as const,
      matches: () => true,
      lines,
      ending,
    })),
  });
}
