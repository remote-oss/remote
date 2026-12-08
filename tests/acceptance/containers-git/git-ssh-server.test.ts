/**
 * @fileoverview The Git-over-SSH repository server of the F-1003 rows (card #4665): a container of the run's engine, on
 * the network dev containers use, given the run's agent's socket and the server's host key as its only known host, lists
 * a repository of the server when the agent holds the fixture's key, and is refused without it. A host key the
 * container doesn't know is refused too, so no row needs to turn host key checking off.
 */

import {deepStrictEqual} from 'node:assert';
import {ownEngineDocker} from '../windows/engine-fixture.ts';
import {
  agentHoldsNoKey,
  GIT_SSH_IMAGE,
  gitSshServer,
  type GitSshServer,
  withClientKey,
} from '../windows/git-ssh-server.ts';
import {runLabelArguments, variable} from '../windows/harness.ts';

/** What `git ls-remote` printed in the container, or the lines of what it failed with. */
interface Listing {
  listed: string[];
  refused: string[];
}

/**
 * What `git ls-remote <url>` does in a throwaway container of the run's engine whose `SSH_AUTH_SOCK` is the run's agent's
 * socket and whose only known host is `knownHosts`, with host key checking strict and no question asked.
 */
async function listingOf(url: string, knownHosts: string): Promise<Listing> {
  try {
    const output = await ownEngineDocker(
      'run',
      '--rm',
      ...runLabelArguments(),
      '--volume',
      `${variable('HARNESS_AGENT_SOCKET')}:/run/agent.sock`,
      '--env',
      'SSH_AUTH_SOCK=/run/agent.sock',
      '--env',
      `KNOWN_HOSTS=${knownHosts}`,
      '--env',
      'GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/known_hosts',
      '--entrypoint',
      '/bin/sh',
      GIT_SSH_IMAGE,
      '-c',
      'printf "%s\\n" "$KNOWN_HOSTS" > /run/known_hosts && exec git ls-remote "$0"',
      url,
    );
    return {listed: output.split('\n'), refused: []};
  } catch (error) {
    const {stderr = ''} = error as {stderr?: string};
    // ssh ends the lines it writes itself with a carriage return as well.
    return {
      listed: [],
      refused: stderr
        .trim()
        .split('\n')
        .map(line => line.trimEnd()),
    };
  }
}

/** The refs a listing names, and whether they all name one commit. */
function refsOf(listing: Listing): {refs: string[]; oneCommit: boolean} {
  const pairs = listing.listed.map(line => line.split('\t'));
  const commits = new Set(pairs.map(([commit = '']) => commit));
  return {
    refs: pairs.map(([, ref = '']) => ref),
    oneCommit:
      commits.size === 1 && /^[0-9a-f]{40}$/u.test([...commits][0] ?? ''),
  };
}

describe('the Git-over-SSH repository server (card #4665)', function () {
  this.timeout(600_000);
  let server: GitSshServer;

  before(async () => {
    server = await gitSshServer();
    await server.repository('c4665-listed', {
      'README.md': 'listed\n',
      'nested/file.txt': 'nested\n',
    });
  });

  after(async () => {
    await server.stop();
  });

  it('#4665 (agent-key): with the fixture’s key in the run’s agent, a container given the agent’s socket lists the repository’s main branch by its ssh:// URL and by its scp form, with the host key checked', async () => {
    const state = await withClientKey(server, async () => ({
      sshForm: refsOf(
        await listingOf(server.urlFor('c4665-listed'), server.knownHostsLine),
      ),
      scpForm: refsOf(
        await listingOf(
          server.scpUrlFor('c4665-listed'),
          server.knownHostsLine,
        ),
      ),
    }));
    deepStrictEqual(
      {...state, agentEmptyAfter: await agentHoldsNoKey()},
      {
        sshForm: {refs: ['HEAD', 'refs/heads/main'], oneCommit: true},
        scpForm: {refs: ['HEAD', 'refs/heads/main'], oneCommit: true},
        agentEmptyAfter: true,
      },
    );
  });

  it('#4665 (no-key): with the run’s agent holding no key, the server refuses the same container with Permission denied (publickey)', async () => {
    const agentEmpty = await agentHoldsNoKey();
    const listing = await listingOf(
      server.urlFor('c4665-listed'),
      server.knownHostsLine,
    );
    deepStrictEqual(
      {
        agentEmpty,
        listed: listing.listed,
        refused: listing.refused.some(line =>
          line.endsWith(': Permission denied (publickey).'),
        ),
      },
      {agentEmpty: true, listed: [], refused: true},
    );
  });

  it('#4665 (unknown-host): with no known host, the container refuses the server’s host key, so a row reaches the server only with the line the fixture gives', async () => {
    const listing = await listingOf(server.urlFor('c4665-listed'), '');
    deepStrictEqual(
      {
        listed: listing.listed,
        refused: listing.refused.includes('Host key verification failed.'),
      },
      {listed: [], refused: true},
    );
  });
});
