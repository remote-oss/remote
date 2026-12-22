import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parse as parseYaml} from 'yaml';
import {
  codeOwnerProblems,
  actionPublicationProblems,
  decidingJobProblems,
  cliArchivesCacheProblems,
  confinedSecretProblems,
  publicationProblems,
  unpinnedUseProblems,
  workflowsTokenProblems,
  workflowTokenProblems,
} from './check-workflow-tokens.ts';
import {REPOSITORY_ROOT} from './repository.ts';
import {TemporaryWorkspace} from './temporary-workspace.ts';

const GUARD =
  'github.event.pull_request.head.repo.full_name == github.repository';

const RUN_GUARD =
  'github.event.workflow_run.head_repository.full_name == github.repository';

/** A workflow on `events` whose one job, `strip`, has `permissions` at the top and the job's own `jobPermissions` and `guard`. */
function workflow(
  events: string,
  permissions: string,
  jobPermissions = '',
  guard = '',
): string {
  const ownPermissions =
    jobPermissions === '' ? '' : `    permissions: ${jobPermissions}\n`;
  const ownGuard = guard === '' ? '' : `    if: ${guard}\n`;
  return `on: ${events}\npermissions: ${permissions}\njobs:\n  strip:\n    runs-on: x\n${ownPermissions}${ownGuard}`;
}

const WRITE = '{contents: read, pull-requests: write}';

describe('check-workflow-tokens', () => {
  it('a write token on pull_request_target, issue_comment or issues fails, and on workflow_run without its guard', () => {
    deepStrictEqual(
      ['pull_request_target', 'issue_comment', 'issues', 'workflow_run'].map(
        event => workflowTokenProblems('w.yml', workflow(event, WRITE)),
      ),
      [
        ...['pull_request_target', 'issue_comment', 'issues'].map(event => [
          `w.yml: job strip holds a write permission and runs on ${event}, which someone without write access can start`,
        ]),
        [
          "w.yml: job strip holds a write permission on workflow_run without the guard that skips a run of another repository's code",
        ],
      ],
    );
  });

  it("#4883: the guard on workflow_run counts as the whole if, an operand of its top-level &&, or the other side of a test that the event isn't workflow_run, never negated, OR-ed with anything else or beside a top-level ||", () => {
    const other = "github.event_name != 'workflow_run'";
    deepStrictEqual(
      [
        RUN_GUARD,
        `\${{ ${RUN_GUARD} }}`,
        `always() && ((${RUN_GUARD}))`,
        `needs.build.result == 'success' && (${other} || (github.event.workflow_run.event == 'schedule' && ${RUN_GUARD}))`,
        `(${other} || ${RUN_GUARD})`,
        `!(${RUN_GUARD})`,
        `${RUN_GUARD} || always()`,
        `(${other} || always() || ${RUN_GUARD})`,
        `(github.event_name == 'workflow_run' || ${RUN_GUARD})`,
        `(${other} || (always() || ${RUN_GUARD}))`,
        `(${other} || !(${RUN_GUARD}))`,
        `${other} || ${RUN_GUARD}`,
      ].map(
        condition =>
          workflowTokenProblems(
            'w.yml',
            workflow('workflow_run', WRITE, '', JSON.stringify(condition)),
          ).length,
      ),
      [0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1],
    );
  });

  it('a write token on push, schedule or a dispatch passes, and on pull_request only behind the fork guard', () => {
    deepStrictEqual(
      [
        workflowTokenProblems(
          'w.yml',
          workflow('[push, schedule, workflow_dispatch]', 'write-all'),
        ),
        workflowTokenProblems(
          'w.yml',
          workflow('pull_request', WRITE, '', GUARD),
        ),
        workflowTokenProblems('w.yml', workflow('pull_request', WRITE)),
      ],
      [
        [],
        [],
        [
          "w.yml: job strip holds a write permission on pull_request without the guard that skips a fork's pull request",
        ],
      ],
    );
  });

  it('the fork guard counts as the whole if or one operand of its top-level &&, never negated, OR-ed or beside a top-level ||', () => {
    deepStrictEqual(
      [
        `\${{ ${GUARD} }}`,
        `!cancelled() && (${GUARD}) && github.actor != 'x'`,
        `!(${GUARD})`,
        `${GUARD} || github.event_name == 'push'`,
        `(github.event_name == 'push' || ${GUARD}) && always()`,
        `${GUARD} && always() || github.event_name == 'pull_request'`,
        `(${GUARD} || always()) && ${GUARD}`,
      ].map(
        condition =>
          workflowTokenProblems(
            'w.yml',
            workflow('pull_request', WRITE, '', JSON.stringify(condition)),
          ).length,
      ),
      [0, 0, 1, 1, 1, 1, 0],
    );
  });

  it('#4706: a job pinned to one event is checked on that event alone: a pin to the schedule passes beside pull_request_target and pull_request, a pin to pull_request still needs the fork guard, and a negated or OR-ed pin pins nothing', () => {
    const target =
      'w.yml: job strip holds a write permission and runs on pull_request_target, which someone without write access can start';
    const unguarded =
      "w.yml: job strip holds a write permission on pull_request without the guard that skips a fork's pull request";
    deepStrictEqual(
      [
        "always() && github.event_name == 'schedule' && github.ref == 'refs/heads/main'",
        "(github.event_name == 'schedule')",
        "github.event_name == 'push'",
        "github.event_name == 'pull_request'",
        `github.event_name == 'pull_request' && ${GUARD}`,
        "github.event_name == 'pull_request_target'",
        "github.event_name != 'schedule'",
        "!(github.event_name == 'schedule')",
        "github.event_name == 'schedule' || always()",
      ].map(condition =>
        workflowTokenProblems(
          'w.yml',
          workflow(
            '[pull_request, pull_request_target, schedule]',
            WRITE,
            '',
            JSON.stringify(condition),
          ),
        ),
      ),
      [
        [],
        [],
        [],
        [unguarded],
        [],
        [target],
        [target, unguarded],
        [target, unguarded],
        [target, unguarded],
      ],
    );
  });

  it('a read-only token passes on any event, and a job keeps its own permissions over the workflow’s', () => {
    deepStrictEqual(
      [
        workflowTokenProblems(
          'w.yml',
          workflow('pull_request_target', '{contents: read}'),
        ),
        workflowTokenProblems(
          'w.yml',
          workflow('pull_request_target', 'read-all'),
        ),
        workflowTokenProblems(
          'w.yml',
          workflow('workflow_run', WRITE, '{contents: read}'),
        ),
        workflowTokenProblems(
          'w.yml',
          workflow('workflow_run', '{contents: read}', '{issues: write}'),
        ).length,
      ],
      [[], [], [], 1],
    );
  });

  it('the events may be a name, a list or a map, and a workflow with no top-level permissions fails', () => {
    deepStrictEqual(
      [
        workflowTokenProblems(
          'w.yml',
          `on: {issue_comment: {types: [created]}}\npermissions: write-all\njobs:\n  a:\n    runs-on: x\n`,
        ).length,
        workflowTokenProblems(
          'w.yml',
          'on: push\njobs:\n  a:\n    runs-on: x\n',
        ),
        workflowTokenProblems(
          'w.yml',
          'permissions: write-all\njobs:\n  a:\n    runs-on: x\n',
        ),
      ],
      [
        1,
        [
          "w.yml: no top-level permissions, so its token takes the repository's default, which may write",
        ],
        [],
      ],
    );
  });

  it('the repository’s workflows pass', () => {
    deepStrictEqual(workflowsTokenProblems(REPOSITORY_ROOT), []);
  });
});

