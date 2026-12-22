/**
 * @fileoverview sample-forks sync: brings each of the eight sample forks to its upstream's main (#3971). The daily and
 * dispatched runs of .github/workflows/sample-forks.yml start it in the environment `sample-forks`, as
 *
 *     node tools/sample-forks/sync.ts
 *
 * with the App's id and private key in SAMPLE_SYNC_APP_ID and SAMPLE_SYNC_PRIVATE_KEY, and in SAMPLE_SYNC_REPORT the
 * file it writes its report to, which the step of the failure issue reads.
 *
 * It mints its own token: a JWT signed with the App's key asks for an installation token for the eight forks, with
 * `contents: write` and nothing more. The key and the token stay in this process. Git gets the token as a header
 * through its environment, for the forks' owner alone, and every line written, the report's included, is masked.
 *
 * GitHub's merge-upstream syncs each fork first. When it answers that the branches conflict, the fork is merged here:
 * a conflict in README.md alone is resolved with the README made from upstream's, and any other stops that fork.
 * Either way, the fork's README.md is then compared with the one made from upstream's, and a commit sets it when they
 * differ, so that after a run each fork's README is upstream's with the rules applied. README.md is read and written as
 * the blob itself, past the forks' line-end attributes. Every push is a plain one: a rejected push is a failure.
 */

import {spawnSync} from 'node:child_process';
import {sign} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {isMainModule} from '../repository.ts';
import {callApi, expectSuccess, type GitHubApi, messageOf} from './api.ts';
import {forkReadme, SAMPLE_LABELS} from './readme.ts';

/** The owner of the forks. */
const FORK_OWNER = 'remote-oss';

/** The owner of the samples the forks follow. */
const UPSTREAM_OWNER = 'microsoft';

/** The branch that is synced, in each fork and in its upstream. */
const BRANCH = 'main';

/** The file made from upstream's. */
const README = 'README.md';

/** What a commit that sets the README says. */
const README_MESSAGE =
  "README.md made from upstream's by the rules of remote-oss's sample forks";

/** The repository of the sample `language`, under either owner. */
export function repositoryOf(language: string): string {
  return `vscode-remote-try-${language}`;
}

/** The eight forks' repositories, the only ones the installation token reaches. */
export const FORK_REPOSITORIES: readonly string[] = [
  ...SAMPLE_LABELS.keys(),
].map(repositoryOf);

/** The fork whose installation of the App the token is asked from: the App is installed on all eight as one. */
const INSTALLATION_FORK = repositoryOf('cpp');

/** Who the sync's commits are by: the App's bot account. */
export interface Author {
  name: string;
  email: string;
}

/** What stopped a fork's sync, or the whole run: the step and what it said. */
export interface Failure {
  step: string;
  detail: string;
}

/** One fork's sync: what merge-upstream answered, the commits pushed, and what stopped it, if anything did. */
export interface ForkOutcome {
  fork: string;
  /** merge-upstream's merge type (`none`, `fast-forward` or `merge`), or `conflict`. */
  upstream?: string;
  pushed: string[];
  failure?: Failure;
}

/** What a run did: each fork's outcome, and what stopped the run before any fork, if anything did. */
export interface SyncReport {
  outcomes: ForkOutcome[];
  failure?: Failure;
}

/** Whether `report` tells of any failure. */
export function failedReport(report: SyncReport): boolean {
  return (
    report.failure !== undefined ||
    report.outcomes.some(outcome => outcome.failure !== undefined)
  );
}

/**
 * The App's JWT for `appId`, signed with `privateKey` at `nowSeconds`: issued 60 s back, for the clocks' drift, and
 * expiring 9 minutes on, inside GitHub's 10.
 */
