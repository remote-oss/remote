/**
 * @fileoverview check-ci-gate: ci.yml's ci-gate job needs every other job of the workflow (athena on #1076), and every
 * job that can run on the organisation's pool keeps a fork's pull request off it.
 *
 * The main ruleset requires only `ci-gate`, which passes when every job it needs passed or was skipped. A job the gate
 * doesn't need could fail and still leave the gate green, so a job added later must join the gate's `needs`.
 *
 * A job whose `runs-on` reads a pool variable holds, in that expression, the same-repository guard (a fork's pull
 * request takes GitHub's runner), asks for X64 and ephemeral (a fresh machine per job), and reads no secret (athena on
 * #2219).
 *
 * The nightly run is the proof of every launch and row a pull request's short run leaves out (#4706): each of its jobs
 * (NIGHTLY_JOBS) runs on the schedule, which tools/workflow-expression.ts reads from its `if:` in a scheduled run's
 * context on main, and runs whatever the repository's variables say, since its `if:` reads none.
 *
 * The launch jobs give a dispatch concurrency groups of its own run (`github.run_id`): a group that names only the part
 * lets one dispatch replace another's pending part.
 *
 * A job split into shards (`--shard ${{ matrix.shard }}/<count>` in its name or a step, #4706) has a matrix of exactly
 * the shards 1 to count, and names one count: a shard left out of the matrix would leave its files unchecked while the
 * gate still passes.
 *
 * A merge queue's group runs the short set as a same-repository pull request does (#4718): ci.yml triggers on
 * `merge_group`, each job's `if:` decides the same for a group as for such a pull request (tools/workflow-expression.ts
 * reads it, with the needed jobs succeeded and either docs-only answer), so the group's ci-gate never passes on a job
 * the pull request would have run; no concurrency cancels a group in progress; and the steps that diff the change take
 * the group's own base and head.
 */

import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {NIGHTLY_JOBS} from './nightly-jobs.ts';
import {isMainModule, REPOSITORY_ROOT} from './repository.ts';
import {
  type ExpressionContext,
  expressionValue,
  truthy,
} from './workflow-expression.ts';

const WORKFLOWS = '.github/workflows';
const WORKFLOW = `${WORKFLOWS}/ci.yml`;
const GATE = 'ci-gate';
/** The repository variables that send a job to the organisation's pool. */
const POOL_VARIABLES = ['vars.CI_POOL_RUNS_ON', 'vars.CI_CHECKS_RUNS_ON'];
/** The guard a pool `runs-on` holds, so that a fork's pull request takes GitHub's runner. */
export const SAME_REPOSITORY_GUARD =
  "(github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)";
/** The labels a pool `runs-on` asks for besides the pool's own. */
const POOL_LABELS = '"X64","ephemeral"';

/** What is wrong with the workflow text's gate: a job it doesn't need, a need that names no job, or no gate. */
export function ciGateProblems(text: string): string[] {
  const workflow = parseYaml(text) as {
    jobs?: Record<string, {needs?: string | string[]}>;
  };
  const jobs = Object.keys(workflow.jobs ?? {});
  const gate = workflow.jobs?.[GATE];
  if (gate === undefined) {
    return [`${WORKFLOW}: no ${GATE} job`];
  }
  const needs = new Set(
    typeof gate.needs === 'string' ? [gate.needs] : (gate.needs ?? []),
  );
  const problems: string[] = [];
  for (const name of jobs) {
    if (name !== GATE && !needs.has(name)) {
      problems.push(
        `${WORKFLOW}: ${GATE} doesn't need ${name}, so ${name} can fail and the gate still pass`,
      );
    }
  }
  for (const need of needs) {
    if (!jobs.includes(need)) {
      problems.push(`${WORKFLOW}: ${GATE} needs ${need}, which is no job`);
    }
  }
  return problems;
}

/**
 * What is wrong with the nightly run of the workflow text: a job missing, a condition that reads a variable, or a job
 * that no cron of the workflow's schedule runs.
 */
export function nightlyProblems(text: string): string[] {
  const workflow = parseYaml(text) as {
    on?: {schedule?: Array<{cron: string}>};
    jobs?: Record<string, {if?: unknown}>;
  };
  const crons = (workflow.on?.schedule ?? []).map(entry => entry.cron);
  return NIGHTLY_JOBS.flatMap(name => {
    const definition = workflow.jobs?.[name];
    if (definition === undefined) {
      return [`${WORKFLOW}: no ${name} job, which the nightly run needs`];
    }
    return [
      ...(JSON.stringify(definition.if ?? '').includes('vars.')
        ? [
            `${WORKFLOW}: ${name}'s if: reads a repository variable, which could turn the nightly run off`,
          ]
        : []),
      ...(crons.some(cron =>
        truthy(
          expressionValue(conditionText(definition.if), scheduleContext(cron)),
        ),
      )
        ? []
        : [
            `${WORKFLOW}: ${name} doesn't run on the schedule, so the nightly run leaves its rows out`,
          ]),
    ];
  });
}

