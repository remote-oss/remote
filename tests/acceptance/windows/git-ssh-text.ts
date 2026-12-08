/**
 * @fileoverview The text a Git-over-SSH repository server of the run gives its rows (card #4665): a repository's path
 * and its URL in the two forms Git takes, and the `known_hosts` line of the server's host key. It imports nothing from
 * the harness, so that the tools project can test it.
 */

/** The folder of the server's bare repositories. */
const REPOSITORY_FOLDER = '/srv/git';

/** A repository name the server takes: letters, digits, `.`, `_` and `-`, not starting with a dot. */
const REPOSITORY_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;

/** The path of the bare repository `name` on the server; fails on a name that would leave the folder or need quoting. */
export function repositoryPathOf(name: string): string {
  if (!REPOSITORY_NAME.test(name)) {
    throw new Error(`not a repository name: '${name}'`);
  }
  return `${REPOSITORY_FOLDER}/${name}.git`;
}

/** The URL of the repository `name` on the server at `address`, in the `ssh://` form with the port written out. */
export function sshUrlOf(address: string, name: string): string {
  return `ssh://git@${address}:22${repositoryPathOf(name)}`;
}

/** The same repository's URL in the scp form, `git@<address>:<path>`. */
export function scpUrlOf(address: string, name: string): string {
  return `git@${address}:${repositoryPathOf(name)}`;
}

/**
 * The `known_hosts` line that makes the host key `publicKey` (a `.pub` file's text: its type, its key and maybe a
 * comment) known for `address` on port 22, which the file names by the bare address. Fails on text that is not a key.
 */
export function knownHostsLineOf(address: string, publicKey: string): string {
  const [keyType = '', keyText = ''] = publicKey.trim().split(/\s+/u);
  if (!/^(?:ssh|ecdsa)-/u.test(keyType) || keyText === '') {
    throw new Error(`not a public key: '${publicKey.trim()}'`);
  }
  return `${address} ${keyType} ${keyText}`;
}
