/**
 * @fileoverview check-host-script-scope: the unit suites that run on POSIX clients only, through the three helpers of
 * tools/platform-scope.ts alone. `describeHostScriptRuns` scopes the rows that execute a POSIX shell script,
 * `describePosixClientPaths` the rows over a path a Windows client never reaches, `describePlayedWindowsHost` the rows
 * that play a Windows host under pwsh. It fails when (a) a file uses `describeHostScriptRuns` and imports none of the
 * shell runners below, or uses `describePlayedWindowsHost` and starts no pwsh through node:child_process; (b) a unit
 * test file skips on a
 * Windows client any other way, or keeps a platform fact of its own, beyond the uses listed below with their issue; or
 * (c) the scoped suites differ from tools/host-script-scope.json, which holds each file's count of scoped rows by
 * helper and, for a POSIX client path, its evidence: the unscoped rows that show a Windows client takes another branch
 * (`windowsBranch`), or the Linux CI job that alone runs the tool (`linuxRunnerJob`, `<workflow file>#<job id>`).
 *
 *     node tools/check-host-script-scope.ts
 */

import {existsSync, readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';
import {parse} from 'yaml';
import {
  isMainModule,
  messageOf,
  packageFolders,
  REPOSITORY_ROOT,
  sortedEntries,
} from './repository.ts';

/** The helper whose suites execute a POSIX shell script. */
export const HOST_SCRIPT_HELPER = 'describeHostScriptRuns';

/** The helper whose suites are over a path a Windows client never reaches. */
export const POSIX_PATH_HELPER = 'describePosixClientPaths';

/** The helper whose suites play a Windows host under pwsh on a POSIX client. */
export const PLAYED_HOST_HELPER = 'describePlayedWindowsHost';

/** The helper whose suites run only on a Windows client. */
export const WINDOWS_CLIENT_HELPER = 'describeWindowsClientRuns';

/** The program a played Windows host's suite starts. */
export const PWSH_PROGRAM = 'pwsh';

/** The helpers' own rows, which register suites with nothing to run. */
export const HELPER_ROWS = 'tools/platform-scope.test.ts';

/** The file of the scoped suites, from the repository root. */
export const SCOPE_FILE = 'tools/host-script-scope.json';

/** The folder of the workflows, from the repository root. */
export const WORKFLOW_FOLDER = '.github/workflows';

/**
 * An export that executes a script on a shell: a module, as a repository path or a package specifier, and its name;
 * with no name, any named import of the module.
 */
export interface ShellRunner {
  module: string;
  name?: string;
}

/** The exports that execute a script on a fake host's shell, on this machine's, or as a fake POSIX client. */
export const SHELL_RUNNERS: readonly ShellRunner[] = [
  {module: 'packages/lib-server/test/unit/fake-host.ts', name: 'runScript'},
  {
    module: 'packages/lib-server/test/unit/shell-channel.ts',
    name: 'shellChannel',
  },
  {
    module: 'packages/lib-host/src/testing/local-channel.ts',
    name: 'localChannel',
  },
  {module: 'lib-host/testing/local-channel', name: 'localChannel'},
  {module: 'lib-host/testing/local-processes', name: 'localProcesses'},
  {
    module: 'packages/lib-server/src/testing/local-exec-server.ts',
    name: 'localExecServer',
  },
  {module: 'lib-server/testing/local-exec-server', name: 'localExecServer'},
  {module: 'packages/lib-ssh/src/index.ts', name: 'nodeProcessSpawner'},
  {
    module:
      'packages/remote-containers/test/unit/local-host-channel.fixture.ts',
    name: 'localHostChannel',
  },
  {
    module: 'packages/remote-containers/test/unit/host-exec.fixture.ts',
    name: 'realProcess',
  },
  {module: 'tools/acceptance-clients.ts'},
  {module: 'tools/script-machine.ts'},
];

/** The functions of `node:child_process` that start a program: a runner only through a call that starts a shell. */
export const PROCESS_STARTERS: readonly string[] = [
  'execFile',
  'execFileSync',
  'spawn',
  'spawnSync',
];

/** The programs a call of a process starter names, as a literal, to start a shell. */
export const SHELL_PROGRAMS: readonly string[] = ['sh', '/bin/sh', 'bash'];

/**
 * The product's host scripts that a container or a WSL distro runs with Node.js: a call of a process starter with `process.execPath`
 * is a runner in a file that imports one of them.
 */
export const NODE_HOST_SCRIPTS: ReadonlyArray<Required<ShellRunner>> = [
  {
    module: 'packages/remote-containers/src/relays/relay-host-script.ts',
    name: 'RELAY_HOST_SCRIPT',
  },
  {
    module: 'packages/remote-containers/src/relays/relay-ipc-script.ts',
    name: 'RELAY_IPC_SCRIPT',
  },
  {
    module: 'packages/remote-wsl/src/proxy/relay.ts',
    name: 'RELAY_TEXT',
  },
];

/** A file that skips on a Windows client in another way, the count of its forms, and the issue that keeps them. */
export interface ListedSkip {
  file: string;
  count: number;
  issue: string;
}

/** The skips on a Windows client and the platform facts that are not the helpers' and tools/platform-scope.ts's. */
export const LISTED_SKIPS: readonly ListedSkip[] = [
  {
    file: 'packages/lib-helper/test/unit/askpass-launcher.test.ts',
    count: 4,
    issue: '#6016',
  },
  {
    file: 'packages/lib-helper/test/unit/helper-process.test.ts',
    count: 1,
    issue: '#4125',
  },
  {
    file: 'packages/lib-host/test/unit/process-group.test.ts',
    count: 2,
    issue: '#4125',
  },
  {
    file: 'packages/remote-containers/test/unit/cli-launchers.test.ts',
    count: 1,
    issue: '#4123',
  },
  {
    file: 'packages/remote-ssh/test/unit/confirmation-files.test.ts',
    count: 2,
    issue: '#4124',
  },
  {
    file: 'packages/remote-ssh/test/unit/login-terminal.test.ts',
    count: 1,
    issue: '#4124',
  },
  {file: 'tools/acceptance-downloads.test.ts', count: 1, issue: '#4122'},
  {file: 'tools/acceptance-keys.test.ts', count: 1, issue: '#4495'},
  {file: 'tools/command-runner.test.ts', count: 1, issue: '#4495'},
  {file: 'tools/fetch-cli-archives.test.ts', count: 1, issue: '#4122'},
];

/** What makes a condition one about the client's platform. */
const PLATFORM_PATTERN =
  /process\.platform|\bplatform\(\)|win32|posix|windows/i;

/** What makes a constant a platform fact. */
const PLATFORM_FACT_PATTERN = /process\.platform|\bplatform\(\)/;

/** The names under which mocha declares a suite, a row or a hook. */
const MOCHA_NAMES = new Set([
  'describe',
  'context',
  'suite',
  'it',
  'specify',
  'test',
  'before',
  'beforeEach',
  'after',
  'afterEach',
]);

/** The names of a skipped suite or row. */
const SKIPPED_NAMES = new Set(['xdescribe', 'xcontext', 'xit', 'xspecify']);

/** The names of a row. */
const ROW_NAMES = new Set(['it', 'specify', 'test']);

/** A row whose title is written as a literal, and whether it runs on a Windows client. */
export interface RowTitle {
  title: string;
  onWindows: boolean;
}

/** What one file holds: its scoped rows by helper, whether it imports a shell runner, its other skips and its rows. */
export interface FileScope {
  file: string;
  hostScriptCalls: number;
  hostScriptRows: number;
  posixPathCalls: number;
  posixPathRows: number;
  playedHostCalls: number;
  playedHostRows: number;
  windowsClientCalls: number;
  windowsClientRows: number;
  runnerImported: boolean;
  startsPwsh: boolean;
  platformSkips: string[];
  rowTitles: RowTitle[];
}

/** Every node below `node`, in source order. */
function descendantsOf(node: typescript.Node): typescript.Node[] {
  const found: typescript.Node[] = [];
  function visit(child: typescript.Node): void {
    found.push(child);
    child.forEachChild(visit);
  }
  node.forEachChild(visit);
  return found;
}

/** `node` and the nodes around it, out to its source file. */
function ancestryOf(node: typescript.Node): typescript.Node[] {
  const chain = [node];
  let current = node;
  while (!typescript.isSourceFile(current)) {
    current = current.parent;
    chain.push(current);
  }
  return chain;
}

/** The file's top-level constants, by name, with their declarations. */
function constantsOf(
  source: typescript.SourceFile,
): Map<string, typescript.VariableDeclaration> {
  const constants = new Map<string, typescript.VariableDeclaration>();
  for (const statement of source.statements) {
    if (typescript.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          typescript.isIdentifier(declaration.name) &&
          declaration.initializer !== undefined
        ) {
          constants.set(declaration.name.text, declaration);
        }
      }
    }
  }
  return constants;
}

