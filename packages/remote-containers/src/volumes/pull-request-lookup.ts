/**
 * @fileoverview The lookup of a pull request on GitHub (step 6 of the feature): GitHub's public REST API, anonymously
 * first and, when that doesn't resolve it, once more with the editor's `github` session, which the editor's own
 * sign-in dialog asks for. The segment after `pull` goes to the API as typed, so the product never reads it as a number.
 * Nothing here touches the window or Docker.
 */

import {harnessUrlOf} from '../acceptance-switch.ts';
import {recordOf} from '../json-record.ts';
import {headOf, type PullRequestCheckout} from './pull-request-head.ts';

/** The variable that names the harness's stand-in for GitHub's API while the harness's switch is on. */
const API_VARIABLE = 'REMOTE_OSS_GITHUB_API';

/** The variable that names the harness's own git host, which only the acceptance switch honours. */
const CLONE_VARIABLE = 'REMOTE_OSS_GITHUB_CLONE';

/** GitHub's REST API. */
const GITHUB_API = 'https://api.github.com';

/** What the lookup needs of the network and the editor. */
export interface PullRequestLookupPorts {
  /** The base of the REST API. */
  apiBase: string;
  /**
   * Gets `url`, with `token` as the bearer when given: the status and the JSON body (undefined when it isn't JSON);
   * status 0 when GitHub can't be reached.
   */
  get(
    url: string,
    token: string | undefined,
    cancellation: AbortSignal,
  ): Promise<{status: number; body: unknown}>;
  /** A signal that aborts after `milliseconds`, which bounds each request. */
  timeoutSignal(milliseconds: number): AbortSignal;
  /** The access token of the editor's GitHub session, asking for it with the editor's own dialog; rejects when declined. */
  signIn(): Promise<string>;
}

/** The pull request a lookup resolved: its own number, which may differ from the segment typed (`1abc` is pull request 1). */
type FoundPullRequest = PullRequestCheckout;

/** How the lookup ended. */
export type PullRequestLookup =
  | {kind: 'found'; pullRequest: FoundPullRequest}
  /** The head repository exists but the signed-in account can't read it (7.E4). */
  | {kind: 'headInaccessible'}
  /** Not even the signed-in lookup found it. */
  | {kind: 'notFound'};

/** How long one request to GitHub may take before it counts as failed (status 0). */
const REQUEST_TIMEOUT_MILLISECONDS = 30_000;

/** The API's base: the harness's own while its switch is on and it names one, else GitHub's. */
export function githubApiOf(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return harnessUrlOf(environment, API_VARIABLE, GITHUB_API);
}

/** The base the base repository is cloned from: the harness's own while its switch is on and it names one, else GitHub. */
export function githubCloneBaseOf(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  return harnessUrlOf(environment, CLONE_VARIABLE, 'https://github.com');
}

/** The pull request a response body describes, with the address of its head repository when it has one. */
function pullRequestOf(
  body: unknown,
  typed: {owner: string; name: string},
): {found: FoundPullRequest; headRepository: string | undefined} | undefined {
  const record = recordOf(body);
  const head = recordOf(record?.head);
  const repository = recordOf(head?.repo);
  if (typeof record?.number !== 'number' || head === undefined) {
    return undefined;
  }
  const base = recordOf(recordOf(record.base)?.repo);
  const baseOwner = recordOf(base?.owner)?.login;
  const baseName = base?.name;
  const owner = typeof baseOwner === 'string' ? baseOwner : typed.owner;
  const name = typeof baseName === 'string' ? baseName : typed.name;
  return {
    found: {
      number: record.number,
      baseOwner: owner,
      baseName: name,
      head: headOf(head, `${owner}/${name}`),
    },
    headRepository:
      typeof repository?.full_name === 'string'
        ? repository.full_name
        : undefined,
  };
}

/** The signal of one request: the command's cancellation, or the request's own time running out. */
function boundedBy(
  ports: PullRequestLookupPorts,
  cancellation: AbortSignal,
): AbortSignal {
  return AbortSignal.any([
    cancellation,
    ports.timeoutSignal(REQUEST_TIMEOUT_MILLISECONDS),
  ]);
}

/** One lookup: found, or the reason it was not, with `token` when the session is there. */
async function lookupWith(
  ports: PullRequestLookupPorts,
  path: string,
  typed: {owner: string; name: string},
  token: string | undefined,
  cancellation: AbortSignal,
): Promise<PullRequestLookup> {
  const answer = await ports.get(
    `${ports.apiBase}/repos/${path}`,
    token,
    boundedBy(ports, cancellation),
  );
  const pullRequest =
    answer.status === 200 ? pullRequestOf(answer.body, typed) : undefined;
  if (pullRequest === undefined) {
    return {kind: 'notFound'};
  }
  if (pullRequest.headRepository !== undefined && token !== undefined) {
    const head = await ports.get(
      `${ports.apiBase}/repos/${pullRequest.headRepository}`,
      token,
      boundedBy(ports, cancellation),
    );
    if (head.status === 403 || head.status === 404) {
      return {kind: 'headInaccessible'};
    }
  }
  return {kind: 'found', pullRequest: pullRequest.found};
}

/**
 * Looks the pull request `segment` of `owner/repository` up: anonymously first, then, when GitHub can't resolve it or
 * can't be reached, with the editor's GitHub session. A declined sign-in rejects, which the editor shows as the
 * command's own failure.
 */
export async function lookupPullRequest(
  ports: PullRequestLookupPorts,
  repository: {owner: string; name: string},
  segment: string,
  cancellation: AbortSignal,
): Promise<PullRequestLookup> {
  const path = `${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/pulls/${encodeURIComponent(segment)}`;
  const anonymous = await lookupWith(
    ports,
    path,
    repository,
    undefined,
    cancellation,
  );
  if (anonymous.kind === 'found') {
    return anonymous;
  }
  return lookupWith(
    ports,
    path,
    repository,
    await ports.signIn(),
    cancellation,
  );
}
