/**
 * @fileoverview check-workflow-tokens: no workflow holds a write permission on an event that someone without write
 * access can start.
 *
 * An edit that the github-actions App makes in this public repository is then always the work of a workflow that
 * someone with write access pushed. A job whose token may write runs only on `push`, `schedule`, `workflow_dispatch`,
 * or `pull_request` behind the guard that skips a fork's pull request. A job whose `if:` pins it to one event
 * (`github.event_name == 'schedule'`, the whole condition or an operand of its top-level `&&`) runs on that event
 * alone, so only that one is checked: the nightly judge in ci.yml writes on the schedule only (#4706). A job whose
 * token may write runs on `workflow_run` only behind the guard that skips a run of another repository's code: GitHub
 * starts it when a run of the workflow it names ends, a fork's pull request's among them, and the branch filter reads
 * the name of the head's branch, which a fork chooses. The guard is the whole condition or an operand of the top-level
 * `&&`, alone or as the other side of `github.event_name != 'workflow_run' || …`, so the job's other events pass it
 * (#4883). Every other event, `pull_request_target`, `issue_comment` and `issues` among them, fails the check, and so
 * does a workflow that leaves its token to the repository's default.
 *
 * Each confined secret reaches one kind of step only, which holds it in its own `env`: the secret that reads the CLI
 * archives' repository reaches the step that fetches them, the Open VSX token reaches the steps that run `ovsx`, and
 * the sample forks' App id and key reach their sync step (#3971). A job that calls a workflow may pass one there by
 * name; no job passes every secret (`secrets: inherit`), and no workflow or job `env` holds one, so the acceptance
 * step, which starts the editor, the hosts and the containers with its environment, never sees it.
 *
 * No cache holds the CLI archives either: a cache saved on main can be restored by a fork's pull request. A cache path
 * inside the checkout that names one of them in the run's download cache, or a folder they are in, fails the check,
 * and so does any path outside the checkout that is not on the check's list of outside cache paths, since the check
 * cannot place it. The cache steps of the composite actions under `.github/actions` are read as the workflows' are.
 *
 * Every action a step uses, and every workflow a job calls, is a local path or is pinned to a commit's full sha: a tag
 * or a branch can be moved to other code under the same name, and a release tag's run builds the VSIX that ships
 * behind them (#3365). The composite actions' steps are read the same way.
 *
 * Publishing has two doors (ADR-0017, option A). Open VSX's trusted publishers name prerelease.yml and its environment
 * `publish-prerelease`, one entry per extension, so only that workflow's publishing jobs hold `id-token`, and each of
 * them runs in that environment. publish.yml publishes the releases with `OVSX_PAT`, the secret of its environment
 * `publish`: it holds no `id-token`, and each of its publishing jobs runs in `publish`, the only kind of job that reads
 * the secret. No other workflow publishes, holds `id-token` or reads the secret. A job publishes when a command it runs
 * names ovsx in any form or runs `vsce publish`, counting the steps of the local composite actions it uses and the jobs
 * of the local workflow it calls.
 *
 * Every file a job that publishes, holds `id-token` or reads the secret loads has a code owner in `.github/CODEOWNERS`
 * (ADR-0017, decision 9), so the ruleset on main asks one to review a change to any of them: its workflow, the local
 * actions and workflows it uses, each path its checkouts name, and the scripts it starts with node with the local
 * modules they import. Such a job checks out only the paths it names. The job that decides what prerelease.yml
 * publishes, `plan`, holds no credential and checks out the whole repository, but the scripts it starts and the modules
 * they import have a code owner too, and the workflow keeps that job (ADR-0017, decision 2; #4883).
 */

import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {CLI_ARCHIVES, cliArchiveName} from './acceptance-downloads.ts';
import {isMainModule, REPOSITORY_ROOT, sortedEntries} from './repository.ts';

const WORKFLOWS = '.github/workflows';

const ACTIONS = '.github/actions';

/** The events a job whose token may write can run on. */
const WRITE_EVENTS = new Set([
  'pull_request',
  'push',
  'schedule',
  'workflow_dispatch',
]);

/** The guard that skips a fork's pull request, as the workflows write it. */
const FORK_GUARD =
  'github.event.pull_request.head.repo.full_name == github.repository';

/** The guard that skips a run of a workflow that ended unless it ran this repository's own code, as the workflows write it. */
const WORKFLOW_RUN_GUARD =
  'github.event.workflow_run.head_repository.full_name == github.repository';

/** The test that lets a job's other events past its guard on a run of a workflow that ended. */
const NOT_WORKFLOW_RUN = "github.event_name != 'workflow_run'";