export function appJwt(
  appId: string,
  privateKey: string,
  nowSeconds: number,
): string {
  const encoded = [
    {alg: 'RS256', typ: 'JWT'},
    {iat: nowSeconds - 60, exp: nowSeconds + 540, iss: appId},
  ]
    .map(part => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  const signature = sign('sha256', Buffer.from(encoded), privateKey);
  return `${encoded}.${signature.toString('base64url')}`;
}

/** What the installation token is asked for: the eight forks, with `contents: write` alone. */
export function tokenRequest(): {
  repositories: string[];
  permissions: {contents: string};
} {
  return {
    repositories: [...FORK_REPOSITORIES],
    permissions: {contents: 'write'},
  };
}

/** The App's session: the installation token for the forks, and the App's bot account as its commits' author. */
export async function appSession(
  gitHub: GitHubApi,
  appCredential: string,
): Promise<{token: string; author: Author}> {
  const application = await expectSuccess(gitHub, 'GET', '/app', appCredential);
  const installation = await expectSuccess(
    gitHub,
    'GET',
    `/repos/${FORK_OWNER}/${INSTALLATION_FORK}/installation`,
    appCredential,
  );
  const minted = await expectSuccess(
    gitHub,
    'POST',
    `/app/installations/${String(installation.id)}/access_tokens`,
    appCredential,
    tokenRequest(),
  );
  const token = String(minted.token);
  const login = `${String(application.slug)}[bot]`;
  const account = await expectSuccess(
    gitHub,
    'GET',
    `/users/${encodeURIComponent(login)}`,
    token,
  );
  return {
    token,
    author: {
      name: login,
      email: `${String(account.id)}+${login}@users.noreply.github.com`,
    },
  };
}

/** The value of the basic authorization header that gives git `token`. */
export function basicCredential(token: string): string {
  return Buffer.from(`x-access-token:${token}`).toString('base64');
}

/** What hides each of `secrets` in a text, and each line of one, as `***`. */
export function maskerOf(secrets: readonly string[]): (text: string) => string {
  const hidden = [
    ...new Set(
      secrets
        .flatMap(secret => [secret, ...secret.split(/\r?\n/u)])
        .map(part => part.trim())
        .filter(part => part.length >= 8),
    ),
  ].sort((first, second) => second.length - first.length);
  return text =>
    hidden.reduce((masked, part) => masked.replaceAll(part, '***'), text);
}

/**
 * The environment of the sync's git, built whole: no system or global configuration and no prompt, the App's bot as
 * the author, and the token as an authorization header for the forks' owner on `serverUrl` alone.
 */
export function gitEnvironment(
  serverUrl: string,
  token: string,
  author: Author,
  home: string,
): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${serverUrl}/${FORK_OWNER}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basicCredential(token)}`,
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
  };
}

/** What the sync of one fork needs: the API, the server the repositories are on, the session, and a work folder. */
export interface SyncContext {
  gitHub: GitHubApi;
  serverUrl: string;
  token: string;
  author: Author;
  workFolder: string;
}

/** A git command's end: its status, its output's bytes and what it wrote to stderr. */
interface GitEnd {
  status: number | null;
  stdout: Buffer;
  stderr: string;
}

/** Runs git with `words` in the clone, `input` on its stdin. */
type GitIn = (words: readonly string[], input?: string) => GitEnd;

/** The failure of `step`, with what git said, or its status when it said nothing. */
function gitFailure(step: string, ended: GitEnd): {failure: Failure} {
  return {
    failure: {
      step,
      detail:
        ended.stderr === ''
          ? `git ended with ${String(ended.status)}`
          : ended.stderr,
    },
  };
}

/** Puts `readme` into the index as README.md, byte for byte: no line-end attribute of the fork changes it. */
function stageReadme(runGit: GitIn, readme: string): void {
  const blob = runGit(['hash-object', '-w', '--no-filters', '--stdin'], readme);
  runGit([
    'update-index',
    '--cacheinfo',
    `100644,${blob.stdout.toString('utf8').trim()},${README}`,
  ]);
}

/**
 * The fork's sync in the empty folder `folder`, after merge-upstream: the merge, when GitHub found a conflict, then the
 * README, then one plain push of what was committed.
 */
function syncClone(
  context: SyncContext,
  language: string,
  folder: string,
  conflicted: boolean,
): {pushed: string[]; failure?: Failure} {
  const environment = gitEnvironment(
    context.serverUrl,
    context.token,
    context.author,
    context.workFolder,
  );
  function runGit(words: readonly string[], input?: string): GitEnd {
    const ended = spawnSync('git', words, {
      cwd: folder,
      env: environment,
      input,
    });
    return {
      status: ended.status,
      stdout: ended.stdout,
      stderr: ended.stderr.toString('utf8').trim(),
    };
  }
  const repository = repositoryOf(language);
  const cloned = runGit([
    'clone',
    '--quiet',
    '--branch',
    BRANCH,
    '--single-branch',
    `${context.serverUrl}/${FORK_OWNER}/${repository}`,
    '.',
  ]);
  if (cloned.status !== 0) {
    return {pushed: [], ...gitFailure('clone', cloned)};
  }
  const fetched = runGit([
    'fetch',
    '--quiet',
    `${context.serverUrl}/${UPSTREAM_OWNER}/${repository}`,
    BRANCH,
  ]);
  if (fetched.status !== 0) {
    return {pushed: [], ...gitFailure('fetch upstream', fetched)};
  }
  const upstreamReadme = runGit(['show', `FETCH_HEAD:${README}`]);
  if (upstreamReadme.status !== 0) {
    return {
      pushed: [],
      ...gitFailure("read upstream's README", upstreamReadme),
    };
  }
  const expected = forkReadme(language, upstreamReadme.stdout.toString('utf8'));
  const pushed: string[] = [];
  if (conflicted) {
    const merged = runGit([
      'merge',
      '--no-ff',
      '-m',
      `Merge ${UPSTREAM_OWNER}/${repository}'s ${BRANCH}`,
      'FETCH_HEAD',
    ]);
    if (merged.status !== 0) {
      const unmerged = runGit(['diff', '--name-only', '--diff-filter=U'])
        .stdout.toString('utf8')
        .split('\n')
        .filter(name => name !== '');
      if (unmerged.length !== 1 || unmerged[0] !== README) {
        return unmerged.length === 0
          ? {pushed, ...gitFailure('merge', merged)}
          : {
              pushed,
              failure: {
                step: 'merge',
                detail: `conflicts in ${unmerged.join(', ')}`,
              },
            };
      }
      stageReadme(runGit, expected);
      const committed = runGit(['commit', '--quiet', '--no-edit']);
      if (committed.status !== 0) {
        return {pushed: [], ...gitFailure('commit the merge', committed)};
      }
    }
    pushed.push('the merge');
  }
  const current = runGit(['show', `HEAD:${README}`]);
  if (current.status !== 0 || current.stdout.toString('utf8') !== expected) {
    stageReadme(runGit, expected);
    const committed = runGit(['commit', '--quiet', '-m', README_MESSAGE]);
    if (committed.status !== 0) {
      return {pushed: [], ...gitFailure('commit the README', committed)};
    }
    pushed.push(README);
  }
  if (pushed.length > 0) {
    const sent = runGit(['push', '--quiet', 'origin', `HEAD:${BRANCH}`]);
    if (sent.status !== 0) {
      return {pushed: [], ...gitFailure('push', sent)};
    }
  }
  return {pushed};
}

