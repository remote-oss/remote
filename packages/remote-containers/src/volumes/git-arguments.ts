/**
 * @fileoverview The argument lists of the git calls a clone makes, the only way a source reaches git: the source is
 * one element after `--`, never inside a shell string, and a source from a link may only use the allowed protocols.
 */

import {
  type CloneOrigin,
  type CloneSource,
  LINK_PROTOCOL_ALLOW,
} from './clone-source.ts';

/** The `-c` options that pin the protocols of a source from a link; none for a typed source. */
function protocolOptions(origin: CloneOrigin): string[] {
  return origin === 'link'
    ? [
        '-c',
        'protocol.allow=never',
        ...LINK_PROTOCOL_ALLOW.flatMap(protocol => [
          '-c',
          `protocol.${protocol}.allow=always`,
        ]),
      ]
    : [];
}

/**
 * The option that keeps the path of `url` in the credential requests of a git call that reaches it, so the host's git
 * matches its URL-scoped sections as its own clone would; none for a URL that is not http(s), or that holds an `=` or
 * a line break, since git splits a `-c` option at its first `=`.
 */
export function pathKeptOptions(url: string): string[] {
  return /^https?:\/\/[^=\r\n]*$/iu.test(url)
    ? ['-c', `credential.${url}.useHttpPath=true`]
    : [];
}

/** The access pre-check on the host: `git ls-remote` of the repository part, its refs only. */
export function lsRemoteArguments(
  source: CloneSource,
  origin: CloneOrigin,
): string[] {
  return [...protocolOptions(origin), 'ls-remote', '--', source.urlToClone];
}

/** What the clone in the bootstrap takes of a source. */
export type CloneRequest = Pick<
  CloneSource,
  'urlToClone' | 'ref' | 'commit' | 'pullRequestCheckout' | 'pullRequestId'
>;

/** The depth git reads as the whole history, for a fetch that works on shallow and complete repositories alike. */
const WHOLE_HISTORY = 2147483647;

/** The shell text that runs the program of its arguments under the umask that leaves files the group and the others can read but not write. */
const UMASK_SCRIPT = 'umask 022 && exec "$@"';

/**
 * How a git call that reaches the network gets the host's credentials: the variables of the relay it asks, and the
 * `-c` options that name the helper, so that nothing is written to a Git file of the bootstrap container.
 */
export interface CloneRelay {
  environment: Readonly<Record<string, string>>;
  helperArguments: readonly string[];
}

/**
 * A git call in the bootstrap container, with no terminal prompt for credentials it can't answer, run under umask 022:
 * `docker exec` runs under the engine's own umask, which is 000 on some engines, and the clone it makes would be
 * world-writable. A call that reaches the network takes the relay's variables and helper options.
 */
function gitInContainer(
  container: string,
  gitArguments: string[],
  relay?: CloneRelay,
): string[] {
  return [
    'exec',
    '--env',
    'GIT_TERMINAL_PROMPT=0',
    ...Object.entries(relay?.environment ?? {}).flatMap(([name, value]) => [
      '--env',
      `${name}=${value}`,
    ]),
    container,
    '/bin/sh',
    '-c',
    UMASK_SCRIPT,
    'sh',
    'git',
    ...(relay?.helperArguments ?? []),
    ...gitArguments,
  ];
}

/** The shallow clone into `folder`, with every branch's tip; a branch or tag ref is cloned as it, a commit later. */
export function cloneArguments(
  container: string,
  request: CloneRequest,
  origin: CloneOrigin,
  folder: string,
  relay?: CloneRelay,
): string[] {
  const branch =
    request.ref === undefined || request.commit === true
      ? []
      : [`--branch=${request.ref}`];
  return gitInContainer(
    container,
    [
      ...protocolOptions(origin),
      ...(relay === undefined ? [] : pathKeptOptions(request.urlToClone)),
      'clone',
      '--depth=1',
      '--no-single-branch',
      ...branch,
      '--',
      request.urlToClone,
      folder,
    ],
    relay,
  );
}

/** The fetch of a commit's SHA into the clone at `folder`. */
export function commitFetchArguments(
  container: string,
  remoteUrl: string,
  commitSha: string,
  origin: CloneOrigin,
  folder: string,
  relay?: CloneRelay,
): string[] {
  return gitInContainer(
    container,
    [
      ...protocolOptions(origin),
      ...(relay === undefined ? [] : pathKeptOptions(remoteUrl)),
      '-C',
      folder,
      'fetch',
      '--depth=1',
      'origin',
      commitSha,
    ],
    relay,
  );
}

/** The checkout of a fetched commit, as a detached HEAD. */
export function commitCheckoutArguments(
  container: string,
  commitSha: string,
  folder: string,
): string[] {
  return gitInContainer(container, [
    '-C',
    folder,
    'checkout',
    '--detach',
    commitSha,
  ]);
}

/** The addition of the remote `login` at `cloneUrl` to the clone at `folder`. */
export function remoteAddArguments(
  container: string,
  login: string,
  cloneUrl: string,
  folder: string,
): string[] {
  return gitInContainer(container, [
    '-C',
    folder,
    'remote',
    'add',
    login,
    cloneUrl,
  ]);
}

/** The fetch of the branch `branch` of the remote `login` into its remote-tracking ref, in the clone at `folder`. */
export function headFetchArguments(
  container: string,
  origin: CloneOrigin,
  login: string,
  branch: string,
  folder: string,
): string[] {
  return gitInContainer(container, [
    ...protocolOptions(origin),
    '-C',
    folder,
    'fetch',
    login,
    `+refs/heads/${branch}:refs/remotes/${login}/${branch}`,
  ]);
}

/** The local branch `branch`, made to track `remote`'s and checked out, in the clone at `folder`. */
export function headCheckoutArguments(
  container: string,
  remote: string,
  branch: string,
  folder: string,
): string[] {
  return gitInContainer(container, [
    '-C',
    folder,
    'checkout',
    '-B',
    branch,
    '--track',
    `${remote}/${branch}`,
  ]);
}

/** The setting of the local git configuration `key` to `value` in the clone at `folder`. */
export function configSetArguments(
  container: string,
  key: string,
  value: string,
  folder: string,
): string[] {
  return gitInContainer(container, ['-C', folder, 'config', key, value]);
}

/**
 * The fetch of the whole history and every tag into the shallow clone at `folder`, whose owner is not the user git runs
 * as on a reused volume, and which reports its progress so that a stall can be told from a long fetch.
 */
export function deepenArguments(
  container: string,
  remoteUrl: string,
  origin: CloneOrigin,
  folder: string,
  relay?: CloneRelay,
): string[] {
  return gitInContainer(
    container,
    [
      '-c',
      `safe.directory=${folder}`,
      ...protocolOptions(origin),
      ...(relay === undefined ? [] : pathKeptOptions(remoteUrl)),
      '-C',
      folder,
      'fetch',
      '--progress',
      `--depth=${String(WHOLE_HISTORY)}`,
      '--tags',
      'origin',
    ],
    relay,
  );
}
