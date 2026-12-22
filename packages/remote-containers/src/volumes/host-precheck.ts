/**
 * @fileoverview The access pre-check of a clone for a window on an SSH host: the same `git ls-remote`, spawned on the
 * host through its exec server, so the host's own network and credentials decide. The client's askpass relay does not
 * reach the host, so no relay is opened there and git's prompt is off: a repository that needs a question is unreachable.
 */

import type {SshHost} from '../connect/ssh-connect.ts';
import type {PrecheckPorts} from './precheck.ts';

/** The pre-check's ports over the SSH host `host`: git is run there, and no relay answers its questions. */
export function hostPrecheckPorts(host: SshHost): PrecheckPorts {
  const gitHost = host.engineFor('git');
  return {
    openRelay: () =>
      Promise.resolve({environment: {}, close: () => Promise.resolve()}),
    runGit: async (gitArguments, environment, cancellation) => {
      const outcome = await gitHost.run(
        gitArguments,
        {kind: 'none'},
        {environment, cancellation},
      );
      return outcome.kind === 'ran' ? (outcome.status ?? null) : null;
    },
  };
}
