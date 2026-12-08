/**
 * @fileoverview nightly-judge: the issues of the nightly run's reds (#4706, athena's rule of 2026-12-08).
 *
 * Each launch of a scheduled run's VSCodium parts leaves a record in the outcomes the parts upload (known-reds.ts,
 * `REMOTE_OSS_OUTCOMES_FOLDER`): its exit code and, for a plain launch, its failed and passed rows. A red row listed in
 * tools/known-reds.json gets a sighting on its issue. An unlisted one gets a sighting on the open issue that names it or
 * its case, and otherwise a new issue, assigned to the author of the newest pull request merged since the row's last
 * green nightly that touches the row's file, a file it imports in tests/acceptance, or its launch's product package;
 * when none does, or no earlier nightly shows the row green, the environment's owner (proteus) takes it. A launch that
 * left no row to judge is one red of its own. At most NEW_ISSUES_CAP issues a night; the rest go on one summary issue. A
 * listed row that ran green tonight gets a comment that its entry can go; a launch that did not run tonight is absent.
 *
 *     node tools/nightly-judge.ts --run <id> --outcomes <folder> [--apply]
 *
 * prints each action it plans; with --apply it takes them, through `gh` (GH_TOKEN) and git in this repository.
 */

import {execFileSync} from 'node:child_process';
import {mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type Launch, launchesOf} from './acceptance-launches.ts';
import {
  PACKAGE_EXTENSIONS,
  type SourceGraph,
  sourceGraph,
} from './acceptance-reach.ts';
import {
  type KnownRed,
  type LaunchOutcome,
  readKnownReds,
} from './known-reds.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

/** The label of the issues the judge opens. */
export const ISSUE_LABEL = 'nightly-red';

/** The most new issues one night opens; the rest go on one summary issue. */
export const NEW_ISSUES_CAP = 30;

/** The most characters of a failure's message a issue quotes. */
export const MESSAGE_LIMIT = 2000;

/** The account that owns a red no merged pull request explains: the environment's (proteus). */
export const ENVIRONMENT_OWNER = 'bot-proteus';

/** How many earlier scheduled runs the judge reads, newest first, for a row's last green. */
export const LOOKBACK_RUNS = 14;

/** What a launch of a part leaves in the outcomes folder. */
export interface LaunchRecord {
  label: string;
  kind?: string;
  exitCode: number;
  outcome?: LaunchOutcome;
}

/** A red of the night: a row of a launch, or a launch (no file and no title) that left no row to judge. */
export interface Red {
  launch: string;
  file?: string;
  title?: string;
  message: string;
}

/** A pull request merged on main: its number, its author and the files its commit changed. */
export interface MergedPull {
  number: number;
  author: string;
  files: readonly string[];
}

/** Who owns a new issue, and why: the pull request that chose them, if any. */
export interface Owner {
  login: string;
  pull?: number;
  reason: string;
}

/** One thing the judge does on GitHub. */
export type Action =
  | {kind: 'sighting'; issue: number; body: string}
  | {kind: 'create'; title: string; body: string; assignee: string}
  | {kind: 'now-green'; issue: number; body: string};

/** A record when `value` is one, otherwise nothing. */
function recordOf(value: unknown): LaunchRecord | undefined {
  const record = value as Partial<LaunchRecord> | null;
  return record !== null &&
    typeof record === 'object' &&
    typeof record.label === 'string' &&
    typeof record.exitCode === 'number'
    ? (record as LaunchRecord)
    : undefined;
}

/** Every launch record in `folder` and its subfolders (one per downloaded artifact); unreadable files are skipped. */
export function readRecords(folder: string): LaunchRecord[] {
  return readdirSync(folder, {recursive: true, withFileTypes: true})
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .flatMap(entry => {
      try {
        const record = recordOf(
          JSON.parse(
            readFileSync(path.join(entry.parentPath, entry.name), 'utf8'),
          ),
        );
        return record === undefined ? [] : [record];
      } catch {
        return [];
      }
    });
}

