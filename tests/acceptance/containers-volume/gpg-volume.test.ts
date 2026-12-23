/**
 * @fileoverview F-1004 AC-19 (card #5822): a repository cloned in a container volume gets the host's GnuPG agent
 * forwarded as a connect of a folder does: the agent's socket, the host's keyring files and live signing.
 */

import {deepStrictEqual} from 'node:assert';
import {
  hostColons,
  hostKey,
  stopHostAgent,
  validityOf,
  WITH_GNUPG,
} from '../containers-agent/gpg-support.ts';
import {inContainer} from '../containers-agent/support.ts';
import {startServedRepository} from '../windows/broken-repository.ts';
import {
  closeWindow,
  connectedToContainer,
  variable,
} from '../windows/harness.ts';
import {
  dialogOf,
  noticesOnceSettled,
  rememberPage,
} from '../windows/renderer.ts';
import {
  clonedVolumes,
  containersWith,
  removeClone,
  startClone,
} from './volume-clones.ts';

const NAME = 'c5822-volume';

describe('GnuPG agent forwarding in a clone in a container volume (card #5822, F-1004)', function () {
  this.timeout(1_800_000);
  let fingerprint = '';

  before(async () => {
    fingerprint = await hostKey();
    await rememberPage('local');
  });

  after(async () => {
    await stopHostAgent().catch(() => undefined);
  });

  it('F-1004 AC-19 (c5822-volume): a repository cloned in a container volume has the agent’s socket and both keyring files in the remote user’s ~/.gnupg, shows the host’s key with the host’s validity, makes a signature with no private key in the container, and raises no notification or dialog', async () => {
    const repository = await startServedRepository(NAME, NAME, {
      '.devcontainer/devcontainer.json': `${JSON.stringify({
        name: 'Volume',
        build: {dockerfile: 'Dockerfile'},
        remoteUser: 'node',
      })}\n`,
      '.devcontainer/Dockerfile': `FROM ${variable('HARNESS_DEVCONTAINER_IMAGE')}\n${WITH_GNUPG}\n`,
    });
    try {
      await removeClone(repository.url);
      await startClone(repository.url);
      await connectedToContainer(NAME, 900_000);
      const volume = String(
        (await clonedVolumes(repository.url))[0]?.split(' ')[0],
      );
      const containerId = String(
        (await containersWith(`vsch.local.repository.volume=${volume}`))[0],
      );
      const noticed = (await noticesOnceSettled(NAME)).filter(text =>
        /gpg|gnupg|keyring|agent/iu.test(text),
      );
      const files = await inContainer(
        containerId,
        'node',
        'ls -A /home/node/.gnupg; test -S /home/node/.gnupg/S.gpg-agent && echo socket',
      );
      const listed = await inContainer(
        containerId,
        'node',
        'gpg --batch --with-colons --list-keys',
      );
      const signed = await inContainer(
        containerId,
        'node',
        'echo test | gpg --batch --clearsign',
      );
      const privateKeys = await inContainer(
        containerId,
        'node',
        'test -e /home/node/.gnupg/private-keys-v1.d && echo yes || echo no',
      );
      deepStrictEqual(
        [
          files.split('\n'),
          listed.includes(fingerprint),
          validityOf(listed),
          signed.includes('-----BEGIN PGP SIGNATURE-----'),
          privateKeys,
          noticed,
          await dialogOf(NAME),
        ],
        [
          ['S.gpg-agent', 'pubring.kbx', 'trustdb.gpg', 'socket'],
          true,
          validityOf(await hostColons()),
          true,
          'no',
          [],
          undefined,
        ],
      );
      await closeWindow(NAME);
    } finally {
      await removeClone(repository.url);
      await repository.stop();
    }
  });
});
