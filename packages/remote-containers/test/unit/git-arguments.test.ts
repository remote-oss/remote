import {deepStrictEqual} from 'node:assert';
import {
  cloneArguments,
  commitFetchArguments,
  deepenArguments,
  pathKeptOptions,
} from '../../src/volumes/git-arguments.ts';

const HTTPS_URL = 'https://example.com/o/r.git';
const SCP_URL = 'git@example.com:o/r.git';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const KEPT = `credential.${HTTPS_URL}.useHttpPath=true`;

/** Whether the option is among the arguments of a git call, and before its subcommand. */
function keptBefore(argumentsOf: string[], subcommand: string): boolean {
  const option = argumentsOf.indexOf(KEPT);
  return option > 0 && option < argumentsOf.indexOf(subcommand);
}

describe('the path of the remote URL in the credential requests of the clone’s git calls (F-0701 AC-80, BR-20)', () => {
  it('an https URL gives the clone, the commit fetch and the history fetch the option before their subcommand', () => {
    deepStrictEqual(
      [
        keptBefore(
          cloneArguments('c1', {urlToClone: HTTPS_URL}, 'typed', '/w/r'),
          'clone',
        ),
        keptBefore(
          commitFetchArguments('c1', HTTPS_URL, COMMIT, 'typed', '/w/r'),
          'fetch',
        ),
        keptBefore(deepenArguments('c1', HTTPS_URL, 'typed', '/w/r'), 'fetch'),
      ],
      [true, true, true],
    );
  });

  it('a URL that is not http(s) gives those calls no such option', () => {
    deepStrictEqual(
      [
        cloneArguments('c1', {urlToClone: SCP_URL}, 'typed', '/w/r'),
        commitFetchArguments('c1', SCP_URL, COMMIT, 'typed', '/w/r'),
        deepenArguments('c1', SCP_URL, 'typed', '/w/r'),
      ].map(call => call.some(entry => entry.includes('useHttpPath'))),
      [false, false, false],
    );
  });

  it('pathKeptOptions names the URL as given, for http and https in any letter case, and gives none for any other scheme', () => {
    deepStrictEqual(
      [
        pathKeptOptions('HTTP://example.com/r'),
        pathKeptOptions(HTTPS_URL),
        pathKeptOptions('ssh://example.com/r'),
        pathKeptOptions(SCP_URL),
      ],
      [
        ['-c', 'credential.HTTP://example.com/r.useHttpPath=true'],
        ['-c', KEPT],
        [],
        [],
      ],
    );
  });
});
