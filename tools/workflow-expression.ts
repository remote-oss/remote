/**
 * @fileoverview workflow-expression: the value of a GitHub Actions expression in a given context, for the checks that
 * read the workflows' conditions (check-ci-gate.ts, #4718).
 *
 * It knows the part of the language the workflows' conditions use: string, number, boolean and null literals, context
 * paths, `!`, `==`, `!=`, `&&` and `||` with their precedence and their values (`a || b` is `a` when `a` is truthy,
 * otherwise `b`), parentheses, and the functions `always`, `cancelled` and `startsWith`, as a job's condition reads them
 * once its needed jobs succeeded. Strings compare without case, as GitHub's do; a path the context does not hold is
 * null. Anything else throws, so a condition the evaluator cannot read is never judged by a guess.
 */

/** A value of an expression. */
export type ExpressionValue = string | number | boolean | null;

/** The context of an expression: each path (`github.event_name`) with its value; any other path is null. */
export type ExpressionContext = Readonly<Record<string, ExpressionValue>>;

/** One token of an expression: an operator or parenthesis, a literal's value, or a path. */
type Token =
  | {kind: 'operator'; text: string}
  | {kind: 'literal'; value: ExpressionValue}
  | {kind: 'path'; text: string};

/** The literals that are words. */
const LITERALS: ReadonlyMap<string, ExpressionValue> = new Map([
  ['true', true],
  ['false', false],
  ['null', null],
]);

/** The operators and punctuation, longest first. */
const OPERATORS = ['==', '!=', '&&', '||', '!', '(', ')', ','];

/** The tokens of `text`. */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    const space = /^\s+/.exec(rest);
    const quoted = /^'((?:[^']|'')*)'/.exec(rest);
    const number = /^\d+(?:\.\d+)?/.exec(rest);
    const word = /^[A-Za-z_][\w.-]*/.exec(rest);
    const operator = OPERATORS.find(each => rest.startsWith(each));
    if (space !== null) {
      index += space[0].length;
    } else if (quoted !== null) {
      tokens.push({
        kind: 'literal',
        value: String(quoted[1]).replaceAll("''", "'"),
      });
      index += quoted[0].length;
    } else if (number !== null) {
      tokens.push({kind: 'literal', value: Number(number[0])});
      index += number[0].length;
    } else if (word !== null) {
      tokens.push(
        LITERALS.has(word[0])
          ? {kind: 'literal', value: LITERALS.get(word[0]) ?? null}
          : {kind: 'path', text: word[0]},
      );
      index += word[0].length;
    } else if (operator !== undefined) {
      tokens.push({kind: 'operator', text: operator});
      index += operator.length;
    } else {
      throw new Error(
        `workflow-expression: can't read ${JSON.stringify(rest)} in ${JSON.stringify(text)}`,
      );
    }
  }
  return tokens;
}

/** Whether a value counts as true. */
export function truthy(value: ExpressionValue): boolean {
  return (
    value !== null &&
    value !== false &&
    value !== 0 &&
    value !== '' &&
    !Number.isNaN(value)
  );
}

/** Whether two values are equal as GitHub compares them: strings without case. */
function equal(left: ExpressionValue, right: ExpressionValue): boolean {
  return typeof left === 'string' && typeof right === 'string'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/** A value as the string functions read it. */
function textOf(value: ExpressionValue): string {
  return value === null ? '' : String(value).toLowerCase();
}

/** The functions the evaluator knows, each from its arguments' values. */
const FUNCTIONS: ReadonlyMap<
  string,
  (values: readonly ExpressionValue[]) => ExpressionValue
> = new Map([
  ['always', () => true],
  ['cancelled', () => false],
  [
    'startsWith',
    (values: readonly ExpressionValue[]) =>
      textOf(values[0] ?? null).startsWith(textOf(values[1] ?? null)),
  ],
]);

/** A reader of a list of tokens, which evaluates them as it reads. */
class Reader {
  private readonly tokens: readonly Token[];
  private readonly context: ExpressionContext;
  private position = 0;

  /** A reader of `tokens` in `context`. */
  constructor(tokens: readonly Token[], context: ExpressionContext) {
    this.tokens = tokens;
    this.context = context;
  }

  /** The value of the whole list. */
  whole(): ExpressionValue {
    const value = this.either();
    if (this.position !== this.tokens.length) {
      throw new Error('workflow-expression: a token after the expression');
    }
    return value;
  }

  /** Whether the next token is the operator `text`, taking it when it is. */
  private takes(text: string): boolean {
    const next = this.tokens[this.position];
    if (next?.kind === 'operator' && next.text === text) {
      this.position += 1;
      return true;
    }
    return false;
  }

  /** `a || b || …`: the first truthy operand, or the last. */
  private either(): ExpressionValue {
    let value = this.both();
    while (this.takes('||')) {
      const right = this.both();
      value = truthy(value) ? value : right;
    }
    return value;
  }

  /** `a && b && …`: the first falsy operand, or the last. */
  private both(): ExpressionValue {
    let value = this.comparison();
    while (this.takes('&&')) {
      const right = this.comparison();
      value = truthy(value) ? right : value;
    }
    return value;
  }

  /** `a == b` or `a != b`. */
  private comparison(): ExpressionValue {
    let value = this.unary();
    for (;;) {
      if (this.takes('==')) {
        value = equal(value, this.unary());
      } else if (this.takes('!=')) {
        value = !equal(value, this.unary());
      } else {
        return value;
      }
    }
  }

  /** `!a`, or a primary. */
  private unary(): ExpressionValue {
    return this.takes('!') ? !truthy(this.unary()) : this.primary();
  }

  /** A literal, a path, a call or a parenthesised expression. */
  private primary(): ExpressionValue {
    const token = this.tokens[this.position];
    this.position += 1;
    if (token?.kind === 'literal') {
      return token.value;
    }
    if (token?.kind === 'path') {
      return this.takes('(')
        ? this.call(token.text)
        : (new Map(Object.entries(this.context)).get(token.text) ?? null);
    }
    if (token?.kind === 'operator' && token.text === '(') {
      const value = this.either();
      if (!this.takes(')')) {
        throw new Error('workflow-expression: a ( without its )');
      }
      return value;
    }
    throw new Error('workflow-expression: an operand is missing');
  }

  /** The value of the call of `name`, its `(` taken. */
  private call(name: string): ExpressionValue {
    const values: ExpressionValue[] = [];
    if (!this.takes(')')) {
      do {
        values.push(this.either());
      } while (this.takes(','));
      if (!this.takes(')')) {
        throw new Error(`workflow-expression: ${name}( without its )`);
      }
    }
    const known = FUNCTIONS.get(name);
    if (known === undefined) {
      throw new Error(`workflow-expression: no function ${name}`);
    }
    return known(values);
  }
}

/** The value of `expression` (with or without `${{ }}` around it) in `context`. */
export function expressionValue(
  expression: string,
  context: ExpressionContext,
): ExpressionValue {
  const text = expression
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1')
    .trim();
  return new Reader(tokensOf(text), context).whole();
}