/** Whether `condition` asks about the client's platform, directly or through one of `constants`. */
function isPlatformTest(
  condition: typescript.Expression,
  source: typescript.SourceFile,
  constants: Map<string, typescript.VariableDeclaration>,
): boolean {
  return (
    PLATFORM_PATTERN.test(condition.getText(source)) ||
    descendantsOf(condition).some(
      node =>
        typescript.isIdentifier(node) &&
        PLATFORM_PATTERN.test(
          constants.get(node.text)?.initializer?.getText(source) ?? '',
        ),
    )
  );
}

/** Whether `node` lies in a branch of an `if` or a conditional whose condition is a platform test. */
function isUnderPlatformTest(
  node: typescript.Node,
  source: typescript.SourceFile,
  constants: Map<string, typescript.VariableDeclaration>,
): boolean {
  const chain = ancestryOf(node);
  return chain.slice(1).some((parent, index) => {
    const child = chain[index];
    if (typescript.isIfStatement(parent)) {
      return (
        child !== parent.expression &&
        isPlatformTest(parent.expression, source, constants)
      );
    }
    return (
      typescript.isConditionalExpression(parent) &&
      child !== parent.condition &&
      isPlatformTest(parent.condition, source, constants)
    );
  });
}

/** The name a mocha call is made under: `it` for `it(…)`, `it.only(…)` and `it.skip(…)`. */
function mochaNameOf(call: typescript.CallExpression): string | undefined {
  const callee = call.expression;
  if (typescript.isIdentifier(callee)) {
    return callee.text;
  }
  if (
    typescript.isPropertyAccessExpression(callee) &&
    typescript.isIdentifier(callee.expression)
  ) {
    return callee.expression.text;
  }
  return undefined;
}

