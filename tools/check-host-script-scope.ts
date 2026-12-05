/**
 * @fileoverview check-host-script-scope: the unit suites whose rows execute a script meant for the remote host, which
 * run on POSIX clients only, through `describeHostScriptRuns` alone (tools/host-script-runs.ts). It fails when
 * (a) a file uses the helper and imports none of the shell runners below, (b) a unit test file skips on a Windows
 * client any other way, beyond the uses listed below with their issue, or (c) the scoped suites differ from
 * tools/host-script-scope.json, which holds each file's count of scoped rows.
 *
 *     node tools/check-host-script-scope.ts
 */

import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';
import {
  isMainModule,
  messageOf,
  packageFolders,
  REPOSITORY_ROOT,
  sortedEntries,
} from './repository.ts';

/** The helper whose suites run on POSIX clients only. */
export const HELPER_NAME = 'describeHostScriptRuns';

/** The helper's own rows, which register suites with no shell to run. */
export const HELPER_ROWS = 'tools/host-script-runs.test.ts';

/** The file of the scoped suites' row counts, from the repository root. */
export const SCOPE_FILE = 'tools/host-script-scope.json';

/** An export that executes a script on a shell: a module, as a repository path or a package specifier, and its name. */
export interface ShellRunner {
  module: string;
  name: string;
}

/** The exports that execute a script on a fake host's shell or on this machine's. */
export const SHELL_RUNNERS: readonly ShellRunner[] = [
  {module: 'packages/lib-server/test/unit/fake-host.ts', name: 'runScript'},
  {
    module: 'packages/lib-server/test/unit/shell-channel.ts',
    name: 'shellChannel',
  },
  {module: 'lib-host', name: 'localChannel'},
  {module: 'lib-host/testing/local-processes', name: 'localProcesses'},
  {
    module: 'packages/lib-server/src/testing/local-exec-server.ts',
    name: 'localExecServer',
  },
  {module: 'lib-server/testing/local-exec-server', name: 'localExecServer'},
  {module: 'packages/lib-ssh/src/index.ts', name: 'nodeProcessSpawner'},
  {module: 'node:child_process', name: 'execFile'},
  {module: 'node:child_process', name: 'execFileSync'},
  {module: 'node:child_process', name: 'spawn'},
];

/** A file that skips on a Windows client in another way, the count of its forms, and the issue that keeps them. */
export interface ListedSkip {
  file: string;
  count: number;
  issue: string;
}

/** The skips on a Windows client that are not the helper. */
export const LISTED_SKIPS: readonly ListedSkip[] = [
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
    file: 'packages/remote-containers/test/unit/cli-preload.test.ts',
    count: 3,
    issue: '#4123',
  },
  {
    file: 'packages/remote-ssh/test/unit/confirmation-files.test.ts',
    count: 1,
    issue: '#4124',
  },
  {
    file: 'packages/remote-ssh/test/unit/login-terminal.test.ts',
    count: 1,
    issue: '#4124',
  },
  {file: 'tools/acceptance-downloads.test.ts', count: 1, issue: '#4122'},
  {file: 'tools/fetch-cli-archives.test.ts', count: 1, issue: '#4122'},
];

/** What makes a condition one about the client's platform. */
const PLATFORM_PATTERN =
  /process\.platform|\bplatform\(\)|win32|posix|windows/i;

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

/** What one file holds: its scoped rows, whether it imports a shell runner, and its other skips on Windows. */
export interface FileScope {
  file: string;
  helperCalls: number;
  scopedRows: number;
  runnerImported: boolean;
  platformSkips: string[];
}

/** The file's top-level constants, by name, with their initializers' text. */
function constantsOf(source: typescript.SourceFile): Map<string, string> {
  const constants = new Map<string, string>();
  for (const statement of source.statements) {
    if (typescript.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (
          typescript.isIdentifier(declaration.name) &&
          declaration.initializer !== undefined
        ) {
          constants.set(
            declaration.name.text,
            declaration.initializer.getText(source),
          );
        }
      }
    }
  }
  return constants;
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

/** Whether `condition` asks about the client's platform, directly or through one of `constants`. */
function isPlatformTest(
  condition: typescript.Expression,
  source: typescript.SourceFile,
  constants: Map<string, string>,
): boolean {
  return (
    PLATFORM_PATTERN.test(condition.getText(source)) ||
    descendantsOf(condition).some(
      node =>
        typescript.isIdentifier(node) &&
        PLATFORM_PATTERN.test(constants.get(node.text) ?? ''),
    )
  );
}

