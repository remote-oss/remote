/**
 * @fileoverview The calls that the sample forks' sync and its failure issue make to GitHub's API (#3971).
 */

/** Where the calls go and how they are made: GitHub's API root and the fetch to use. */
export interface GitHubApi {
  apiUrl: string;
  request: typeof fetch;
}

/** GitHub's answer to a call: its status and its JSON body, or an empty object when it has none. */
export interface Answer {
  status: number;
  body: Record<string, unknown>;
}

/** Makes the call `method` `route` with `credential` as its bearer, sending `payload` as JSON when it is given. */
export async function callApi(
  gitHub: GitHubApi,
  method: string,
  route: string,
  credential: string,
  payload?: unknown,
): Promise<Answer> {
  const response = await gitHub.request(`${gitHub.apiUrl}${route}`, {
    method,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${credential}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(payload === undefined ? {} : {'Content-Type': 'application/json'}),
    },
    ...(payload === undefined ? {} : {body: JSON.stringify(payload)}),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>),
  };
}

/**
 * Makes the call as callApi does and gives its body, read as `Body`; any status outside 200–299 throws, naming the
 * call.
 */
export async function expectSuccess<Body = Record<string, unknown>>(
  gitHub: GitHubApi,
  method: string,
  route: string,
  credential: string,
  payload?: unknown,
): Promise<Body> {
  const answer = await callApi(gitHub, method, route, credential, payload);
  if (answer.status < 200 || answer.status > 299) {
    throw new Error(
      `${method} ${route}: GitHub answered ${String(answer.status)}${messageOf(answer)}`,
    );
  }
  return answer.body as Body;
}

/** GitHub's message in an answer, after a colon, or nothing when the answer has none. */
export function messageOf(answer: Answer): string {
  return typeof answer.body.message === 'string'
    ? `: ${answer.body.message}`
    : '';
}