/** A workflow's or a job's `permissions`: `read-all`, `write-all`, or a scope per permission. */
type Permissions = string | Readonly<Record<string, string>> | undefined;

interface Workflow {
  on?: unknown;
  permissions?: Permissions;
  jobs?: Record<string, {permissions?: Permissions; if?: unknown}>;
}

/** A secret one kind of step may read: its name, how that step's command starts, and what that step is. */
interface ConfinedSecret {
  name: string;
  command: string;
  stepName: string;
}

/**
 * The confined secrets: the CLI archives' token, for their fetch; the Open VSX token, for the publish and verify steps
 * of the release workflow; and the sample forks' App id and key, for their sync step (#3971).
 */
const CONFINED_SECRETS: readonly ConfinedSecret[] = [
  {
    name: 'REMOTE_OSS_CLI_ARCHIVES_TOKEN',
    command: 'node tools/fetch-cli-archives.ts',
    stepName: "the CLI archives' fetch step",
  },
  {
    name: 'OVSX_PAT',
    command: 'tools/publish/node_modules/.bin/ovsx ',
    stepName: 'the steps that run ovsx',
  },
  {
    name: 'SAMPLE_SYNC_APP_ID',
    command: 'node tools/sample-forks/sync.ts',
    stepName: "the sample forks' sync step",
  },
  {
    name: 'SAMPLE_SYNC_PRIVATE_KEY',
    command: 'node tools/sample-forks/sync.ts',
    stepName: "the sample forks' sync step",
  },
];

/** Each string in `value` with the path of keys and indexes to it. */
function stringsOf(
  value: unknown,
  keyPath: ReadonlyArray<string | number> = [],
): Array<[ReadonlyArray<string | number>, string]> {
  if (typeof value === 'string') {
    return [[keyPath, value]];
  }
  if (Array.isArray(value)) {
    return value.flatMap((each, index) => stringsOf(each, [...keyPath, index]));
  }
  return typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, each]) =>
        stringsOf(each, [...keyPath, key]),
      )
    : [];
}

/**
 * Whether the string at `keyPath` in `workflow` may read the confined secret `secret`: the value of that variable in
 * the `env` of a step whose command starts as the secret's step does, or of that name in a job's `secrets` for the
 * workflow it calls.
 */
function mayReadSecret(
  workflow: Record<string, unknown>,
  keyPath: ReadonlyArray<string | number>,
  secret: ConfinedSecret,
): boolean {
  const [jobsKey, jobName, part, index, field, variable] = keyPath;
  if (jobsKey !== 'jobs' || typeof jobName !== 'string') {
    return false;
  }
  if (keyPath.length === 4 && part === 'secrets') {
    return index === secret.name;
  }
  if (
    keyPath.length !== 6 ||
    part !== 'steps' ||
    field !== 'env' ||
    variable !== secret.name
  ) {
    return false;
  }
  const steps = (
    workflow.jobs as Record<string, {steps?: Array<{run?: unknown}>}>
  )[jobName]?.steps;
  const command = steps?.[Number(index)]?.run;
  return typeof command === 'string' && command.startsWith(secret.command);
}

/** What is wrong with the workflow `file` whose text is `text` in the reach of the confined secrets. */
export function confinedSecretProblems(file: string, text: string): string[] {
  const workflow = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const problems = Object.entries(
    (workflow.jobs ?? {}) as Record<string, {secrets?: unknown}>,
  )
    .filter(([, definition]) => definition.secrets === 'inherit')
    .map(
      ([name]) =>
        `${file}: job ${name} passes every secret to the workflow it calls (secrets: inherit)`,
    );
  for (const [keyPath, value] of stringsOf(workflow)) {
    for (const secret of CONFINED_SECRETS) {
      const expression = `secrets.${secret.name}`;
      if (
        value.includes(expression) &&
        !mayReadSecret(workflow, keyPath, secret)
      ) {
        problems.push(
          `${file}: ${keyPath.join('.')} reads ${expression}, which only the env of ${secret.stepName} may`,
        );
      }
    }
  }
  return problems;
}

/** The CLI archives' files in the run's download cache, from the checkout's root. */
const CLI_ARCHIVE_FILES: readonly string[] = Object.keys(CLI_ARCHIVES).map(
  platform => `.vscode-test/downloads/${cliArchiveName(platform)}`,
);

/**
 * The cache paths outside the checkout that a cache step may name, each with what it holds and why that is no CLI
 * archive. Any other path outside the checkout fails.
 */