/** A workflow with one job, `run`, whose YAML lines after `jobs:` are `jobLines`, and `topLines` before `jobs:`. */
function secretWorkflow(jobLines: string, topLines = ''): string {
  return `on: push\npermissions: {contents: read}\n${topLines}jobs:\n  run:\n${jobLines}`;
}

const SECRET = '${{ secrets.REMOTE_OSS_CLI_ARCHIVES_TOKEN }}';
const FETCH = 'node tools/fetch-cli-archives.ts --launches "$LAUNCHES"';
const REFUSED =
  "reads secrets.REMOTE_OSS_CLI_ARCHIVES_TOKEN, which only the env of the CLI archives' fetch step may";

/** A step of a workflow, as the rows below read it. */
interface ReadStep {
  id?: string;
  run?: string;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}

/** The jobs of the repository's workflow `file`. */
function jobsOf(file: string): Record<string, {steps?: ReadStep[]}> {
  return (
    parseYaml(
      readFileSync(
        path.join(REPOSITORY_ROOT, '.github', 'workflows', file),
        'utf8',
      ),
    ) as {jobs: Record<string, {steps?: ReadStep[]}>}
  ).jobs;
}

describe('check-workflow-tokens: the reach of the CLI archives’ secret', () => {
  it('the env of the CLI archives’ fetch step and a called workflow’s secret of that name may read it', () => {
    deepStrictEqual(
      [
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    runs-on: x\n    steps:\n      - run: ${FETCH}\n        env:\n          REMOTE_OSS_CLI_ARCHIVES_TOKEN: ${SECRET}\n      - run: pnpm test:acceptance:vscodium\n`,
          ),
        ),
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    uses: ./.github/workflows/acceptance-launches.yml\n    secrets:\n      REMOTE_OSS_CLI_ARCHIVES_TOKEN: ${SECRET}\n`,
          ),
        ),
      ],
      [[], []],
    );
  });

  it('the acceptance step, a job’s or the workflow’s env, a called workflow’s secret of another name, and an action’s inputs may not', () => {
    deepStrictEqual(
      [
        `    runs-on: x\n    steps:\n      - run: pnpm test:acceptance:vscodium\n        env:\n          REMOTE_OSS_CLI_ARCHIVES_TOKEN: ${SECRET}\n`,
        `    runs-on: x\n    env:\n      REMOTE_OSS_CLI_ARCHIVES_TOKEN: ${SECRET}\n    steps:\n      - run: ${FETCH}\n`,
        `    uses: ./.github/workflows/acceptance-launches.yml\n    secrets:\n      OTHER: ${SECRET}\n`,
        `    runs-on: x\n    steps:\n      - uses: actions/checkout@v7\n        with:\n          token: ${SECRET}\n`,
      ]
        .map(jobLines =>
          confinedSecretProblems('w.yml', secretWorkflow(jobLines)),
        )
        .concat([
          confinedSecretProblems(
            'w.yml',
            secretWorkflow(
              '    runs-on: x\n    steps:\n      - run: true\n',
              `env:\n  REMOTE_OSS_CLI_ARCHIVES_TOKEN: ${SECRET}\n`,
            ),
          ),
        ]),
      [
        `w.yml: jobs.run.steps.0.env.REMOTE_OSS_CLI_ARCHIVES_TOKEN ${REFUSED}`,
        `w.yml: jobs.run.env.REMOTE_OSS_CLI_ARCHIVES_TOKEN ${REFUSED}`,
        `w.yml: jobs.run.secrets.OTHER ${REFUSED}`,
        `w.yml: jobs.run.steps.0.with.token ${REFUSED}`,
        `w.yml: env.REMOTE_OSS_CLI_ARCHIVES_TOKEN ${REFUSED}`,
      ].map(problem => [problem]),
    );
  });

  it('#3365: the env of a step that runs ovsx may read the Open VSX token, and neither the CLI archives’ step, a job env nor ovsx run another way (npx) may', () => {
    const token = '${{ secrets.OVSX_PAT }}';
    deepStrictEqual(
      [
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    runs-on: x\n    steps:\n      - run: tools/publish/node_modules/.bin/ovsx publish "$VSIX"\n        env:\n          OVSX_PAT: ${token}\n`,
          ),
        ),
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    runs-on: x\n    steps:\n      - run: ${FETCH}\n        env:\n          OVSX_PAT: ${token}\n`,
          ),
        ),
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    runs-on: x\n    env:\n      OVSX_PAT: ${token}\n    steps:\n      - run: tools/publish/node_modules/.bin/ovsx publish "$VSIX"\n`,
          ),
        ),
        confinedSecretProblems(
          'w.yml',
          secretWorkflow(
            `    runs-on: x\n    steps:\n      - run: npx --yes ovsx@1.4.0 publish "$VSIX"\n        env:\n          OVSX_PAT: ${token}\n`,
          ),
        ),
      ],
      [
        [],
        [
          'w.yml: jobs.run.steps.0.env.OVSX_PAT reads secrets.OVSX_PAT, which only the env of the steps that run ovsx may',
        ],
        [
          'w.yml: jobs.run.env.OVSX_PAT reads secrets.OVSX_PAT, which only the env of the steps that run ovsx may',
        ],
        [
          'w.yml: jobs.run.steps.0.env.OVSX_PAT reads secrets.OVSX_PAT, which only the env of the steps that run ovsx may',
        ],
      ],
    );
  });

  it("#3365: every uses is a local path or a commit's full sha: a tag, a branch, a short sha, an image, a called workflow by tag and a non-string fail, in a workflow and a composite action", () => {
    const pinnedSha = 'a'.repeat(40);
    const unpinned = "which isn't pinned to a commit's full sha";
    deepStrictEqual(
      [
        unpinnedUseProblems(
          'w.yml',
          `on: push\njobs:\n  call:\n    uses: o/r/.github/workflows/x.yml@v1\n  pinned:\n    uses: o/r/.github/workflows/x.yml@${pinnedSha}\n  build:\n    runs-on: x\n    steps:\n      - uses: actions/checkout@v7\n      - uses: actions/checkout@main\n      - uses: actions/checkout@3d3c42e\n      - uses: docker://alpine:3\n      - uses: 7\n      - uses: actions/checkout@${pinnedSha}\n      - uses: ./.github/actions/setup-pnpm\n      - run: true\n`,
        ),
        unpinnedUseProblems(
          'action.yml',
          `runs:\n  using: composite\n  steps:\n    - uses: pnpm/action-setup@v6\n    - uses: actions/setup-node@${pinnedSha}\n`,
        ),
      ],
      [
        [
          `w.yml: jobs.call.uses is o/r/.github/workflows/x.yml@v1, ${unpinned}`,
          `w.yml: jobs.build.steps.0.uses is actions/checkout@v7, ${unpinned}`,
          `w.yml: jobs.build.steps.1.uses is actions/checkout@main, ${unpinned}`,
          `w.yml: jobs.build.steps.2.uses is actions/checkout@3d3c42e, ${unpinned}`,
          `w.yml: jobs.build.steps.3.uses is docker://alpine:3, ${unpinned}`,
          `w.yml: jobs.build.steps.4.uses is 7, ${unpinned}`,
        ],
        [`action.yml: runs.steps.0.uses is pnpm/action-setup@v6, ${unpinned}`],
      ],
    );
  });

  it('a job that passes every secret to the workflow it calls fails', () => {
    deepStrictEqual(
      confinedSecretProblems(
        'w.yml',
        secretWorkflow(
          '    uses: ./.github/workflows/acceptance-launches.yml\n    secrets: inherit\n',
        ),
      ),
      [
        'w.yml: job run passes every secret to the workflow it calls (secrets: inherit)',
      ],
    );
  });

  it('the repository’s CLI jobs fetch the CLI archives just before the acceptance step, which runs without the secret, and their steps are the other VSCodium jobs’ but for the fetch', () => {
    const pairs: Array<[string, string, string]> = [
      ['ci.yml', 'acceptance-vscodium-cli', 'acceptance-vscodium'],
      ['acceptance-launches.yml', 'run-cli', 'run'],
    ];
    deepStrictEqual(
      pairs.map(([file, cliJob, poolJob]) => {
        const jobs = jobsOf(file);
        const cliSteps = jobs[cliJob]?.steps ?? [];
        const fetch = cliSteps.findIndex(
          step =>
            step.run?.startsWith('node tools/fetch-cli-archives.ts') === true,
        );
        return [
          file,
          cliSteps[fetch]?.run,
          cliSteps[fetch]?.env?.REMOTE_OSS_CLI_ARCHIVES_TOKEN,
          cliSteps[fetch + 1]?.run?.startsWith('pnpm test:acceptance:vscodium'),
          Object.keys(cliSteps[fetch + 1]?.env ?? {}),
          JSON.stringify(cliSteps.filter((each, index) => index !== fetch)) ===
            JSON.stringify(jobs[poolJob]?.steps),
        ];
      }),
      pairs.map(([file]) => [
        file,
        FETCH,
        SECRET,
        true,
        // ci.yml's nightly keeps each launch's record (#4706); neither variable holds a secret
        file === 'ci.yml'
          ? ['LAUNCHES', 'REMOTE_OSS_OUTCOMES_FOLDER']
          : ['LAUNCHES'],
        true,
      ]),
    );
  });
});