/** The launch jobs whose concurrency groups name the run for a dispatch. */
export const DISPATCH_GROUP_JOBS = [
  'acceptance-vscodium',
  'acceptance-vscodium-containers',
  'acceptance-vscodium-cli',
  'acceptance-genuine',
];

/**
 * The alternative a `workflow_dispatch` takes in a group: the last top-level `||` operand of the group's first
 * expression, the fallback after the schedule's and the push's; the whole text when it holds no expression.
 */
export function dispatchFallbackOf(group: string): string {
  const expression = /\$\{\{([\s\S]*?)\}\}/.exec(group)?.[1] ?? group;
  const operands: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character === "'") {
      quoted = !quoted;
    } else if (!quoted && character === '(') {
      depth += 1;
    } else if (!quoted && character === ')') {
      depth -= 1;
    } else if (!quoted && depth === 0 && expression.startsWith('||', index)) {
      operands.push(expression.slice(start, index));
      start = index + 2;
      index += 1;
    }
  }
  operands.push(expression.slice(start));
  return (operands.at(-1) ?? '').trim();
}

/**
 * What is wrong with the launch jobs' groups in the workflow text: a group whose dispatch fallback doesn't name the
 * run, which a dispatch of another run can share.
 */
export function dispatchGroupProblems(text: string): string[] {
  const workflow = parseYaml(text) as {
    jobs?: Record<string, {concurrency?: {group?: unknown}}>;
  };
  return DISPATCH_GROUP_JOBS.flatMap(name => {
    const group = workflow.jobs?.[name]?.concurrency?.group;
    return typeof group === 'string' &&
      dispatchFallbackOf(group).includes('github.run_id')
      ? []
      : [
          `${WORKFLOW}: ${name}'s concurrency group doesn't name the run for a dispatch, so one dispatch can replace another's pending job`,
        ];
  });
}

/** What is wrong with the pool jobs of the workflow `file`: a missing guard or labels, or a secret read. */
export function poolJobProblems(file: string, text: string): string[] {
  const workflow = parseYaml(text) as {
    jobs?: Record<string, Record<string, unknown>>;
  };
  const problems: string[] = [];
  for (const [name, definition] of Object.entries(workflow.jobs ?? {})) {
    const runsOn = JSON.stringify(definition['runs-on'] ?? '');
    if (!POOL_VARIABLES.some(variable => runsOn.includes(variable))) {
      continue;
    }
    const expression = String(definition['runs-on']);
    if (!expression.includes(SAME_REPOSITORY_GUARD)) {
      problems.push(
        `${file}: ${name} can run on the pool, and its runs-on lacks the same-repository guard`,
      );
    }
    if (!expression.includes(POOL_LABELS)) {
      problems.push(
        `${file}: ${name} can run on the pool without asking for X64 and ephemeral`,
      );
    }
    if (JSON.stringify(definition).includes('secrets.')) {
      problems.push(`${file}: ${name} can run on the pool and reads a secret`);
    }
  }
  return problems;
}

/** A shard count a job's name or step names: `${{ matrix.shard }}/<count>`. */
const SHARD_COUNT = /\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/g;

/** A job of a workflow, as the shard check reads it. */
interface ShardedJob {
  name?: unknown;
  strategy?: {matrix?: {shard?: unknown}};
  steps?: Array<{run?: unknown}>;
}

/** The jobs of the workflow text, as the shard check reads them. */
function shardedJobsOf(text: string): Record<string, ShardedJob> {
  return (parseYaml(text) as {jobs?: Record<string, ShardedJob>}).jobs ?? {};
}

/** The shard counts a job's name and steps name. */
function shardCountsOf(definition: ShardedJob): Set<number> {
  const texts = [
    definition.name,
    ...(definition.steps ?? []).map(step => step.run),
  ].filter(each => typeof each === 'string');
  return new Set(
    texts.flatMap(each =>
      [...each.matchAll(SHARD_COUNT)].map(found => Number(found[1])),
    ),
  );
}

/**
 * The shard count the job `jobName` of the workflow text names, whose matrix shardProblems holds to the shards 1 to it;
 * undefined when the job is missing or names no single count.
 */
