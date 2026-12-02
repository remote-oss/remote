/**
 * @fileoverview check-workflow-tokens: no workflow holds a write permission on an event that someone without write
 * access can start.
 *
 * An edit that the github-actions App makes in this public repository is then always the work of a workflow that
 * someone with write access pushed. A job whose token may write runs only on `push`, `schedule`, `workflow_dispatch`,
 * or `pull_request` behind the guard that skips a fork's pull request. Every other event, `pull_request_target`,
 * `workflow_run`, `issue_comment` and `issues` among them, fails the check, and so does a workflow that leaves its
 * token to the repository's default.
 *
 * Each confined secret reaches one kind of step only, which holds it in its own `env`: the secret that reads the CLI
 * archives' repository reaches the step that fetches them, and the Open VSX token reaches the steps that run `ovsx`. A
 * job that calls a workflow may pass one there by name; no job passes every secret (`secrets: inherit`), and no workflow
 * or job `env` holds one, so the acceptance step, which starts the editor, the hosts and the containers with its
 * environment, never sees it.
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
 */

import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {CLI_ARCHIVES, cliArchiveName} from './acceptance-downloads.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';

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
 * The confined secrets: the CLI archives' token, for their fetch, and the Open VSX token, for the publish and verify
 * steps of the release workflow.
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
    "the pinned OpenSSH build, which tools/install-openssh writes under the runner's home",
  ],
  [
    '${{ steps.store.outputs.path }}',
    'the pnpm store, as `pnpm store path` gives it in the setup-pnpm action, outside the checkout',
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
  steps?: Array<{uses?: unknown; run?: unknown}>;
}

/** The parsed workflow or composite action at the local path `reference` (`./…`) under `root`, if there is one. */
function localDocumentOf(
  root: string,
  reference: string,
): (CacheDocument & {jobs?: Record<string, PublicationJob>}) | undefined {
  const target = path.join(root, reference);
  const file = [
    target,
    path.join(target, 'action.yml'),
    path.join(target, 'action.yaml'),
  ].find(candidate => existsSync(candidate) && /\.ya?ml$/.test(candidate));
  return file === undefined
    ? undefined
    : ((parseYaml(readFileSync(file, 'utf8')) ?? {}) as CacheDocument & {
        jobs?: Record<string, PublicationJob>;
      });
}

/**
 * The commands that `steps` run under `root`, with those of the local composite actions they use; `seen` holds the
 * actions already read, so an action that uses itself is read once.
 */
function stepCommands(
  root: string,
  steps: ReadonlyArray<{uses?: unknown; run?: unknown}>,
  seen: Set<string>,
): string[] {
  return steps.flatMap(step => {
    if (typeof step.run === 'string') {
      return [step.run];
    }
    if (
      typeof step.uses !== 'string' ||
      !step.uses.startsWith('./') ||
      seen.has(step.uses)
    ) {
      return [];
    }
    seen.add(step.uses);
    return stepCommands(
      root,
      localDocumentOf(root, step.uses)?.runs?.steps ?? [],
      seen,
    );
  });
}

/**
 * The commands the job `definition` runs under `root`: its steps' and their actions', or every job's of the workflow it
 * calls.
 */
function jobCommands(
  root: string,
  definition: PublicationJob,
  seen = new Set<string>(),
): string[] {
  const called = definition.uses;
  if (typeof called === 'string' && called.startsWith('./')) {
    if (seen.has(called)) {
      return [];
    }
    seen.add(called);
    return Object.values(localDocumentOf(root, called)?.jobs ?? {}).flatMap(
      calledJob => jobCommands(root, calledJob, seen),
    );
  }
  return stepCommands(root, definition.steps ?? [], seen);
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
    const publishes = jobCommands(root, definition).some(command =>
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

/**
 * The operands of the top-level `&&` of an expression, each trimmed, with `${{ }}` around the whole taken off; none
 * when the expression has a top-level `||`, since `||` binds looser and its other side would run the job alone.
 */
function conjunctsOf(expression: string): string[] | undefined {
  const text = expression
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .trim();
  const operands: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    depth += character === '(' ? 1 : character === ')' ? -1 : 0;
    if (depth === 0 && text.startsWith('||', index)) {
      return undefined;
    }
    if (depth === 0 && text.startsWith('&&', index)) {
      operands.push(text.slice(start, index).trim());
      start = index + 2;
      index += 1;
    }
  }
  operands.push(text.slice(start).trim());
  return operands;
}

/** Whether a job's `if` holds the fork guard as the whole condition or as one operand of its top-level `&&`. */
function forkGuarded(condition: unknown): boolean {
  const operands =
    typeof condition === 'string' ? conjunctsOf(condition) : undefined;
  return (operands ?? []).some(
    operand => operand === FORK_GUARD || operand === `(${FORK_GUARD})`,
  );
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
    for (const event of events) {
      if (!WRITE_EVENTS.has(event)) {
        problems.push(
          `${file}: job ${name} holds a write permission and runs on ${event}, which someone without write access can start`,
        );
      }
    }
    if (events.includes('pull_request') && !forkGuarded(definition.if)) {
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