/** Whether the nearest function around `node` is the body of a mocha suite, row or hook. */
function isInMochaBody(node: typescript.Node): boolean {
  const body = ancestryOf(node).slice(1).find(typescript.isFunctionLike);
  return (
    body !== undefined &&
    typescript.isCallExpression(body.parent) &&
    MOCHA_NAMES.has(mochaNameOf(body.parent) ?? '')
  );
}

/** Whether `node` is a call of a row: `it(…)`, `specify(…)` or `test(…)`. */
function isRowCall(node: typescript.Node): node is typescript.CallExpression {
  return (
    typescript.isCallExpression(node) &&
    typescript.isIdentifier(node.expression) &&
    ROW_NAMES.has(node.expression.text)
  );
}

/** Whether `node` is a call of the helper `helper`. */
function isHelperCall(node: typescript.Node, helper: string): boolean {
  return (
    typescript.isCallExpression(node) &&
    typescript.isIdentifier(node.expression) &&
    node.expression.text === helper
  );
}

/** Whether `node` is a suite a Windows client skips: a helper's, a `.skip`'s or an `x` one's. */
function isWindowsSkippedSuite(node: typescript.Node): boolean {
  if (!typescript.isCallExpression(node)) {
    return false;
  }
  const callee = node.expression;
  return (
    isHelperCall(node, HOST_SCRIPT_HELPER) ||
    isHelperCall(node, POSIX_PATH_HELPER) ||
    isHelperCall(node, PLAYED_HOST_HELPER) ||
    (typescript.isIdentifier(callee) && SKIPPED_NAMES.has(callee.text)) ||
    (typescript.isPropertyAccessExpression(callee) &&
      callee.name.text === 'skip')
  );
}

