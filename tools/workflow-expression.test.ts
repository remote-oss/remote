/**
 * @fileoverview workflow-expression: the value of a workflow's expression in a context (#4718).
 */

import {deepStrictEqual} from 'node:assert';
import {
  type ExpressionContext,
  expressionValue,
  truthy,
} from './workflow-expression.ts';

/** A context with an event, a repository and a missing pull request. */
const CONTEXT: ExpressionContext = {
  'github.event_name': 'merge_group',
  'github.repository': 'remote-oss/remote',
  'needs.changes.outputs.docs-only': 'false',
  'github.ref': 'refs/heads/gh-readonly-queue/main/pr-1-x',
};

/** The message an expression throws, or nothing. */
function thrown(expression: string): string | undefined {
  try {
    expressionValue(expression, CONTEXT);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

describe('workflow-expression (#4718)', () => {
  it('#4718: literals, paths, comparisons without case, ! && || with their values and precedence, parentheses and the wrapper', () => {
    deepStrictEqual(
      [
        "'it''s'",
        '12.5',
        'true',
        'false',
        'null',
        'github.event_name',
        'github.event.pull_request.head.repo.full_name',
        "github.event_name == 'MERGE_GROUP'",
        "github.event_name != 'pull_request'",
        'github.event.pull_request.number == null',
        "needs.changes.outputs.docs-only != 'true'",
        '!github.event.pull_request.number',
        "github.event.pull_request.base.sha || 'fallback'",
        "github.repository && 'both'",
        "null && 'never'",
        "'a' || 'b' && null",
        "('a' || 'b') && null",
        "${{ github.event_name == 'merge_group' }}",
        "  ${{\n  !(github.event_name == 'push')  }}  ",
        'constructor',
        'toString',
      ].map(expression => expressionValue(expression, CONTEXT)),
      [
        "it's",
        12.5,
        true,
        false,
        null,
        'merge_group',
        null,
        true,
        true,
        true,
        true,
        true,
        'fallback',
        'both',
        null,
        'a',
        null,
        true,
        true,
        null,
        null,
      ],
    );
  });

  it('#4718: always is true, cancelled false, and startsWith compares without case, a null as empty', () => {
    deepStrictEqual(
      [
        'always()',
        'cancelled()',
        '!cancelled() && always()',
        "startsWith(github.ref, 'REFS/heads/gh-readonly-queue/')",
        "startsWith(github.ref, 'refs/tags/')",
        "startsWith(github.event.missing, '')",
        'startsWith()',
      ].map(expression => expressionValue(expression, CONTEXT)),
      [true, false, true, true, false, true, true],
    );
  });

  it('#4718: what the evaluator cannot read throws: an unknown character or function, a token after the end, a missing operand or )', () => {
    deepStrictEqual(
      [
        'github.event_name + 1',
        "format('{0}', github.ref)",
        "github.event_name 'x'",
        'github.event_name ==',
        '== github.event_name',
        "(github.event_name == 'push'",
        "startsWith(github.ref, 'refs/'",
        'toString()',
        "github.event_name == 'merge_group'",
      ].map(thrown),
      [
        `workflow-expression: can't read "+ 1" in "github.event_name + 1"`,
        'workflow-expression: no function format',
        'workflow-expression: a token after the expression',
        'workflow-expression: an operand is missing',
        'workflow-expression: an operand is missing',
        'workflow-expression: a ( without its )',
        'workflow-expression: startsWith( without its )',
        'workflow-expression: no function toString',
        undefined,
      ],
    );
  });

  it('#4718: null, false, zero, the empty string and NaN are false; any other value is true', () => {
    deepStrictEqual(
      [null, false, 0, '', Number.NaN, 'false', 1, true].map(truthy),
      [false, false, false, false, false, true, true, true],
    );
  });
});