const OUTSIDE_CACHE_PATHS: ReadonlyMap<string, string> = new Map([
  [
    '~/.cache/remote-oss',
    "the pinned OpenSSH builds, which tools/install-openssh and tools/install-openssh-replay write under the runner's home",
  ],
  [
    '${{ steps.store.outputs.path }}',
    'the pnpm store, as `pnpm store path` gives it in the setup-pnpm action, outside the checkout',
  ],
  [
    '${{ runner.temp }}/display-packages',
    "the .deb files of the display's packages from the Ubuntu archive, which tools/start-display keeps in the job's temporary folder",
  ],
]);

/**
 * The path inside the checkout that a cache path names, `./` and `${{ github.workspace }}/` taken off and no trailing
 * `/`; undefined when the check cannot place it inside the checkout: an absolute path, a home path, a path with a `..`
 * folder, or one with a glob or expression character the check does not read (braces, brackets, parentheses or a
 * backslash, so any other `${{ }}` expression too). `actions/cache` reads a path as a glob with all of those.
 */
function checkoutPathOf(cachePath: string): string | undefined {
  const relative = cachePath
    .replace(/^\$\{\{\s*github\.workspace\s*\}\}(?:\/|$)/u, '')
    .replace(/^(?:\.\/)+/u, '')
    .replace(/\/+$/u, '');
  return relative.startsWith('/') ||
    relative.startsWith('~') ||
    /[{}[\]()\\]/u.test(relative) ||
    relative.split('/').includes('..')
    ? undefined
    : relative;
}

/**
 * A path inside the checkout as a regular expression: `**` matches across folders, `*` and `?` within one; the
 * checkout itself (`.` or nothing) matches every file in it. `checkoutPathOf` has already refused the other glob
 * characters, so only `.`, `+`, `^`, `$` and `|` are left to escape.
 */
function checkoutPathPattern(relative: string): RegExp {
  if (relative === '' || relative === '.') {
    return /^/u;
  }
  const source = relative
    .split(/(\*\*|\*|\?)/u)
    .map(part =>
      part === '**'
        ? '.*'
        : part === '*'
          ? '[^/]*'
          : part === '?'
            ? '[^/]'
            : part.replace(/[.+^$|]/gu, '\\$&'),
    )
    .join('');
  return new RegExp(`^${source}$`, 'u');
}

/** Whether the path inside the checkout `relative` holds `file`: it names the file or one of the folders it is in. */
function checkoutPathHolds(relative: string, file: string): boolean {
  const pattern = checkoutPathPattern(relative);
  const segments = file.split('/');
  return segments
    .map((segment, index) => segments.slice(0, index + 1).join('/'))
    .some(prefix => pattern.test(prefix));
}

/** What is wrong with the cache path `cachePath` of the step at `where` in `file`, in the reach of the CLI archives. */
function cachePathProblems(
  file: string,
  where: string,
  cachePath: string,
): string[] {
  const relative = checkoutPathOf(cachePath);
  if (relative === undefined) {
    return OUTSIDE_CACHE_PATHS.has(cachePath)
      ? []
      : [
          `${file}: ${where} caches ${cachePath}, which is outside the checkout and not one of the outside cache paths the check knows; a fork's pull request can restore a cache saved on main`,
        ];
  }
  return CLI_ARCHIVE_FILES.filter(archive =>
    checkoutPathHolds(relative, archive),
  ).map(
    archive =>
      `${file}: ${where} caches ${cachePath}, which holds the CLI archive ${archive}; a fork's pull request can restore a cache saved on main`,
  );
}

/** A step as the cache and pin rules read it. */
interface CacheStep {
  uses?: unknown;
  with?: {path?: unknown};
}

/** A workflow or a composite action, as the cache and pin rules read it. */
interface CacheDocument {
  jobs?: Record<string, {uses?: unknown; steps?: CacheStep[]}>;
  runs?: {steps?: CacheStep[]};
}

/** The steps of a workflow's jobs and of a composite action's `runs`, each with the path of keys to it. */
function stepsOf(document: CacheDocument): Array<[string, CacheStep]> {
  return [
    ...Object.entries(document.jobs ?? {}).flatMap(([name, definition]) =>
      (definition.steps ?? []).map((step, index): [string, CacheStep] => [
        `jobs.${name}.steps.${String(index)}`,
        step,
      ]),
    ),
    ...(document.runs?.steps ?? []).map((step, index): [string, CacheStep] => [
      `runs.steps.${String(index)}`,
      step,
    ]),
  ];
}

/**
 * What is wrong with the workflow or composite action `file` whose text is `text` in the reach of the CLI archives'
 * bytes: each path of an `actions/cache` step (its restore and save actions too) that holds one of the CLI archives,
 * or that is outside the checkout and not on the list of outside cache paths. A `!` path, which takes files out, is
 * not read.
 */
