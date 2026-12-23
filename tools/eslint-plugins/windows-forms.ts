/**
 * @fileoverview ESLint rules for the forms of a test that a Windows or macOS run shows and a Linux run hides: the
 * client's path module used on a path of the engine's side, a program spawned that is a script on Windows, a dialog's
 * buttons asserted in one order, and a path of a Windows drive or of a Linux system folder written into the test. A
 * line that is right in spite of its form says why in a `windows-form:` comment on its line or the line above; a
 * comment with no reason is itself reported.
 */

import type {Rule} from 'eslint';

/** The comment that excuses a line, and the shortest reason it takes. */
const EXCEPTION = /^\s*windows-form:\s*(.*)$/u;
const SHORTEST_REASON = 10;

/** A node reduced to the fields these rules read. */
interface Node {
  type: string;
  value?: unknown;
  name?: string;
  raw?: string;
  loc?: {start: {line: number}};
  callee?: Node;
  object?: Node;
  property?: Node;
  arguments?: Node[];
  elements?: Array<Node | null>;
  properties?: Node[];
  key?: Node;
  quasis?: Array<{value: {cooked?: string | null}}>;
  parent?: Node;
}

/** The text of a literal or of the first quasi of a template, when `node` is one. */
function textOf(node: Node | null | undefined): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  if (node?.type === 'TemplateLiteral') {
    return node.quasis?.[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

const STATEMENT_LIKE = new Set([
  'Property',
  'VariableDeclaration',
  'ExpressionStatement',
  'ReturnStatement',
]);

/** Whether the line of `node` or the one above holds a `windows-form:` comment with a reason. */
function excused(context: Rule.RuleContext, node: Node): boolean {
  const lines = new Set<number>();
  // The node's own line and the first line of the property or statement that holds it, which a long value may leave.
  for (
    let current: Node | undefined = node;
    current !== undefined;
    current = current.parent
  ) {
    lines.add(current.loc?.start.line ?? 0);
    if (STATEMENT_LIKE.has(current.type)) {
      break;
    }
  }
  return context.sourceCode.getAllComments().some(comment => {
    const reason = EXCEPTION.exec(comment.value)?.[1] ?? '';
    const end = comment.loc?.end.line ?? -1;
    return (
      reason.length >= SHORTEST_REASON &&
      [...lines].some(line => end === line || end === line - 1)
    );
  });
}

/** Reports `node` with `messageId` unless a reason excuses its line. */
function report(
  context: Rule.RuleContext,
  node: Node,
  messageId: string,
  data: Record<string, string> = {},
): void {
  if (!excused(context, node)) {
    context.report({node: node as never, messageId, data});
  }
}

const PATH_FUNCTIONS = new Set([
  'join',
  'resolve',
  'basename',
  'dirname',
  'relative',
  'extname',
  'normalize',
  'isAbsolute',
  'parse',
  'format',
]);
const ENGINE_SIDE = /^\/(workspaces|home|usr|var|opt|etc|root|mnt|bin)(\/|$)/u;

const clientPath: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'The client path module is not used on an engine path.',
    },
    schema: [],
    messages: {
      engine:
        "`path.{{name}}` is the client's path module and reads '{{text}}' by the client's rules; a path of a container or a host is read with `path.posix`.",
    },
  },
  create(context) {
    return {
      CallExpression(entry) {
        const node = entry as unknown as Node;
        const {callee} = node;
        if (
          callee?.type !== 'MemberExpression' ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'path' ||
          !PATH_FUNCTIONS.has(callee.property?.name ?? '')
        ) {
          return;
        }
        const engine = (node.arguments ?? [])
          .map(textOf)
          .find(text => text !== undefined && ENGINE_SIDE.test(text));
        if (engine !== undefined) {
          report(context, node, 'engine', {
            name: callee.property?.name ?? '',
            text: engine,
          });
        }
      },
    };
  },
};

const SPAWNERS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync']);
const SCRIPT_PROGRAMS = new Set([
  'npm',
  'npx',
  'pnpm',
  'yarn',
  'code',
  'code-insiders',
  'codium',
  'codium-insiders',
]);

const commandScript: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'A program that is a .cmd script on Windows is spawned with a shell.',
    },
    schema: [],
    messages: {
      script:
        '`{{program}}` is a `.cmd` script on Windows, which `{{spawner}}` does not start without `shell: true` or the `.cmd` name.',
    },
  },
  create(context) {
    return {
      CallExpression(entry) {
        const node = entry as unknown as Node;
        const {callee} = node;
        const name =
          callee?.type === 'MemberExpression'
            ? callee.property?.name
            : callee?.name;
        const [program, ...rest] = node.arguments ?? [];
        const text = textOf(program);
        if (
          name === undefined ||
          !SPAWNERS.has(name) ||
          text === undefined ||
          !SCRIPT_PROGRAMS.has(text)
        ) {
          return;
        }
        const withShell = rest.some(
          each =>
            each.type === 'ObjectExpression' &&
            (each.properties ?? []).some(
              property => property.key?.name === 'shell',
            ),
        );
        if (!withShell) {
          report(context, node, 'script', {program: text, spawner: name});
        }
      },
    };
  },
};

const BUTTONS = new Set([
  'Cancel',
  'OK',
  'Retry',
  'Reload Window',
  'Close Remote',
  'More Actions...',
  'Got It',
  'Remove',
  'Yes',
  'No',
  'Allow',
  'Don’t Allow',
]);
const ASSERTIONS = new Set([
  'deepEqual',
  'deepStrictEqual',
  'equal',
  'strictEqual',
]);
const ORDERING = new Set(['sort', 'toSorted']);