/** The reds of the night's records: each failed row, or the launch itself when it failed and left no row to judge. */
export function redsOf(records: readonly LaunchRecord[]): Red[] {
  return records.flatMap((record): Red[] => {
    if (record.exitCode === 0) {
      return [];
    }
    const outcome = record.outcome;
    const hook = outcome?.failures.find(failure => failure.kind === 'hook');
    const reason =
      outcome === undefined
        ? `the launch failed (exit code ${String(record.exitCode)}) and left no outcome`
        : !outcome.ended
          ? 'the launch failed before its run ended'
          : hook !== undefined
            ? `a hook failed: ${hook.title}: ${hook.message}`
            : outcome.failures.length === 0
              ? `the launch failed (exit code ${String(record.exitCode)}) with no failed row`
              : undefined;
    if (reason !== undefined || outcome === undefined) {
      return [{launch: record.label, message: String(reason)}];
    }
    return outcome.failures.map(failure => ({
      launch: record.label,
      file: failure.file,
      title: failure.title,
      message: failure.message,
    }));
  });
}

/** The key of a row of a launch. */
function rowKey(launch: string, file: string, title: string): string {
  return `${launch}\t${file}\t${title}`;
}

/** The rows that passed in the records, by their keys. */
export function passedRows(records: readonly LaunchRecord[]): Set<string> {
  return new Set(
    records.flatMap(record =>
      (record.outcome?.passes ?? []).map(passed =>
        rowKey(record.label, passed.file, passed.title),
      ),
    ),
  );
}

/** Text in a message that looks like a credential, each kind with its pattern. */
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bgh[opsur]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\b(?:password|passwd|secret|token|apikey|api_key)=\S+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g,
];

/** A run of 40 or more token characters with upper and lower letters and digits: a token's shape, not a hex digest's. */
const TOKEN_SHAPED = /[A-Za-z0-9+/_-]{40,}={0,2}/g;

/** `message` with what looks like a credential redacted, cut to MESSAGE_LIMIT characters. */
export function quoted(message: string): string {
  const redacted = SECRET_PATTERNS.reduce(
    (text, pattern) => text.replace(pattern, '[redacted]'),
    message,
  ).replace(TOKEN_SHAPED, match =>
    /[a-z]/.test(match) && /[A-Z]/.test(match) && /[0-9]/.test(match)
      ? '[redacted]'
      : match,
  );
  return redacted.length > MESSAGE_LIMIT
    ? `${redacted.slice(0, MESSAGE_LIMIT)}\n… (cut at ${String(MESSAGE_LIMIT)} characters)`
    : redacted;
}

/** The title of a red's issue. */
export function issueTitleOf(redRow: Red): string {
  const title =
    redRow.file === undefined
      ? `nightly red: ${redRow.launch}: the launch`
      : `nightly red: ${redRow.launch}: ${redRow.file}: ${String(redRow.title)}`;
  return title.length > 250 ? `${title.slice(0, 249)}…` : title;
}

/** The case a row's title names (its leading id, as `c120-dash-host`), or the whole title. */
export function caseOf(redRow: Red): string | undefined {
  if (redRow.title === undefined) {
    return undefined;
  }
  return /^([A-Za-z]+\d+[\w.-]*)/.exec(redRow.title)?.[1] ?? redRow.title;
}

/** The paths a row touches: its test file and what it imports in tests/acceptance, without their extensions. */
export function rowSources(
  file: string,
  graph: SourceGraph | undefined,
): Set<string> {
  const start = withoutExtension(`tests/acceptance/${file}`);
  const imports = new Map<string, Set<string>>();
  for (const [source, importers] of graph?.importers ?? []) {
    for (const importer of importers) {
      const from = withoutExtension(importer);
      imports.set(
        from,
        (imports.get(from) ?? new Set()).add(withoutExtension(source)),
      );
    }
  }
  const reached = new Set<string>();
  const pending = [start];
  while (pending.length > 0) {
    const current = String(pending.pop());
    if (reached.has(current) || !current.startsWith('tests/acceptance/')) {
      continue;
    }
    reached.add(current);
    pending.push(...(imports.get(current) ?? []));
  }
  return reached;
}

