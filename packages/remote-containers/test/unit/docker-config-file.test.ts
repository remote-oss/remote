import {deepStrictEqual} from 'node:assert';
import {
  type ConfigurationPlan,
  planConfigurationFile,
} from '../../src/personalization/docker-config-file.ts';

const VALUE = 'dev-containers-3526aaa4-84e7-483c-9907-b150715f1e47';
const OTHER = 'dev-containers-0c0f6bd1-2f4a-4b0e-a1a5-3d5ddc4d8f10';

/** The text a plan writes, or the plan's kind when it writes nothing. */
function writtenBy(plan: ConfigurationPlan): string {
  return plan.kind === 'write' ? plan.text : plan.kind;
}

/** The text a file of `text` becomes, or the plan's kind when it stays. */
function planOf(text: string | undefined): string {
  return writtenBy(planConfigurationFile(text, VALUE));
}

describe('the plan for the container’s Docker configuration file (F-1005 BR-3, BR-4, BR-12, card #5712)', () => {
  it('F-1005 AC-46: an absent file becomes the single-key object with two line feeds after it, 74 bytes', () => {
    const text = planOf(undefined);
    deepStrictEqual(
      [text, Buffer.byteLength(text)],
      [`{\n\t"credsStore": "${VALUE}"\n}\n\n`, 74],
    );
  });

  it('F-1005 AC-31: a file of 0 bytes becomes the single-key object with one line feed, and one of blanks the same with two', () => {
    deepStrictEqual(
      [planOf(''), planOf('  \n\t'), planOf('\n')],
      [
        `{\n\t"credsStore": "${VALUE}"\n}\n`,
        `{\n\t"credsStore": "${VALUE}"\n}\n\n`,
        `{\n\t"credsStore": "${VALUE}"\n}\n\n`,
      ],
    );
  });

  it('F-1005 AC-7: an object with other keys and no credsStore keeps them in their order and their nested content, adds credsStore last, is tab-indented and ends with a line feed', () => {
    deepStrictEqual(
      planOf(
        '{"zeta": 1, "auths": {"r.example": {"auth": "x"}}, "list": [1, 2]}',
      ),
      `{
\t"zeta": 1,
\t"auths": {
\t\t"r.example": {
\t\t\t"auth": "x"
\t\t}
\t},
\t"list": [
\t\t1,
\t\t2
\t],
\t"credsStore": "${VALUE}"
}
`,
    );
  });

  it('F-1005 AC-30: a credsStore nested in another object, or the word in a string, does not count, and the key is added', () => {
    deepStrictEqual(
      [
        planOf('{"auths": {"credsStore": "x"}}'),
        planOf('{"note": "credsStore"}'),
      ],
      [
        `{\n\t"auths": {\n\t\t"credsStore": "x"\n\t},\n\t"credsStore": "${VALUE}"\n}\n`,
        `{\n\t"note": "credsStore",\n\t"credsStore": "${VALUE}"\n}\n`,
      ],
    );
  });

  it('F-1005 AC-6 and AC-29: a credsStore that is not empty and does not start with dev-containers- is foreign and the file is kept, my-dev-containers-x too', () => {
    deepStrictEqual(
      [
        'existing-fake',
        'my-dev-containers-x',
        'Dev-Containers-x',
        ' ',
        'desktop',
      ].map(foreign => planOf(`{"credsStore": ${JSON.stringify(foreign)}}`)),
      ['keep', 'keep', 'keep', 'keep', 'keep'],
    );
  });

  it('F-1005 AC-6: a credsStore that is no string is foreign', () => {
    deepStrictEqual(
      ['5', 'null', '{}', '[]', 'true'].map(value =>
        planOf(`{"credsStore": ${value}}`),
      ),
      ['keep', 'keep', 'keep', 'keep', 'keep'],
    );
  });

  it('F-1005 AC-29: an empty value, dev-containers- alone and dev-containers-foo are its own: only the value is replaced, in place, and a line feed is appended', () => {
    deepStrictEqual(
      ['', 'dev-containers-', 'dev-containers-foo'].map(own =>
        planOf(`{\n  "a": 1,\n  "credsStore": ${JSON.stringify(own)}\n}\n`),
      ),
      [1, 2, 3].map(() => `{\n  "a": 1,\n  "credsStore": "${VALUE}"\n}\n\n`),
    );
  });

  it('F-1005 AC-9: a compact single-line file with its own credsStore and an auths key keeps the key, takes the new value and stays one line', () => {
    deepStrictEqual(
      planOf('{"auths":{"r":{}},"credsStore":"dev-containers-old"}'),
      `{"auths":{"r":{}},"credsStore":"${VALUE}"}\n`,
    );
  });

  it('F-1005 AC-33: a file this feature wrote is one byte longer after the next connection, and only the value differs', () => {
    const first = planOf('{"a": 1}');
    const second = writtenBy(planConfigurationFile(first, OTHER));
    deepStrictEqual(
      [
        Buffer.byteLength(second) - Buffer.byteLength(first),
        second.replace(OTHER, VALUE).replace(/\n$/u, ''),
      ],
      [1, first],
    );
  });

  it('F-1005 BR-12: of a repeated top-level credsStore the last counts, as JSON takes a repeated key', () => {
    deepStrictEqual(
      [
        planOf('{"credsStore": "x", "credsStore": "dev-containers-a"}'),
        planOf('{"credsStore": "dev-containers-a", "credsStore": "x"}'),
      ],
      [`{"credsStore": "x", "credsStore": "${VALUE}"}\n`, 'keep'],
    );
  });

  it('F-1005 AC-32: JSON that is not an object leaves the file as it is and still wants the helper', () => {
    deepStrictEqual(
      ['[]', 'null', '5', '"credsStore"', 'true', '[{"credsStore": "x"}]'].map(
        planOf,
      ),
      [1, 2, 3, 4, 5, 6].map(() => 'helperOnly'),
    );
  });

  it('F-1005 AC-16: text that is not JSON and holds no credsStore pair gets the pair on a line right after the first {, the rest unchanged, and a line feed appended', () => {
    deepStrictEqual(
      [planOf('{ this is not valid json'), planOf('// head\n{\n  "a": 1,\n')],
      [
        `{\n\t"credsStore": "${VALUE}" this is not valid json\n`,
        `// head\n{\n\t"credsStore": "${VALUE}"\n  "a": 1,\n\n`,
      ],
    );
  });

  it('F-1005 AC-17: text that is not JSON with a credsStore pair of a foreign value is kept', () => {
    deepStrictEqual(
      planOf('{ "credsStore": "existing-broken", this is not valid json'),
      'keep',
    );
  });

  it('F-1005 7.E4: text that is not JSON with a pair of its own value gets that value replaced in place and a line feed appended, an escaped quote in the text before it included', () => {
    deepStrictEqual(
      [
        planOf('{ "credsStore": "dev-containers-abc", broken'),
        planOf('{ "note": "a\\"b", "credsStore" : "" , broken'),
      ],
      [
        `{ "credsStore": "${VALUE}", broken\n`,
        `{ "note": "a\\"b", "credsStore" : "${VALUE}" , broken\n`,
      ],
    );
  });

  it('F-1005 7.E4: a pair whose string holds an escape is read as the string, so an escaped dev-containers- is its own', () => {
    deepStrictEqual(
      planOf('{ "credsStore": "dev\\u002dcontainers-x", broken'),
      `{ "credsStore": "${VALUE}", broken\n`,
    );
  });

  it('F-1005 7.E4: text with no { and no pair is left alone and still wants the helper', () => {
    deepStrictEqual(planOf('not json at all'), 'helperOnly');
  });

  it('F-1005 BR-12: a file with comments or a trailing comma is not JSON, and is decided by its raw text', () => {
    deepStrictEqual(
      [planOf('{"a": 1, // note\n}'), planOf('{"credsStore": "x",}')],
      [`{\n\t"credsStore": "${VALUE}""a": 1, // note\n}\n`, 'keep'],
    );
  });
});