/** Whether `node` lies in a branch of an `if` or a conditional whose condition is a platform test. */
function isUnderPlatformTest(
  node: typescript.Node,
  source: typescript.SourceFile,
  constants: Map<string, string>,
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

/** The rows declared under `node`. */
function rowsUnder(node: typescript.Node): number {
  return descendantsOf(node).filter(
    child =>
      typescript.isCallExpression(child) &&
      typescript.isIdentifier(child.expression) &&
      ROW_NAMES.has(child.expression.text),
  ).length;
}

/** Whether the import `declaration` of `file` brings in one of the shell runners. */
function importsRunner(
  file: string,
  declaration: typescript.ImportDeclaration,
): boolean {
  const specifier = (declaration.moduleSpecifier as typescript.StringLiteral)
    .text;
  const module = specifier.startsWith('.')
    ? path.posix.join(path.posix.dirname(file), specifier)
    : specifier;
  const bindings = declaration.importClause?.namedBindings;
  if (bindings === undefined || !typescript.isNamedImports(bindings)) {
    return false;
  }
  return bindings.elements.some(element =>
    SHELL_RUNNERS.some(
      runner =>
        runner.module === module &&
        runner.name === (element.propertyName ?? element.name).text,
    ),
  );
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
  const scope: FileScope = {
    file,
    helperCalls: 0,
    scopedRows: 0,
    runnerImported: false,
    platformSkips: [],
  };
  function report(node: typescript.Node, form: string): void {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source));
    scope.platformSkips.push(`${file}:${String(line.line + 1)}: ${form}`);
  }
  for (const node of descendantsOf(source)) {
    if (typescript.isImportDeclaration(node) && importsRunner(file, node)) {
      scope.runnerImported = true;
    }
    if (
      typescript.isCallExpression(node) &&
      typescript.isIdentifier(node.expression) &&
      node.expression.text === HELPER_NAME
    ) {
      scope.helperCalls += 1;
      scope.scopedRows += rowsUnder(node);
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
  return scope;
}

/** The problems of `scopes` against the expected row counts `expected` and the listed skips `listed`. */
export function problemsOf(
  scopes: readonly FileScope[],
  expected: Readonly<Record<string, number>>,
  listed: readonly ListedSkip[],
): string[] {
  const problems: string[] = [];
  const actual: Record<string, number> = {};
  for (const scope of scopes) {
    if (scope.helperCalls > 0 && scope.file !== HELPER_ROWS) {
      actual[scope.file] = scope.scopedRows;
      if (!scope.runnerImported) {
        problems.push(
          `${scope.file}: uses ${HELPER_NAME} but imports no shell runner (${SHELL_RUNNERS.map(runner => runner.name).join(', ')})`,
        );
      }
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
            `${skip}; a row skips on Windows through ${HELPER_NAME} alone (this file is listed with ${String(allowed)})`,
        ),
      );
    } else if (found.length < allowed) {
      problems.push(
        `${file}: listed with ${String(allowed)} skips on Windows, and holds ${String(found.length)}`,
      );
    }
  }
  for (const file of new Set([
    ...Object.keys(actual),
    ...Object.keys(expected),
  ])) {
    if (actual[file] !== expected[file]) {
      problems.push(
        `${file}: ${String(actual[file] ?? 0)} scoped rows, and ${SCOPE_FILE} says ${String(expected[file] ?? 0)}`,
      );
    }
  }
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

/** The scoped rows of each file, as `SCOPE_FILE` holds them. */
export function expectedRowsOf(text: string): Record<string, number> {
  const parsed: unknown = JSON.parse(text);
  const rows =
    typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>).rows
      : undefined;
  if (
    typeof rows !== 'object' ||
    rows === null ||
    !Object.values(rows).every(count => Number.isInteger(count))
  ) {
    throw new Error(`${SCOPE_FILE} holds no "rows" object of counts`);
  }
  return rows as Record<string, number>;
}

/** Where the check writes: its problems, and the total of scoped rows. */
export interface ScopeOutput {
  problem: (line: string) => void;
  summary: (line: string) => void;
}

/**
 * Checks the repository at `root` against the skips `listed`, writes the problems and the total to `output`, and gives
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
    const expected = expectedRowsOf(
      readFileSync(path.join(root, SCOPE_FILE), 'utf8'),
    );
    const problems = problemsOf(scopes, expected, listed);
    for (const problem of problems) {
      output.problem(problem);
    }
    const total = Object.values(expected).reduce(
      (rows, count) => rows + count,
      0,
    );
    output.summary(
      `host-script scope: ${String(total)} scoped rows in ${String(Object.keys(expected).length)} files`,
    );
    return problems.length === 0 ? 0 : 1;
  } catch (caught) {
    output.problem(`check-host-script-scope: ${messageOf(caught)}`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = reportScope(REPOSITORY_ROOT, {
    problem: line => {
      console.error(line);
    },
    summary: line => {
      console.log(line);
    },
  });
}
