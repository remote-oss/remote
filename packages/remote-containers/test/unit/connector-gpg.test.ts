import {deepStrictEqual} from 'node:assert';
import {connected, loggedAt, type Scene, sceneOf} from './connector.fixture.ts';

const SOCKET = '/home/node/.gnupg/S.gpg-agent';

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

  it('F-1004 AC-17: the host’s agent is started once, after the server has started and before the background lifecycle run, when the gpg kind was set up', async () => {
    const scene = gpgScene();
    await connected(scene);
    deepStrictEqual(
      [
        scene.gpgLaunches,
        scene.lifecycleRuns
          .filter(
            run =>
              run === 'server start' ||
              run === 'gpg launch' ||
              run.startsWith('background'),
          )
          .map(run => run.split(' ')[0]),
      ],
      [1, ['server', 'gpg', 'background']],
    );
  });

  it('F-1004 AC-17: no gpg kind in the connection means the host’s agent is not started', async () => {
    const scene = gpgScene();
    scene.gpgStatus = 3;
    await connected(scene);
    deepStrictEqual(scene.gpgLaunches, 0);
  });

  it('F-1004 AC-17: a start that finds no GnuPG home logs nothing, and a failed start is one warning with the connection still held', async () => {
    const scene = gpgScene();
    scene.gpgLaunch = {kind: 'no-home'};
    const withoutHome = await connected(scene);
    const failing = gpgScene();
    failing.gpgLaunch = {kind: 'failed', detail: 'no gpgconf'};
    const held = await connected(failing);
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
});
