/**
 * @fileoverview A small evaluator of the `when` clauses a manifest holds, for the rows that check which windows a menu
 * entry is offered in: `&&`, `||`, `!`, parentheses, `==`, `!=`, `=~` with a regular expression, and bare keys.
 */

/** What the keys of a clause hold: a missing key reads as false (or as the empty string in a comparison). */
export type ContextKeys = Readonly<Record<string, string | number | boolean>>;

/** The tokens of `clause`. */
function tokensOf(clause: string): string[] {
  const tokens = clause.match(
    /\/(?:\\\/|[^/])+\/[a-z]*|&&|\|\||==|!=|=~|[()!]|[^\s()!=&|]+/gu,
  );
  return tokens ?? [];
}

/** Whether `clause` holds for `keys`. */
export function whenHolds(clause: string, keys: ContextKeys): boolean {
  const tokens = tokensOf(clause);
  let position = 0;
  function valueOf(key: string): string | number | boolean {
    return key === 'true' ? true : key === 'false' ? false : (keys[key] ?? '');
  }
  function atom(): boolean {
    const token = tokens[position++] ?? '';
    if (token === '!') {
      return !atom();
    }
    if (token === '(') {
      const inner = either();
      position += 1;
      return inner;
    }
    const operator = tokens[position];
    if (operator === '==' || operator === '!=') {
      position += 1;
      const expected = tokens[position++] ?? '';
      const same = String(valueOf(token)) === expected;
      return operator === '==' ? same : !same;
    }
    if (operator === '=~') {
      position += 1;
      const literal = tokens[position++] ?? '';
      const end = literal.lastIndexOf('/');
      return new RegExp(literal.slice(1, end), literal.slice(end + 1)).test(
        String(valueOf(token)),
      );
    }
    const value = valueOf(token);
    return value !== '' && value !== 0 && value !== false;
  }
  function both(): boolean {
    let result = atom();
    while (tokens[position] === '&&') {
      position += 1;
      const next = atom();
      result = result && next;
    }
    return result;
  }
  function either(): boolean {
    let result = both();
    while (tokens[position] === '||') {
      position += 1;
      const next = both();
      result = result || next;
    }
    return result;
  }
  return either();
}