/** Syncs the fork of `language` with its upstream, as the overview says, and tells what it did. */
export async function syncFork(
  context: SyncContext,
  language: string,
): Promise<ForkOutcome> {
  const fork = repositoryOf(language);
  const answer = await callApi(
    context.gitHub,
    'POST',
    `/repos/${FORK_OWNER}/${fork}/merge-upstream`,
    context.token,
    {branch: BRANCH},
  );
  if (answer.status !== 200 && answer.status !== 409) {
    return {
      fork,
      pushed: [],
      failure: {
        step: 'merge-upstream',
        detail: `GitHub answered ${String(answer.status)}${messageOf(answer)}`,
      },
    };
  }
  const folder = mkdtempSync(path.join(context.workFolder, `${language}-`));
  try {
    return {
      fork,
      upstream:
        answer.status === 409 ? 'conflict' : String(answer.body.merge_type),
      ...syncClone(context, language, folder, answer.status === 409),
    };
  } finally {
    rmSync(folder, {recursive: true, force: true});
  }
}

/** What the run needs: the App's credentials, where GitHub is, the time, the samples, and where its lines go. */
export interface SyncOptions {
  appId: string;
  privateKey: string;
  gitHub: GitHubApi;
  serverUrl: string;
  nowSeconds: number;
  languages: readonly string[];
  write: (text: string) => void;
}

