/**
 * @fileoverview The clone inside the bootstrap container: a folder that holds files already is opened as it is;
 * otherwise the repository is cloned shallow at its ref, a commit is checked out, the configuration is looked up, and
 * the whole history is fetched last. Each step is its own engine call, read by its exit status.
 */

import {posix} from 'node:path';
import type {Logger} from 'lib-log';
import type {EngineHost} from '../engine/engine-host.ts';
import type {CloneOrigin} from './clone-source.ts';
import {type EngineStepPorts, stepOf} from './engine-step.ts';
import {
  type CloneRelay,
  type CloneRequest,
  cloneArguments,
  commitCheckoutArguments,
  commitFetchArguments,
  configSetArguments,
  deepenArguments,
  headCheckoutArguments,
  headFetchArguments,
  remoteAddArguments,
} from './git-arguments.ts';
import {ownerNumberOf, type PullRequestCheckout} from './pull-request-head.ts';

/** Where the volume is mounted in the bootstrap container and in the dev container. */
export const VOLUME_ROOT = '/workspaces';

/** The configuration files looked for in a clone, in the order the first found is taken. */
const CLONE_CONFIGURATIONS = [
  '.devcontainer/devcontainer.json',
  '.devcontainer.json',
] as const;

/** What the clone needs of the engine, and how long the deepening may print nothing before it is given up. */
export interface CloneStepPorts extends EngineStepPorts {
  engine: Pick<EngineHost, 'run' | 'spawn'>;
  deepenStallMilliseconds: number;
  logger: Logger;
  /** Where GitHub's repositories are cloned from: GitHub's address, or the harness's own. */
  cloneBase: string;
}

/**
 * How the clone ended: the folder ready, with the configuration found in it (relative to the folder) and whether the
 * working copy is still shallow; git's own text when the clone failed; or a commit that couldn't be checked out.
 */
export type CloneOutcome =
  | {
      kind: 'ready';
      cloned: boolean;
      configuration: string | undefined;
      shallow: boolean;
    }
  | {kind: 'cloneFailed'; detail: string}
  | {kind: 'checkoutFailed'};

/** Whether `folder`, its `..` segments resolved, is still a folder under the volume root and not the root or beyond it. */
function insideVolumeRoot(folder: string): boolean {
  return posix.normalize(folder).startsWith(`${VOLUME_ROOT}/`);
}

/** The arguments of a check that the folder holds a file or folder of any kind. */
function folderHoldsArguments(container: string, folder: string): string[] {
  return [
    'exec',
    container,
    '/bin/sh',
    '-c',
    '[ -n "$(ls -A -- "$0" 2>/dev/null)" ]',
    folder,
  ];
}

/** The arguments that make the folder, owned by the container's root and under umask 022, if it isn't there. */
export function folderMakeArguments(
  container: string,
  folder: string,
): string[] {
  return [
    'exec',
    container,
    '/bin/sh',
    '-c',
    'umask 022 && mkdir -p -- "$0"',
    folder,
  ];
}

/** The arguments that remove everything in the folder and keep the folder itself. */
function folderEmptyArguments(container: string, folder: string): string[] {
  return [
    'exec',
    container,
    '/bin/sh',
    '-c',
    'find "$0" -mindepth 1 -delete',
    folder,
  ];
}

/** The arguments of a check that the working copy in the folder is shallow: exit 0 when it is. */
export function shallowCheckArguments(
  container: string,
  folder: string,
): string[] {
  return [
    'exec',
    container,
    '/bin/sh',
    '-c',
    'test "$(git -c safe.directory="$0" -C "$0" rev-parse --is-shallow-repository)" = true',
    folder,
  ];
}

/** The longest a failure's reason is kept in the log. */
const REASON_LIMIT = 300;

/**
 * The reason a git call failed, from what it printed: the last line that is not a progress report, without the
 * credentials an address in it may carry, and no longer than `REASON_LIMIT`.
 */
function failureReasonOf(errorText: string): string {
  const lines = errorText
    .split(/[\r\n]+/)
    .map(line => line.trim())
    .filter(
      line =>
        line !== '' && !/^(remote: )?[A-Z][a-z]+ [a-z ]+: +\d+%/.test(line),
    );
  return (lines.at(-1) ?? '')
    .replace(/(:\/\/)[^/@\s]*@/g, '$1')
    .slice(0, REASON_LIMIT);
}