/** The local names under which the import `declaration` of `file` brings in one of `exports`. */
function importedNames(
  file: string,
  declaration: typescript.ImportDeclaration,
  exports: readonly ShellRunner[],
): string[] {
  const specifier = (declaration.moduleSpecifier as typescript.StringLiteral)
    .text;
  const module = specifier.startsWith('.')
    ? path.posix.join(path.posix.dirname(file), specifier)
    : specifier;
  const bindings = declaration.importClause?.namedBindings;
  if (bindings === undefined || !typescript.isNamedImports(bindings)) {
    return [];
  }
  return bindings.elements
    .filter(element =>
      exports.some(
        runner =>
          runner.module === module &&
          (runner.name === undefined ||
            runner.name === (element.propertyName ?? element.name).text),
      ),
    )
    .map(element => element.name.text);
}

/** The program a call names first: a literal's text, `process.execPath`, or undefined for anything else. */
function programOf(call: typescript.CallExpression): string | undefined {
  const program = call.arguments[0];
  if (program !== undefined && typescript.isStringLiteralLike(program)) {
    return program.text;
  }
  return program?.getText() === 'process.execPath'
    ? 'process.execPath'
    : undefined;
}

/** The scope of `file` before its text is read: no helper calls, no rows, no runner and no skips. */
export function emptyScopeOf(file: string): FileScope {
  return {
    file,
    hostScriptCalls: 0,
    hostScriptRows: 0,
    posixPathCalls: 0,
    posixPathRows: 0,
    playedHostCalls: 0,
    playedHostRows: 0,
    windowsClientCalls: 0,
    windowsClientRows: 0,
    runnerImported: false,
    startsPwsh: false,
    platformSkips: [],
    rowTitles: [],
  };
}

