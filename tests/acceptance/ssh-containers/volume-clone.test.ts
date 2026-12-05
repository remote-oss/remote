/**
 * @fileoverview Clone Repository in Container Volume from a window on an SSH host that has Docker (card #4188, F-0704
 * AC-30, the clauses that need no Git configuration copy): the bootstrap container is in the SSH host's engine and
 * not the local one's, it binds the host's Docker socket, and the window that connects is titled with the host.
 */

import {deepStrictEqual} from 'node:assert';
import {appendFileSync} from 'node:fs';
import path from 'node:path';
import {
  closeWindow,
  connectedToContainer,
  containersLog,
  inWindow,
  variable,
  waitFor,
  windowEvents,
} from '../windows/harness.ts';
import {
  ownEngineDocker,
  sshEngine,
  type SshEngine,
} from '../windows/engine-fixture.ts';
import {windowTitle} from '../windows/renderer.ts';
import {
  bootstrapContainers,
  removeClone,
  startCloneIn,
} from '../containers-volume/volume-clones.ts';

/** The repository the row clones, and the folder it makes. */
const REPOSITORY = 'https://github.com/microsoft/vscode-remote-try-node';
const FOLDER = 'vscode-remote-try-node';

/** The alias of the SSH host in the run's ssh_config, which is its name in the window's title. */
const ALIAS = 'engine-host';

/** The folder of the SSH host's account the window that starts the clone opens. */
const HOME_FOLDER = 'c4188-ssh-clone';

describe('Clone Repository in Container Volume from a window on an SSH host with Docker (card #4188, F-0704 AC-30)', function () {
  this.timeout(1_800_000);
  let host: SshEngine;

  /** What `docker` prints on the SSH host, through the daemon of its own container. */
  function onHostEngine(...argv: string[]): Promise<string> {
    return ownEngineDocker('exec', host.container, 'docker', ...argv);
  }

  before(async () => {
    await removeClone(REPOSITORY);
    host = await sshEngine({downloads: true});
    const folder = variable('HARNESS_RUN_FOLDER').replaceAll('\\', '/');
    appendFileSync(
      variable('HARNESS_SSH_CONFIG'),
      [
        '',
        `Host ${ALIAS}`,
        '  HostName 127.0.0.1',
        `  Port ${host.port}`,
        '  User engine',
        `  IdentityFile ${path.posix.join(folder, 'id_ed25519')}`,
        '  IdentitiesOnly yes',
        '  IdentityAgent none',
        '  StrictHostKeyChecking accept-new',
        '  BatchMode yes',
        '  ConnectTimeout 10',
        `  UserKnownHostsFile ${path.posix.join(folder, 'known_hosts')}`,
        '',
      ].join('\n'),
    );
  });

  after(async () => {
    await removeClone(REPOSITORY);
    await host.stop();
  });

  it('F-0704 AC-30 (c4188-ssh-host): the bootstrap container of a clone started in a window on an SSH host with Docker is in that host’s engine, not the local one’s, binds /var/run/docker.sock to /var/run/docker.sock, and the window that connects is titled with the host', async () => {
    await ownEngineDocker(
      'exec',
      host.container,
      'sh',
      '-c',
      `install -d -o engine -g engine /home/engine/${HOME_FOLDER}`,
    );
    await inWindow(
      'local',
      'acceptance.agent.openWindow',
      `vscode-remote://ssh-remote+${ALIAS}/home/engine/${HOME_FOLDER}`,
    );
    await waitFor(
      `window ${HOME_FOLDER} to activate its agent`,
      () => windowEvents(HOME_FOLDER).some(each => each.event === 'activated'),
      300_000,
    );
    await startCloneIn(HOME_FOLDER, REPOSITORY);
    let bootstrap = '';
    let mounts = '';
    let localBootstraps = 0;
    try {
      await waitFor(
        'the bootstrap container in the SSH host’s engine',
        async () => {
          localBootstraps += (await bootstrapContainers()).length;
          bootstrap = (
            await onHostEngine(
              'ps',
              '-q',
              '--filter',
              'ancestor=vsc-volume-bootstrap:latest',
            )
          ).trim();
          if (bootstrap === '') {
            return false;
          }
          mounts = (
            await onHostEngine(
              'inspect',
              '--format',
              '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}}>{{.Destination}} {{end}}{{end}}',
              bootstrap,
            )
          ).trim();
          return true;
        },
        900_000,
      );
    } catch (caught) {
      const logs = await ownEngineDocker(
        'exec',
        host.container,
        'sh',
        '-c',
        'find /home/engine -name "*.log" -newer /etc/hostname | head -20; for f in $(find /home/engine -name "*ontainers*.log" | head -3); do echo == $f; tail -40 $f; done',
      ).catch(String);
      const state = await onHostEngine('ps', '-a').catch(String);
      const images = await onHostEngine('images').catch(String);
      throw new Error(
        `${String(caught)}\n${state}\n${images}\n${logs}\n${containersLog().slice(-60).join('\n')}`,
        {
          cause: caught,
        },
      );
    }
    await connectedToContainer(FOLDER, 900_000);
    deepStrictEqual(
      {
        inHostEngine: bootstrap !== '',
        localBootstraps,
        mounts,
        title: await windowTitle(FOLDER),
      },
      {
        inHostEngine: true,
        localBootstraps: 0,
        mounts: '/var/run/docker.sock>/var/run/docker.sock',
        title: `[${FOLDER} [Dev Container: Node.js @ ${ALIAS}]]`,
      },
    );
    await closeWindow(FOLDER);
    await closeWindow(HOME_FOLDER);
  });
});