/** A path without its extension. */
function withoutExtension(file: string): string {
  return file.replace(/\.[cm]?[jt]s$/, '');
}

/** The product packages of a launch: remote-ssh, which every launch runs, and the extensions it installs. */
export function productFolders(launch: Launch | undefined): string[] {
  const extensions =
    launch?.kind === 'plain' ? (launch.withExtensions ?? []) : [];
  return [
    'packages/remote-ssh',
    ...[...PACKAGE_EXTENSIONS]
      .filter(([, extension]) => extensions.includes(extension))
      .map(([name]) => `packages/${name}`),
  ];
}

/**
 * The owner of a red's new issue: the author of the newest of `pulls` (newest first, merged since the row's last green)
 * that touches one of `sources` or a file in one of `folders`; the environment's owner when none does.
 */
export function ownerOf(
  pulls: readonly MergedPull[] | undefined,
  sources: ReadonlySet<string>,
  folders: readonly string[],
): Owner {
  if (pulls === undefined) {
    return {
      login: ENVIRONMENT_OWNER,
      reason: `no earlier nightly among the last ${String(LOOKBACK_RUNS)} with outcomes shows the row green, so the environment's owner takes it; hermes may reassign`,
    };
  }
  const pull = pulls.find(each =>
    each.files.some(
      file =>
        sources.has(withoutExtension(file)) ||
        folders.some(folder => file.startsWith(`${folder}/`)),
    ),
  );
  return pull === undefined
    ? {
        login: ENVIRONMENT_OWNER,
        reason: `no pull request merged since the row's last green nightly touches its file, its imports or ${folders.join(', ')}, so the environment's owner takes it; hermes may reassign`,
      }
    : {
        login: pull.author,
        pull: pull.number,
        reason: `#${String(pull.number)} is the newest pull request merged since the row's last green nightly that touches its file, its imports or ${folders.join(', ')}`,
      };
}

/** What the plan of a night reads. */
export interface NightInput {
  runId: string;
  commit: string;
  reds: readonly Red[];
  passed: ReadonlySet<string>;
  knownReds: readonly KnownRed[];
  /** The open issues of the label, by title. */
  openIssues: ReadonlyMap<string, number>;
  /** The open issue whose title names a case, if any. */
  issueOfCase: (name: string) => number | undefined;
  ownerFor: (redRow: Red) => Owner;
}

