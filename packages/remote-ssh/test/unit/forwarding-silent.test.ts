import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';
import type * as vscode from 'vscode';
import type * as WindowForwarding from '../../src/surfaces/window-forwarding.ts';

const SOURCE = path.join(import.meta.dirname, '..', '..', 'src');

/** The modules of the feature's client side that make no call to the editor. */
const PLAIN_MODULES = [
  'environment/agent-link.ts',
  'environment/forwarding.ts',
  'pipeline/forwarding-step.ts',
];

/** One import or re-export of a module: what it names and whether it is erased at build. */
interface ModuleReference {
  specifier: string;
  typeOnly: boolean;
}

/** The modules a source file imports or re-exports from, read from its syntax and not from its words. */
function referencesOf(relative: string): ModuleReference[] {
  const file = path.join(SOURCE, relative);
  const tree = typescript.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    typescript.ScriptTarget.Latest,
    true,
  );
  const found: ModuleReference[] = [];
  for (const statement of tree.statements) {
    if (
      typescript.isImportDeclaration(statement) &&
      typescript.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push({
        specifier: statement.moduleSpecifier.text,
        typeOnly:
          statement.importClause?.phaseModifier ===
          typescript.SyntaxKind.TypeKeyword,
      });
    } else if (
      typescript.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      typescript.isStringLiteral(statement.moduleSpecifier)
    ) {
      found.push({
        specifier: statement.moduleSpecifier.text,
        typeOnly: statement.isTypeOnly,
      });
    }
  }
  return found;
}

/** Whether a module specifier names the editor, `editor-surfaces.ts` or a module of `surfaces/`. */
function reachesEditor(specifier: string): boolean {
  return (
    specifier === 'vscode' ||
    path.basename(specifier, '.ts') === 'editor-surfaces' ||
    specifier.split('/').includes('surfaces')
  );
}

/** The ports of the window's side of the forwarding, loaded when a row needs them: a row that reads the imports must run even where loading them fails. */
async function windowForwarding(): Promise<typeof WindowForwarding> {
  return import('../../src/surfaces/window-forwarding.ts');
}

/** A value that records the name of each property read from it. */
function recording<Value extends object>(value: Value, reads: string[]): Value {
  return new Proxy(value, {
    get: (target, name, receiver) => {
      reads.push(String(name));
      return Reflect.get(target, name, receiver) as unknown;
    },
    defineProperty: (target, name, descriptor) => {
      reads.push(`write ${String(name)}`);
      return Reflect.defineProperty(target, name, descriptor);
    },
  });
}

describe('the forwarding makes no call of its own to the editor (F-2311 AC-7, by convergence)', () => {
  it('F-2311 AC-7 (c99-silent-imports): the modules of the agent link, the forwarding plans and the forwarding step import nothing from vscode, editor-surfaces.ts or surfaces/', () => {
    deepStrictEqual(
      PLAIN_MODULES.map(relative => [
        relative,
        referencesOf(relative)
          .map(reference => reference.specifier)
          .filter(reachesEditor),
      ]),
      PLAIN_MODULES.map(relative => [relative, []]),
    );
  });

  it('F-2311 AC-7 (c99-silent-types): surfaces/window-forwarding.ts imports vscode only as a type', () => {
    deepStrictEqual(
      referencesOf('surfaces/window-forwarding.ts').filter(
        reference => reference.specifier === 'vscode' && !reference.typeOnly,
      ),
      [],
    );
  });

  it('F-2311 AC-7 (c99-silent-terminals): the link terminal is hidden, and the editor’s window is asked for nothing but a terminal and its close', async () => {
    const reads: string[] = [];
    const created: vscode.TerminalOptions[] = [];
    const closeListeners: Array<(closed: unknown) => void> = [];
    const editor = {
      window: recording(
        {
          onDidCloseTerminal: (listener: (closed: unknown) => void) => {
            closeListeners.push(listener);
            return {dispose: () => undefined};
          },
          createTerminal: (options: vscode.TerminalOptions) => {
            created.push(options);
            return {dispose: () => undefined};
          },
        },
        reads,
      ),
    } as unknown as Pick<typeof vscode, 'window'>;
    const {linkTerminalsOf} = await windowForwarding();
    const running = linkTerminalsOf(editor).runProgram('link', '/bin/sh', []);
    for (const listener of closeListeners) {
      listener(undefined);
    }
    void running;
    deepStrictEqual(
      [
        created.map(options => options.hideFromUser),
        [...new Set(reads)].sort(),
      ],
      [[true], ['createTerminal', 'onDidCloseTerminal']],
    );
  });

  it('F-2311 AC-7 (c99-silent-environment): the window’s terminal variables are written to the collection and nothing else is done', async () => {
    const touched: string[] = [];
    const collection = recording(
      {
        persistent: true,
        clear: () => undefined,
        replace: () => undefined,
      },
      touched,
    );
    const {terminalEnvironmentOf} = await windowForwarding();
    terminalEnvironmentOf(collection)({SSH_AUTH_SOCK: '/tmp/link'});
    deepStrictEqual(touched, ['write persistent', 'clear', 'replace']);
  });
});
