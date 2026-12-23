/**
 * @fileoverview check-closing-known-reds: a pull request that closes an issue owning entries of tools/known-reds.json
 * removes those entries itself (decision 12e6ca7), and an issue closed while its entries stay is opened again
 * (decision 187083b).
 *
 *   node tools/check-closing-known-reds.ts <number>    print each entry of the checked-out tools/known-reds.json whose
 *                                                      issue pull request <number> closes, and exit 1 when there is one
 *   node tools/check-closing-known-reds.ts --reopen    open again each closed issue that entries of the checked-out
 *                                                      list name, with one comment listing them the first time
 *
 * Without it, the merge that closes an issue leaves main's check-known-reds failing on that issue's entries for every
 * pull request after it (#5618, #5653). The issues a pull request closes are GitHub's own reading of it, its
 * closingIssuesReferences: each closing keyword of its body and each issue linked to it by hand, so no text of the body
 * is read here. Only this repository's issues count, since an entry's issue is one of them. The reading comes from
 * GitHub's GraphQL API with GITHUB_TOKEN; a read that fails, names no such pull request, or holds more issues than one
 * page fails the check with its own message.
 *
 * An issue closed by hand is the other way an entry outlives its issue (#5392, #5674). The scheduled run reads the list
 * of the tree it is given (main's, on the schedule) and of each issue an entry names only its state, opens again each
 * closed one, and comments on it once: the comment carries REOPEN_MARKER, and an issue that already has the marker in a
 * comment of the job's own token is opened again without a second one. Nothing else of an issue is read or changed.
 * The reads and writes go through GitHub's REST API with GITHUB_TOKEN; one that fails ends the run with its own message.
 */

import {gitHubReader} from './github-read.ts';
import {readKnownReds, type KnownRed} from './known-reds.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The usage line. */
export const CLOSING_USAGE =
  'usage: node tools/check-closing-known-reds.ts <pull request number> | --reopen';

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
export function numberOf(argument: string | undefined): number {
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

/** The headers of a request to GitHub's API that sends JSON, with `token` when there is one. */
function headersOf(token: string | undefined): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    ...(token === undefined || token === ''
      ? {}
      : {Authorization: `Bearer ${token}`}),
  };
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
    headers: headersOf(token),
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

/** The report of a check that `error` ended: its message alone, with code 1. */
function failureOf(error: unknown): ClosingReport {
  return {
    output: [],
    errors: [error instanceof Error ? error.message : String(error)],
    code: 1,
  };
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
    const pullNumber = numberOf(argument);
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
    return failureOf(error);
  }
}

/** The hidden line of the comment that opens an issue again, so the issue never gets a second one. */
export const REOPEN_MARKER = '<!-- closing-known-reds: opened again -->';

/** The login of the job's own token, the only author whose marker counts. */
export const ACTIONS_LOGIN = 'github-actions[bot]';

/** How many comments one read of an issue's comments returns at most. */
const COMMENTS_PAGE = 100;

/** The comment that opens `issue` again: the marker, why, and each of `entries`, the entries of the list that name it. */
export function reopenComment(
  issue: number,
  entries: readonly KnownRed[],
): string {
  return [
    REOPEN_MARKER,
    `This issue was closed while tools/known-reds.json on main still lists ${String(entries.length)} ${entries.length === 1 ? 'entry' : 'entries'} for it, so it is open again (decisions 12e6ca7, 187083b). It closes with the pull request that deletes them, whose body says \`Closes #${String(issue)}\`:`,
    '',
    ...entries.map(
      entry =>
        `- ${entry.launch}: ${entry.file}: ${entry.title} (${entry.platform})`,
    ),
  ].join('\n');
}

/** What the scheduled run asks of an issue and writes to it. */
export interface IssueAccess {
  /** Whether the issue is closed. */
  closed(issue: number): Promise<boolean>;
  /** Whether a comment of the job's own token on the issue holds REOPEN_MARKER. */
  marked(issue: number): Promise<boolean>;
  reopen(issue: number): Promise<void>;
  comment(issue: number, body: string): Promise<void>;
}

/**
 * Opens again, through `access`, each closed issue that `entries` name, and comments on each one that has no marked
 * comment yet; gives a line for each issue opened again, or one line saying none was closed.
 */
