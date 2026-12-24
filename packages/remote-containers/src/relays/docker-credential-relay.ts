/**
 * @fileoverview The host end of Docker's credential helper protocol for the `ipc` relay kind: a request is answered from
 * the host's Docker configuration by its three sources, in order. A registry's `credHelpers` entry names the helper
 * first, then `credsStore`, and the helper runs as the program `docker-credential-<name>` from the host's `PATH` with the
 * subcommand and the request on its standard input; with neither, the configuration's `auths` entries answer. The
 * configuration is only read. Payloads are never logged, here or by the caller.
 */

import type {
  CredentialRun,
  DockerOperation,
  DockerRequestOperation,
} from './credential-relay.ts';

/** What the host's Docker configuration holds of the three credential sources, each in the shape Docker writes. */
export interface DockerConfiguration {
  /** The `credsStore` helper name, or nothing when absent, empty or not a string. */
  credsStore: string | undefined;
  /** The `credHelpers` entries whose helper name is a non-empty string, by registry. */
  credHelpers: ReadonlyMap<string, string>;
  /** The `auths` entries whose `auth` is a non-empty string, by registry. */
  auths: ReadonlyMap<string, string>;
}

/** What the host end needs of this machine. */
export interface DockerCredentialDependencies {
  /** The text of the host's Docker configuration file, or nothing when it is absent or can't be read. */
  readConfiguration(): Promise<string | undefined>;
  /**
   * Runs the program `docker-credential-<name>` from this machine's `PATH` with the subcommand and `input` on its
   * standard input; nothing when no such program is on the `PATH`. It never rejects.
   */
  runHelper(
    name: string,
    operation: DockerOperation,
    input: string,
    cancellation: AbortSignal,
  ): Promise<CredentialRun | undefined>;
  /** Whether `docker-credential-<name>` is on this machine's `PATH`; false for a name that isn't a plain helper name. */
  helperFound(name: string): Promise<boolean>;
}

/** What a helper prints, as Docker's CLI reads it, when it holds no credential for the registry. */
export const NOT_FOUND_TEXT = 'credentials not found in native keychain';

/** The non-empty strings of `value` by key, for the entries whose value `pick` turns into one. */
function entriesOf(
  value: unknown,
  pick: (entry: unknown) => unknown,
): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [registry, entry] of Object.entries(value)) {
      const picked = pick(entry);
      if (typeof picked === 'string' && picked !== '') {
        entries.set(registry, picked);
      }
    }
  }
  return entries;
}

/** The sources a configuration's text holds: none for text that is not a JSON object. */
export function dockerConfigurationOf(
  text: string | undefined,
): DockerConfiguration {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text ?? '');
  } catch {
    parsed = undefined;
  }
  const object =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  return {
    credsStore:
      typeof object.credsStore === 'string' && object.credsStore !== ''
        ? object.credsStore
        : undefined,
    credHelpers: entriesOf(object.credHelpers, entry => entry),
    auths: entriesOf(object.auths, entry =>
      typeof entry === 'object' && entry !== null
        ? (entry as {auth?: unknown}).auth
        : undefined,
    ),
  };
}

/** Whether the configuration has a usable credential source: a `credsStore`, a `credHelpers` entry or an `auth`. */
export function hasCredentialSource(
  configuration: DockerConfiguration,
): boolean {
  return (
    configuration.credsStore !== undefined ||
    configuration.credHelpers.size > 0 ||
    configuration.auths.size > 0
  );
}

/** The registry's host name: a server URL without its scheme and path, as Docker compares them. */
function hostnameOf(server: string): string {
  return server
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '')
    .replace(/\/.*$/su, '');
}

/** The value of the entry for `registry` in `entries`: the entry with that host name. */
function entryFor(
  entries: ReadonlyMap<string, string>,
  registry: string,
): [string, string] | undefined {
  const wanted = hostnameOf(registry);
  return [...entries].find(([key]) => hostnameOf(key) === wanted);
}

