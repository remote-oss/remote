import {deepStrictEqual} from 'node:assert';
import {remoteLinesOfGitConfig} from '../../src/config/git-config-remotes.ts';
import {remoteUrlsOf} from '../../src/config/mirrored-paths.ts';

describe('the remotes of a repository’s .git/config (card #3015)', () => {
  it('F-0402 AC-16, F-0302: each remote’s url is a line as git prints it, in the file’s order', () => {
    deepStrictEqual(
      remoteLinesOfGitConfig(
        [
          '[core]',
          '\trepositoryformatversion = 0',
          '[remote "origin"]',
          '\turl = https://example.com/a/b.git',
          '\tfetch = +refs/heads/*:refs/remotes/origin/*',
          '[branch "main"]',
          '\tremote = origin',
          '[remote "upstream"]',
          '\turl = git@example.com:c/d.git',
        ].join('\n'),
      ),
      'remote.origin.url https://example.com/a/b.git\nremote.upstream.url git@example.com:c/d.git',
    );
  });

  it('F-0302: a section and a key in any case, CRLF line ends, a trailing comment and spaces around the value are read', () => {
    deepStrictEqual(
      remoteLinesOfGitConfig(
        '[Remote "Origin"]\r\n  URL =   https://example.com/a/b.git   # mirror\r\n',
      ),
      'remote.Origin.url https://example.com/a/b.git',
    );
  });

  it('F-0302: a url of another section, an empty one and no remote at all give none', () => {
    deepStrictEqual(
      [
        remoteLinesOfGitConfig(''),
        remoteLinesOfGitConfig('[core]\n\turl = https://example.com/x.git\n'),
        remoteLinesOfGitConfig('[remote "origin"]\n\turl =\n'),
        remoteLinesOfGitConfig('[remote "origin"]\n\tfetch = +a:b\n'),
        remoteLinesOfGitConfig(
          '[remote "origin"]\n[core]\n\turl = https://example.com/x.git\n',
        ),
      ],
      [undefined, undefined, undefined, undefined, undefined],
    );
  });

  it('F-0302: the lines are what the repository lookup reads as the remotes’ urls', () => {
    deepStrictEqual(
      remoteUrlsOf(
        remoteLinesOfGitConfig(
          '[remote "a"]\n\turl = https://example.com/a/b.git\n',
        ) ?? '',
      ),
      ['https://example.com/a/b.git'],
    );
  });
});
