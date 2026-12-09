import {
  acceptanceLogFileOf,
  defaultFormat,
  escapeControls,
  type Sink,
} from 'lib-log';

/** The variable that names the file the harness reads Dev Containers' log from. */
const LOG_FILE_VARIABLE = 'REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG';

/**
 * The sinks that copy Dev Containers' log for the harness: one that appends every line, as the log's own format shows
 * it, to the file named by `REMOTE_OSS_ACCEPTANCE_CONTAINERS_LOG` when the harness's switch is on; none otherwise.
 * Remote - SSH's own variable names another file, so a launch with both extensions keeps two logs. A copy that cannot
 * be written drops its line without a throw.
 */
export function containersAcceptanceSink(
  environment: Readonly<Record<string, string | undefined>>,
  append: (file: string, text: string) => void,
): Sink[] {
  const logFile = acceptanceLogFileOf(environment, LOG_FILE_VARIABLE);
  if (logFile === undefined) {
    return [];
  }
  return [
    {
      write: line => {
        try {
          append(logFile, `${escapeControls(defaultFormat(line))}\n`);
        } catch {
          // The harness's copy is best effort: a file another process holds (a copier, an indexer) loses this line.
        }
      },
    },
  ];
}