/** What the unit test file `file`, a repository path, holds, from its text. */
export function scopeOf(file: string, text: string): FileScope {
  const source = typescript.createSourceFile(
    file,
    text,
    typescript.ScriptTarget.Latest,
    true,
  );
  const constants = constantsOf(source);
  const scope = emptyScopeOf(file);
  function report(node: typescript.Node, form: string): void {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source));
    scope.platformSkips.push(`${file}:${String(line.line + 1)}: ${form}`);
  }
  for (const [name, declaration] of constants) {
    if (
      PLATFORM_FACT_PATTERN.test(declaration.initializer?.getText(source) ?? '')
    ) {
      report(
        declaration,
        `a platform fact of its own, not tools/platform-scope.ts's: ${name}`,
      );
    }
  }
  const starters = new Set<string>();
  let importsHostScript = false;
  const programs: string[] = [];
  for (const node of descendantsOf(source)) {
    if (typescript.isImportDeclaration(node)) {
      if (importedNames(file, node, SHELL_RUNNERS).length > 0) {
        scope.runnerImported = true;
      }
      for (const name of importedNames(
        file,
        node,
        PROCESS_STARTERS.map(name => ({module: 'node:child_process', name})),
      )) {
        starters.add(name);
      }
      importsHostScript ||=
        importedNames(file, node, NODE_HOST_SCRIPTS).length > 0;
    }
    if (
      typescript.isCallExpression(node) &&
      typescript.isIdentifier(node.expression) &&
      starters.has(node.expression.text)
    ) {
      programs.push(programOf(node) ?? '');
    }
    if (isHelperCall(node, HOST_SCRIPT_HELPER)) {
      scope.hostScriptCalls += 1;
      scope.hostScriptRows += descendantsOf(node).filter(isRowCall).length;
    }
    if (isHelperCall(node, POSIX_PATH_HELPER)) {
      scope.posixPathCalls += 1;
      scope.posixPathRows += descendantsOf(node).filter(isRowCall).length;
    }
    if (isHelperCall(node, PLAYED_HOST_HELPER)) {
      scope.playedHostCalls += 1;
      scope.playedHostRows += descendantsOf(node).filter(isRowCall).length;
    }
    if (isHelperCall(node, WINDOWS_CLIENT_HELPER)) {
      scope.windowsClientCalls += 1;
      scope.windowsClientRows += descendantsOf(node).filter(isRowCall).length;
    }
    if (
      isRowCall(node) &&
      node.arguments[0] !== undefined &&
      typescript.isStringLiteralLike(node.arguments[0])
    ) {
      scope.rowTitles.push({
        title: node.arguments[0].text,
        onWindows: !ancestryOf(node).slice(1).some(isWindowsSkippedSuite),
      });
    }
    const skipped =
      (typescript.isPropertyAccessExpression(node) &&
        node.name.text === 'skip') ||
      (typescript.isIdentifier(node) && SKIPPED_NAMES.has(node.text));
    if (skipped && isUnderPlatformTest(node, source, constants)) {
      report(node, `a skip under a platform test: ${node.getText(source)}`);
    }
    if (
      typescript.isReturnStatement(node) &&
      isInMochaBody(node) &&
      isUnderPlatformTest(node, source, constants)
    ) {
      report(node, 'a return under a platform test in a suite, row or hook');
    }
  }
  scope.runnerImported ||= programs.some(
    program =>
      SHELL_PROGRAMS.includes(program) ||
      (importsHostScript && program === 'process.execPath'),
  );
  scope.startsPwsh = programs.includes(PWSH_PROGRAM);
  return scope;
}

/** The evidence that a file's POSIX client paths are none of a Windows client's, with their count of scoped rows. */
export interface PosixPathEntry {
  rows: number;
  windowsBranch?: string[];
  linuxRunnerJob?: string;
}

/**
 * What the scope file holds: the host-script rows of each file, the POSIX client paths of each file, the played
 * Windows host rows of each file, and the Windows client rows of each file.
 */
export interface ExpectedScope {
  rows: Record<string, number>;
  posixClientPaths: Record<string, PosixPathEntry>;
  playedWindowsHosts: Record<string, number>;
  windowsClientRuns: Record<string, number>;
}

/** Whether `value` is an object of `check`-passing values. */
function isRecordOf(
  value: unknown,
  check: (entry: unknown) => boolean,
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(check)
  );
}

/** Whether `value` is a count of scoped rows: a whole number, one or more. */
function isRowCount(value: unknown): boolean {
  return Number.isInteger(value) && (value as number) >= 1;
}

