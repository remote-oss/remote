/**
 * @fileoverview F-1004 AC-16, AC-18 and AC-22 (card #5877): with the run's GnuPG home in keyboxd mode, a container
 * that has GnuPG gets the host's keyboxd as a live socket and a `common.conf` that points GnuPG at it, and one that
 * has its own `common.conf` keeps it.
 */

import {deepStrictEqual} from 'node:assert';
import {rememberPage} from '../windows/renderer.ts';
import {inContainer} from './support.ts';
import {
  BAKED_COMMON_CONF,
  BAKED_COMMON_CONF_TEXT,
  WITH_KEYBOXD_GNUPG,
  addHostKey,
  gpgFolder,
  hostKey,
  stopHostAgent,
  useHostHome,
  withContainer,
} from './gpg-support.ts';

describe('a dev container with the run’s GnuPG home in keyboxd mode (card #5877, F-1004)', function () {
  this.timeout(900_000);

  let fingerprint = '';

  before(async () => {
    useHostHome('gnupg-keyboxd');
    fingerprint = await hostKey(true);
    await rememberPage('local');
  });

  after(async () => {
    await stopHostAgent().catch(() => undefined);
  });

  /** What `gpg --list-keys` of the container prints, with its first line. */
  function listedIn(containerId: string): Promise<string> {
    return inContainer(containerId, 'root', 'gpg --batch --list-keys');
  }

  it('F-1004 AC-18 (c5877-keyboxd-files): ~/.gnupg has the agent’s socket, a keyboxd socket, a common.conf and a trustdb.gpg but no pubring.kbx, and gpg --list-keys is in keyboxd mode and shows the host’s key', async () => {
    await withContainer(
      gpgFolder('c5877-keyboxd-files', WITH_KEYBOXD_GNUPG),
      async containerId => {
        const listed = await listedIn(containerId);
        deepStrictEqual(
          [
            (
              await inContainer(
                containerId,
                'root',
                'ls -A /root/.gnupg | grep -v "^private-keys-v1.d$" | sort',
              )
            ).split('\n'),
            await inContainer(
              containerId,
              'root',
              'cat /root/.gnupg/common.conf',
            ),
            listed.split('\n')[0],
            listed.includes(fingerprint),
            await inContainer(
              containerId,
              'root',
              'ps | grep -c "[k]eyboxd"',
            ).catch(() => '0'),
          ],
          [
            ['S.gpg-agent', 'S.keyboxd', 'common.conf', 'trustdb.gpg'],
            'use-keyboxd',
            '[keyboxd]',
            true,
            '0',
          ],
        );
      },
    );
  });

  it('F-1004 AC-16 (c5877-keyboxd-live): a key added to the host’s keyboxd after the container is connected is listed in the container at once, with no reconnect', async () => {
    await withContainer(
      gpgFolder('c5877-keyboxd-live', WITH_KEYBOXD_GNUPG),
      async containerId => {
        const before = await listedIn(containerId);
        const added = await addHostKey('Late Key <c5877-late@example.invalid>');
        const after = await listedIn(containerId);
        deepStrictEqual(
          [
            before.includes(added),
            after.includes(added),
            after.includes('Late Key'),
          ],
          [false, true, true],
        );
      },
    );
  });

  it('F-1004 AC-22 (c5877-keyboxd-baked-conf): an image that has its own common.conf for keyboxd keeps it, runs no keyboxd, gets the live socket and trustdb.gpg and no pubring.kbx, and lists a key added to the host afterward at once', async () => {
    await withContainer(
      gpgFolder(
        'c5877-keyboxd-baked',
        `${WITH_KEYBOXD_GNUPG}\n${BAKED_COMMON_CONF}`,
      ),
      async containerId => {
        const before = await listedIn(containerId);
        const added = await addHostKey(
          'Baked Late <c5877-baked@example.invalid>',
        );
        const after = await listedIn(containerId);
        deepStrictEqual(
          [
            await inContainer(
              containerId,
              'root',
              'cat /root/.gnupg/common.conf',
            ),
            (
              await inContainer(
                containerId,
                'root',
                'ls -A /root/.gnupg | grep -v "^private-keys-v1.d$" | sort',
              )
            ).split('\n'),
            await inContainer(
              containerId,
              'root',
              'ps | grep -c "[k]eyboxd"',
            ).catch(() => '0'),
            before.includes(fingerprint),
            before.includes(added),
            after.includes(added),
          ],
          [
            BAKED_COMMON_CONF_TEXT.trimEnd(),
            ['S.gpg-agent', 'S.keyboxd', 'common.conf', 'trustdb.gpg'],
            '0',
            true,
            false,
            true,
          ],
        );
      },
    );
  });
});
