/**
 * @fileoverview The repository's access check of Clone Repository in Container Volume from a window on an SSH host that
 * is also an engine, with no Docker on this machine (card #5025, F-1302 AC-21): the check runs on the host, so a
 * repository only this machine reaches is refused there, though the editor has this machine's git.
 *
 * The clone row itself (F-1302 AC-12, confirmation included) stands in first-clone.test.ts, in a launch of its own on a
 * profile that has never given the clone warning (card #5061).
 *
 * Linux only: the CLI-source editor needs the CLI archives, which only a job with their token can fetch.
 */

import {deepStrictEqual} from 'node:assert';
import {startServedRepository} from '../windows/broken-repository.ts';
import {
  localProgramLinked,
  putRunEnvironmentBack,
  type SshEngineHost,
  sshEngineHost,
  writeSshOnlyFolder,
} from '../windows/engine-fixture.ts';
import {setUserSetting} from '../windows/folder-windows.ts';
import {closeWindow, variable, windowState} from '../windows/harness.ts';
import {startCloneIn} from '../windows/clone-start.ts';
import {
  answerDialog,
  dialogOf,
  notifications,
  waitForDialog,
  windowTitle,
  withoutAdministratorMark,
} from '../windows/renderer.ts';
import {
  hostLines,
  ORIGIN,
  originWindow,
  removeHostClone,
} from './host-clone.ts';

const SERVER_TEMPLATE = 'remote.SSH.serverDownloadUrlTemplate';

describe('Clone Repository in Container Volume from a window on an SSH host (card #5025)', function () {
  this.timeout(1_800_000);
  let host: SshEngineHost | undefined;

  before(async () => {
    putRunEnvironmentBack();
    writeSshOnlyFolder();
    host = await sshEngineHost();
    // The host fetches the server itself on the exec-server path, from the download host's name the host's container resolves.
    await setUserSetting(
      SERVER_TEMPLATE,
      `${variable('HARNESS_DOWNLOADS_HTTP')}/ok/` + '${os}-${arch}/${commit}',
    );
  });

  after(async () => {
    await setUserSetting(SERVER_TEMPLATE, undefined);
    await host?.stop();
  });

  function engineHost(): SshEngineHost {
    if (host === undefined) {
      throw new Error('the engine host did not start');
    }
    return host;
  }

  it('F-1302 AC-21 (c5025-ssh-unreachable): a repository only this machine reaches fails the host’s access check with its dialog, and the window stays on the host with no volume or container made', async () => {
    const onlyHere = await startServedRepository(
      'ssh-only-here',
      'only-here',
      {'README.md': 'only this machine reaches this repository\n'},
      {loopbackOnly: true},
    );
    const {url} = onlyHere;
    // This machine's own git reaches the repository, so only a check on the host can find it unreachable.
    const unlinkGit = localProgramLinked('git');
    await originWindow(engineHost());
    try {
      await startCloneIn(ORIGIN, url);
      const dialog = await waitForDialog(ORIGIN, 300_000);
      const shown = {details: dialog.details, buttons: dialog.buttons};
      await answerDialog(ORIGIN, 'OK');
      const state = await windowState(ORIGIN);
      deepStrictEqual(
        {
          shown,
          remoteName: state.remoteName,
          title: withoutAdministratorMark(await windowTitle(ORIGIN)),
          after: await dialogOf(ORIGIN),
          notices: await notifications(ORIGIN),
          volumes: (
            await hostLines(
              engineHost(),
              'volume',
              'ls',
              '-q',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
          containers: (
            await hostLines(
              engineHost(),
              'ps',
              '-aq',
              '--filter',
              `label=vsch.local.repository=${url}`,
            )
          ).length,
        },
        {
          shown: {
            details: `Cannot access the repository '${url}'.`,
            buttons: ['OK'],
          },
          remoteName: 'ssh-remote',
          title: `[${ORIGIN} [SSH: ${engineHost().alias}]]`,
          after: undefined,
          notices: [],
          volumes: 0,
          containers: 0,
        },
      );
    } finally {
      unlinkGit();
      await onlyHere.stop();
      await closeWindow(ORIGIN).catch(() => undefined);
      await removeHostClone(engineHost(), url);
    }
  });
});