export function shardCountOf(
  text: string,
  jobName: string,
): number | undefined {
  const definition = shardedJobsOf(text)[jobName];
  const counts =
    definition === undefined ? new Set<number>() : shardCountsOf(definition);
  return counts.size === 1 ? [...counts][0] : undefined;
}

/** What is wrong with the sharded jobs of the workflow text: a matrix that isn't the shards 1 to the count, or two counts. */
export function shardProblems(text: string): string[] {
  return Object.entries(shardedJobsOf(text)).flatMap(([name, definition]) => {
    const counts = shardCountsOf(definition);
    if (counts.size === 0) {
      return [];
    }
    if (counts.size > 1) {
      return [
        `${WORKFLOW}: ${name} names the shard counts ${[...counts].join(' and ')}`,
      ];
    }
    const count = Number([...counts][0]);
    const shards = definition.strategy?.matrix?.shard;
    return JSON.stringify(shards) ===
      JSON.stringify([...Array(count).keys()].map(index => index + 1))
      ? []
      : [
          `${WORKFLOW}: ${name} runs ${String(count)} shards, and its matrix's shards are ${JSON.stringify(shards ?? null)}, not 1 to ${String(count)}, so a shard's files can go unchecked`,
        ];
  });
}

/** What a job's condition reads on both events: the repository, and the needed jobs as either event leaves them. */
const SHARED_CONTEXT: ExpressionContext = {
  'github.repository': 'remote-oss/remote',
  'github.ref_type': 'branch',
  'needs.changes.result': 'success',
  'needs.vscodium-plan.result': 'skipped',
};

/** A same-repository pull request's context. */
const PULL_REQUEST_CONTEXT: ExpressionContext = {
  ...SHARED_CONTEXT,
  'github.event_name': 'pull_request',
  'github.ref': 'refs/pull/1/merge',
  'github.event.pull_request.number': 1,
  'github.event.pull_request.head.repo.full_name': 'remote-oss/remote',
  'github.event.pull_request.base.sha': 'pull-base',
  'github.event.pull_request.head.sha': 'pull-head',
};

/** A merge queue's group's context. */
const GROUP_CONTEXT: ExpressionContext = {
  ...SHARED_CONTEXT,
  'github.event_name': 'merge_group',
  'github.ref': 'refs/heads/gh-readonly-queue/main/pr-1-group',
  'github.event.merge_group.base_sha': 'group-base',
  'github.event.merge_group.head_sha': 'group-head',
};

/** A scheduled run's context on main, for the schedule's cron `cron`: the plan ran, and no change was diffed. */
function scheduleContext(cron: string): ExpressionContext {
  return {
    ...SHARED_CONTEXT,
    'github.event_name': 'schedule',
    'github.event.schedule': cron,
    'github.ref': 'refs/heads/main',
    'needs.changes.result': 'skipped',
    'needs.vscodium-plan.result': 'success',
  };
}

/** A job's condition as an expression: a job without one runs once its needed jobs succeeded; a YAML boolean is its own value. */
function conditionText(condition: unknown): string {
  return typeof condition === 'string'
    ? condition
    : JSON.stringify(condition ?? true);
}

/** The steps that diff the change: workflow file, job, step id, variable, and its value on a pull request and on a group. */
const CHANGE_COMMITS: ReadonlyArray<
  readonly [string, string, string, string, string | null, string]
> = [
  ['ci.yml', 'changes', 'diff', 'GROUP_BASE', null, 'group-base'],
  [
    'acceptance-launches.yml',
    'select',
    'select',
    'BASE',
    'pull-base',
    'group-base',
  ],
  [
    'acceptance-launches.yml',
    'select',
    'select',
    'HEAD',
    'pull-head',
    'group-head',
  ],
];

/** A workflow as the merge queue's checks read it. */
interface QueueWorkflow {
  on?: unknown;
  concurrency?: {'cancel-in-progress'?: unknown};
  jobs?: Record<
    string,
    {
      if?: unknown;
      concurrency?: {'cancel-in-progress'?: unknown};
      steps?: Array<{id?: string; env?: Record<string, unknown>}>;
    }
  >;
}

/** Whether a concurrency's `cancel-in-progress` cancels a group's run. */
function cancelsGroup(
  concurrency: {'cancel-in-progress'?: unknown} | undefined,
): boolean {
  const cancel = concurrency?.['cancel-in-progress'];
  return typeof cancel === 'string'
    ? truthy(expressionValue(cancel, GROUP_CONTEXT))
    : cancel === true;
}