export function cliArchivesCacheProblems(file: string, text: string): string[] {
  return stepsOf((parseYaml(text) ?? {}) as CacheDocument).flatMap(
    ([where, step]) =>
      typeof step.uses === 'string' &&
      step.uses.startsWith('actions/cache') &&
      typeof step.with?.path === 'string'
        ? step.with.path
            .split('\n')
            .map(line => line.trim())
            .filter(line => line !== '' && !line.startsWith('!'))
            .flatMap(cachePath =>
              cachePathProblems(file, `${where}.with.path`, cachePath),
            )
        : [],
  );
}

/** An action or a called workflow pinned to a commit: `<owner>/<repository>[/<path>]@<full sha>`. */
const PINNED_USE = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/;

/**
 * What is wrong with the workflow or composite action `file` whose text is `text` in its pins: each `uses` of a step,
 * or of a job that calls a workflow, that names neither a local path (`./`) nor a commit's full sha.
 */
export function unpinnedUseProblems(file: string, text: string): string[] {
  const document = (parseYaml(text) ?? {}) as CacheDocument;
  return [
    ...Object.entries(document.jobs ?? {}).map(
      ([name, definition]): [string, unknown] => [
        `jobs.${name}`,
        definition.uses,
      ],
    ),
    ...stepsOf(document).map(([where, step]): [string, unknown] => [
      where,
      step.uses,
    ]),
  ]
    .filter(
      ([, reference]) =>
        reference !== undefined &&
        (typeof reference !== 'string' ||
          (!reference.startsWith('./') && !PINNED_USE.test(reference))),
    )
    .map(
      ([where, reference]) =>
        `${file}: ${where}.uses is ${String(reference)}, which isn't pinned to a commit's full sha`,
    );
}

/**
 * The composite actions under `root`'s `.github/actions`, each as its file and text: a folder's `action.yml` or
 * `action.yaml`. None when there is no such folder.
 */
function actionFilesOf(root: string): Array<[string, string]> {
  const folder = path.join(root, ACTIONS);
  if (!existsSync(folder)) {
    return [];
  }
  return readdirSync(folder)
    .sort()
    .flatMap(name =>
      ['action.yml', 'action.yaml']
        .filter(entry => existsSync(path.join(folder, name, entry)))
        .map((entry): [string, string] => [
          `${ACTIONS}/${name}/${entry}`,
          readFileSync(path.join(folder, name, entry), 'utf8'),
        ]),
    );
}

/** The two publishing workflows and the environment each one's publishing jobs run in. */
const RELEASE_WORKFLOW = `${WORKFLOWS}/publish.yml`;
const RELEASE_ENVIRONMENT = 'publish';
const PRERELEASE_WORKFLOW = `${WORKFLOWS}/prerelease.yml`;
const PRERELEASE_ENVIRONMENT = 'publish-prerelease';

/** A command that publishes an extension: ovsx in any form (`npx ovsx`, a bare `ovsx`, a path to it), or `vsce publish`. */
const PUBLISHING_COMMAND = /\bovsx\b|\bvsce\s+publish\b/;