/** What the answer to `other` says when the helper it would have gone to exists. */
const OTHER_TEXT =
  'the host passes only get, store, erase and list to its credential helper';

/** The registry a request is about: the server URL of `get` and `erase`, the `ServerURL` of `store`, none for `list` and `other`. */
function registryOf(
  operation: DockerRequestOperation,
  input: string,
): string | undefined {
  if (operation === 'list' || operation === 'other') {
    return undefined;
  }
  if (operation !== 'store') {
    return input.trim();
  }
  try {
    const stored: unknown = JSON.parse(input);
    const server = (stored as {ServerURL?: unknown} | null)?.ServerURL;
    return typeof server === 'string' ? server : undefined;
  } catch {
    return undefined;
  }
}

/** The answer of the helper protocol for a failure: the text on standard output, as Docker's CLI reads it. */
function failure(text: string): CredentialRun {
  return {status: 1, stdout: text, stderr: ''};
}

/** The failure of a helper that isn't on the `PATH`: it names the program. */
function notFound(named: string): CredentialRun {
  return failure(
    `Docker credential helper 'docker-credential-${named}' not found: write EPIPE.`,
  );
}

/** The `auth` value of an entry as Docker's answer: base64 `user:secret`, nothing for a value that holds no colon. */
function answerFromAuth(
  server: string,
  auth: string,
): CredentialRun | undefined {
  const decoded = Buffer.from(auth, 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  return colon < 0
    ? undefined
    : {
        status: 0,
        stdout: JSON.stringify({
          ServerURL: server,
          Username: decoded.slice(0, colon),
          Secret: decoded.slice(colon + 1),
        }),
        stderr: '',
      };
}

/** `list` with no helper named: each `auths` registry with the user name of its `auth`. */
function listFromAuths(configuration: DockerConfiguration): CredentialRun {
  const listed: Record<string, string> = {};
  for (const [server, auth] of configuration.auths) {
    listed[server] = Buffer.from(auth, 'base64')
      .toString('utf8')
      .replace(/:.*$/su, '');
  }
  return {status: 0, stdout: JSON.stringify(listed), stderr: ''};
}

/** `get` with no helper named: the `auths` entry of `registry`, or the not-found answer. */
function getFromAuths(
  configuration: DockerConfiguration,
  registry: string,
): CredentialRun {
  const found = entryFor(configuration.auths, registry);
  return (
    (found === undefined ? undefined : answerFromAuth(found[0], found[1])) ??
    failure(NOT_FOUND_TEXT)
  );
}

/**
 * Answers one request of the container's helper from the host's Docker configuration. The configuration is read for each
 * request, so a change shows at once. A named helper that isn't on the `PATH` is a failure that names it. `other` runs
 * no program: the helper is resolved as for `list`, and a named one that isn't found fails as it would for `list`, any
 * other `other` with the text that the host passes only the four subcommands.
 */
export async function answerDockerCredential(
  dependencies: DockerCredentialDependencies,
  operation: DockerRequestOperation,
  input: string,
  cancellation: AbortSignal,
): Promise<CredentialRun> {
  const configuration = dockerConfigurationOf(
    await dependencies.readConfiguration(),
  );
  const registry = registryOf(operation, input);
  const named =
    (registry === undefined
      ? undefined
      : entryFor(configuration.credHelpers, registry)?.[1]) ??
    configuration.credsStore;
  if (operation === 'other') {
    return named !== undefined && !(await dependencies.helperFound(named))
      ? notFound(named)
      : failure(OTHER_TEXT);
  }
  if (named === undefined) {
    if (operation === 'list') {
      return listFromAuths(configuration);
    }
    return operation === 'get'
      ? getFromAuths(configuration, input.trim())
      : failure('the host has no credential helper to keep this');
  }
  const run = await dependencies.runHelper(
    named,
    operation,
    input,
    cancellation,
  );
  if (run === undefined) {
    return notFound(named);
  }
  return run.status === null
    ? failure(
        `Docker credential helper 'docker-credential-${named}' did not answer.`,
      )
    : run;
}