/** Whether `value` is a POSIX path entry with exactly one kind of evidence. */
function isPosixPathEntry(value: unknown): value is PosixPathEntry {
  if (!isRecordOf(value, () => true) || !isRowCount(value.rows)) {
    return false;
  }
  const branch = value.windowsBranch;
  const jobName = value.linuxRunnerJob;
  const branchGiven =
    Array.isArray(branch) &&
    branch.length > 0 &&
    branch.every(title => typeof title === 'string');
  const jobGiven = typeof jobName === 'string' && /^[^#]+#[^#]+$/.test(jobName);
  return (
    Object.keys(value).length === 2 &&
    (branchGiven || jobGiven) &&
    (branch === undefined || branchGiven) &&
    (jobName === undefined || jobGiven)
  );
}

/** The scope file's expectations, from its text; throws when it is not of that shape. */
export function expectedScopeOf(text: string): ExpectedScope {
  const parsed: unknown = JSON.parse(text);
  if (
    !isRecordOf(parsed, () => true) ||
    !isRecordOf(parsed.rows, isRowCount) ||
    !isRecordOf(parsed.posixClientPaths, isPosixPathEntry) ||
    !isRecordOf(parsed.playedWindowsHosts, isRowCount) ||
    !isRecordOf(parsed.windowsClientRuns, isRowCount)
  ) {
    throw new Error(
      `${SCOPE_FILE} holds no "rows" object of counts, "posixClientPaths" object of entries, each a count of one or more with one kind of evidence, "playedWindowsHosts" object of counts and "windowsClientRuns" object of counts`,
    );
  }
  return parsed as unknown as ExpectedScope;
}

/** A job of a workflow, as the check reads it: where it runs and what its steps run. */
export interface WorkflowJob {
  runsOn: string;
  runs: string[];
}

/** The jobs of the workflow `text`, by id. */
export function jobsOf(text: string): Record<string, WorkflowJob> {
  const parsed: unknown = parse(text);
  const jobs = isRecordOf(parsed, () => true) ? parsed.jobs : undefined;
  const found: Record<string, WorkflowJob> = {};
  for (const [jobId, jobValue] of Object.entries(
    isRecordOf(jobs, () => true) ? jobs : {},
  )) {
    const fields = isRecordOf(jobValue, () => true) ? jobValue : {};
    const steps = Array.isArray(fields.steps)
      ? (fields.steps as unknown[])
      : [];
    found[jobId] = {
      runsOn: JSON.stringify(fields['runs-on'] ?? ''),
      runs: steps.flatMap(step =>
        isRecordOf(step, () => true) && typeof step.run === 'string'
          ? [step.run]
          : [],
      ),
    };
  }
  return found;
}

/** Whether a job runs on Linux CI runners alone. */
function onLinuxRunners(workflowJob: WorkflowJob): boolean {
  return (
    workflowJob.runsOn.includes('ubuntu-') &&
    !/windows|macos/i.test(workflowJob.runsOn)
  );
}

/** The tool a tools/ row file tests: `tools/start-display` for `tools/start-display.test.ts`. */
function toolOf(file: string): string {
  return file.replace(/\.test\.ts$/, '');
}

/** The problems of the POSIX path entry `entry` of `file` against the rows and the workflows' jobs. */
function evidenceProblemsOf(
  file: string,
  entry: PosixPathEntry,
  rowTitles: readonly RowTitle[],
  workflows: Readonly<Record<string, Record<string, WorkflowJob>>>,
): string[] {
  const problems: string[] = [];
  for (const title of entry.windowsBranch ?? []) {
    const rows = rowTitles.filter(rowTitle => rowTitle.title === title);
    if (rows.length === 0) {
      problems.push(`${file}: no row "${title}" shows the Windows branch`);
    } else if (!rows.some(rowTitle => rowTitle.onWindows)) {
      problems.push(
        `${file}: the row "${title}" shows the Windows branch, and a Windows client skips it`,
      );
    }
  }
  if (entry.linuxRunnerJob !== undefined) {
    const [workflow = '', jobId = ''] = entry.linuxRunnerJob.split('#');
    const namedJob = workflows[workflow]?.[jobId];
    const tool = toolOf(file);
    if (namedJob === undefined) {
      problems.push(`${file}: no job ${entry.linuxRunnerJob}`);
    } else if (
      !onLinuxRunners(namedJob) ||
      !namedJob.runs.some(command => command.includes(tool))
    ) {
      problems.push(
        `${file}: the job ${entry.linuxRunnerJob} does not run ${tool} on Linux runners alone`,
      );
    }
    for (const [name, jobs] of Object.entries(workflows)) {
      for (const [other, otherJob] of Object.entries(jobs)) {
        if (
          otherJob.runs.some(command => command.includes(tool)) &&
          !onLinuxRunners(otherJob)
        ) {
          problems.push(
            `${file}: ${tool} also runs in ${name}#${other}, which is not on Linux runners alone`,
          );
        }
      }
    }
  }
  return problems;
}

/** A problem for each file whose count of `kind` rows in `found` differs from the scope file's `expected` one. */
function countProblemsOf(
  found: Readonly<Record<string, number>>,
  expected: Readonly<Record<string, number>>,
  kind: string,
): string[] {
  return [...new Set([...Object.keys(found), ...Object.keys(expected)])]
    .filter(file => found[file] !== expected[file])
    .map(
      file =>
        `${file}: ${String(found[file] ?? 0)} ${kind} rows, and ${SCOPE_FILE} says ${String(expected[file] ?? 0)}`,
    );
}

/**
 * The problems of `scopes` against the scope file's `expected`, the listed skips `listed` and the jobs of `workflows`,
 * by workflow file.
 */
export function problemsOf(
  scopes: readonly FileScope[],
  expected: ExpectedScope,
  listed: readonly ListedSkip[],
  workflows: Readonly<Record<string, Record<string, WorkflowJob>>>,
): string[] {
  const problems: string[] = [];
  const hostRows: Record<string, number> = {};
  const pathRows: Record<string, number> = {};
  const playedRows: Record<string, number> = {};
  const clientRows: Record<string, number> = {};
  const rowTitles = scopes.flatMap(scope => scope.rowTitles);
  for (const scope of scopes.filter(each => each.file !== HELPER_ROWS)) {
    if (scope.hostScriptCalls > 0) {
      hostRows[scope.file] = scope.hostScriptRows;
      if (!scope.runnerImported) {
        problems.push(
          `${scope.file}: uses ${HOST_SCRIPT_HELPER} but imports no shell runner (${SHELL_RUNNERS.map(runner => runner.name ?? runner.module).join(', ')}) and starts no shell (${SHELL_PROGRAMS.join(', ')}) through node:child_process, nor a host script of the product (${NODE_HOST_SCRIPTS.map(script => script.name).join(', ')}) through process.execPath`,
        );
      }
    }
    if (scope.posixPathCalls > 0) {
      pathRows[scope.file] = scope.posixPathRows;
    }
    if (scope.playedHostCalls > 0) {
      playedRows[scope.file] = scope.playedHostRows;
      if (!scope.startsPwsh) {
        problems.push(
          `${scope.file}: uses ${PLAYED_HOST_HELPER} but starts no ${PWSH_PROGRAM} through node:child_process`,
        );
      }
    }
    if (scope.windowsClientCalls > 0) {
      clientRows[scope.file] = scope.windowsClientRows;
    }
  }
  const skipsOf = new Map(
    scopes.map(scope => [scope.file, scope.platformSkips]),
  );
  for (const file of new Set([
    ...scopes
      .filter(scope => scope.platformSkips.length > 0)
      .map(scope => scope.file),
    ...listed.map(entry => entry.file),
  ])) {
    const found = skipsOf.get(file) ?? [];
    const allowed = listed.find(entry => entry.file === file)?.count ?? 0;
    if (found.length > allowed) {
      problems.push(
        ...found.map(
          skip =>
            `${skip}; a row skips on Windows through tools/platform-scope.ts alone (this file is listed with ${String(allowed)})`,
        ),
      );
    } else if (found.length < allowed) {
      problems.push(
        `${file}: listed with ${String(allowed)} skips on Windows, and holds ${String(found.length)}`,
      );
    }
  }
  problems.push(...countProblemsOf(hostRows, expected.rows, 'host-script'));
  for (const file of new Set([
    ...Object.keys(pathRows),
    ...Object.keys(expected.posixClientPaths),
  ])) {
    const entry = expected.posixClientPaths[file];
    if (pathRows[file] !== entry?.rows) {
      problems.push(
        `${file}: ${String(pathRows[file] ?? 0)} POSIX client path rows, and ${SCOPE_FILE} says ${String(entry?.rows ?? 0)}`,
      );
    }
    if (entry !== undefined) {
      problems.push(...evidenceProblemsOf(file, entry, rowTitles, workflows));
    }
  }
  problems.push(
    ...countProblemsOf(
      playedRows,
      expected.playedWindowsHosts,
      'played Windows host',
    ),
    ...countProblemsOf(
      clientRows,
      expected.windowsClientRuns,
      'Windows client',
    ),
  );
  return problems.sort();
}

/** The repository paths of the unit test files under `root`: every module under a package's test/unit, and the tools' rows. */
export function unitTestFiles(root: string): string[] {
  const files: string[] = [];
  function walk(folder: string, accept: (name: string) => boolean): void {
    for (const entry of sortedEntries(path.join(root, folder))) {
      const child = path.posix.join(folder, entry.name);
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        walk(child, accept);
      } else if (entry.isFile() && accept(entry.name)) {
        files.push(child);
      }
    }
  }
  for (const folder of packageFolders(root)) {
    const unit = path.posix.join('packages', folder, 'test', 'unit');
    if (existsSync(path.join(root, unit))) {
      walk(unit, name => name.endsWith('.ts'));
    }
  }
  walk('tools', name => name.endsWith('.test.ts'));
  return files;
}