/** An expression that reads the Open VSX token, by a dot or by an index. */
const READS_OPEN_VSX_TOKEN =
  /secrets\s*(?:\.\s*OVSX_PAT\b|\[\s*['"]OVSX_PAT['"]\s*\])/;

/** A job of a workflow, by the fields the publication rules read. */
interface PublicationJob {
  environment?: unknown;
  permissions?: Permissions;
  uses?: unknown;
  steps?: PublicationStep[];
}

/** A step of a job or of a composite action, by the fields the publication rules read. */
interface PublicationStep {
  uses?: unknown;
  run?: unknown;
  with?: Record<string, unknown>;
}

/** A local workflow or composite action: its repository path, and what it holds. */
interface LocalDocument {
  file: string;
  document: {
    jobs?: Record<string, PublicationJob>;
    runs?: {steps?: PublicationStep[]};
  };
}

/** The workflow or composite action at the local path `reference` (`./…`) under `root`, if there is one. */
function localDocumentOf(
  root: string,
  reference: string,
): LocalDocument | undefined {
  const target = path.posix.normalize(reference);
  const file = [target, `${target}/action.yml`, `${target}/action.yaml`].find(
    candidate =>
      existsSync(path.join(root, candidate)) && /\.ya?ml$/.test(candidate),
  );
  return file === undefined
    ? undefined
    : {
        file,
        document: (parseYaml(readFileSync(path.join(root, file), 'utf8')) ??
          {}) as LocalDocument['document'],
      };
}

/**
 * What a job reaches: the commands its steps run, the paths of each checkout it makes (none for a checkout of the
 * whole repository), and the local actions and workflows it uses, at any depth.
 */
interface JobReach {
  commands: string[];
  checkouts: Array<string[] | undefined>;
  files: string[];
}

/** The paths a checkout step's `sparse-checkout` names, one a line, or none when it checks out the whole repository. */
function sparsePathsOf(
  inputs: Record<string, unknown> | undefined,
): string[] | undefined {
  const sparse = inputs?.['sparse-checkout'];
  return typeof sparse === 'string'
    ? sparse
        .split('\n')
        .map(line => line.trim())
        .filter(line => line !== '')
    : undefined;
}

/**
 * Adds to `reach` what `steps` reach under `root`, with the local composite actions they use; `seen` holds the actions
 * already read, so an action that uses itself is read once.
 */
function stepsReach(
  root: string,
  steps: readonly PublicationStep[],
  seen: Set<string>,
  reach: JobReach,
): void {
  for (const step of steps) {
    const used = typeof step.uses === 'string' ? step.uses : '';
    if (typeof step.run === 'string') {
      reach.commands.push(step.run);
    } else if (used.startsWith('actions/checkout@')) {
      reach.checkouts.push(sparsePathsOf(step.with));
    } else if (used.startsWith('./') && !seen.has(used)) {
      seen.add(used);
      const action = localDocumentOf(root, used);
      reach.files.push(action?.file ?? path.posix.normalize(used));
      stepsReach(root, action?.document.runs?.steps ?? [], seen, reach);
    }
  }
}

/** What the job `definition` reaches under `root`: its steps' and their actions', or every job's of the workflow it calls. */
function jobReach(
  root: string,
  definition: PublicationJob,
  seen = new Set<string>(),
  reach: JobReach = {commands: [], checkouts: [], files: []},
): JobReach {
  const called = definition.uses;
  if (typeof called !== 'string' || !called.startsWith('./')) {
    stepsReach(root, definition.steps ?? [], seen, reach);
  } else if (!seen.has(called)) {
    seen.add(called);
    const workflow = localDocumentOf(root, called);
    reach.files.push(workflow?.file ?? path.posix.normalize(called));
    for (const calledJob of Object.values(workflow?.document.jobs ?? {})) {
      jobReach(root, calledJob, seen, reach);
    }
  }
  return reach;
}

/** The name of a job's environment: a name, or an object with its `name`. */
function environmentOf(environment: unknown): unknown {
  return typeof environment === 'object' && environment !== null
    ? (environment as {name?: unknown}).name
    : environment;
}

/** Whether `permissions` give the token `id-token`, by name or as `write-all`. */
function holdsIdToken(permissions: Permissions): boolean {
  return typeof permissions === 'string'
    ? permissions === 'write-all'
    : Object.hasOwn(permissions ?? {}, 'id-token');
}

/**
 * What is wrong with the workflow `file` whose text is `text`, in the repository at `root`, in the two doors that
 * publish: a job that publishes outside its workflow's environment or outside the two publishing workflows, an
 * `id-token` outside prerelease.yml's publishing jobs, and the Open VSX token outside publish.yml's.
 */
export function publicationProblems(
  root: string,
  file: string,
  text: string,
): string[] {
  const workflow = (parseYaml(text) ?? {}) as Workflow & {
    jobs?: Record<string, PublicationJob>;
  };
  const allowed =
    file === RELEASE_WORKFLOW
      ? RELEASE_ENVIRONMENT
      : file === PRERELEASE_WORKFLOW
        ? PRERELEASE_ENVIRONMENT
        : undefined;
  const problems: string[] = [];
  if (holdsIdToken(workflow.permissions)) {
    problems.push(
      `${file}: its top-level permissions hold id-token, which only prerelease.yml's publishing jobs may`,
    );
  }
  if (READS_OPEN_VSX_TOKEN.test(JSON.stringify({...workflow, jobs: {}}))) {
    problems.push(
      `${file}: reads secrets.OVSX_PAT outside its jobs, where only publish.yml's publishing jobs may`,
    );
  }
  for (const [name, definition] of Object.entries(workflow.jobs ?? {})) {
    const publishes = jobReach(root, definition).commands.some(command =>
      PUBLISHING_COMMAND.test(command),
    );
    const environment = environmentOf(definition.environment);
    if (publishes && allowed === undefined) {
      problems.push(
        `${file}: job ${name} publishes (ovsx or vsce publish), and only publish.yml and prerelease.yml may`,
      );
    }
    if (publishes && allowed !== undefined && environment !== allowed) {
      problems.push(
        `${file}: job ${name} publishes outside environment ${allowed}`,
      );
    }
    if (
      holdsIdToken(definition.permissions) &&
      !(file === PRERELEASE_WORKFLOW && publishes && environment === allowed)
    ) {
      problems.push(
        `${file}: job ${name} holds id-token, which only prerelease.yml's publishing jobs in ${PRERELEASE_ENVIRONMENT} may`,
      );
    }
    if (
      READS_OPEN_VSX_TOKEN.test(JSON.stringify(definition)) &&
      !(file === RELEASE_WORKFLOW && environment === RELEASE_ENVIRONMENT)
    ) {
      problems.push(
        `${file}: job ${name} reads secrets.OVSX_PAT, which only publish.yml's jobs in ${RELEASE_ENVIRONMENT} may`,
      );
    }
  }
  return problems;
}

/** The job that decides what a workflow's publishing jobs publish, by the workflow: what it loads has a code owner too. */
const DECIDING_JOBS: ReadonlyMap<string, string> = new Map([
  [PRERELEASE_WORKFLOW, 'plan'],
]);

/** Where the code owners are named (ADR-0017, decision 9). */
const CODE_OWNERS = '.github/CODEOWNERS';

/** One line of the code owners file: the paths its pattern matches, and whether it names an owner for them. */
interface OwnerRule {
  pattern: RegExp;
  owned: boolean;
}

/** What each wildcard of a code owners pattern matches: a `**` between slashes or before one, any folders or none. */
const WILDCARDS: Readonly<Record<string, string>> = {
  '/**/': '/(?:.*/)?',
  '**/': '(?:.*/)?',
  '**': '.*',
  '*': '[^/]*',
  '?': '[^/]',
};

/**
 * The paths a code owners pattern matches, read as gitignore reads it: a pattern with a slash before its end is anchored
 * at the root and any other matches at any depth, `**` crosses folders where `*` and `?` do not, and a folder matches
 * everything within it.
 */
function ownerPattern(pattern: string): RegExp {
  const anchored = pattern.slice(0, -1).includes('/');
  const body = pattern
    .replace(/^\/|\/$/g, '')
    .replace(
      /\/\*\*\/|\*\*\/|\*\*|[*?]|[.+^${}()|[\]\\]/g,
      token => WILDCARDS[token] ?? `\\${token}`,
    );
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}(?:/.*)?$`);
}

/** The rules of the code owners file under `root`, in its order: none when there is no file. */
function ownerRulesOf(root: string): OwnerRule[] {
  const file = path.join(root, CODE_OWNERS);
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, 'utf8')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
    .map(line => {
      const fields = line.split(/\s+/);
      return {
        pattern: ownerPattern(String(fields[0])),
        owned: fields.length > 1,
      };
    });
}

/** Whether the code owners `rules` give the repository path `file` an owner: the last rule that matches it decides. */
function isCodeOwned(rules: readonly OwnerRule[], file: string): boolean {
  return rules.findLast(rule => rule.pattern.test(file))?.owned ?? false;
}

/** The files a checkout brings at the repository path `entry` under `root`: the path, or each file in its folder but the installed modules. */
function filesAt(root: string, entry: string): string[] {
  const full = path.join(root, entry);
  if (!existsSync(full) || !statSync(full).isDirectory()) {
    return [entry];
  }
  return sortedEntries(full).flatMap(item =>
    item.name === 'node_modules' ? [] : filesAt(root, `${entry}/${item.name}`),
  );
}

/** A script a command starts with node, by its path in the repository. */
const NODE_SCRIPT = /\bnode\s+(?:-\S+\s+)*([\w./-]+\.[cm]?[jt]s)\b/g;

/** A relative module a script imports: `from '…'`, `import '…'` or `import('…')`. */
const RELATIVE_IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;

/** The script `script` and the local modules it imports at any depth, as repository paths; `seen` holds those read. */
function scriptClosure(
  root: string,
  script: string,
  seen: Set<string>,
): string[] {
  const normal = path.posix.normalize(script);
  if (seen.has(normal)) {
    return [];
  }
  seen.add(normal);
  const full = path.join(root, normal);
  if (!existsSync(full)) {
    return [normal];
  }
  return [
    normal,
    ...[...readFileSync(full, 'utf8').matchAll(RELATIVE_IMPORT)].flatMap(
      imported =>
        scriptClosure(
          root,
          path.posix.join(path.posix.dirname(normal), String(imported[1])),
          seen,
        ),
    ),
  ];
}

/**
 * What is wrong with the workflow `file` whose text is `text`, in the repository at `root`, in what its publishing jobs
 * load: a job that publishes, holds `id-token` or reads the Open VSX token checks out only the paths it names, and every
 * file it loads has a code owner, so the ruleset on main asks one to review a change to any of them. A job loads its
 * workflow, the local actions and workflows it uses, each path its checkouts name (each file within a folder), and the
 * scripts it starts with node with the local modules they import. The workflow's deciding job may check out the whole
 * repository, and every other file it loads has a code owner.
 */
export function codeOwnerProblems(
  root: string,
  file: string,
  text: string,
): string[] {
  const workflow = (parseYaml(text) ?? {}) as {
    jobs?: Record<string, PublicationJob>;
  };
  const rules = ownerRulesOf(root);
  return Object.entries(workflow.jobs ?? {}).flatMap(([name, definition]) => {
    const reach = jobReach(root, definition);
    const credentialed =
      reach.commands.some(command => PUBLISHING_COMMAND.test(command)) ||
      holdsIdToken(definition.permissions) ||
      READS_OPEN_VSX_TOKEN.test(JSON.stringify(definition));
    if (!credentialed && DECIDING_JOBS.get(file) !== name) {
      return [];
    }
    const seen = new Set<string>();
    const checkouts = credentialed ? reach.checkouts : [];
    const loaded = new Set([
      file,
      ...reach.files,
      ...checkouts.flatMap(paths =>
        (paths ?? []).flatMap(entry => filesAt(root, entry)),
      ),
      ...reach.commands.flatMap(command =>
        [...command.matchAll(NODE_SCRIPT)].flatMap(started =>
          scriptClosure(root, String(started[1]), seen),
        ),
      ),
    ]);
    return [
      ...(checkouts.includes(undefined)
        ? [
            `${file}: job ${name} checks out the whole repository, which no code owner can cover; name its paths`,
          ]
        : []),
      ...[...loaded]
        .sort()
        .filter(each => !isCodeOwned(rules, each))
        .map(
          each =>
            `${file}: job ${name} loads ${each}, which no line of ${CODE_OWNERS} gives an owner`,
        ),
    ];
  });
}

/** What is wrong with the workflow `file` whose text is `text` in its deciding job, if it has one: that the job is gone. */
export function decidingJobProblems(file: string, text: string): string[] {
  const deciding = DECIDING_JOBS.get(file);
  const workflow = (parseYaml(text) ?? {}) as {jobs?: object};
  return deciding === undefined || Object.hasOwn(workflow.jobs ?? {}, deciding)
    ? []
    : [
        `${file}: has no job ${deciding}, which decides what its publishing jobs publish, so no check reads what that job loads`,
      ];
}

/** What is wrong with the composite action `file` whose text is `text`: any read of the Open VSX token. */
export function actionPublicationProblems(
  file: string,
  text: string,
): string[] {
  return READS_OPEN_VSX_TOKEN.test(JSON.stringify(parseYaml(text) ?? {}))
    ? [
        `${file}: reads secrets.OVSX_PAT, which only publish.yml's jobs in ${RELEASE_ENVIRONMENT} may`,
      ]
    : [];
}

/** The events of a workflow's `on`: a name, a list of names, or a map from name to its filters. */
function eventsOf(on: unknown): string[] {
  if (typeof on === 'string') {
    return [on];
  }
  if (Array.isArray(on)) {
    return on.map(String);
  }
  return typeof on === 'object' && on !== null ? Object.keys(on) : [];
}

/** The depth of the parentheses at each character of `text`, the parenthesis there counted. */
function depthsOf(text: string): number[] {
  let depth = 0;
  return text.split('').map(character => {
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    return depth;
  });
}

/** The operands of the top-level `operator` of `text`, each trimmed: `text` alone when it has none. */
function operandsOf(text: string, operator: '&&' | '||'): string[] {
  const depths = depthsOf(text);
  const operands: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (depths[index] === 0 && text.startsWith(operator, index)) {
      operands.push(text.slice(start, index).trim());
      start = index + operator.length;
      index += operator.length - 1;
    }
  }
  operands.push(text.slice(start).trim());
  return operands;
}

