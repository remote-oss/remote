import {deepStrictEqual} from 'node:assert';
import {
  type CloneRelay,
  cloneArguments,
  commitFetchArguments,
  deepenArguments,
  pathKeptOptions,
} from '../../src/volumes/git-arguments.ts';

const HTTPS_URL = 'https://example.com/o/r.git';
const SCP_URL = 'git@example.com:o/r.git';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const KEPT = `credential.${HTTPS_URL}.useHttpPath=true`;
const RELAY: CloneRelay = {
  environment: {REMOTE_CONTAINERS_IPC: '/tmp/remote-oss-abc123/ipc.sock'},
  helperArguments: ['-c', 'credential.helper=!node /x/relay-ipc.js'],
};

/** Whether the option is among the arguments of a git call, and before its subcommand. */
function keptBefore(argumentsOf: string[], subcommand: string): boolean {
  const option = argumentsOf.indexOf(KEPT);
  return option > 0 && option < argumentsOf.indexOf(subcommand);
}

/** The three calls of the clone for `url`, with `relay` or none. */
function callsOf(url: string, relay?: CloneRelay): string[][] {
  return [
    cloneArguments('c1', {urlToClone: url}, 'typed', '/w/r', relay),
    commitFetchArguments('c1', url, COMMIT, 'typed', '/w/r', relay),
    deepenArguments('c1', url, 'typed', '/w/r', relay),
  ];
}

describe('the path of the remote URL in the credential requests of the clone’s git calls (F-0701 AC-80, BR-20)', () => {
  it('with the relay, an https URL gives the clone, the commit fetch and the history fetch the option before their subcommand', () => {
    const [clone = [], fetch = [], deepen = []] = callsOf(HTTPS_URL, RELAY);
    deepStrictEqual(
      [
        keptBefore(clone, 'clone'),
        keptBefore(fetch, 'fetch'),
        keptBefore(deepen, 'fetch'),
      ],
      [true, true, true],
    );
  });

  it('with no relay the calls mention no credential at all, whatever the URL', () => {
    deepStrictEqual(
      callsOf(HTTPS_URL).map(call =>
        call.some(entry => entry.includes('credential')),
      ),
      [false, false, false],
    );
  });

  it('a URL that is not http(s) gives those calls no such option, relay or not', () => {
    deepStrictEqual(
      callsOf(SCP_URL, RELAY).map(call =>
        call.some(entry => entry.includes('useHttpPath')),
      ),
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

  it('a URL with an = or a line break gets no option, because git splits -c at its first =', () => {
    deepStrictEqual(
      [
        pathKeptOptions('https://example.com/o/r?x=1'),
        pathKeptOptions('https://example.com/o/r\nx'),
        pathKeptOptions('https://example.com/o/r\rx'),
        callsOf('https://example.com/o/r?x=1', RELAY).map(call =>
          call.some(entry => entry.includes('useHttpPath')),
        ),
      ],
      [[], [], [], [false, false, false]],
    );
  });
});