/** The jobs of every workflow under `root`, by the workflow's repository path. */
export function workflowsUnder(
  root: string,
): Record<string, Record<string, WorkflowJob>> {
  const folder = path.join(root, WORKFLOW_FOLDER);
  const workflows: Record<string, Record<string, WorkflowJob>> = {};
  if (existsSync(folder)) {
    for (const name of readdirSync(folder).sort()) {
      if (/\.ya?ml$/.test(name)) {
        workflows[path.posix.join(WORKFLOW_FOLDER, name)] = jobsOf(
          readFileSync(path.join(folder, name), 'utf8'),
        );
      }
    }
  }
  return workflows;
}

/** The sum of the counts of `counts`. */
function totalOf(counts: Readonly<Record<string, number>>): number {
  return Object.values(counts).reduce((rows, count) => rows + count, 0);
}

/** Where the check writes: its problems, and the totals of scoped rows. */
export interface ScopeOutput {
  problem: (line: string) => void;
  summary: (line: string) => void;
}

/**
 * Checks the repository at `root` against the skips `listed`, writes the problems and the totals to `output`, and gives
 * the exit code.
 */
export function reportScope(
  root: string,
  output: ScopeOutput,
  listed: readonly ListedSkip[] = LISTED_SKIPS,
): number {
  try {
    const scopes = unitTestFiles(root).map(file =>
      scopeOf(file, readFileSync(path.join(root, file), 'utf8')),
    );
    const expected = expectedScopeOf(
      readFileSync(path.join(root, SCOPE_FILE), 'utf8'),
    );
    const problems = problemsOf(scopes, expected, listed, workflowsUnder(root));
    for (const problem of problems) {
      output.problem(problem);
    }
    const hostRows = totalOf(expected.rows);
    const pathRows = Object.values(expected.posixClientPaths).reduce(
      (rows, entry) => rows + entry.rows,
      0,
    );
    const playedRows = totalOf(expected.playedWindowsHosts);
    const clientRows = totalOf(expected.windowsClientRuns);
    output.summary(
      `host-script scope: ${String(hostRows)} host-script rows in ${String(Object.keys(expected.rows).length)} files, ${String(pathRows)} POSIX client path rows in ${String(Object.keys(expected.posixClientPaths).length)} files, ${String(playedRows)} played Windows host rows in ${String(Object.keys(expected.playedWindowsHosts).length)} files, ${String(clientRows)} Windows client rows in ${String(Object.keys(expected.windowsClientRuns).length)} files`,
    );
    return problems.length === 0 ? 0 : 1;
  } catch (caught) {
    output.problem(`check-host-script-scope: ${messageOf(caught)}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = reportScope(REPOSITORY_ROOT, {
    problem: console.error.bind(console),
    summary: console.log.bind(console),
  });
}