/** `operand` without the parentheses around the whole of it, as many pairs as it has. */
function unwrapped(operand: string): string {
  return operand.startsWith('(') &&
    depthsOf(operand).indexOf(0) === operand.length - 1
    ? unwrapped(operand.slice(1, -1).trim())
    : operand;
}

/**
 * The operands of the top-level `&&` of an expression, each trimmed, with `${{ }}` around the whole taken off; none
 * when the expression has a top-level `||`, since `||` binds looser and its other side would run the job alone.
 */
function conjunctsOf(expression: string): string[] | undefined {
  const text = expression
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .trim();
  return operandsOf(text, '||').length > 1 ? undefined : operandsOf(text, '&&');
}

/** Whether a job's `if` holds the fork guard as the whole condition or as one operand of its top-level `&&`. */
function forkGuarded(condition: unknown): boolean {
  const operands =
    typeof condition === 'string' ? conjunctsOf(condition) : undefined;
  return (operands ?? []).some(operand => unwrapped(operand) === FORK_GUARD);
}

/**
 * Whether a job's `if` holds the guard on a run of a workflow that ended, in one operand of its top-level `&&` or as
 * the whole: the guard, or `github.event_name != 'workflow_run' || …` whose other side holds the guard as the whole or
 * as one operand of its own top-level `&&`.
 */