/** Whether a job's condition runs it in `context`, with the docs-only answer `docsOnly`. */
function runsIn(
  condition: unknown,
  context: ExpressionContext,
  docsOnly: string,
): boolean {
  return truthy(
    expressionValue(conditionText(condition), {
      ...context,
      'needs.changes.outputs.docs-only': docsOnly,
    }),
  );
}

/** A step variable's value in `context`: its expression's value, its text when it holds none. */
function variableValue(value: unknown, context: ExpressionContext): unknown {
  return typeof value === 'string' && value.includes('${{')
    ? expressionValue(value, context)
    : value;
}

/**
 * What is wrong with a merge queue's group's run, from the workflows' texts by file name (ci.yml and the workflows of
 * CHANGE_COMMITS): no trigger, a job that decides otherwise than on a same-repository pull request, a concurrency that
 * cancels the group, or a step that diffs other commits than the group's.
 */
export function mergeGroupProblems(
  texts: Readonly<Record<string, string>>,
): string[] {
  const workflow = parseYaml(texts['ci.yml'] ?? '') as QueueWorkflow | null;
  const trigger = (
    workflow?.on as Record<string, {types?: unknown} | null> | undefined
  )?.merge_group;
  const problems: string[] =
    JSON.stringify(trigger?.types) === '["checks_requested"]'
      ? []
      : [
          `${WORKFLOW}: no merge_group trigger for checks_requested, so a merge queue's group runs no CI and ci-gate never reports on it`,
        ];
  if (cancelsGroup(workflow?.concurrency)) {
    problems.push(
      `${WORKFLOW}: the workflow's concurrency cancels a merge queue's group in progress`,
    );
  }
  for (const [name, definition] of Object.entries(workflow?.jobs ?? {})) {
    for (const docsOnly of ['false', 'true']) {
      const onPullRequest = runsIn(
        definition.if,
        PULL_REQUEST_CONTEXT,
        docsOnly,
      );
      if (onPullRequest !== runsIn(definition.if, GROUP_CONTEXT, docsOnly)) {
        problems.push(
          `${WORKFLOW}: ${name} ${onPullRequest ? 'runs' : 'is skipped'} on a same-repository pull request (docs-only ${docsOnly}) but ${onPullRequest ? 'is skipped' : 'runs'} on a merge queue's group`,
        );
      }
    }
    if (cancelsGroup(definition.concurrency)) {
      problems.push(
        `${WORKFLOW}: ${name}'s concurrency cancels a merge queue's group in progress`,
      );
    }
  }
  for (const [
    file,
    jobName,
    step,
    variable,
    onPullRequest,
    onGroup,
  ] of CHANGE_COMMITS) {
    const jobs = (parseYaml(texts[file] ?? '') as QueueWorkflow | null)?.jobs;
    const value = jobs?.[jobName]?.steps?.find(each => each.id === step)?.env?.[
      variable
    ];
    if (
      variableValue(value, PULL_REQUEST_CONTEXT) !== onPullRequest ||
      variableValue(value, GROUP_CONTEXT) !== onGroup
    ) {
      problems.push(
        `${WORKFLOWS}/${file}: ${jobName}'s step ${step} doesn't diff a pull request's or a merge queue's group's own commits (${variable})`,
      );
    }
  }
  return problems;
}

if (isMainModule(import.meta.url)) {
  const workflowText = readFileSync(
    path.join(REPOSITORY_ROOT, WORKFLOW),
    'utf8',
  );
  const problems = [
    ...ciGateProblems(workflowText),
    ...nightlyProblems(workflowText),
    ...dispatchGroupProblems(workflowText),
    ...shardProblems(workflowText),
    ...mergeGroupProblems(
      Object.fromEntries(
        [...new Set(['ci.yml', ...CHANGE_COMMITS.map(([file]) => file)])].map(
          file => [
            file,
            readFileSync(path.join(REPOSITORY_ROOT, WORKFLOWS, file), 'utf8'),
          ],
        ),
      ),
    ),
    ...readdirSync(path.join(REPOSITORY_ROOT, WORKFLOWS))
      .filter(file => file.endsWith('.yml'))
      .flatMap(file =>
        poolJobProblems(
          `${WORKFLOWS}/${file}`,
          readFileSync(path.join(REPOSITORY_ROOT, WORKFLOWS, file), 'utf8'),
        ),
      ),
  ];
  for (const problem of problems) {
    console.error(`check-ci-gate: ${problem}`);
  }
  if (problems.length === 0) {
    console.log('check-ci-gate: ok');
  }
  process.exitCode = problems.length === 0 ? 0 : 1;
}