/**
 * Fetches the whole history and the tags; it fails when the fetch ends with an error, and when it prints nothing for
 * `deepenStallMilliseconds`, which kills it.
 */
async function deepenedHistory(
  ports: CloneStepPorts,
  container: string,
  remoteUrl: string,
  origin: CloneOrigin,
  folder: string,
  relay: CloneRelay | undefined,
): Promise<{succeeded: true} | {succeeded: false; detail: string}> {
  const spawned = await ports.engine.spawn(
    deepenArguments(container, remoteUrl, origin, folder, relay),
    ports.options,
  );
  if (spawned.kind === 'failed') {
    return {succeeded: false, detail: spawned.detail};
  }
  const {process: child} = spawned;
  const state = {stalled: false};
  let errorText = '';
  let timer: NodeJS.Timeout | undefined;
  function armed(): void {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.stalled = true;
      child.kill();
    }, ports.deepenStallMilliseconds);
  }
  armed();
  child.stdout.on('data', armed);
  child.stderr.on('data', (chunk: Buffer | string) => {
    armed();
    errorText += String(chunk);
  });
  const status = await child.exited;
  clearTimeout(timer);
  if (state.stalled) {
    return {
      succeeded: false,
      detail: `no progress for ${String(ports.deepenStallMilliseconds / 1000)} s`,
    };
  }
  if (status === 0) {
    return {succeeded: true};
  }
  const reason = failureReasonOf(errorText);
  return {
    succeeded: false,
    detail:
      reason === '' ? `docker exec exited with ${String(status)}` : reason,
  };
}

/** Deepens the working copy and says whether it is still shallow; a failure is logged. */
async function deepened(
  ports: CloneStepPorts,
  container: string,
  remoteUrl: string,
  origin: CloneOrigin,
  folder: string,
  relay: CloneRelay | undefined,
): Promise<boolean> {
  const fetched = await deepenedHistory(
    ports,
    container,
    remoteUrl,
    origin,
    folder,
    relay,
  );
  if (!fetched.succeeded) {
    ports.logger.info(
      `the whole history could not be fetched: ${fetched.detail}`,
    );
  }
  return !fetched.succeeded;
}

/** The first configuration file the folder holds, relative to it. */
export async function configurationIn(
  ports: CloneStepPorts,
  container: string,
  folder: string,
): Promise<string | undefined> {
  for (const configuration of CLONE_CONFIGURATIONS) {
    const found = await stepOf(ports, [
      'exec',
      container,
      'test',
      '-f',
      `${folder}/${configuration}`,
    ]);
    if (found.succeeded) {
      return configuration;
    }
  }
  return undefined;
}

/** Fetches and checks out the commit; a failure leaves the folder empty, so a retry clones again. */
async function checkedOutCommit(
  ports: CloneStepPorts,
  container: string,
  remoteUrl: string,
  commitSha: string,
  origin: CloneOrigin,
  folder: string,
  relay: CloneRelay | undefined,
): Promise<boolean> {
  const fetched = await stepOf(
    ports,
    commitFetchArguments(
      container,
      remoteUrl,
      commitSha,
      origin,
      folder,
      relay,
    ),
  );
  const checkedOut = fetched.succeeded
    ? await stepOf(ports, commitCheckoutArguments(container, commitSha, folder))
    : fetched;
  if (checkedOut.succeeded) {
    return true;
  }
  ports.logger.info(
    `the commit could not be checked out: ${checkedOut.detail}`,
  );
  await stepOf(ports, folderEmptyArguments(container, folder));
  return false;
}

/** The address a fork is cloned from: GitHub's own, or under `cloneBase` when the harness names one. */
function cloneUrlOf(cloneUrl: string, cloneBase: string): string {
  const github = 'https://github.com';
  return cloneUrl.startsWith(`${github}/`)
    ? `${cloneBase}${cloneUrl.slice(github.length)}`
    : cloneUrl;
}

