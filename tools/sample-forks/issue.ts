/**
 * @fileoverview sample-forks issue: keeps one issue open while the sample forks' sync fails (#3971). The step after the
 * sync in .github/workflows/sample-forks.yml starts it with the job's own token, as
 *
 *     node tools/sample-forks/issue.ts
 *
 * reading the sync's report from the file SAMPLE_SYNC_REPORT names; a missing report counts as a failure. A failed run
 * opens the issue, or comments on it when it is open already. A run that synced every fork comments that the forks
 * have recovered, and closes it. What git and GitHub said goes into the issue as data, in a code block.
 */

import {existsSync, readFileSync} from 'node:fs';
import {isMainModule} from '../repository.ts';
import {expectSuccess, type GitHubApi} from './api.ts';
import {failedReport, type SyncReport} from './sync.ts';

/** The title of the failure issue, the one open issue of the job's account with it. */
export const ISSUE_TITLE = 'sample forks: the sync failed';

/** The account the job's own token writes as. */
const JOB_ACCOUNT = 'github-actions[bot]';

/** The sync's report in `file`, or undefined when there is none. */
export function readReport(file: string): SyncReport | undefined {
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as SyncReport)
    : undefined;
}

/** A line for each failure of `report`: the run's own, then each fork's; or that there is no report. */
function failureLines(report: SyncReport | undefined): string[] {
  if (report === undefined) {
    return ['the sync step wrote no report'];
  }
  return [
    ...(report.failure === undefined
      ? []
      : [`every fork: ${report.failure.step}: ${report.failure.detail}`]),
    ...report.outcomes.flatMap(outcome =>
      outcome.failure === undefined
        ? []
        : [
            `${outcome.fork}: ${outcome.failure.step}: ${outcome.failure.detail}`,
          ],
    ),
  ];
}

/** The text that tells of a failed run: its link, then each failure in a code block that no line of it can close. */
export function failureText(
  report: SyncReport | undefined,
  runUrl: string,
): string {
  return [
    `The sync run ${runUrl} failed:`,
    '',
    '```text',
    ...failureLines(report).map(line => line.replaceAll('```', "'''")),
    '```',
    '',
  ].join('\n');
}

/** What settling the issue needs: the API, the repository, the job's token, the sync's report and the run's link. */
export interface IssueOptions {
  gitHub: GitHubApi;
  repository: string;
  token: string;
  report: SyncReport | undefined;
  runUrl: string;
}

/** An issue as GitHub lists it; a pull request has `pull_request` too. */
interface ListedIssue {
  number: number;
  title: string;
  pull_request?: unknown;
}

/** Opens, comments on or closes the failure issue, as the run's report asks, and says which it did. */
export async function settleIssue(options: IssueOptions): Promise<string> {
  const issues = `/repos/${options.repository}/issues`;
  const listed = await expectSuccess<ListedIssue[]>(
    options.gitHub,
    'GET',
    `${issues}?state=open&creator=${encodeURIComponent(JOB_ACCOUNT)}&per_page=100`,
    options.token,
  );
  const open = listed.find(
    issue => issue.title === ISSUE_TITLE && issue.pull_request === undefined,
  );
  if (options.report === undefined || failedReport(options.report)) {
    const body = failureText(options.report, options.runUrl);
    if (open === undefined) {
      const opened = await expectSuccess<ListedIssue>(
        options.gitHub,
        'POST',
        issues,
        options.token,
        {title: ISSUE_TITLE, body},
      );
      return `opened #${String(opened.number)}`;
    }
    await expectSuccess(
      options.gitHub,
      'POST',
      `${issues}/${String(open.number)}/comments`,
      options.token,
      {body},
    );
    return `commented on #${String(open.number)}`;
  }
  if (open === undefined) {
    return 'no failure issue is open';
  }
  await expectSuccess(
    options.gitHub,
    'POST',
    `${issues}/${String(open.number)}/comments`,
    options.token,
    {
      body: `The sync run ${options.runUrl} synced every fork: they have recovered.\n`,
    },
  );
  await expectSuccess(
    options.gitHub,
    'PATCH',
    `${issues}/${String(open.number)}`,
    options.token,
    {state: 'closed', state_reason: 'completed'},
  );
  return `closed #${String(open.number)}`;
}

if (isMainModule(import.meta.url)) {
  const environment = process.env;
  const repository = environment.GITHUB_REPOSITORY ?? '';
  console.log(
    await settleIssue({
      gitHub: {
        apiUrl: environment.GITHUB_API_URL ?? 'https://api.github.com',
        request: fetch,
      },
      repository,
      token: environment.GITHUB_TOKEN ?? '',
      report: readReport(environment.SAMPLE_SYNC_REPORT ?? ''),
      runUrl: `${environment.GITHUB_SERVER_URL ?? 'https://github.com'}/${repository}/actions/runs/${environment.GITHUB_RUN_ID ?? ''}`,
    }),
  );
}