/**
 * `node` and every node under it.
 * @yields {Node} each node, `node` first.
 */
function* nodesUnder(node: Node): Generator<Node> {
  yield node;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') {
      continue;
    }
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child !== null && typeof child === 'object' && 'type' in child) {
        yield* nodesUnder(child as Node);
      }
    }
  }
}

/** Whether a method named in `names` is called in `node` or under it, to see whether an assertion sorts what it compares. */
function callsIn(node: Node, names: Set<string>): boolean {
  return [...nodesUnder(node)].some(
    current =>
      current.type === 'CallExpression' &&
      current.callee?.type === 'MemberExpression' &&
      names.has(current.callee.property?.name ?? ''),
  );
}

/** The helpers that say how a button list is ordered: `coreButtons` for a dialog read from the window, `recordedButtons` for a record line. */
const BUTTON_HELPERS = new Set(['coreButtons', 'recordedButtons']);

/** Whether the array is the argument of a helper that says whose order its buttons are in. */
function isPlatformOrdered(array: Node): boolean {
  const call = array.parent;
  return (
    call?.type === 'CallExpression' &&
    BUTTON_HELPERS.has(call.callee?.name ?? '') &&
    call.arguments?.[0] === array
  );
}

const buttonOrder: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'A dialog assertion does not fix the order of its buttons.',
    },
    schema: [],
    messages: {
      order:
        "Buttons are listed in one order here, which the operating system decides: use coreButtons for a core dialog read in order from the window, recordedButtons for a failureDialog or notice record line, sort what is read and what is expected (.toSorted() on the expected list), or give a windows-form reason where the order is the extension's own on every platform, as a notification's actions.",
    },
  },
  create(context) {
    return {
      CallExpression(entry) {
        const node = entry as unknown as Node;
        const name =
          node.callee?.type === 'MemberExpression'
            ? node.callee.property?.name
            : node.callee?.name;
        if (
          name === undefined ||
          !ASSERTIONS.has(name) ||
          callsIn(node, ORDERING)
        ) {
          return;
        }
        for (const argument of node.arguments ?? []) {
          for (const current of nodesUnder(argument)) {
            if (
              current.type !== 'ArrayExpression' ||
              isPlatformOrdered(current)
            ) {
              continue;
            }
            const texts = (current.elements ?? []).map(textOf);
            if (
              texts.length >= 2 &&
              texts.every(text => text !== undefined && BUTTONS.has(text))
            ) {
              report(context, current, 'order');
            }
          }
        }
      },
    };
  },
};

const DRIVE = /^[A-Za-z]:[\\/]/u;
const SYSTEM_FOLDER = /^\/(usr|bin|sbin|opt|etc)\//u;
const HOST_CALLS = new Set([
  'spawn',
  'spawnSync',
  'execFile',
  'execFileSync',
  'readFileSync',
  'writeFileSync',
  'existsSync',
  'statSync',
  'readdirSync',
  'mkdirSync',
  'accessSync',
  'copyFileSync',
  'rmSync',
]);

const hostPath: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'No Windows drive letter and no Linux system path is written into a test for the client.',
    },
    schema: [],
    messages: {
      drive:
        "'{{text}}' is a path of a Windows drive: build it from the host's own folders, or say why it is right as it is.",
      system:
        "'{{text}}' is a Linux system path handed to the client's own file or process call, which another operating system does not have.",
    },
  },
  create(context) {
    return {
      Literal(entry) {
        const node = entry as unknown as Node;
        const text = textOf(node);
        const parent = node.parent;
        if (text === undefined || parent?.type === 'ImportDeclaration') {
          return;
        }
        // A test's title is prose.
        const callee =
          parent?.type === 'CallExpression' ? parent.callee : undefined;
        if (
          parent?.type === 'CallExpression' &&
          parent.arguments?.[0] === node &&
          ['it', 'describe', 'test'].includes(
            callee?.name ?? callee?.object?.name ?? '',
          )
        ) {
          return;
        }
        if (DRIVE.test(text)) {
          report(context, node, 'drive', {text});
        } else if (
          SYSTEM_FOLDER.test(text) &&
          parent?.type === 'CallExpression' &&
          HOST_CALLS.has(
            (callee?.type === 'MemberExpression'
              ? callee.property?.name
              : callee?.name) ?? '',
          )
        ) {
          report(context, node, 'system', {text});
        }
      },
    };
  },
};

const exceptionReason: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {description: 'A `windows-form:` exception names its reason.'},
    schema: [],
    messages: {
      reason:
        'A `windows-form:` exception says why the line is right, in at least {{least}} characters.',
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const reason = EXCEPTION.exec(comment.value)?.[1];
          if (reason !== undefined && reason.length < SHORTEST_REASON) {
            context.report({
              loc: comment.loc as never,
              messageId: 'reason',
              data: {least: String(SHORTEST_REASON)},
            });
          }
        }
      },
    };
  },
};

/** The `windows-forms` plugin. */
export const windowsFormsPlugin = {
  meta: {name: 'windows-forms'},
  rules: {
    'client-path': clientPath,
    'command-script': commandScript,
    'button-order': buttonOrder,
    'host-path': hostPath,
    'exception-reason': exceptionReason,
  },
};
