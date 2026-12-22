import {deepStrictEqual, throws} from 'node:assert';
import {
  knownHostsLineOf,
  repositoryPathOf,
  scpUrlOf,
  sshUrlOf,
} from '../tests/acceptance/windows/git-ssh-text.ts';

describe('the text of the Git-over-SSH repository server (card #4665)', () => {
  it('#4665: a repository’s path is under /srv/git with .git added, for letters, digits, dots, underscores and dashes', () => {
    deepStrictEqual(
      ['c180-clone', 'Repo_2.v1', '_under', '-dash'].map(repositoryPathOf),
      [
        '/srv/git/c180-clone.git',
        '/srv/git/Repo_2.v1.git',
        '/srv/git/_under.git',
        '/srv/git/-dash.git',
      ],
    );
  });

  it('#4665: a name that is empty, starts with a dot, or holds a slash, a space or a quote is refused, naming it', () => {
    for (const name of ['', '.hidden', '..', 'a/b', 'a b', "it's"]) {
      throws(() => repositoryPathOf(name), {
        message: `not a repository name: '${name}'`,
      });
    }
  });

  it('#4665: the ssh:// URL writes the port, and the scp form has a colon before the absolute path', () => {
    deepStrictEqual(
      [
        sshUrlOf('172.17.0.3', 'c180-clone'),
        scpUrlOf('172.17.0.3', 'c180-clone'),
      ],
      [
        'ssh://git@172.17.0.3:22/srv/git/c180-clone.git',
        'git@172.17.0.3:/srv/git/c180-clone.git',
      ],
    );
  });

  it('#4665: a URL of a name the server refuses is refused too, in either form', () => {
    const refusals = [
      () => sshUrlOf('172.17.0.3', '../etc'),
      () => scpUrlOf('172.17.0.3', 'a b'),
    ].map(build => {
      try {
        return build();
      } catch (error) {
        return (error as Error).message;
      }
    });
    deepStrictEqual(refusals, [
      "not a repository name: '../etc'",
      "not a repository name: 'a b'",
    ]);
  });

  it('#4665: the known_hosts line is the bare address, the key type and the key, without the .pub file’s comment or line end', () => {
    deepStrictEqual(
      [
        knownHostsLineOf('172.17.0.3', 'ssh-ed25519 AAAAC3Nza root@server\n'),
        knownHostsLineOf('172.17.0.3', 'ssh-ed25519 AAAAC3Nza'),
        knownHostsLineOf(
          '172.17.0.3',
          'ecdsa-sha2-nistp256 AAAAE2Vj  two words\n',
        ),
      ],
      [
        '172.17.0.3 ssh-ed25519 AAAAC3Nza',
        '172.17.0.3 ssh-ed25519 AAAAC3Nza',
        '172.17.0.3 ecdsa-sha2-nistp256 AAAAE2Vj',
      ],
    );
  });

  it('#4665: text that is not a public key, empty, a type alone or another first word, is refused, naming it', () => {
    for (const text of ['', '  \n', 'ssh-ed25519', 'Permission denied AAAA']) {
      throws(() => knownHostsLineOf('172.17.0.3', text), {
        message: `not a public key: '${text.trim()}'`,
      });
    }
  });
});
