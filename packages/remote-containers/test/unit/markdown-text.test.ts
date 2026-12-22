import {deepStrictEqual} from 'node:assert';
import {markdownOfText} from '../../src/explorer/markdown-text.ts';

describe('a text as the markdown that shows it as it is (card #3769)', () => {
  it('F-0901 AC-6 (c3769-escape): the characters markdown takes for syntax get a backslash, so a name or an image with them reads as written', () => {
    deepStrictEqual(
      [
        markdownOfText('node_modules (web*app) [1]'),
        markdownOfText('a-b `c` #d +e !f ~g {h} \\\\i'),
      ],
      [
        'node\\_modules&nbsp;\\(web\\*app\\)&nbsp;\\[1\\]',
        'a\\-b&nbsp;\\`c\\`&nbsp;\\#d&nbsp;\\+e&nbsp;\\!f&nbsp;\\~g&nbsp;\\{h\\}&nbsp;\\\\\\\\i',
      ],
    );
  });

  it('F-0901 AC-6 (c3769-blanks): a run of blanks is kept as non-breaking spaces, a greater-than sign is escaped, and a line break is a paragraph break', () => {
    deepStrictEqual(
      [
        markdownOfText('a  b\\tc'),
        markdownOfText('x > y'),
        markdownOfText('first\nsecond'),
        markdownOfText('plain text'),
      ],
      [
        'a&nbsp;&nbsp;b\\\\tc',
        'x&nbsp;\\>&nbsp;y',
        'first\n\nsecond',
        'plain&nbsp;text',
      ],
    );
  });

  it('F-0901 AC-6 (c3769-ampersand): an ampersand is escaped, so a literal &nbsp; or &amp; in a name is shown as written and not read as an entity', () => {
    deepStrictEqual(
      [markdownOfText('a&nbsp;b'), markdownOfText('R&D &amp; co')],
      ['a\\&nbsp;b', 'R\\&D&nbsp;\\&amp;&nbsp;co'],
    );
  });
});