/** The line a fork's outcome is written as. */
function lineOf(outcome: ForkOutcome): string {
  if (outcome.failure !== undefined) {
    return `${outcome.fork}: failed at ${outcome.failure.step}: ${outcome.failure.detail}`;
  }
  const pushed =
    outcome.pushed.length === 0
      ? 'nothing pushed'
      : `pushed ${outcome.pushed.join(' and ')}`;
  return `${outcome.fork}: merge-upstream ${String(outcome.upstream)}; ${pushed}`;
}

/** Syncs the forks of `languages` one after another and gives the report; every line written and reported is masked. */
export async function runSync(options: SyncOptions): Promise<SyncReport> {
  let mask = maskerOf([options.privateKey]);
  function writeLine(line: string): void {
    options.write(`${mask(line)}\n`);
  }
  function stopped(failure: Failure): SyncReport {
    writeLine(`the sync stopped at ${failure.step}: ${failure.detail}`);
    return {outcomes: [], failure: {...failure, detail: mask(failure.detail)}};
  }
  if (options.appId === '' || options.privateKey === '') {
    return stopped({
      step: 'credentials',
      detail: 'SAMPLE_SYNC_APP_ID or SAMPLE_SYNC_PRIVATE_KEY is empty',
    });
  }
  const appCredential = appJwt(
    options.appId,
    options.privateKey,
    options.nowSeconds,
  );
  mask = maskerOf([options.privateKey, appCredential]);
  let session: {token: string; author: Author};
  try {
    session = await appSession(options.gitHub, appCredential);
  } catch (error) {
    return stopped({step: 'token', detail: (error as Error).message});
  }
  mask = maskerOf([
    options.privateKey,
    appCredential,
    session.token,
    basicCredential(session.token),
  ]);
  const workFolder = mkdtempSync(path.join(tmpdir(), 'sample-forks-'));
  try {
    const outcomes: ForkOutcome[] = [];
    for (const language of options.languages) {
      const outcome = await syncFork(
        {
          gitHub: options.gitHub,
          serverUrl: options.serverUrl,
          ...session,
          workFolder,
        },
        language,
      );
      writeLine(lineOf(outcome));
      outcomes.push(
        outcome.failure === undefined
          ? outcome
          : {
              ...outcome,
              failure: {
                ...outcome.failure,
                detail: mask(outcome.failure.detail),
              },
            },
      );
    }
    return {outcomes};
  } finally {
    rmSync(workFolder, {recursive: true, force: true});
  }
}

if (isMainModule(import.meta.url)) {
  const report = await runSync({
    appId: process.env.SAMPLE_SYNC_APP_ID ?? '',
    privateKey: process.env.SAMPLE_SYNC_PRIVATE_KEY ?? '',
    gitHub: {
      apiUrl: process.env.GITHUB_API_URL ?? 'https://api.github.com',
      request: fetch,
    },
    serverUrl: process.env.GITHUB_SERVER_URL ?? 'https://github.com',
    nowSeconds: Math.floor(Date.now() / 1000),
    languages: [...SAMPLE_LABELS.keys()],
    write: text => process.stdout.write(text),
  });
  writeFileSync(
    process.env.SAMPLE_SYNC_REPORT ?? 'sample-forks-report.json',
    `${JSON.stringify(report, null, 2)}\n`,
  );
  process.exitCode = failedReport(report) ? 1 : 0;
}
