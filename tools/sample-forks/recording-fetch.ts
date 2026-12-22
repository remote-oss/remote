/**
 * @fileoverview A stand-in for fetch in the rows of the sample forks' tools (#3971): it records each call to GitHub's
 * API and answers it as the row says.
 */

/** The API root the rows give the tools. */
export const STAND_IN_API = 'https://api.example';

/** A recorded call to GitHub: its method, its route below the API root, its credential and its body. */
export interface Call {
  method: string;
  route: string;
  credential: string;
  body?: unknown;
}

/** A stand-in for fetch that records each call in `calls` and answers it with `answer`'s status and body. */
export function recordingFetch(
  calls: Call[],
  answer: (call: Call) => [number, unknown],
): typeof fetch {
  return async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      method: String(init?.method),
      route: (url as string).replace(STAND_IN_API, ''),
      credential: headers.Authorization ?? '',
      ...(init?.body === undefined
        ? {}
        : {body: JSON.parse(init.body as string) as unknown}),
    };
    calls.push(call);
    const [status, body] = answer(call);
    return Promise.resolve(
      new Response(body === undefined ? '' : JSON.stringify(body), {status}),
    );
  };
}
