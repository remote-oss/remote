/**
 * @fileoverview What the tests of the shared connection share: the `ssh` request the helper is given and the line
 * `ssh -v` prints when the login is done.
 */

import type {LoginTarget, SshRequest} from '../../src/index.ts';

/** The line of `ssh -v` that says the login succeeded. */
export const AUTHENTICATED =
  'Authenticated to 192.0.2.10 ([192.0.2.10]:22) using "publickey".\n';

/** The target of a run that connects to it directly, the host `AUTHENTICATED` names. */
export const DIRECT_TARGET: LoginTarget = {
  hostName: '192.0.2.10',
  port: '22',
  proxied: false,
};

/** The same target reached through a jump host. */
export const PROXIED_TARGET: LoginTarget = {...DIRECT_TARGET, proxied: true};

/** The login line the jump host's own run prints before the target's questions. */
export const HOP_AUTHENTICATED =
  'Authenticated to 192.0.2.20 ([192.0.2.20]:2222) using "password".\n';

/** The target's login line in a run through a jump host. */
export const PROXIED_AUTHENTICATED =
  'Authenticated to 192.0.2.10 (via proxy) using "password".\n';

/** What a session reports once ssh has authenticated and the bootstrap has reached the commands. */
export function authenticate(
  session:
    {error(chunk: string): void; output(chunk: string): void} | undefined,
): void {
  session?.error(AUTHENTICATED);
  session?.output('LAYER1-READY\n');
}

/** What the client lookup found for the host `harness`, as the helper's welcome carries it. */
export const RUN_FACTS = {
  sshProgram: 'ssh',
  scpProgram: 'scp',
  effective: {
    hostName: 'harness',
    user: 'dev',
    port: '22',
    localForwards: [],
    clearAllForwardings: false,
    proxied: false,
  },
};

/** The `ssh` run of a connection to the host `harness`. */
export const SSH_REQUEST: SshRequest = {
  purpose: 'connection',
  target: {host: 'harness'},
  settings: {
    configFile: '',
    connectTimeout: 15,
    permitPtyAllocation: false,
    remoteCommandInEffect: false,
  },
  effective: {
    hostName: 'harness',
    user: 'dev',
    port: '22',
    localForwards: [],
    clearAllForwardings: false,
    proxied: false,
  },
  programs: {sshProgram: 'ssh', scpProgram: 'scp'},
  homeFolder: '/home/dev',
  platform: 'linux',
};