function workflowRunGuarded(condition: unknown): boolean {
  const operands =
    typeof condition === 'string' ? conjunctsOf(condition) : undefined;
  return (operands ?? []).some(operand => {
    const sides = operandsOf(unwrapped(operand), '||');
    const opened = sides.length === 1 || sides[0] === NOT_WORKFLOW_RUN;
    return (
      sides.length <= 2 &&
      opened &&
      (conjunctsOf(unwrapped(String(sides.at(-1)))) ?? []).some(
        conjunct => unwrapped(conjunct) === WORKFLOW_RUN_GUARD,
      )
    );
  });
}

/** The events of `events` a job runs on: the one its `if` pins as the whole condition or an operand of its top-level `&&`, else all. */
function jobEventsOf(events: readonly string[], condition: unknown): string[] {
  const operands =
    typeof condition === 'string' ? conjunctsOf(condition) : undefined;
  const pinned = (operands ?? [])
    .map(operand => /^\(?github\.event_name == '(\w+)'\)?$/.exec(operand)?.[1])
    .find(event => event !== undefined);
  return pinned === undefined
    ? [...events]
    : events.filter(event => event === pinned);
}

/** Whether `permissions` lets the token write anything. */
function writes(permissions: Permissions): boolean {
  if (typeof permissions === 'string') {
    return permissions === 'write-all';
  }
  return Object.values(permissions ?? {}).includes('write');
}

