import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import typescript from 'typescript';

const PACKAGES = path.join(import.meta.dirname, '..', '..', '..');

/** The client's own code that talks to ssh and builds its environment. */
const CLIENT_SOURCES = [
  path.join(PACKAGES, 'remote-ssh', 'src'),
  path.join(PACKAGES, 'lib-ssh', 'src'),
];

/** Where a source file names `SSH_AUTH_SOCK` in code, not in a comment: the file and the kind of syntax around the name. */
interface Mention {
  file: string;
  around: string;
}

/** Adds to `found` each place `node` and its descendants name `SSH_AUTH_SOCK` as an identifier or a string. */
function visit(node: typescript.Node, file: string, found: Mention[]): void {
  const named =
    (typescript.isIdentifier(node) || typescript.isStringLiteralLike(node)) &&
    node.text === 'SSH_AUTH_SOCK';
  if (named) {
    found.push({
      file: path.relative(PACKAGES, file),
      around: typescript.SyntaxKind[node.parent.kind],
    });
  }
  typescript.forEachChild(node, child => {
    visit(child, file, found);
  });
}

/** Every place the sources of `folder` name `SSH_AUTH_SOCK` as an identifier or a string, read from their syntax. */
function mentionsIn(folder: string): Mention[] {
  const found: Mention[] = [];
  for (const entry of readdirSync(folder, {
    recursive: true,
    encoding: 'utf8',
  })) {
    if (!entry.endsWith('.ts')) {
      continue;
    }
    const file = path.join(folder, entry);
    const tree = typescript.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      typescript.ScriptTarget.Latest,
      true,
    );
    visit(tree, file, found);
  }
  return found;
}

describe('the client reads no agent socket of the local machine (F-2311 AC-12, by convergence)', () => {
  it('F-2311 AC-12 (c99-agent-unreachable-guard): no code of the remote-ssh and lib-ssh sources reads SSH_AUTH_SOCK from the local environment; its one mention is the variable the plan sets for the window’s terminals', () => {
    deepStrictEqual(CLIENT_SOURCES.flatMap(mentionsIn), [
      {
        file: path.join('remote-ssh', 'src', 'environment', 'agent-link.ts'),
        around: 'PropertyAssignment',
      },
    ]);
  });
});
