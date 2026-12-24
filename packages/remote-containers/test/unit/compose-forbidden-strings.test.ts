import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';

const SOURCES = path.join(import.meta.dirname, '..', '..', 'src');

const ENGINE_DIALOGS = 'surfaces/engine-dialogs.ts';

/** The `.ts` files under `folder`, as paths relative to `SOURCES`. */
function sourceFiles(folder: string): string[] {
  return readdirSync(folder, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      return sourceFiles(full);
    }
    return entry.name.endsWith('.ts')
      ? [path.relative(SOURCES, full).split(path.sep).join('/')]
      : [];
  });
}

function linesOf(file: string): string[] {
  return readFileSync(path.join(SOURCES, file), 'utf8').split('\n');
}

/** The files whose text names the string id `stringId` anywhere, as a word. */
function filesNaming(stringId: string): string[] {
  const word = new RegExp(`\\b${stringId}\\b`);
  return sourceFiles(SOURCES).filter(file =>
    linesOf(file).some(line => word.test(line)),
  );
}

/**
 * Each `file:line` of code that names `stringId` as an id: in quotes, as a call or an index does, or as a property of a
 * table, as `ENGINE_TEMPLATES.S135` does. The entry of the string table itself, which has the id as a bare key, and the
 * lines of comments are left out.
 */
function idCalls(stringId: string): string[] {
  const named = new RegExp(`['"\`]${stringId}['"\`]|\\.${stringId}\\b`);
  return sourceFiles(SOURCES).flatMap(file =>
    linesOf(file).flatMap((line, index) =>
      named.test(line) && !/^\s*(\/\/|\/\*|\*)/.test(line)
        ? [`${file}:${String(index + 1)}`]
        : [],
    ),
  );
}

/** The line number of the first line of `file` that includes `fragment`. */
function lineOf(file: string, fragment: string): number {
  return linesOf(file).findIndex(line => line.includes(fragment)) + 1;
}

/**
 * The comment of the function that holds line `line` of `file`: the comment above the nearest function declaration
 * that starts a line, and the lines of the function up to `line`.
 */
function functionAbove(
  file: string,
  line: number,
): {comment: string; body: string} {
  const lines = linesOf(file);
  let start = line - 1;
  while (
    start > 0 &&
    !/^(export )?(async )?function /.test(lines[start] ?? '')
  ) {
    start -= 1;
  }
  let docStart = start - 1;
  while (docStart > 0 && !(lines[docStart] ?? '').startsWith('/**')) {
    docStart -= 1;
  }
  return {
    comment: lines.slice(docStart, start).join('\n'),
    body: lines.slice(start, line).join('\n'),
  };
}

describe('the texts S135, S211 and S358 of the Compose conditions (F-0413 AC-53)', () => {
  it('F-0413 AC-53 (c6033-static): S211 and S358 are named nowhere in the sources, and S135 is called once, for a program that exists and cannot run', () => {
    const callLine = lineOf(ENGINE_DIALOGS, "text('S135')");
    const above = functionAbove(ENGINE_DIALOGS, callLine);
    deepStrictEqual(
      {
        s211: filesNaming('S211'),
        s358: filesNaming('S358'),
        s135: idCalls('S135'),
        s135Branch:
          above.comment.includes(
            'A program that exists but cannot run gives S135',
          ) && above.body.includes("route.kind === 'broken'"),
      },
      {
        s211: [],
        s358: [],
        s135: [`${ENGINE_DIALOGS}:${String(callLine)}`],
        s135Branch: true,
      },
    );
  });
});
