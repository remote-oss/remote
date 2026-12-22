import type {ChannelPort} from './editor-port.ts';

/** The variable whose value `1` switches the harness's adapters on. */
const SWITCH = 'REMOTE_OSS_ACCEPTANCE';

/** The file the variable `variableName` names, when the harness's switch is on and the variable names one. */
export function acceptanceLogFileOf(
  environment: Readonly<Record<string, string | undefined>>,
  variableName: string,
): string | undefined {
  const logFile = environment[variableName];
  return environment[SWITCH] === '1' && logFile !== undefined && logFile !== ''
    ? logFile
    : undefined;
}

/**
 * The channel port an extension opens its log over: the real one, whose every line the file named by `variableName`
 * also gets, when the harness's switch is on and the variable names a file; the real one itself in every other case.
 * The lines are the ones the logger writes, after its masking of secrets. The real channel gets each line first, and a
 * copy that cannot be written drops its line without a throw.
 */
export function acceptanceChannelPortFor(
  environment: Readonly<Record<string, string | undefined>>,
  variableName: string,
  real: ChannelPort,
  append: (file: string, text: string) => void,
): ChannelPort {
  const logFile = acceptanceLogFileOf(environment, variableName);
  if (logFile === undefined) {
    return real;
  }
  return {
    createOutputChannel: name => {
      const channel = real.createOutputChannel(name);
      return {
        appendLine: text => {
          channel.appendLine(text);
          try {
            append(logFile, `${text}\n`);
          } catch {
            // The harness's copy is best effort: a file another process holds (a copier, an indexer) loses this line,
            // and neither the real log nor the code that logged it is touched by that.
          }
        },
        show: preserveFocus => {
          channel.show(preserveFocus);
        },
        dispose: () => {
          channel.dispose();
        },
      };
    },
  };
}
