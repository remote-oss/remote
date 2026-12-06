import {deepStrictEqual} from 'node:assert';
import {
  passesLiveShape,
  pullRequestTextOf,
} from '../../src/volumes/pull-request-url.ts';

describe('the pull request text of F-0703 (card #1975)', () => {
  it('F-0703 AC-4, BR-1: the live check fails an http URL, another host, www, a port, user info, fewer than two segments, an empty segment, and leading spaces', () => {
    const failing = [
      '',
      'garbage',
      'https://example.com/foo',
      'https://ghe.example.com/a/b/pull/1',
      'http://github.com/o/r/pull/1',
      'https://www.github.com/o/r/pull/1',
      'https://github.com',
      'https://github.com/',
      'https://github.com/o',
      'https://github.com:443/o/r/pull/1',
      'https://user@github.com/o/r/pull/1',
      'https://github.com//r/pull/1',
      'https://github.com/o//pull/1',
      'github.com//r/pull/1',
      '  https://github.com/o/r/pull/1',
    ];
    deepStrictEqual(
      failing.map(passesLiveShape),
      failing.map(() => false),
    );
  });

  it('F-0703 AC-4, AC-28, BR-1: the live check passes no scheme, any letter case of scheme and host, a plain repository, a suffix, trailing spaces and a query', () => {
    const passing = [
      'github.com/o/r/pull/1',
      'HTTPS://github.com/o/r/pull/1',
      'Https://github.com/o/r/pull/1',
      'https://GitHub.com/o/r/pull/1',
      'https://github.com/o/r/pull/1/files',
      'https://github.com/o/r',
      'https://github.com/o/r/issues/3',
      'https://github.com/o/r/pull/1  ',
      'https://github.com/o/r/pull/1?diff=split#files',
    ];
    deepStrictEqual(
      passing.map(passesLiveShape),
      passing.map(() => true),
    );
  });

  it('F-0703 AC-5, BR-1: Enter reads the segment after pull as typed, not as a number, and ignores what follows its slash', () => {
    const segments = [
      'https://github.com/o/r/pull/161',
      'github.com/o/r/pull/161',
      'HTTPS://GitHub.com/o/r/pull/161/files',
      'https://github.com/o/r/pull/1abc',
      'https://github.com/o/r/pull/1.5',
      'https://github.com/o/r/pull/abc',
      'https://github.com/o/r/pull/0',
      'https://github.com/o/r/pull/-1',
      'https://github.com/o/r/pull/123456789012345678901234567890',
    ].map(text => pullRequestTextOf(text)?.segment);
    deepStrictEqual(segments, [
      '161',
      '161',
      '161',
      '1abc',
      '1.5',
      'abc',
      '0',
      '-1',
      '123456789012345678901234567890',
    ]);
  });

  it('F-0703 AC-5, AC-7: the text keeps exactly what was typed, trailing whitespace too, and the repository clones from the canonical address', () => {
    deepStrictEqual(
      pullRequestTextOf('HTTPS://GitHub.com/Octo/Hello-World/pull/1abc/files '),
      {
        typed: 'HTTPS://GitHub.com/Octo/Hello-World/pull/1abc/files ',
        owner: 'Octo',
        repository: 'Hello-World',
        segment: '1abc',
        urlToClone: 'https://github.com/Octo/Hello-World',
      },
    );
  });

  it('F-0703 BR-2: a text with a trailing space is its own text, with the segment as typed', () => {
    deepStrictEqual(
      [
        pullRequestTextOf('https://github.com/o/r/pull/1')?.typed,
        pullRequestTextOf('https://github.com/o/r/pull/1 ')?.typed,
        pullRequestTextOf('https://github.com/o/r/pull/1 ')?.segment,
      ],
      ['https://github.com/o/r/pull/1', 'https://github.com/o/r/pull/1 ', '1 '],
    );
  });

  it('F-0703 AC-5, 7.E2: a text that does not continue /pull/<something> is not a pull request', () => {
    const others = [
      'https://github.com/o/r',
      'https://github.com/o/r/issues/3',
      'https://github.com/o/r/pull',
      'https://github.com/o/r/pull/',
      'https://github.com/o/r/pulls/1',
    ].map(text => pullRequestTextOf(text));
    deepStrictEqual(
      others,
      others.map(() => undefined),
    );
  });
});
