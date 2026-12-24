import {deepStrictEqual} from 'node:assert';
import {connected, type Scene, sceneOf} from './connector.fixture.ts';
import {nestedInput, sshScene} from './connector-ssh.fixture.ts';

const SOCKET = '/home/node/.gnupg/S.gpg-agent';
const KEYBOXD_SOCKET = '/home/node/.gnupg/S.keyboxd';

/** Gives `scene` a container with GnuPG, whose relay host binds the gpg and keyboxd kinds, and a keyring of this machine's own. */
function withGnupg(scene: Scene): Scene {
  scene.gpgStatus = 0;
  scene.gpgKeyboxdSocket = KEYBOXD_SOCKET;
  scene.relayHostStart = {
    kind: 'started',
    host: {
      variables: {},
      kinds: ['ssh-agent', 'gpg', 'keyboxd'],
      dispose: () => undefined,
    },
  };
  scene.hostKeyring = [{name: 'pubring.kbx', bytes: Buffer.from('local keys')}];
  return scene;
}

/** The names of the files the scene's container was given, in order. */
function copiedNames(scene: Scene): Array<string | undefined> {
  return scene.gpgCopies.map(
    copy => /"REMOTE_OSS_GPG_FILE":"([^"]+)"/u.exec(copy)?.[1],
  );
}

/** Tells the scene's latest relay that connection `ordinal` reached the container. */
async function opened(scene: Scene, ordinal: number): Promise<void> {
  scene.relayRequests.at(-1)?.onConnectionOpened(ordinal);
  await new Promise(resolve => setImmediate(resolve));
}

describe('the GPG agent of a connect over an SSH host (card #5878, F-1004)', () => {
  it('F-1004 AC-21: a connect over the SSH host copies the files of its keyring and sets the gpg kind up for its agent, and reads nothing of this machine’s keyring', async () => {
    const {scene, gnupg, gnupgHost} = sshScene();
    withGnupg(scene);
    await scene.connector.connect(nestedInput({}));
    deepStrictEqual(
      [
        copiedNames(scene),
        scene.gpgKindsAsked,
        scene.gpgKindHosts[0] === gnupg,
        gnupgHost.asked,
      ],
      [['pubring.gpg'], [SOCKET], true, ['keyring']],
    );
  });

  it('F-1004 AC-21: the same connect on this machine copies this machine’s keyring and sets the gpg kind up for this machine’s agent', async () => {
    const scene = withGnupg(sceneOf());
    await connected(scene);
    deepStrictEqual(
      [copiedNames(scene), scene.gpgKindHosts],
      [['pubring.kbx'], [undefined]],
    );
  });

  it('F-1004 AC-21, AC-17: the host agent started on the extension host’s connection is the SSH host’s, and this machine’s is not started', async () => {
    const {scene, gnupgHost} = sshScene();
    withGnupg(scene);
    await scene.connector.connect(nestedInput({}));
    await opened(scene, 2);
    deepStrictEqual(
      [gnupgHost.asked, scene.gpgLaunches],
      [['keyring', 'launch gpg-agent'], 0],
    );
  });

  it('F-1004 AC-21, AC-22: an SSH host in keyboxd mode gets the keyboxd kind for its keyboxd, and this machine’s keyboxd is not reached', async () => {
    const {scene, gnupg, gnupgHost} = sshScene();
    withGnupg(scene);
    gnupgHost.keyring = {
      keyboxd: true,
      files: [{name: 'trustdb.gpg', bytes: Buffer.from('ssh host trust')}],
    };
    await scene.connector.connect(nestedInput({}));
    deepStrictEqual(
      [
        scene.keyboxdKindsAsked,
        scene.keyboxdKindHosts[0] === gnupg,
        copiedNames(scene),
      ],
      [[KEYBOXD_SOCKET], true, ['trustdb.gpg', 'common.conf']],
    );
  });

  it('F-1004 AC-20, AC-21: a classic SSH host and a container whose common.conf reads use-keyboxd get the SSH host’s exported keys imported, and this machine’s keys are not exported', async () => {
    const {scene, gnupgHost} = sshScene();
    withGnupg(scene);
    scene.containerGnupg = ['conf use-keyboxd'];
    scene.hostKeysText = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nLOCAL KEYS\n';
    await scene.connector.connect(nestedInput({}));
    deepStrictEqual(
      [
        gnupgHost.asked.filter(asked => asked === 'exportKeys'),
        scene.hostKeysAsked,
        scene.gpgImports.length,
        scene.gpgImports[0]?.includes(
          Buffer.from(gnupgHost.keys ?? '').toString('base64'),
        ),
      ],
      [['exportKeys'], 0, 1, true],
    );
  });

  it('F-1004 AC-20, AC-21: an SSH host that exports no keys gets nothing imported, and none of this machine’s', async () => {
    const {scene, gnupgHost} = sshScene();
    withGnupg(scene);
    scene.containerGnupg = ['conf use-keyboxd'];
    scene.hostKeysText = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nLOCAL KEYS\n';
    gnupgHost.keys = undefined;
    await scene.connector.connect(nestedInput({}));
    deepStrictEqual([scene.hostKeysAsked, scene.gpgImports], [0, []]);
  });
});