export async function reopenClosedIssues(
  entries: readonly KnownRed[],
  access: IssueAccess,
): Promise<string[]> {
  const issues = [...new Set(entries.map(entry => entry.card))].sort(
    (first, second) => first - second,
  );
  const lines: string[] = [];
  for (const issue of issues) {
    if (!(await access.closed(issue))) {
      continue;
    }
    const named = entries.filter(entry => entry.card === issue);
    const marked = await access.marked(issue);
    await access.reopen(issue);
    if (!marked) {
      await access.comment(issue, reopenComment(issue, named));
    }
    lines.push(
      `check-closing-known-reds: #${String(issue)} was closed while ${String(named.length)} known-reds entries name it: opened again, ${marked ? 'its comment there already' : 'with the entries in a comment'}`,
    );
  }
  return lines.length > 0
    ? lines
    : [
        `check-closing-known-reds: none of the ${String(issues.length)} issues the known-reds entries name is closed`,
      ];
}

/** Sends `body` with `method` to `route` of `repository`'s API with `token` through `fetchUrl`; an answer that is not ok throws. */
async function writeGitHub(
  method: 'PATCH' | 'POST',
  route: string,
  body: Record<string, string>,
  repository: string,
  token: string | undefined,
  fetchUrl: typeof fetch,
): Promise<void> {
  const response = await fetchUrl(
    `https://api.github.com/repos/${repository}/${route}`,
    {method, headers: headersOf(token), body: JSON.stringify(body)},
  );
  if (!response.ok) {
    throw new Error(
      `check-closing-known-reds: GitHub answered ${String(response.status)} for ${method} ${route}`,
    );
  }
}

/** The access to `repository`'s issues through GitHub's REST API, with `token` through `fetchUrl`. */
export function gitHubIssueAccess(
  repository: string,
  token: string | undefined,
  fetchUrl: typeof fetch = fetch,
): IssueAccess {
  const read = gitHubReader(
    'check-closing-known-reds',
    repository,
    token,
    fetchUrl,
  );
  return {
    async closed(issue) {
      return (await read(`issues/${String(issue)}`)).state === 'closed';
    },
    async marked(issue) {
      for (let page = 1; ; page += 1) {
        const comments = (await read(
          `issues/${String(issue)}/comments?per_page=${String(COMMENTS_PAGE)}&page=${String(page)}`,
        )) as unknown as Array<{user?: {login?: string}; body?: string}>;
        if (
          comments.some(
            comment =>
              comment.user?.login === ACTIONS_LOGIN &&
              (comment.body ?? '').includes(REOPEN_MARKER),
          )
        ) {
          return true;
        }
        if (comments.length < COMMENTS_PAGE) {
          return false;
        }
      }
    },
    async reopen(issue) {
      await writeGitHub(
        'PATCH',
        `issues/${String(issue)}`,
        {state: 'open'},
        repository,
        token,
        fetchUrl,
      );
    },
    async comment(issue, body) {
      await writeGitHub(
        'POST',
        `issues/${String(issue)}/comments`,
        {body},
        repository,
        token,
        fetchUrl,
      );
    },
  };
}

/**
 * The check `commandLine` asks for, the arguments after the script's name: a pull request's, or with `--reopen` the
 * scheduled run, against the list `root` holds and `repository`'s issues, read with `token` through `fetchUrl`.
 */
export async function closingCommand(
  commandLine: readonly string[],
  repository: string,
  token: string | undefined,
  root: string,
  fetchUrl: typeof fetch = fetch,
): Promise<ClosingReport> {
  if (commandLine.length !== 1) {
    return {output: [], errors: [CLOSING_USAGE], code: 1};
  }
  if (commandLine[0] !== '--reopen') {
    return closingCheck(commandLine[0], repository, token, root, fetchUrl);
  }
  try {
    return {
      output: await reopenClosedIssues(
        readKnownReds(root),
        gitHubIssueAccess(repository, token, fetchUrl),
      ),
      errors: [],
      code: 0,
    };
  } catch (error) {
    return failureOf(error);
  }
}

if (isMainModule(import.meta.url)) {
  const report = await closingCommand(
    process.argv.slice(2),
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
