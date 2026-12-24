/**
 * @fileoverview The `COMPOSE_FILE` list of a configuration that names no Compose file, as the dev container CLI can read
 * it: the CLI splits that list on its platform's delimiter only and never reads `COMPOSE_PATH_SEPARATOR`
 * (`getDockerComposeFilePaths` in the dev container CLI v0.89.0), where Docker Compose
 * splits it on the separator when one is set.
 */

/** The delimiter of a Linux or macOS machine's path lists. */
export const POSIX_DELIMITER = ':';

/** The delimiter of a Windows machine's path lists. */
export const WINDOWS_DELIMITER = ';';

/** What the list and its separator are read from. */
export interface ComposeFileSources {
  /** The editor's environment. */
  processEnvironment: Readonly<Record<string, string | undefined>>;
  /** The text of `<workspace>/.env`; none when there is no such file. */
  envText: string | undefined;
  /** The delimiter of the platform the CLI runs on. */
  delimiter: string;
}

const LIST = 'COMPOSE_FILE';
const SEPARATOR = 'COMPOSE_PATH_SEPARATOR';

/** A value of a `.env` as Compose reads it, or `edge` when it cannot be read here: how it was written decides. */
type EnvValue =
  | {kind: 'none'}
  | {kind: 'edge'}
  | {kind: 'value'; text: string; written: string};

/** The first line of a `.env` that sets `name`, trimmed, as the CLI reads `COMPOSE_FILE`; none when it sets none. */
function rawEnvValueOf(
  text: string | undefined,
  name: string,
): string | undefined {
  const value = new RegExp(`^${name}=(.+)$`, 'mu')
    .exec(text ?? '')?.[1]
    ?.trim();
  return value === '' ? undefined : value;
}

/**
 * The value `written` of a `.env` as Compose reads it: one matching pair of single or double quotes around it is removed.
 * An unterminated quote, an empty quoted value, and a double-quoted value with a backslash or a dollar sign, which
 * Compose reads as an escape or a reference, are an edge.
 */
function envValueOf(written: string | undefined): EnvValue {
  if (written === undefined) {
    return {kind: 'none'};
  }
  const quote = written.charAt(0);
  if (quote !== '"' && quote !== "'") {
    return /["']$/u.test(written)
      ? {kind: 'edge'}
      : {kind: 'value', text: written, written};
  }
  const inner = written.slice(1, -1);
  return written.length < 3 ||
    written.at(-1) !== quote ||
    (quote === '"' && /[\\$]/u.test(inner))
    ? {kind: 'edge'}
    : {kind: 'value', text: written, written};
}

/** `value` unless it is unset or empty. */
function nonEmpty(value: string | undefined): string | undefined {
  return value === '' ? undefined : value;
}

/**
 * The `COMPOSE_FILE` the CLI is given so that its own lookup splits the list as Compose does: the list, with the
 * quotes of its `.env` line removed, split on the separator and re-joined with the platform's delimiter. The process
 * environment's value of the list and of the separator wins over the `.env`'s, each on its own, and is taken as it is.
 * It is nothing when there is no list, when there is neither a separator nor a quoted list, when the result is the
 * list the CLI reads anyway, and at the edges: a value that cannot be read, or a file name that holds the delimiter,
 * which a re-join could not carry. The CLI then reads what it reads today.
 */
export function composeFileEnvironmentOf(
  sources: ComposeFileSources,
): Readonly<Record<string, string>> {
  const {processEnvironment, envText, delimiter} = sources;
  const processList = nonEmpty(processEnvironment[LIST]);
  const processSeparator = nonEmpty(processEnvironment[SEPARATOR]);
  const envList = envValueOf(rawEnvValueOf(envText, LIST));
  const envSeparator = envValueOf(rawEnvValueOf(envText, SEPARATOR));
  if (envList.kind === 'edge' || envSeparator.kind === 'edge') {
    return {};
  }
  const list =
    processList === undefined
      ? envList.kind === 'value'
        ? envList
        : undefined
      : {text: processList, written: processList};
  const separator =
    processSeparator ??
    (envSeparator.kind === 'value' ? envSeparator.text : undefined);
  if (
    list === undefined ||
    (separator === undefined && list.text === list.written)
  ) {
    return {};
  }
  const files = list.text
    .split(separator ?? delimiter)
    .filter(file => file !== '');
  const joined = files.join(delimiter);
  return files.some(file => file.includes(delimiter)) || joined === list.written
    ? {}
    : {[LIST]: joined};
}
