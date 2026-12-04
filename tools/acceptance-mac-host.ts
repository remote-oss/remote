/**
 * @fileoverview The macOS SSH host of the `mac-host` launch. The platform workflow's macOS job runs on a hosted macOS
 * machine whose own sshd listens on port 22 with Remote Login on; the job gives the runner's account a key and passes
 * the account and the key as HARNESS_MACHOST_*. The run gives the launch's windows one alias for that machine,
 * `mac-self`, whose platform the launch stores, and refuses the launch where there is no such server.
 */

import {answersOn, sshHostBlock} from './acceptance-windows-host.ts';

/** The alias the `mac-host` launch's windows open: the client's own machine, as a macOS host. */
const MAC_HOST_ALIAS = 'mac-self';

/** The port of macOS' own sshd, which HARNESS_MACHOST_PORT overrides. */
const SSHD_PORT = 22;

/** The variables the platform workflow's macOS job exports for the run's macOS SSH host. */
export interface MacHostVariables {
  HARNESS_MACHOST_PORT?: string;
  HARNESS_MACHOST_USER?: string;
  HARNESS_MACHOST_IDENTITY?: string;
}

/**
 * The block of the run's ssh_config for the macOS SSH host that `environment` names, once its server answers. A client
 * that is not macOS (`platform`), a variable that is missing and a server that does not answer each refuse the launch,
 * so its rows never run against another host.
 */
export async function macHostBlock(
  environment: Readonly<MacHostVariables>,
  platform: NodeJS.Platform,
  knownHosts: string,
  answers: (port: number) => Promise<boolean> = answersOn,
): Promise<string> {
  if (platform !== 'darwin') {
    throw new Error(
      `the mac-host launch needs a macOS client, whose own sshd the platform workflow's macOS job gives a key; this one is ${platform}`,
    );
  }
  const port = Number(environment.HARNESS_MACHOST_PORT ?? SSHD_PORT);
  const user = environment.HARNESS_MACHOST_USER ?? '';
  const identity = environment.HARNESS_MACHOST_IDENTITY ?? '';
  if (!Number.isInteger(port) || port <= 0 || user === '' || identity === '') {
    throw new Error(
      `the mac-host launch needs HARNESS_MACHOST_USER and HARNESS_MACHOST_IDENTITY, and a valid HARNESS_MACHOST_PORT if any, which the platform workflow's macOS job sets; this run has ${JSON.stringify(environment)}`,
    );
  }
  if (!(await answers(port))) {
    throw new Error(
      `the mac-host launch needs the client's own sshd on port ${String(port)}, and nothing answers there`,
    );
  }
  return sshHostBlock({
    aliases: [MAC_HOST_ALIAS],
    hostName: 'localhost',
    port,
    user,
    identity,
    knownHosts,
    platform,
  });
}
