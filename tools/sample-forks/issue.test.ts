import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {failureText, ISSUE_TITLE, readReport, settleIssue} from './issue.ts';
import {type Call, recordingFetch, STAND_IN_API} from './recording-fetch.ts';
import type {SyncReport} from './sync.ts';

const RUN_URL = 'https://github.com/remote-oss/remote/actions/runs/1';

const LISTING =
  '/repos/remote-oss/remote/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100';

const FAILED: SyncReport = {
  outcomes: [
    {fork: 'vscode-remote-try-go', upstream: 'none', pushed: []},
    {
      fork: 'vscode-remote-try-rust',
      upstream: 'conflict',
      pushed: [],
      failure: {step: 'merge', detail: 'conflicts in src/main.rs'},
    },
  ],
};

const SYNCED: SyncReport = {
  outcomes: [{fork: 'vscode-remote-try-go', upstream: 'merge', pushed: []}],
};

/** The issues GitHub lists as open: one of another title, a pull request of the title, and `open` when given. */
function listing(open?: number): unknown[] {
  return [
    {number: 3, title: 'another issue'},
    {number: 4, title: ISSUE_TITLE, pull_request: {}},
    ...(open === undefined ? [] : [{number: open, title: ISSUE_TITLE}]),
  ];
}

/** Settles the issue for `report` with GitHub listing `open` as the open issue: the calls made and what it said. */
async function settled(
  report: SyncReport | undefined,
  open?: number,
): Promise<{calls: Call[]; said: string}> {
  const calls: Call[] = [];
  const said = await settleIssue({
    gitHub: {
      apiUrl: STAND_IN_API,
      request: recordingFetch(calls, call =>
        call.method === 'GET' ? [200, listing(open)] : [201, {number: 7}],
      ),
    },
    repository: 'remote-oss/remote',
    token: 'job-token',
    report,
    runUrl: RUN_URL,
  });
  return {calls, said};
}

describe('sample-forks issue (#3971)', () => {
  it('opens the issue for a failed run when none is open, with the job token', async () => {
    deepStrictEqual(await settled(FAILED), {
      calls: [
        {method: 'GET', route: LISTING, credential: 'Bearer job-token'},
        {
          method: 'POST',
          route: '/repos/remote-oss/remote/issues',
          credential: 'Bearer job-token',
          body: {title: ISSUE_TITLE, body: failureText(FAILED, RUN_URL)},
        },
      ],
      said: 'opened #7',
    });
  });

  it('comments on the open issue for a failed run, and on no pull request or other issue', async () => {
    deepStrictEqual(await settled(FAILED, 5), {
      calls: [
        {method: 'GET', route: LISTING, credential: 'Bearer job-token'},
        {
          method: 'POST',
          route: '/repos/remote-oss/remote/issues/5/comments',
          credential: 'Bearer job-token',
          body: {body: failureText(FAILED, RUN_URL)},
        },
      ],
      said: 'commented on #5',
    });
  });

  it('comments that the forks have recovered and closes the open issue when a run synced every fork', async () => {
    deepStrictEqual(await settled(SYNCED, 5), {
      calls: [
        {method: 'GET', route: LISTING, credential: 'Bearer job-token'},
        {
          method: 'POST',
          route: '/repos/remote-oss/remote/issues/5/comments',
          credential: 'Bearer job-token',
          body: {
            body: `The sync run ${RUN_URL} synced every fork: they have recovered.\n`,
          },
        },
        {
          method: 'PATCH',
          route: '/repos/remote-oss/remote/issues/5',
          credential: 'Bearer job-token',
          body: {state: 'closed', state_reason: 'completed'},
        },
      ],
      said: 'closed #5',
    });
  });

  it('does nothing more than look when a run synced every fork and no issue is open', async () => {
    deepStrictEqual(await settled(SYNCED), {
      calls: [{method: 'GET', route: LISTING, credential: 'Bearer job-token'}],
      said: 'no failure issue is open',
    });
  });

  it("tells of the run's failure, each fork's, or a missing report, in a code block no detail can close", () => {
    deepStrictEqual(
      [
        failureText(
          {
            outcomes: [
              {
                fork: 'vscode-remote-try-go',
                pushed: [],
                failure: {step: 'push', detail: 'rejected ```x'},
              },
            ],
            failure: {step: 'token', detail: 'GET /app: GitHub answered 401'},
          },
          RUN_URL,
        ),
        failureText(undefined, RUN_URL),
      ],
      [
        `The sync run ${RUN_URL} failed:\n\n\`\`\`text\nevery fork: token: GET /app: GitHub answered 401\n` +
          "vscode-remote-try-go: push: rejected '''x\n```\n",
        `The sync run ${RUN_URL} failed:\n\n\`\`\`text\nthe sync step wrote no report\n\`\`\`\n`,
      ],
    );
  });

  it('opens the issue when the sync step wrote no report', async () => {
    deepStrictEqual((await settled(undefined)).said, 'opened #7');
  });

  it("reads the sync's report from its file, and none from a file that is not there", () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'sample-forks-report-'));
    try {
      writeFileSync(path.join(folder, 'report.json'), JSON.stringify(FAILED));
      deepStrictEqual(
        [
          readReport(path.join(folder, 'report.json')),
          readReport(path.join(folder, 'none.json')),
        ],
        [FAILED, undefined],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