/** The quoted message, fenced. */
function fenced(message: string): string {
  return ['````text', quoted(message).replace(/`{4,}/g, '```'), '````'].join(
    '\n',
  );
}

/** The platform of the nightly run's clients: its VSCodium parts run on Linux, so only a Linux entry names their rows. */
const NIGHT_PLATFORM = 'linux';

/** The actions of a night: a sighting per known or filed red, a new issue per other red up to the cap, then the rest. */
export function planOf(night: NightInput): Action[] {
  const knownReds = night.knownReds.filter(
    entry => entry.platform === NIGHT_PLATFORM,
  );
  const where = `the nightly run ${night.runId} at \`${night.commit.slice(0, 9)}\``;
  const actions: Action[] = [];
  const created: Array<{redRow: Red; owner: Owner}> = [];
  const seen = new Set<string>();
  for (const redRow of night.reds) {
    const title = issueTitleOf(redRow);
    if (seen.has(title)) {
      continue;
    }
    seen.add(title);
    const known = knownReds.find(
      entry =>
        entry.launch === redRow.launch &&
        entry.file === redRow.file &&
        entry.title === redRow.title,
    );
    const caseName = caseOf(redRow);
    const issue =
      known?.card ??
      night.openIssues.get(title) ??
      (caseName === undefined ? undefined : night.issueOfCase(caseName));
    if (issue !== undefined) {
      actions.push({
        kind: 'sighting',
        issue,
        body: `(nightly-judge) Red again in ${where}: ${title.replace(/^nightly red: /, '')}\n\n${fenced(redRow.message)}`,
      });
    } else {
      created.push({redRow, owner: night.ownerFor(redRow)});
    }
  }
  for (const {redRow, owner} of created.slice(0, NEW_ISSUES_CAP)) {
    actions.push({
      kind: 'create',
      title: issueTitleOf(redRow),
      assignee: owner.login,
      body: [
        `(nightly-judge) **Red in ${where}.**`,
        '',
        fenced(redRow.message),
        '',
        `**Owner:** \`${owner.login}\`: ${owner.reason}.`,
        '',
        "**Rule:** athena's of 2026-12-08 (#4706): a sighting here each night the row is red again.",
      ].join('\n'),
    });
  }
  const rest = created.slice(NEW_ISSUES_CAP);
  if (rest.length > 0) {
    actions.push({
      kind: 'create',
      title: `nightly red: ${String(rest.length)} more reds of the nightly run ${night.runId}`,
      assignee: ENVIRONMENT_OWNER,
      body: [
        `(nightly-judge) **${String(rest.length)} reds of ${where} past the ${String(NEW_ISSUES_CAP)} new issues of one night**, each with the owner the rule gives:`,
        '',
        ...rest.map(
          ({redRow, owner}) => `- ${issueTitleOf(redRow)} (\`${owner.login}\`)`,
        ),
      ].join('\n'),
    });
  }
  for (const entry of knownReds) {
    if (night.passed.has(rowKey(entry.launch, entry.file, entry.title))) {
      actions.push({
        kind: 'now-green',
        issue: entry.card,
        body: `(nightly-judge) Green in ${where}: ${entry.launch}: ${entry.file}: ${entry.title}. Its entry in tools/known-reds.json can go.`,
      });
    }
  }
  return actions;
}

/** Runs a program with its arguments and optional standard input, giving its standard output. */
export type Command = (
  program: string,
  commandArguments: readonly string[],
  input?: string,
) => string;

/** The command that runs a real program in the repository. */
function realCommand(
  program: string,
  commandArguments: readonly string[],
  input?: string,
): string {
  return execFileSync(program, commandArguments, {
    cwd: REPOSITORY_ROOT,
    encoding: 'utf8',
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit'],
  });
}

/** The lines of a command's output, without empty ones. */
function linesOf(output: string): string[] {
  return output.split('\n').filter(line => line.trim() !== '');
}

/** The GitHub and git reads and writes of a night, through `command`. */
export class NightSources {
  private readonly command: Command;
  private readonly repository: string;
  private readonly downloads = new Map<string, LaunchRecord[]>();
  private readonly authors = new Map<number, string>();

  /** The sources of `repository` (owner/name), through `command`. */
  constructor(command: Command, repository: string) {
    this.command = command;
    this.repository = repository;
  }

  /** The commit a run ran at. */
  commitOf(runId: string): string {
    return this.command('gh', [
      'api',
      `repos/${this.repository}/actions/runs/${runId}`,
      '--jq',
      '.head_sha',
    ]).trim();
  }

  /** The earlier scheduled ci runs on main, newest first, each with its commit, up to LOOKBACK_RUNS. */
  earlierRuns(runId: string): Array<{runId: string; commit: string}> {
    return linesOf(
      this.command('gh', [
        'api',
        `repos/${this.repository}/actions/workflows/ci.yml/runs?event=schedule&branch=main&status=completed&per_page=${String(LOOKBACK_RUNS + 1)}`,
        '--jq',
        '.workflow_runs[] | "\\(.id)\\t\\(.head_sha)"',
      ]),
    )
      .map(line => {
        const [runNumber, commit] = line.split('\t');
        return {runId: String(runNumber), commit: String(commit)};
      })
      .filter(run => Number(run.runId) < Number(runId))
      .slice(0, LOOKBACK_RUNS);
  }

  /** The launch records a run uploaded, none when it uploaded none. */
  recordsOf(runId: string): LaunchRecord[] {
    const known = this.downloads.get(runId);
    if (known !== undefined) {
      return known;
    }
    const folder = mkdtempSync(path.join(tmpdir(), 'nightly-judge-'));
    let records: LaunchRecord[];
    try {
      this.command('gh', [
        'run',
        'download',
        runId,
        '--repo',
        this.repository,
        '--pattern',
        'outcomes-*',
        '--dir',
        folder,
      ]);
      records = readRecords(folder);
    } catch {
      records = [];
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
    this.downloads.set(runId, records);
    return records;
  }

  /** The pull requests merged on main's first-parent line after `from` up to `commit`, newest first. */
  pullsBetween(from: string, commit: string): MergedPull[] {
    return linesOf(
      this.command('git', [
        'log',
        '--first-parent',
        '--format=%H%x09%s',
        `${from}..${commit}`,
      ]),
    ).flatMap(line => {
      const [hash, subject] = line.split('\t');
      const number = /\(#(\d+)\)$/.exec(String(subject))?.[1];
      if (number === undefined) {
        return [];
      }
      return [
        {
          number: Number(number),
          author: this.authorOf(Number(number)),
          files: linesOf(
            this.command('git', [
              'diff-tree',
              '--no-commit-id',
              '--name-only',
              '-r',
              String(hash),
            ]),
          ),
        },
      ];
    });
  }

  /** The author of a pull request. */
  authorOf(number: number): string {
    const known = this.authors.get(number);
    if (known !== undefined) {
      return known;
    }
    const author = this.command('gh', [
      'api',
      `repos/${this.repository}/pulls/${String(number)}`,
      '--jq',
      '.user.login',
    ]).trim();
    this.authors.set(number, author);
    return author;
  }

  /** The open issues of the judge's label, by title. */
  openIssues(): Map<string, number> {
    return new Map(
      linesOf(
        this.command('gh', [
          'api',
          '--paginate',
          `repos/${this.repository}/issues?labels=${ISSUE_LABEL}&state=open&per_page=100`,
          '--jq',
          '.[] | "\\(.number)\\t\\(.title)"',
        ]),
      ).map(line => {
        const [number, ...title] = line.split('\t');
        return [title.join('\t'), Number(number)];
      }),
    );
  }

  /** The open issue whose title names a case, the newest if several do. */
  issueOfCase(name: string): number | undefined {
    const found = this.command('gh', [
      'api',
      '-X',
      'GET',
      'search/issues',
      '-f',
      `q=repo:${this.repository} is:issue is:open in:title "${name.replaceAll('"', '')}"`,
      '--jq',
      '.items[0].number // empty',
    ]).trim();
    return found === '' ? undefined : Number(found);
  }

  /** Takes an action. */
  take(action: Action): void {
    if (action.kind === 'create') {
      this.command(
        'gh',
        [
          'issue',
          'create',
          '--repo',
          this.repository,
          '--title',
          action.title,
          '--label',
          ISSUE_LABEL,
          '--assignee',
          action.assignee,
          '--body-file',
          '-',
        ],
        action.body,
      );
    } else {
      this.command(
        'gh',
        [
          'issue',
          'comment',
          String(action.issue),
          '--repo',
          this.repository,
          '--body-file',
          '-',
        ],
        action.body,
      );
    }
  }

  /** Makes sure the judge's label exists. */
  ensureLabel(): void {
    this.command('gh', [
      'label',
      'create',
      ISSUE_LABEL,
      '--repo',
      this.repository,
      '--force',
      '--color',
      'b60205',
      '--description',
      'A red row of the nightly run (tools/nightly-judge.ts)',
    ]);
  }
}

/** The owner of a red, from the earlier nightlies, the merged pull requests and the row's sources. */
export function ownerFinder(
  sources: NightSources,
  runId: string,
  commit: string,
  launches: readonly Launch[],
  graph: SourceGraph | undefined,
): (redRow: Red) => Owner {
  return redRow => {
    const launch = launches.find(each => each.label === redRow.launch);
    const folders = productFolders(launch);
    const green = sources
      .earlierRuns(runId)
      .find(run =>
        redRow.file === undefined
          ? sources
              .recordsOf(run.runId)
              .some(
                record =>
                  record.label === redRow.launch && record.exitCode === 0,
              )
          : passedRows(sources.recordsOf(run.runId)).has(
              rowKey(redRow.launch, redRow.file, String(redRow.title)),
            ),
      );
    return ownerOf(
      green === undefined
        ? undefined
        : sources.pullsBetween(green.commit, commit),
      redRow.file === undefined ? new Set() : rowSources(redRow.file, graph),
      folders,
    );
  };
}

/** The judge's arguments: the run, the outcomes folder and whether to apply, or nothing when they are not those. */
export function judgeRequestOf(
  commandArguments: readonly string[],
): {runId: string; outcomes: string; apply: boolean} | undefined {
  const runId = commandArguments[commandArguments.indexOf('--run') + 1];
  const outcomes = commandArguments[commandArguments.indexOf('--outcomes') + 1];
  const apply = commandArguments.includes('--apply');
  return commandArguments.length === 4 + (apply ? 1 : 0) &&
    commandArguments.includes('--run') &&
    commandArguments.includes('--outcomes') &&
    runId !== undefined &&
    /^\d+$/.test(runId) &&
    outcomes !== undefined
    ? {runId, outcomes, apply}
    : undefined;
}

/** The usage line. */
export const JUDGE_USAGE =
  'usage: node tools/nightly-judge.ts --run <id> --outcomes <folder> [--apply]';

/** Judges a night: prints each action, and takes them when `apply`. */
export function judgeNight(
  request: {runId: string; outcomes: string; apply: boolean},
  sources: NightSources,
  root: string,
  print: (line: string) => void,
): Action[] {
  const records = readRecords(request.outcomes);
  const commit = sources.commitOf(request.runId);
  const actions = planOf({
    runId: request.runId,
    commit,
    reds: redsOf(records),
    passed: passedRows(records),
    knownReds: readKnownReds(root),
    openIssues: sources.openIssues(),
    issueOfCase: name => sources.issueOfCase(name),
    ownerFor: ownerFinder(
      sources,
      request.runId,
      commit,
      launchesOf(root),
      sourceGraph(root),
    ),
  });
  print(
    `nightly-judge: ${String(records.length)} launch records, ${String(actions.length)} actions${request.apply ? '' : ' (dry run)'}`,
  );
  if (request.apply && actions.some(action => action.kind === 'create')) {
    sources.ensureLabel();
  }
  for (const action of actions) {
    print(
      action.kind === 'create'
        ? `create (${action.assignee}): ${action.title}`
        : `${action.kind} on #${String(action.issue)}`,
    );
    if (request.apply) {
      sources.take(action);
    }
  }
  return actions;
}

if (isMainModule(import.meta.url)) {
  const request = judgeRequestOf(process.argv.slice(2));
  if (request === undefined) {
    console.error(JUDGE_USAGE);
    process.exitCode = 2;
  } else {
    judgeNight(
      request,
      new NightSources(
        realCommand,
        process.env.GITHUB_REPOSITORY ?? 'remote-oss/remote',
      ),
      REPOSITORY_ROOT,
      line => {
        console.log(line);
      },
    );
  }
}
