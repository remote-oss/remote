/**
 * @fileoverview The SSH host that is also an engine (card #4327): a Remote - SSH window opens on it with the editor
 * having no engine of its own, and the host's own engine answers where the window's folder lives. The rows of F-1302
 * that need a container really started on the SSH host use this host.
 *
 * Linux, Windows and macOS: the host is a Linux container of the job's own engine on all three, so the row holds on each
 * client. The client's `ssh` in `ssh-only-bin` is the image's own: OpenSSH from the Windows image's System32\OpenSSH, the
 * macOS runner's `/usr/bin/ssh`, and the distribution's on Linux.
 */

import {deepStrictEqual} from 'node:assert';
import {
  editorEngine,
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

describe('a Remote - SSH window on an SSH host that is also an engine (card #4327)', function () {
  this.timeout(600_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    await writeSshOnlyFolder();
    host = await sshEngineHost();
  });

  after(async () => {
    await host?.stop();
  });

  it('F-1302 (c4327-engine-host): the editor has no engine, the window opens on the host, its folder is on the host’s own file system and the host’s own docker answers there', async () => {
    const engineHost = host;
    if (engineHost === undefined) {
      throw new Error('the engine host did not start');
    }
    const editor = await editorEngine();
    await engineHost.open(FOLDER);
    try {
      await waitFor(
        'the window to read its folder',
        () =>
          inWindow(FOLDER, 'acceptance.agent.statFolder').then(
            () => true,
            () => false,
          ),
        60_000,
      );
      deepStrictEqual(
        {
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