/** What is wrong with the workflow `file` whose text is `text`: each write token on an event too many can start. */
export function workflowTokenProblems(file: string, text: string): string[] {
  const workflow = parseYaml(text) as Workflow;
  if (workflow.permissions === undefined) {
    return [
      `${file}: no top-level permissions, so its token takes the repository's default, which may write`,
    ];
  }
  const events = eventsOf(workflow.on);
  const problems: string[] = [];
  for (const [name, definition] of Object.entries(workflow.jobs ?? {})) {
    if (!writes(definition.permissions ?? workflow.permissions)) {
      continue;
    }
    const jobEvents = jobEventsOf(events, definition.if);
    for (const event of jobEvents) {
      if (event === 'workflow_run' && !workflowRunGuarded(definition.if)) {
        problems.push(
          `${file}: job ${name} holds a write permission on workflow_run without the guard that skips a run of another repository's code`,
        );
      } else if (event !== 'workflow_run' && !WRITE_EVENTS.has(event)) {
        problems.push(
          `${file}: job ${name} holds a write permission and runs on ${event}, which someone without write access can start`,
        );
      }
    }
    if (jobEvents.includes('pull_request') && !forkGuarded(definition.if)) {
      problems.push(
        `${file}: job ${name} holds a write permission on pull_request without the guard that skips a fork's pull request`,
      );
    }
  }
  return problems;
}

/**
 * The problems of every workflow under `root`'s `.github/workflows`: its tokens, the reach of the confined secrets, its
 * caches' reach of the CLI archives' bytes, its pins and its publishing; then those of the caches, the pins and the
 * Open VSX token of every composite action under `.github/actions`.
 */
export function workflowsTokenProblems(root: string): string[] {
  const folder = path.join(root, WORKFLOWS);
  return readdirSync(folder)
    .filter(entry => /\.ya?ml$/.test(entry))
    .sort()
    .flatMap(entry => {
      const file = `${WORKFLOWS}/${entry}`;
      const text = readFileSync(path.join(folder, entry), 'utf8');
      return [
        ...workflowTokenProblems(file, text),
        ...confinedSecretProblems(file, text),
        ...cliArchivesCacheProblems(file, text),
        ...unpinnedUseProblems(file, text),
        ...publicationProblems(root, file, text),
        ...codeOwnerProblems(root, file, text),
        ...decidingJobProblems(file, text),
      ];
    })
    .concat(
      actionFilesOf(root).flatMap(([file, text]) => [
        ...cliArchivesCacheProblems(file, text),
        ...unpinnedUseProblems(file, text),
        ...actionPublicationProblems(file, text),
      ]),
    );
}

if (isMainModule(import.meta.url)) {
  const problems = workflowsTokenProblems(REPOSITORY_ROOT);
  for (const problem of problems) {
    console.error(`check-workflow-tokens: ${problem}`);
  }
  if (problems.length === 0) {
    console.log('check-workflow-tokens: ok');
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
