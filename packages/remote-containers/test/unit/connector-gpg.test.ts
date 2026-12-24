import {deepStrictEqual} from 'node:assert';
import {connected, loggedAt, type Scene, sceneOf} from './connector.fixture.ts';

const SOCKET = '/home/node/.gnupg/S.gpg-agent';
const KEYBOXD_SOCKET = '/home/node/.gnupg/S.keyboxd';

/** A scene whose container has GnuPG, whose relay host binds the gpg kind, and whose host keyring has both files. */
function gpgScene(): Scene {
  const scene = sceneOf();
  scene.gpgStatus = 0;
  scene.relayHostStart = {
    kind: 'started',
    host: {
      variables: {},
      kinds: ['ssh-agent', 'gpg'],
      dispose: () => undefined,
    },
  };
  scene.hostKeyring = [
    {name: 'pubring.kbx', bytes: Buffer.from('host keys')},
    {name: 'trustdb.gpg', bytes: Buffer.from('host trust')},
  ];
  return scene;
}

describe('the GPG agent in the connect (F-1004, card #5719)', () => {
  it('F-1004 AC-1, AC-2, BR-12: with GnuPG in the container the gpg kind is asked for at the socket gpgconf names, and once the relay host binds it each keyring file goes to the home gpgconf names, as the remote user', async () => {
    const scene = gpgScene();
    await connected(scene);
    const [pubring, trust] = scene.gpgCopies;
    deepStrictEqual(
      [
        scene.gpgAsks,
        scene.gpgKindsAsked,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        scene.gpgCopies.length,
        pubring?.includes('--user node'),
        pubring?.includes('"REMOTE_OSS_GPG_HOME":"/home/node/.gnupg"'),
        pubring?.includes('"REMOTE_OSS_GPG_FILE":"pubring.kbx"'),
        trust?.includes('"REMOTE_OSS_GPG_FILE":"trustdb.gpg"'),
      ],
      [1, [SOCKET], ['ssh-agent', 'ipc', 'gpg'], 2, true, true, true, true],
    );
  });

  it('F-1004 BR-7, AC-12: the kind sets no variable, so none of the connection’s environment names GnuPG', async () => {
    const scene = gpgScene();
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {REMOTE_CONTAINERS_IPC: '/tmp/i.sock'},
        kinds: ['gpg'],
        dispose: () => undefined,
      },
    };
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgKindsAsked,
        scene.gpgCopies.length,
        scene.relayHostRequests[0]?.kinds
          .find(kind => kind.kind === 'gpg')
          ?.variables('/x'),
      ],
      [[SOCKET], 2, {}],
    );
  });

  it('F-1004 AC-25, PRE-3: a container with no gpg, gpgconf or gpg-agent gets no kind and no copy, silently', async () => {
    const scene = gpgScene();
    scene.gpgStatus = 3;
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgAsks,
        scene.gpgKindsAsked,
        scene.gpgCopies,
        loggedAt(scene, 'warn').filter(line => line.includes('GnuPG')),
      ],
      [1, [], [], []],
    );
  });

  it('F-1004 BR-12: a gpgconf that fails is logged at warn, and the connect goes on without the kind', async () => {
    const scene = gpgScene();
    scene.gpgStatus = 4;
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgKindsAsked,
        scene.gpgCopies,
        loggedAt(scene, 'warn').filter(line => line.includes('GnuPG')),
      ],
      [
        [],
        [],
        [
          'GnuPG in the container was not asked: gpgconf did not name the agent socket and the home folder (exit 4)',
        ],
      ],
    );
  });

  it('F-1004 AC-25: a kind the relay host could not bind (a live socket, or anything else at the path) is not set up, and nothing is copied', async () => {
    const scene = gpgScene();
    scene.relayHostStart = {
      kind: 'started',
      host: {variables: {}, kinds: ['ssh-agent'], dispose: () => undefined},
    };
    await connected(scene);
    deepStrictEqual([scene.gpgKindsAsked, scene.gpgCopies], [[SOCKET], []]);
  });

  it('F-1004 AC-32, AC-33: two consecutive connects of one window and container each ask for the gpg kind at the same socket, so a reload takes the path back from whatever holds it', async () => {
    const scene = gpgScene();
    await connected(scene);
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgKindsAsked,
        scene.relayHostRequests.map(request =>
          request.kinds.map(kind => kind.kind),
        ),
      ],
      [
        [SOCKET, SOCKET],
        [
          ['ssh-agent', 'ipc', 'gpg'],
          ['ssh-agent', 'ipc', 'gpg'],
        ],
      ],
    );
  });

  it('F-1004 AC-6: a host with no keyring files copies nothing, though the kind is set up', async () => {
    const scene = gpgScene();
    scene.hostKeyring = [];
    await connected(scene);
    deepStrictEqual([scene.gpgKindsAsked, scene.gpgCopies], [[SOCKET], []]);
  });

  it('F-1004 AC-2: a copy whose script fails is logged at warn for its file, and the connect completes', async () => {
    const scene = gpgScene();
    scene.gpgCopyStatus = 6;
    await connected(scene);
    deepStrictEqual(
      loggedAt(scene, 'warn').filter(line => line.includes('copied')),
      [
        'pubring.kbx was not copied: its script ended with status 6',
        'trustdb.gpg was not copied: its script ended with status 6',
      ],
    );
  });

  /** Lets the not awaited start of the host's agent run to its end. */
  function settled(): Promise<unknown> {
    return new Promise(resolve => setImmediate(resolve));
  }

  /** Tells the scene's latest relay that connection `ordinal` reached the container, as core's connections do. */
  async function opened(scene: Scene, ordinal: number): Promise<void> {
    scene.relayRequests.at(-1)?.onConnectionOpened(ordinal);
    await settled();
  }

  it('F-1004 AC-17: the host’s agent is started once, on the second connection through the relay, which is the remote extension host’s, and not when the connect returns or on the first, the management one', async () => {
    const scene = gpgScene();
    await connected(scene);
    const atConnected = scene.gpgLaunches;
    await opened(scene, 1);
    const afterFirst = scene.gpgLaunches;
    await opened(scene, 2);
    const afterSecond = scene.gpgLaunches;
    await opened(scene, 3);
    deepStrictEqual(
      [atConnected, afterFirst, afterSecond, scene.gpgLaunches],
      [0, 0, 1, 1],
    );
  });

  it('F-1004 AC-17: no gpg kind in the connection means the host’s agent is not started', async () => {
    const scene = gpgScene();
    scene.gpgStatus = 3;
    await connected(scene);
    await opened(scene, 1);
    await opened(scene, 2);
    deepStrictEqual(scene.gpgLaunches, 0);
  });

  it('F-1004 AC-17: an extension host that never connects starts nothing and logs nothing of it', async () => {
    const scene = gpgScene();
    await connected(scene);
    await opened(scene, 1);
    deepStrictEqual(
      [
        scene.gpgLaunches,
        loggedAt(scene, 'warn').filter(line => line.includes('not started')),
      ],
      [0, []],
    );
  });

  it('F-1004 AC-17: a start that finds no GnuPG home logs nothing, and a failed start is one warning with the connection still held', async () => {
    const scene = gpgScene();
    scene.gpgLaunch = {kind: 'no-home'};
    const withoutHome = await connected(scene);
    await opened(scene, 2);
    const failing = gpgScene();
    failing.gpgLaunch = {kind: 'failed', detail: 'no gpgconf'};
    const held = await connected(failing);
    await opened(failing, 2);
    deepStrictEqual(
      [
        'connectionToken' in withoutHome,
        loggedAt(scene, 'warn').filter(line => line.includes('not started')),
        'connectionToken' in held,
        loggedAt(failing, 'warn').filter(line => line.includes('not started')),
      ],
      [true, [], true, ['the GnuPG agent was not started: no gpgconf']],
    );
  });

  /** A scene whose host is in keyboxd mode, so its keyring is `trustdb.gpg` alone, and whose container's gpgconf names a keyboxd socket. */
  function keyboxdScene(): Scene {
    const scene = gpgScene();
    scene.hostKeyboxd = true;
    scene.hostKeyring = [
      {name: 'trustdb.gpg', bytes: Buffer.from('host trust')},
    ];
    scene.gpgKeyboxdSocket = KEYBOXD_SOCKET;
    scene.relayHostStart = {
      kind: 'started',
      host: {
        variables: {},
        kinds: ['ssh-agent', 'gpg', 'keyboxd'],
        dispose: () => undefined,
      },
    };
    return scene;
  }

  it('F-1004 AC-16, AC-18, AC-22: with the host in keyboxd mode the keyboxd kind is asked for at the socket the container’s gpgconf names, after the gpg kind, and trustdb.gpg and a world-readable common.conf are what is copied, as the remote user', async () => {
    const scene = keyboxdScene();
    await connected(scene);
    const [trust, conf] = scene.gpgCopies;
    deepStrictEqual(
      [
        scene.gpgKindsAsked,
        scene.keyboxdKindsAsked,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        scene.gpgCopies.length,
        trust?.includes('"REMOTE_OSS_GPG_FILE":"trustdb.gpg"'),
        trust?.includes('"REMOTE_OSS_GPG_UMASK":"077"'),
        conf?.includes('--user node'),
        conf?.includes('"REMOTE_OSS_GPG_FILE":"common.conf"'),
        conf?.includes('"REMOTE_OSS_GPG_UMASK":"022"'),
      ],
      [
        [SOCKET],
        [KEYBOXD_SOCKET],
        ['ssh-agent', 'ipc', 'gpg', 'keyboxd'],
        2,
        true,
        true,
        true,
        true,
        true,
      ],
    );
  });

  it('F-1004 AC-20: a classic host gets no keyboxd kind and no common.conf, though the container’s gpgconf names a keyboxd socket, and the copy is the classic one', async () => {
    const scene = gpgScene();
    scene.gpgKeyboxdSocket = KEYBOXD_SOCKET;
    await connected(scene);
    deepStrictEqual(
      [
        scene.keyboxdKindsAsked,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
        scene.gpgCopies.map(
          copy => /"REMOTE_OSS_GPG_FILE":"([^"]+)"/u.exec(copy)?.[1],
        ),
      ],
      [[], ['ssh-agent', 'ipc', 'gpg'], ['pubring.kbx', 'trustdb.gpg']],
    );
  });

  it('F-1004 BR-4a: a host in keyboxd mode and a container whose gpgconf names no keyboxd socket get no keyboxd kind', async () => {
    const scene = keyboxdScene();
    scene.gpgKeyboxdSocket = undefined;
    await connected(scene);
    deepStrictEqual(
      [
        scene.keyboxdKindsAsked,
        scene.relayHostRequests[0]?.kinds.map(kind => kind.kind),
      ],
      [[], ['ssh-agent', 'ipc', 'gpg']],
    );
  });

  it('F-1004 AC-25: a container with no gpg is not asked of the host’s mode, and gets no keyboxd kind and no common.conf', async () => {
    const scene = keyboxdScene();
    scene.gpgStatus = 3;
    await connected(scene);
    deepStrictEqual([scene.keyboxdKindsAsked, scene.gpgCopies], [[], []]);
  });

  /** A scene whose host is classic and whose container's GnuPG home has the lines `containerLines` of the reading, with keys to export. */
  function importScene(containerLines: string[]): Scene {
    const scene = gpgScene();
    scene.containerGnupg = containerLines;
    scene.hostKeysText = '-----BEGIN PGP PUBLIC KEY BLOCK-----\nHOST KEYS\n';
    return scene;
  }

  it('F-1004 AC-20: a classic host and a container whose common.conf reads use-keyboxd get trustdb.gpg and no pubring.kbx, and then the host’s exported keys are imported as the remote user into the home, in that order', async () => {
    const scene = importScene(['conf # a comment', 'conf use-keyboxd']);
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgOrder,
        scene.hostKeysAsked,
        scene.gpgImports.length,
        scene.gpgImports[0]?.includes('--user node'),
        scene.gpgImports[0]?.includes(
          '"REMOTE_OSS_GPG_HOME":"/home/node/.gnupg"',
        ),
        scene.gpgImports[0]?.includes(
          Buffer.from(scene.hostKeysText ?? '').toString('base64'),
        ),
        loggedAt(scene, 'info').filter(line => line.includes('imported')),
      ],
      [
        ['read', 'copy trustdb.gpg', 'import'],
        1,
        1,
        true,
        true,
        true,
        ["the host's public keys were imported into the container"],
      ],
    );
  });

  it('F-1004 AC-20: a container that has keyboxd’s store gets no import and no key export, though its trustdb.gpg is still copied', async () => {
    const scene = importScene(['store', 'conf use-keyboxd']);
    await connected(scene);
    deepStrictEqual(
      [scene.gpgOrder, scene.hostKeysAsked, scene.gpgImports.length],
      [['read', 'copy trustdb.gpg'], 0, 0],
    );
  });

  it('F-1004 AC-20: a container whose common.conf has use-keyboxd only in a comment, or none, gets both files and no import', async () => {
    const orders: string[][] = [];
    const imports: number[] = [];
    for (const lines of [['conf # use-keyboxd'], []]) {
      const scene = importScene(lines);
      await connected(scene);
      orders.push(scene.gpgOrder);
      imports.push(scene.gpgImports.length + scene.hostKeysAsked);
    }
    deepStrictEqual(
      [orders, imports],
      [
        [
          ['read', 'copy pubring.kbx', 'copy trustdb.gpg'],
          ['read', 'copy pubring.kbx', 'copy trustdb.gpg'],
        ],
        [0, 0],
      ],
    );
  });

  it('F-1004 AC-20: a host that has no keys to export gets no import and no log line about one', async () => {
    const scene = importScene(['conf use-keyboxd']);
    scene.hostKeysText = undefined;
    await connected(scene);
    deepStrictEqual(
      [
        scene.hostKeysAsked,
        scene.gpgImports.length,
        loggedAt(scene, 'info')
          .concat(loggedAt(scene, 'warn'))
          .filter(line => line.includes('imported')),
      ],
      [1, 0, []],
    );
  });

  it('F-1004 AC-20: an import that fails is one warning that says its status and has no key data, and the connect completes', async () => {
    const scene = importScene(['conf use-keyboxd']);
    scene.gpgImportStatus = 2;
    await connected(scene);
    deepStrictEqual(
      loggedAt(scene, 'warn').filter(line => line.includes('imported')),
      [
        "the host's public keys were not imported: the import ended with status 2",
      ],
    );
  });

  it('F-1004 AC-18, AC-22: a host in keyboxd mode reads nothing of the container’s home, imports nothing, and copies trustdb.gpg and the common.conf', async () => {
    const scene = keyboxdScene();
    scene.hostKeysText = 'HOST KEYS';
    await connected(scene);
    deepStrictEqual(
      [scene.gpgOrder, scene.hostKeysAsked, scene.gpgImports.length],
      [['copy trustdb.gpg', 'copy common.conf'], 0, 0],
    );
  });
});
