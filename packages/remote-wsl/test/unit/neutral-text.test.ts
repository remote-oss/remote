import {deepStrictEqual} from 'node:assert';
import {notificationText, quickPickText} from '../../src/text/neutral-text.ts';

describe('the quick pick text rule (wsl.package)', () => {
  it('leaves brackets, parentheses and backslashes as they are', () => {
    deepStrictEqual(
      ['Rocky Linux Plus 10 (CIQ)', '[x](command:y)', 'a\\b'].map(
        quickPickText,
      ),
      ['Rocky Linux Plus 10 (CIQ)', '[x](command:y)', 'a\\b'],
    );
  });

  it('escapes the dollar that opens an icon, animated or not', () => {
    deepStrictEqual(
      ['$(gear)', '$(gear~spin)', 'a $(git-branch) b'].map(quickPickText),
      ['\\$(gear)', '\\$(gear~spin)', 'a \\$(git-branch) b'],
    );
  });

  it('leaves a dollar that opens no icon', () => {
    deepStrictEqual(
      ['$(a b)', 'cost $5', '$', 'a$', '$()'].map(quickPickText),
      ['$(a b)', 'cost $5', '$', 'a$', '$()'],
    );
  });

  it('drops C0 and C1 control characters, and keeps the characters around them', () => {
    deepStrictEqual(
      ['a\u0000b', 'line\nbreak', 'tab\there', 'c1\u0085x\u009fy'].map(
        quickPickText,
      ),
      ['ab', 'linebreak', 'tabhere', 'c1xy'],
    );
  });

  it('gives back a string with none of them unchanged', () => {
    deepStrictEqual(
      quickPickText('Ubuntu-24.04 /home/user'),
      'Ubuntu-24.04 /home/user',
    );
  });
});

describe('the notification text rule (wsl.package)', () => {
  it('puts a backslash between the bracket and the parenthesis of a link, each time', () => {
    deepStrictEqual(
      ['[x](command:y)', 'a [b](c) [d](e)'].map(notificationText),
      ['[x]\\(command:y)', 'a [b]\\(c) [d]\\(e)'],
    );
  });

  it('leaves every other bracket, parenthesis, backslash and icon as it is', () => {
    deepStrictEqual(
      ['Ubuntu (dev)', 'a]b(c', '$(gear)', 'a\\b', '] ('].map(notificationText),
      ['Ubuntu (dev)', 'a]b(c', '$(gear)', 'a\\b', '] ('],
    );
  });

  it('drops C0 and C1 control characters, and keeps the characters around them', () => {
    deepStrictEqual(
      ['a\u0000b', 'line\nbreak', 'c1\u0085x\u009fy'].map(notificationText),
      ['ab', 'linebreak', 'c1xy'],
    );
  });
});