/** The steps of a head branch, in order, each an engine call: none for a head that is gone. */
function headStepsOf(
  container: string,
  checkout: PullRequestCheckout,
  origin: CloneOrigin,
  folder: string,
  cloneBase: string,
  segment: string,
): string[][] | undefined {
  const {head} = checkout;
  function ownerNumber(branch: string): string[] {
    return configSetArguments(
      container,
      `branch.${branch}.github-pr-owner-number`,
      ownerNumberOf(checkout, segment),
      folder,
    );
  }
  if (head.kind === 'missing') {
    return [];
  }
  if (head.kind === 'same') {
    return [
      headCheckoutArguments(container, 'origin', head.branch, folder),
      ownerNumber(head.branch),
    ];
  }
  if (head.kind === 'unusable') {
    return undefined;
  }
  return [
    remoteAddArguments(
      container,
      head.login,
      cloneUrlOf(head.cloneUrl, cloneBase),
      folder,
    ),
    headFetchArguments(container, origin, head.login, head.branch, folder),
    headCheckoutArguments(container, head.login, head.branch, folder),
    configSetArguments(
      container,
      `remote.${head.login}.github-pr-remote`,
      'true',
      folder,
    ),
    ownerNumber(head.branch),
  ];
}

/**
 * Puts the head branch of a pull request in the clone: a fork as a second remote with its branch checked out, the
 * base repository's own branch checked out tracking `origin`, nothing for a head that no longer exists. The clone is
 * left as it is when a step fails, so a retry opens the base repository's default branch.
 */
async function headCheckedOut(
  ports: CloneStepPorts,
  container: string,
  checkout: PullRequestCheckout,
  origin: CloneOrigin,
  folder: string,
  segment: string | undefined,
): Promise<boolean> {
  if (segment === undefined) {
    ports.logger.info('the pull request has no segment to record');
    return false;
  }
  const steps = headStepsOf(
    container,
    checkout,
    origin,
    folder,
    ports.cloneBase,
    segment,
  );
  if (steps === undefined) {
    ports.logger.info('the head of the pull request cannot be checked out');
    return false;
  }
  for (const step of steps) {
    const done = await stepOf(ports, step);
    if (!done.succeeded) {
      ports.logger.info(
        `the head branch could not be checked out: ${done.detail}`,
      );
      return false;
    }
  }
  return true;
}

/**
 * Clones `request` into `/workspaces/<name>` of the bootstrap container, unless that folder holds files already; a
 * name that leaves `/workspaces` by `..` is cloned into as typed, and git refuses a destination that holds files
 * (F-0702 BR-10).
 */
export async function cloneIntoVolume(
  ports: CloneStepPorts,
  container: string,
  request: CloneRequest,
  origin: CloneOrigin,
  name: string,
  relay?: CloneRelay,
): Promise<CloneOutcome> {
  const folder = `${VOLUME_ROOT}/${name}`;
  if (
    insideVolumeRoot(folder) &&
    (await stepOf(ports, folderHoldsArguments(container, folder))).succeeded
  ) {
    ports.logger.info(
      `the folder ${folder} holds files already and is opened as it is`,
    );
    const configuration = await configurationIn(ports, container, folder);
    const wasShallow = (
      await stepOf(ports, shallowCheckArguments(container, folder))
    ).succeeded;
    if (wasShallow) {
      ports.logger.info(
        `the working copy in ${folder} is shallow and is deepened`,
      );
    }
    return {
      kind: 'ready',
      cloned: false,
      configuration,
      shallow:
        wasShallow &&
        (await deepened(
          ports,
          container,
          request.urlToClone,
          origin,
          folder,
          relay,
        )),
    };
  }
  const made = await stepOf(ports, folderMakeArguments(container, folder));
  const cloned = made.succeeded
    ? await stepOf(
        ports,
        cloneArguments(container, request, origin, folder, relay),
      )
    : made;
  if (!cloned.succeeded) {
    return {kind: 'cloneFailed', detail: cloned.detail};
  }
  if (
    request.commit === true &&
    !(await checkedOutCommit(
      ports,
      container,
      request.urlToClone,
      String(request.ref),
      origin,
      folder,
      relay,
    ))
  ) {
    return {kind: 'checkoutFailed'};
  }
  if (
    request.pullRequestCheckout !== undefined &&
    !(await headCheckedOut(
      ports,
      container,
      request.pullRequestCheckout,
      origin,
      folder,
      request.pullRequestId,
    ))
  ) {
    return {kind: 'checkoutFailed'};
  }
  const configuration = await configurationIn(ports, container, folder);
  return {
    kind: 'ready',
    cloned: true,
    configuration,
    shallow: await deepened(
      ports,
      container,
      request.urlToClone,
      origin,
      folder,
      relay,
    ),
  };
}
