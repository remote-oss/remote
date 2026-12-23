/**
 * @fileoverview check-closing-known-reds: a pull request that closes an issue owning entries of tools/known-reds.json
 * removes those entries itself (decision 12e6ca7).
 *
 *   node tools/check-closing-known-reds.ts <number>    print each entry of the checked-out tools/known-reds.json whose
 *                                                      issue pull request <number> closes, and exit 1 when there is one
 *
 * Without it, the merge that closes an issue leaves main's check-known-reds failing on that issue's entries for every
 * pull request after it (#5618, #5653). The issues a pull request closes are GitHub's own reading of it, its
 * closingIssuesReferences: each closing keyword of its body and each issue linked to it by hand, so no text of the body
 * is read here. Only this repository's issues count, since an entry's issue is one of them. The reading comes from
 * GitHub's GraphQL API with GITHUB_TOKEN; a read that fails, names no such pull request, or holds more issues than one
 * page fails the check with its own message.
 */

import {readKnownReds, type KnownRed} from './known-reds.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The usage line. */
export const CLOSING_USAGE =
  'usage: node tools/check-closing-known-reds.ts <pull request number>';

/** The most issues one read returns; a pull request that closes more fails the check rather than being read in part. */
const PAGE_SIZE = 100;

/** The query of the issues a pull request closes, with each issue's repository. */
const CLOSING_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      closingIssuesReferences(first: ${String(PAGE_SIZE)}) {
        nodes { number repository { nameWithOwner } }
        pageInfo { hasNextPage }
      }
    }
  }
}`;

/** The answer to CLOSING_QUERY, as far as the check reads it. */
interface ClosingAnswer {
  data?: {
    repository?: {
      pullRequest?: {
        closingIssuesReferences: {
          nodes: Array<{number: number; repository: {nameWithOwner: string}}>;
          pageInfo: {hasNextPage: boolean};
        };
      } | null;
    } | null;
  };
  errors?: Array<{message: string}>;
}

/** The pull request number `argument` gives; throws the usage when it is not a positive whole number. */
export function pullNumberOf(argument: string | undefined): number {
  if (argument === undefined || !/^[1-9][0-9]*$/.test(argument)) {
    throw new Error(CLOSING_USAGE);
  }
  return Number(argument);
}

/** Each entry of `entries` whose issue is one of `closed`, named with its issue. */
export function closingProblems(
  entries: readonly KnownRed[],
  closed: ReadonlySet<number>,
): string[] {
  return entries
    .filter(entry => closed.has(entry.card))
    .map(
      entry =>
        `#${String(entry.card)} is closed by this pull request: remove its entry for ${entry.launch}: ${entry.file}: ${entry.title}`,
    );
}

/** The issues of `repository` that its pull request `pullNumber` closes, read with `token` through `fetchUrl`. */
export async function closedIssues(
  repository: string,
  pullNumber: number,
  token: string | undefined,
  fetchUrl: typeof fetch = fetch,
): Promise<Set<number>> {
  const [owner, name] = repository.split('/');
  const subject = `pull request #${String(pullNumber)} of ${repository}`;
  const response = await fetchUrl('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token === undefined || token === ''
        ? {}
        : {Authorization: `Bearer ${token}`}),
    },
    body: JSON.stringify({
      query: CLOSING_QUERY,
      variables: {owner, name, number: pullNumber},
    }),
  });
  if (!response.ok) {
    throw new Error(
      `check-closing-known-reds: GitHub answered ${String(response.status)} for the issues ${subject} closes`,
    );
  }
  const answer = (await response.json()) as ClosingAnswer;
  if (answer.errors !== undefined && answer.errors.length > 0) {
    throw new Error(
      `check-closing-known-reds: GitHub refused the query of ${subject}: ${answer.errors.map(error => error.message).join('; ')}`,
    );
  }
  const references =
    answer.data?.repository?.pullRequest?.closingIssuesReferences;
  if (references === undefined) {
    throw new Error(`check-closing-known-reds: GitHub knows no ${subject}`);
  }
  if (references.pageInfo.hasNextPage) {
    throw new Error(
      `check-closing-known-reds: ${subject} closes more than ${String(PAGE_SIZE)} issues`,
    );
  }
  return new Set(
    references.nodes
      .filter(issue => issue.repository.nameWithOwner === repository)
      .map(issue => issue.number),
  );
}

/** What a check printed and how it ended: its lines for standard output and for standard error, and its exit code. */
export interface ClosingReport {
  output: string[];
  errors: string[];
  code: number;
}

/**
 * The check of the pull request `argument` names, in `repository`, against the list `root` holds, read with `token`
 * through `fetchUrl`: each entry whose issue it closes is an error line and makes the code 1, and a reading that fails
 * is its own error line with code 1.
 */
export async function closingCheck(
  argument: string | undefined,
  repository: string,
  token: string | undefined,
  root: string,
  fetchUrl: typeof fetch = fetch,
): Promise<ClosingReport> {
  try {
    const pullNumber = pullNumberOf(argument);
    const closed = await closedIssues(repository, pullNumber, token, fetchUrl);
    const problems = closingProblems(readKnownReds(root), closed);
    const named =
      closed.size === 0
        ? 'no issue'
        : [...closed].map(issue => `#${String(issue)}`).join(', ');
    return {
      output: [
        `check-closing-known-reds: pull request #${String(pullNumber)} closes ${named}; ${String(problems.length)} known-reds entries name them`,
      ],
      errors: problems.map(problem => `check-closing-known-reds: ${problem}`),
      code: problems.length === 0 ? 0 : 1,
    };
  } catch (error) {
    return {
      output: [],
      errors: [error instanceof Error ? error.message : String(error)],
      code: 1,
    };
  }
}

if (isMainModule(import.meta.url)) {
  const report = await closingCheck(
    process.argv[2],
    process.env.GITHUB_REPOSITORY ?? 'remote-oss/remote',
    process.env.GITHUB_TOKEN,
    REPOSITORY_ROOT,
  );
  for (const line of report.errors) {
    console.error(line);
  }
  for (const line of report.output) {
    console.log(line);
  }
  process.exitCode = report.code;
}