/** A workflow whose one job, `run`, has one step of `action` whose `path` is `paths`, one per line. */
function cacheWorkflow(action: string, paths: readonly string[]): string {
  const lines = paths.map(each => `            ${each}\n`).join('');
  return secretWorkflow(
    `    runs-on: x\n    steps:\n      - uses: ${action}\n        with:\n          path: |\n${lines}`,
  );
}

describe('check-workflow-tokens: no cache holds the CLI archives (card #3197)', () => {
  it('a cache path that names a CLI archive, or a folder it is in, fails, however it is written from the checkout', () => {
    const paths = [
      '.vscode-test/downloads',
      './.vscode-test/downloads/',
      '.vscode-test/**',
      '.vscode-test/*/cli-*.tar.gz',
      '${{ github.workspace }}/.vscode-test',
      '.',
      '.vscode-test/downloads/cli-linux-x?4.tar.gz',
      '${{ github.workspace }}',
    ];
    deepStrictEqual(
      paths.map(
        each =>
          cliArchivesCacheProblems(
            'w.yml',
            cacheWorkflow('actions/cache@v6', [each]),
          ).length,
      ),
      [4, 4, 4, 4, 4, 4, 1, 4],
    );
  });

  it('a ** path reaches the archives across folders: **/cli-*.tar.gz, .vscode-test/**/cli-* and **/cli-linux-x64.tar.gz fail, and **/VSCodium-* passes', () => {
    deepStrictEqual(
      [
        '**/cli-*.tar.gz',
        '.vscode-test/**/cli-*',
        '**/cli-linux-x64.tar.gz',
        '**/VSCodium-*',
      ].map(
        each =>
          cliArchivesCacheProblems(
            'w.yml',
            cacheWorkflow('actions/cache@v6', [each]),
          ).length,
      ),
      [4, 4, 1, 0],
    );
  });

  it('an absolute path into the workspace fails: the check cannot place it in the checkout', () => {
    deepStrictEqual(
      cliArchivesCacheProblems(
        'w.yml',
        cacheWorkflow('actions/cache@v6', [
          '/home/runner/work/remote/remote/.vscode-test',
        ]),
      ),
      [
        "w.yml: jobs.run.steps.0.with.path caches /home/runner/work/remote/remote/.vscode-test, which is outside the checkout and not one of the outside cache paths the check knows; a fork's pull request can restore a cache saved on main",
      ],
    );
  });

  it('a home path off the list, a path with a .. folder and any other expression fail, a workspace one included', () => {
    deepStrictEqual(
      [
        '~/elsewhere',
        '~/.cache',
        '../remote/.vscode-test',
        '.vscode-test/../../x',
        '${{ matrix.folder }}',
        '${{ github.workspace }}/${{ matrix.folder }}',
        '${{ steps.store.outputs.path }}/x',
      ].map(
        each =>
          cliArchivesCacheProblems(
            'w.yml',
            cacheWorkflow('actions/cache@v6', [each]),
          ).length,
      ),
      [1, 1, 1, 1, 1, 1, 1],
    );
  });

  it('a path with a glob character the check does not read fails: braces, brackets, an extglob and a backslash', () => {
    deepStrictEqual(
      [
        '.vscode-test/downloads/{cli-linux-x64.tar.gz,none}',
        '.vscode-test/downloads/cli-linux-x64.tar.g[z]',
        '.vscode-test/downloads/@(cli-linux-x64.tar.gz)',
        '.vscode-test/{downloads}',
        '.vscode-test/down[l]oads',
        '.vscode-test/downloads/cli-linux-x64\\.tar.gz',
      ].map(
        each =>
          cliArchivesCacheProblems(
            'w.yml',
            cacheWorkflow('actions/cache@v6', [each]),
          ).length,
      ),
      [1, 1, 1, 1, 1, 1],
    );
  });

  it("each outside path on the list passes: the OpenSSH build, the pnpm store and the display's packages", () => {
    deepStrictEqual(
      cliArchivesCacheProblems(
        'w.yml',
        cacheWorkflow('actions/cache@v6', [
          '~/.cache/remote-oss',
          '${{ steps.store.outputs.path }}',
          '${{ runner.temp }}/display-packages',
        ]),
      ),
      [],
    );
  });

  it('a ! path is not read, so a home, an absolute or an expression one passes, and a cache path beside it is still read', () => {
    deepStrictEqual(
      [
        [
          '!~/elsewhere',
          '!/home/runner/work/remote/remote/.vscode-test',
          '!${{ matrix.folder }}',
        ],
        ['!.vscode-test/downloads/VSCodium-*', '.vscode-test/downloads'],
      ].map(
        paths =>
          cliArchivesCacheProblems(
            'w.yml',
            cacheWorkflow('actions/cache@v6', paths),
          ).length,
      ),
      [0, 4],
    );
  });

  it('a cache step of a composite action that holds the CLI archives fails, named by its runs.steps index', () => {
    deepStrictEqual(
      cliArchivesCacheProblems(
        'action.yml',
        'runs:\n  using: composite\n  steps:\n    - run: true\n      shell: bash\n    - uses: actions/cache@v6\n      with:\n        path: .vscode-test/downloads/cli-alpine-x64.tar.gz\n        key: k\n',
      ),
      [
        "action.yml: runs.steps.1.with.path caches .vscode-test/downloads/cli-alpine-x64.tar.gz, which holds the CLI archive .vscode-test/downloads/cli-alpine-x64.tar.gz; a fork's pull request can restore a cache saved on main",
      ],
    );
  });

  it('the composite actions under .github/actions are read with the workflows: action.yml or action.yaml, each folder', () => {
    const workspace = new TemporaryWorkspace('workflow-tokens');
    try {
      workspace.write(
        '.github/workflows/w.yml',
        'on: push\npermissions: {contents: read}\njobs: {}\n',
      );
      const actions: Array<[string, string]> = [
        ['.github/actions/one/action.yml', '~/elsewhere'],
        [
          '.github/actions/two/action.yaml',
          '.vscode-test/downloads/cli-linux-x64.tar.gz',
        ],
        ['.github/actions/three/action.yml', '~/.cache/remote-oss'],
      ];
      for (const [file, cachePath] of actions) {
        workspace.write(
          file,
          `runs:\n  using: composite\n  steps:\n    - uses: actions/cache@${'c'.repeat(40)}\n      with:\n        path: ${cachePath}\n        key: k\n`,
        );
      }
      deepStrictEqual(
        workflowsTokenProblems(workspace.root).map(
          problem => problem.split(' caches ')[0],
        ),
        [
          '.github/actions/one/action.yml: runs.steps.0.with.path',
          '.github/actions/two/action.yaml: runs.steps.0.with.path',
        ],
      );
    } finally {
      workspace.remove();
    }
  });

  it('the restore and save actions are read too, and a problem names the step, the path and the archive', () => {
    deepStrictEqual(
      ['actions/cache/restore@v6', 'actions/cache/save@v6'].map(action =>
        cliArchivesCacheProblems(
          'w.yml',
          cacheWorkflow(action, [
            '.vscode-test/downloads/VSCodium-*',
            '.vscode-test/downloads/cli-alpine-x64.tar.gz',
          ]),
        ),
      ),
      [0, 1].map(() => [
        "w.yml: jobs.run.steps.0.with.path caches .vscode-test/downloads/cli-alpine-x64.tar.gz, which holds the CLI archive .vscode-test/downloads/cli-alpine-x64.tar.gz; a fork's pull request can restore a cache saved on main",
      ]),
    );
  });

  it('the VSCodium archives, a listed path outside the checkout, a ! path, a near name whose dot is literal, another action and a step with no path pass', () => {
    deepStrictEqual(
      [
        cacheWorkflow('actions/cache@v6', [
          '.vscode-test/downloads/VSCodium-*',
          '.vscode-test/downloads/vscodium-reh-*',
          '~/.cache/remote-oss',
          '!.vscode-test/downloads',
          '.vscode-test/downloads/cli.linux-x64.tar.gz',
        ]),
        cacheWorkflow('actions/upload-artifact@v5', ['.vscode-test']),
        secretWorkflow(
          '    runs-on: x\n    steps:\n      - uses: actions/cache@v6\n      - run: true\n',
        ),
        secretWorkflow('    uses: ./.github/workflows/other.yml\n'),
      ].map(text => cliArchivesCacheProblems('w.yml', text)),
      [[], [], [], []],
    );
  });

  it('the repository’s six VSCodium jobs cache the VSCodium archives alone, under the pins’ key with no fallback, before the acceptance step', () => {
    const jobs: Array<[string, string]> = [
      ['ci.yml', 'acceptance-vscodium'],
      ['ci.yml', 'acceptance-vscodium-containers'],
      ['ci.yml', 'acceptance-vscodium-cli'],
      ['acceptance-launches.yml', 'run'],
      ['acceptance-launches.yml', 'run-containers'],
      ['acceptance-launches.yml', 'run-cli'],
    ];
    deepStrictEqual(
      jobs.map(([file, name]) => {
        const steps = jobsOf(file)[name]?.steps ?? [];
        const pins = steps.findIndex(step => step.id === 'vscodium-pins');
        const acceptance = steps.findIndex(
          step =>
            step.run?.startsWith('pnpm test:acceptance:vscodium') === true,
        );
        return [
          steps[pins - 1]?.run,
          steps[pins]?.run,
          steps[pins + 1]?.uses,
          steps[pins + 1]?.with,
          pins + 1 < acceptance,
        ];
      }),
      jobs.map(() => [
        'pnpm install --frozen-lockfile',
        'node tools/vscodium-pins-key.ts >> "$GITHUB_OUTPUT"',
        'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
        {
          path: '.vscode-test/downloads/VSCodium-*\n.vscode-test/downloads/vscodium-reh-*\n',
          key: 'vscodium-archives-${{ runner.os }}-${{ runner.arch }}-${{ steps.vscodium-pins.outputs.key }}',
        },
        true,
      ]),
    );
  });
});

