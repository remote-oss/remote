/**
 * @fileoverview The SSH host that is also an engine (card #4327): a Remote - SSH window opens on it with the editor
 * having no engine of its own, and the host's own engine answers where the window's folder lives. The rows of F-1302
 * that need a container really started on the SSH host use this host.
 *
 * Linux, Windows and macOS: the host is a Linux container of the job's own engine on all three, so the row holds on each
 * client. The client's programs in `ssh-only-bin` are the image's own: copies of the `.exe` files of the Windows image's
 * System32\OpenSSH, links to the macOS runner's `/usr/bin/ssh` and the distribution's on Linux.
 */

import {deepStrictEqual} from 'node:assert';
import {
  editorEngine,
  logged,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {
  closeWindow,
  inWindow,
  waitFor,
  windowState,
} from '../windows/harness.ts';

const FOLDER = 'c4327-engine-host';

/** How long a window on the engine host may take to read its folder: the server's download and install come first. */
const WINDOW_READS_FOLDER_MILLISECONDS = 240_000;

describe('a Remote - SSH window on an SSH host that is also an engine (card #4327)', function () {
  this.timeout(600_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    await logged(
      'engine-host: the run PATH and DOCKER_HOST back',
      putRunEnvironmentBack,
    );
    await logged('engine-host: the ssh-only folder', writeSshOnlyFolder);
    host = await logged('engine-host: the engine host', sshEngineHost);
  });

  after(async () => {
    await host?.stop();
  });

  it('tooling-4327 (engine-host): the editor has no engine, the window opens on the host, its folder is on the host’s own file system and the host’s own docker answers there', async () => {
    const engineHost = host;
    if (engineHost === undefined) {
      throw new Error('the engine host did not start');
    }
    const harness = await editorEngine();
    await engineHost.open(FOLDER);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(FOLDER, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        WINDOW_READS_FOLDER_MILLISECONDS,
      );
      const editor = await editorEngine(FOLDER);
      deepStrictEqual(
        {
          harness,
          editor,
          remote: (await windowState(FOLDER)).remoteName,
          folder: (
            await engineHost.inHost('ls', '-d', `/home/engine/${FOLDER}`)
          ).trim(),
          engine: (
            await engineHost.inHost(
              'docker',
              'version',
              '--format',
              '{{.Server.Os}}',
            )
          ).trim(),
        },
        {
          harness: {dockerHost: null, dockerPrograms: []},
          editor: {dockerHost: null, dockerPrograms: []},
          remote: 'ssh-remote',
          folder: `/home/engine/${FOLDER}`,
          engine: 'linux',
        },
      );
    } finally {
      await closeWindow(FOLDER).catch(() => undefined);
    }
  });
});