describe('check-workflow-tokens: the two doors that publish (ADR-0017, option A)', () => {
  const RELEASE = '.github/workflows/publish.yml';
  const PRERELEASE = '.github/workflows/prerelease.yml';
  const OVSX = 'tools/publish/node_modules/.bin/ovsx publish x.vsix';
  let workspace: TemporaryWorkspace;

  /** A workflow whose jobs are `jobs`, each a name and its definition's lines, indented under the job. */
  function jobsWorkflow(
    jobs: Record<string, string[]>,
    header = 'permissions:\n  contents: read\n',
  ): string {
    return `on: workflow_dispatch\n${header}jobs:\n${Object.entries(jobs)
      .map(
        ([name, lines]) =>
          `  ${name}:\n    runs-on: x\n${lines.map(line => `    ${line}`).join('\n')}\n`,
      )
      .join('')}`;
  }

  /** The lines of a job that runs `command` in the environment `environment` (none when empty). */
  function runs(
    command: string,
    environment = '',
    more: string[] = [],
  ): string[] {
    return [
      ...(environment === '' ? [] : [`environment: ${environment}`]),
      ...more,
      'steps:',
      `  - run: ${command}`,
    ];
  }

  /** The lines of a job in `environment` that checks out the `sparse` paths (the whole repository when none), then runs `command`. */
  function checksOut(
    sparse: string[] | undefined,
    command: string,
    environment: string,
    more: string[] = [],
  ): string[] {
    return [
      `environment: ${environment}`,
      ...more,
      'steps:',
      `  - uses: actions/checkout@${'c'.repeat(40)}`,
      ...(sparse === undefined
        ? []
        : [
            '    with:',
            '      sparse-checkout: |',
            ...sparse.map(entry => `        ${entry}`),
          ]),
      `  - run: ${command}`,
    ];
  }

  /** Writes `files`, each a repository path and its text, into the workspace. */
  function writeAll(files: Record<string, string>): void {
    for (const [file, text] of Object.entries(files)) {
      workspace.write(file, text);
    }
  }

  beforeEach(() => {
    workspace = new TemporaryWorkspace('check-publication');
  });

  afterEach(() => {
    workspace.remove();
  });

  it("the repository's check reads the two doors: a workflow's job that publishes outside its environment, and a composite action that reads the token", () => {
    workspace.write('.github/CODEOWNERS', '.github/ @owner\n');
    workspace.write(
      RELEASE,
      jobsWorkflow({publish: runs(OVSX, 'publish-prerelease')}),
    );
    workspace.write(
      '.github/actions/leak/action.yml',
      'runs:\n  using: composite\n  steps:\n    - run: echo "$TOKEN"\n      shell: bash\n      env:\n        TOKEN: ${{ secrets.OVSX_PAT }}\n',
    );
    deepStrictEqual(workflowsTokenProblems(workspace.root), [
      `${RELEASE}: job publish publishes outside environment publish`,
      ".github/actions/leak/action.yml: reads secrets.OVSX_PAT, which only publish.yml's jobs in publish may",
    ]);
  });

  it("passes publishing jobs in their workflow's environment, with id-token on prerelease.yml's alone and the token on publish.yml's alone", () => {
    deepStrictEqual(
      [
        publicationProblems(
          workspace.root,
          RELEASE,
          jobsWorkflow({
            publish: runs(OVSX, 'publish', [
              'env:',
              '  OVSX_PAT: ${{ secrets.OVSX_PAT }}',
            ]),
            verify: runs('ovsx verify-pat remote-oss', '{name: publish}'),
            release: runs('gh release create'),
          }),
        ),
        publicationProblems(
          workspace.root,
          PRERELEASE,
          jobsWorkflow({
            plan: runs('node tools/prerelease.ts plan', '', [
              'permissions: {actions: read}',
            ]),
            publish: runs(OVSX, 'publish-prerelease', [
              'permissions: {contents: read, id-token: write}',
            ]),
          }),
        ),
      ],
      [[], []],
    );
  });

  it('fails a publish.yml or prerelease.yml job that publishes outside its environment: ovsx in any form, and vsce publish', () => {
    deepStrictEqual(
      [
        ...publicationProblems(
          workspace.root,
          RELEASE,
          jobsWorkflow({
            byNpx: runs('npx ovsx publish x.vsix'),
            bare: runs('ovsx publish x.vsix', 'publish-prerelease'),
            named: runs(OVSX, '{name: other}'),
            vsce: runs('npx @vscode/vsce publish -p "$TOKEN"'),
          }),
        ),
        ...publicationProblems(
          workspace.root,
          PRERELEASE,
          jobsWorkflow({publish: runs(OVSX, 'publish')}),
        ),
      ],
      [
        `${RELEASE}: job byNpx publishes outside environment publish`,
        `${RELEASE}: job bare publishes outside environment publish`,
        `${RELEASE}: job named publishes outside environment publish`,
        `${RELEASE}: job vsce publishes outside environment publish`,
        `${PRERELEASE}: job publish publishes outside environment publish-prerelease`,
      ],
    );
  });

  it('fails id-token in publish.yml (at the top, in a job, as write-all), in prerelease.yml outside its publishing jobs, and anywhere else', () => {
    const idToken = 'permissions: {id-token: write}';
    deepStrictEqual(
      [
        ...publicationProblems(
          workspace.root,
          RELEASE,
          jobsWorkflow(
            {publish: runs(OVSX, 'publish', [idToken])},
            'permissions: write-all\n',
          ),
        ),
        ...publicationProblems(
          workspace.root,
          PRERELEASE,
          jobsWorkflow(
            {
              plan: runs('node tools/prerelease.ts plan', '', [idToken]),
              build: runs('pnpm build', 'publish-prerelease', [idToken]),
            },
            'permissions: {contents: read, id-token: write}\n',
          ),
        ),
        ...publicationProblems(
          workspace.root,
          '.github/workflows/ci.yml',
          jobsWorkflow({checks: runs('pnpm lint', '', [idToken])}),
        ),
      ],
      [
        `${RELEASE}: its top-level permissions hold id-token, which only prerelease.yml's publishing jobs may`,
        `${RELEASE}: job publish holds id-token, which only prerelease.yml's publishing jobs in publish-prerelease may`,
        `${PRERELEASE}: its top-level permissions hold id-token, which only prerelease.yml's publishing jobs may`,
        `${PRERELEASE}: job plan holds id-token, which only prerelease.yml's publishing jobs in publish-prerelease may`,
        `${PRERELEASE}: job build holds id-token, which only prerelease.yml's publishing jobs in publish-prerelease may`,
        ".github/workflows/ci.yml: job checks holds id-token, which only prerelease.yml's publishing jobs in publish-prerelease may",
      ],
    );
  });

  it('fails another workflow that publishes, and a job whose composite action or called workflow publishes', () => {
    workspace.write(
      '.github/actions/upload/action.yml',
      `runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/upload\n    - run: ${OVSX}\n      shell: bash\n`,
    );
    workspace.write(
      '.github/workflows/called.yml',
      jobsWorkflow({
        upload: runs(OVSX),
        again: ['uses: ./.github/workflows/called.yml'],
      }),
    );
    deepStrictEqual(
      [
        ...publicationProblems(
          workspace.root,
          '.github/workflows/ci.yml',
          jobsWorkflow({checks: runs('npx ovsx publish x.vsix')}),
        ),
        ...publicationProblems(
          workspace.root,
          RELEASE,
          jobsWorkflow({
            hidden: ['steps:', '  - uses: ./.github/actions/upload'],
            called: ['uses: ./.github/workflows/called.yml'],
            missing: ['steps:', '  - uses: ./.github/actions/missing'],
            pinned: ['steps:', `  - uses: actions/checkout@${'0'.repeat(40)}`],
          }),
        ),
      ],
      [
        '.github/workflows/ci.yml: job checks publishes (ovsx or vsce publish), and only publish.yml and prerelease.yml may',
        `${RELEASE}: job hidden publishes outside environment publish`,
        `${RELEASE}: job called publishes outside environment publish`,
      ],
    );
  });

  it("fails secrets.OVSX_PAT outside publish.yml's jobs in publish: in prerelease.yml, a job without the environment, a workflow's env, by index, and in a composite action", () => {
    const token = ['env:', '  OVSX_PAT: ${{ secrets.OVSX_PAT }}'];
    deepStrictEqual(
      [
        ...publicationProblems(
          workspace.root,
          PRERELEASE,
          jobsWorkflow({
            publish: runs(OVSX, 'publish-prerelease', token),
          }),
        ),
        ...publicationProblems(
          workspace.root,
          RELEASE,
          jobsWorkflow(
            {
              release: runs('gh release create', '', [
                'env:',
                "  TOKEN: ${{ secrets['OVSX_PAT'] }}",
              ]),
            },
            'permissions:\n  contents: read\nenv:\n  OVSX_PAT: ${{ secrets . OVSX_PAT }}\n',
          ),
        ),
        ...actionPublicationProblems(
          '.github/actions/upload/action.yml',
          'runs:\n  using: composite\n  steps:\n    - run: echo "${{ secrets.OVSX_PAT }}"\n      shell: bash\n',
        ),
        ...actionPublicationProblems(
          '.github/actions/setup/action.yml',
          'runs:\n  using: composite\n  steps: []\n',
        ),
      ],
      [
        `${PRERELEASE}: job publish reads secrets.OVSX_PAT, which only publish.yml's jobs in publish may`,
        `${RELEASE}: reads secrets.OVSX_PAT outside its jobs, where only publish.yml's publishing jobs may`,
        `${RELEASE}: job release reads secrets.OVSX_PAT, which only publish.yml's jobs in publish may`,
        ".github/actions/upload/action.yml: reads secrets.OVSX_PAT, which only publish.yml's jobs in publish may",
      ],
    );
  });

  it("the repository's publish.yml holds no id-token, and its prerelease.yml holds it on the publish job alone, in publish-prerelease", () => {
    /** Each job of the repository's workflow `file`: its name, its environment and whether it holds id-token. */
    function jobsOf(file: string): Array<[string, string, boolean]> {
      return Object.entries(
        (
          parseYaml(readFileSync(path.join(REPOSITORY_ROOT, file), 'utf8')) as {
            jobs: Record<string, {environment?: string; permissions?: object}>;
          }
        ).jobs,
      ).map(([name, definition]) => [
        name,
        definition.environment ?? 'none',
        Object.hasOwn(definition.permissions ?? {}, 'id-token'),
      ]);
    }
    deepStrictEqual(
      [jobsOf(RELEASE), jobsOf(PRERELEASE)],
      [
        [
          ['publish', 'publish', false],
          ['release', 'none', false],
          ['verify', 'publish', false],
        ],
        [
          ['plan', 'none', false],
          ['refusals', 'none', false],
          ['build', 'none', false],
          ['publish', 'publish-prerelease', true],
        ],
      ],
    );
  });

  it('passes the files a publishing job loads when each has a code owner, and reads no job that holds no credential', () => {
    writeAll({
      '.github/CODEOWNERS':
        '# owners\n\n.github/** @owner\ntools/publish/package.json @owner\ntools/**/*.ts @owner\n',
      'tools/publish/package.json': '{}',
      'tools/publish/node_modules/ovsx/index.js': '',
      'tools/check.ts': "import {one} from './lib/one.ts';\n",
      'tools/lib/one.ts': "import './two.ts';\nexport const one = 1;\n",
      'tools/lib/two.ts': "await import('../check.ts');\n",
    });
    deepStrictEqual(
      codeOwnerProblems(
        workspace.root,
        PRERELEASE,
        jobsWorkflow({
          build: checksOut(undefined, 'node tools/unowned.ts', 'none'),
          publish: checksOut(
            ['tools/publish', 'tools/check.ts', 'tools/lib'],
            'node tools/check.ts --flag',
            'publish-prerelease',
            ['permissions: {id-token: write}'],
          ),
        }),
      ),
      [],
    );
  });

  it("names each file a publishing job loads that no code owner covers: a folder's file, an import at any depth, a script that isn't there, and an action", () => {
    writeAll({
      '.github/CODEOWNERS':
        '.github/workflows/** @owner\ntools/check.ts @owner\n',
      '.github/actions/setup/action.yml':
        'runs:\n  using: composite\n  steps:\n    - uses: ./.github/actions/setup\n',
      'tools/publish/package.json': '{}',
      'tools/publish/node_modules/ovsx/index.js': '',
      'tools/check.ts': "import {one} from './lib/one.ts';\n",
      'tools/lib/one.ts': "import './two.ts';\nexport const one = 1;\n",
      'tools/lib/two.ts': "await import('../check.ts');\n",
    });
    deepStrictEqual(
      codeOwnerProblems(
        workspace.root,
        RELEASE,
        jobsWorkflow({
          publish: [
            ...checksOut(
              ['tools/publish'],
              'node tools/check.ts && node --no-warnings tools/gone.mjs',
              'publish',
            ),
            '  - uses: ./.github/actions/setup',
            '  - uses: ./.github/actions/gone',
            `  - run: ${OVSX}`,
          ],
        }),
      ),
      [
        '.github/actions/gone',
        '.github/actions/setup/action.yml',
        'tools/gone.mjs',
        'tools/lib/one.ts',
        'tools/lib/two.ts',
        'tools/publish/package.json',
      ].map(
        file =>
          `${RELEASE}: job publish loads ${file}, which no line of .github/CODEOWNERS gives an owner`,
      ),
    );
  });

  it('fails a publishing job that checks out the whole repository, through a workflow it calls and beside a checkout of named paths', () => {
    writeAll({
      '.github/CODEOWNERS':
        '.github/workflows/prerelease.yml @owner\n.github/workflows/called.yml @owner\ntools/publish/ @owner\n',
      '.github/workflows/called.yml': jobsWorkflow({
        again: ['uses: ./.github/workflows/called.yml'],
        gone: ['uses: ./.github/workflows/gone.yml'],
        publish: [
          ...checksOut(['tools/publish'], OVSX, 'publish-prerelease'),
          `  - uses: actions/checkout@${'c'.repeat(40)}`,
        ],
      }),
    });
    deepStrictEqual(
      codeOwnerProblems(
        workspace.root,
        PRERELEASE,
        jobsWorkflow({publish: ['uses: ./.github/workflows/called.yml']}),
      ),
      [
        `${PRERELEASE}: job publish checks out the whole repository, which no code owner can cover; name its paths`,
        `${PRERELEASE}: job publish loads .github/workflows/gone.yml, which no line of .github/CODEOWNERS gives an owner`,
      ],
    );
  });

  it('reads the code owners as gitignore does: anchored or at any depth, the wildcards, a folder, a comment, an owner-less line that takes the owner away, and the last match', () => {
    const files = [
      '#draft.md',
      'deep/in/notes.yml',
      'docs/a/b/x1.md',
      'docs/x2.md',
      'docs/xyz.md',
      'lib/a+b.ts',
      'lib/aab.ts',
      'nested/tools/x.ts',
      'other.ts',
      'src/a.ts',
      'src/deep/b.ts',
      'tools/a.ts',
      'tools/generated/g.ts',
      'tools/generated/kept.ts',
    ];
    writeAll({
      '.github/CODEOWNERS': [
        '#draft.md @owner',
        '*.yml @owner',
        'src/*.ts @owner',
        '/tools/ @owner',
        'tools/generated/',
        'tools/generated/kept.ts @owner',
        'docs/**/x?.md @owner',
        '**/a+b.ts @owner',
      ].join('\n'),
      ...Object.fromEntries(files.map(file => [file, ''])),
    });
    deepStrictEqual(
      codeOwnerProblems(
        workspace.root,
        RELEASE,
        jobsWorkflow({
          verify: checksOut(files, 'echo "$TOKEN"', 'publish', [
            'env:',
            '  TOKEN: ${{ secrets.OVSX_PAT }}',
          ]),
        }),
      ).map(problem => / loads (\S+), /.exec(problem)?.[1]),
      [
        '#draft.md',
        'docs/xyz.md',
        'lib/aab.ts',
        'nested/tools/x.ts',
        'other.ts',
        'src/deep/b.ts',
        'tools/generated/g.ts',
      ],
    );
  });

  it('owns nothing when there is no code owners file, the workflow itself included, for a job that holds id-token alone', () => {
    deepStrictEqual(
      codeOwnerProblems(
        workspace.root,
        PRERELEASE,
        jobsWorkflow({
          publish: checksOut(
            ['tools/sign.ts'],
            'node tools/sign.ts',
            'publish-prerelease',
            ['permissions: {id-token: write}'],
          ),
        }),
      ),
      [PRERELEASE, 'tools/sign.ts'].map(
        file =>
          `${PRERELEASE}: job publish loads ${file}, which no line of .github/CODEOWNERS gives an owner`,
      ),
    );
  });

  it("#4883: prerelease.yml's plan, which decides what is published, may check out the whole repository, each script it starts and each module they import has a code owner, and another workflow's plan is not read", () => {
    writeAll({
      '.github/CODEOWNERS':
        '.github/workflows/** @owner\ntools/prerelease.ts @owner\n',
      'tools/prerelease.ts': "import {night} from './night.ts';\n",
      'tools/night.ts': "import type {Red} from './lib/red.ts';\n",
      'tools/lib/red.ts': 'export interface Red {}\n',
    });
    const plan = [
      'steps:',
      `  - uses: actions/checkout@${'c'.repeat(40)}`,
      '  - run: node tools/prerelease.ts plan >> "$GITHUB_OUTPUT"',
    ];
    deepStrictEqual(
      [
        codeOwnerProblems(workspace.root, PRERELEASE, jobsWorkflow({plan})),
        codeOwnerProblems(workspace.root, RELEASE, jobsWorkflow({plan})),
      ],
      [
        ['tools/lib/red.ts', 'tools/night.ts'].map(
          file =>
            `${PRERELEASE}: job plan loads ${file}, which no line of .github/CODEOWNERS gives an owner`,
        ),
        [],
      ],
    );
  });

  it('#4883: prerelease.yml without its plan job is a problem, and another workflow needs no such job', () => {
    const decide = runs('node tools/prerelease.ts plan');
    deepStrictEqual(
      [
        decidingJobProblems(PRERELEASE, jobsWorkflow({decide})),
        decidingJobProblems(PRERELEASE, jobsWorkflow({plan: decide})),
        decidingJobProblems(RELEASE, jobsWorkflow({decide})),
      ],
      [
        [
          `${PRERELEASE}: has no job plan, which decides what its publishing jobs publish, so no check reads what that job loads`,
        ],
        [],
        [],
      ],
    );
  });

  it("the repository's check reads what the publishing jobs load", () => {
    workspace.write(
      PRERELEASE,
      jobsWorkflow({
        publish: checksOut(undefined, OVSX, 'publish-prerelease', [
          'permissions: {id-token: write}',
        ]),
      }),
    );
    deepStrictEqual(
      workflowsTokenProblems(workspace.root).filter(problem =>
        / loads | checks out /.test(problem),
      ),
      [
        `${PRERELEASE}: job publish checks out the whole repository, which no code owner can cover; name its paths`,
        `${PRERELEASE}: job publish loads ${PRERELEASE}, which no line of .github/CODEOWNERS gives an owner`,
      ],
    );
  });
});
