import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type GpgRelayDependencies,
  gpgRelayKind,
} from '../../src/relays/gpg-relay.ts';
import type {HostEnd} from '../../src/relays/relay-session.ts';

const SOCKET = '/home/node/.gnupg/S.gpg-agent';

/** Connects the kind of `scene` and gives the chunks it passes on, as they come. */
async function heardOver(
  scene: ReturnType<typeof sceneOf>,
): Promise<number[][]> {
  const connected = await gpgRelayKind(scene.dependencies, SOCKET).connect(
    new AbortController().signal,
  );
  const heard: number[][] = [];
  connected.onData(bytes => heard.push([...bytes]));
  return heard;
}

/** Whether `promise` resolved or rejected. */
async function outcomeOf(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'resolved',
    () => 'rejected',
  );
}

/** A host end that records what is written to it and lets a row send data from it. */
function fakeEnd(): {
  end: HostEnd;
  written: Buffer[];
  send(bytes: number[]): void;
} {
  const written: Buffer[] = [];
  const listeners: Array<(bytes: Uint8Array) => void> = [];
  return {
    written,
    send: bytes => {
      for (const listener of listeners) {
        listener(Uint8Array.from(bytes));
      }
    },
    end: {
      write: bytes => {
        written.push(Buffer.from(bytes));
        return true;
      },
      onData: next => {
        listeners.push(next);
      },
      onDrain: () => undefined,
      onClose: () => undefined,
      end: () => undefined,
    },
  };
}

/** The scene of a row: the dependencies, with what they were asked and told. */
function sceneOf(options: {
  platform?: string;
  hostPath?: string | undefined;
  file?: Buffer;
  connectRejects?: boolean;
  /** The first connect is refused and the next ones are not. */
  refuseFirst?: boolean;
  /** Whether starting the host's agent started one: the host has a home folder. */
  launches?: boolean;
}) {
  const sink = new MemorySink();
  const asked: string[] = [];
  const told: string[] = [];
  const end = fakeEnd();
  let refused = false;
  const dependencies: GpgRelayDependencies = {
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
    platform: options.platform ?? 'linux',
    processId: 77,
    hostSocketPath: () => {
      asked.push('path');
      return Promise.resolve(
        'hostPath' in options
          ? options.hostPath
          : '/run/user/1000/gnupg/S.gpg-agent.extra',
      );
    },
    readSocketFile: file => {
      asked.push(`read ${file}`);
      return Promise.resolve(options.file ?? Buffer.alloc(0));
    },
    connectUnix: file => {
      asked.push(`unix ${file}`);
      if (options.refuseFirst === true && !refused) {
        refused = true;
        return Promise.reject(new Error('refused'));
      }
      return options.connectRejects === true
        ? Promise.reject(new Error('refused'))
        : Promise.resolve(end.end);
    },
    launchHost: () => {
      asked.push('launch');
      return Promise.resolve(options.launches === true);
    },
    connectTcp: port => {
      asked.push(`tcp ${String(port)}`);
      return options.connectRejects === true
        ? Promise.reject(new Error('refused'))
        : Promise.resolve(end.end);
    },
    unreachable: file => {
      told.push(file);
    },
  };
  return {dependencies, asked, told, end, sink};
}

describe('the gpg relay kind (F-1004, brief-personalization §2)', () => {
  it('F-1004 AC-1, AC-3, BR-7: the kind is asked for at the container’s socket path, sets no variable and is not listed, and connects nothing until a stream opens, then to the host’s extra socket', async () => {
    const scene = sceneOf({});
    const kind = gpgRelayKind(scene.dependencies, SOCKET);
    const before = [...scene.asked];
    await kind.connect(new AbortController().signal);
    deepStrictEqual(
      [
        kind.kind,
        kind.exactPath,
        kind.variables('/x'),
        kind.listed,
        before,
        scene.asked,
        scene.told,
      ],
      [
        'gpg',
        SOCKET,
        {},
        undefined,
        [],
        ['path', 'unix /run/user/1000/gnupg/S.gpg-agent.extra'],
        [],
      ],
    );
  });

  it('F-1004 AC-26: on Windows the socket file is read, its port connected on the local host with the nonce sent first, and the agent’s answer passed on whole when it has no header', async () => {
    const nonce = Buffer.from('0102030405060708090a0b0c0d0e0f10', 'hex');
    const scene = sceneOf({
      platform: 'win32',
      hostPath: 'C:\\Users\\a\\gnupg\\S.gpg-agent.extra',
      file: Buffer.concat([Buffer.from('53412\n'), nonce]),
    });
    const heard = await heardOver(scene);
    scene.end.send([9, 8]);
    deepStrictEqual(
      [scene.asked, scene.end.written, heard],
      [
        ['path', 'read C:\\Users\\a\\gnupg\\S.gpg-agent.extra', 'tcp 53412'],
        [nonce],
        [[9, 8]],
      ],
    );
  });

  it('F-1004 AC-26: a Cygwin socket file’s 28 bytes of answer are not passed on, across chunks, and the bytes after them are', async () => {
    const scene = sceneOf({
      platform: 'win32',
      hostPath: 'C:\\g\\S.gpg-agent.extra',
      file: Buffer.from(
        '!<socket >63488 s 44693F4F-E2572CA5-537862AB-248DFDEF',
      ),
    });
    const heard = await heardOver(scene);
    scene.end.send(Array.from({length: 20}, () => 1));
    scene.end.send(Array.from({length: 8}, () => 2));
    scene.end.send([5, 6]);
    deepStrictEqual([scene.end.written[0]?.length, heard], [28, [[5, 6]]]);
  });

  it('F-1004 AC-6: a host with no agent path, one that refuses, and a socket file that names no agent each fail the stream, log the path, and tell the user once with the path', async () => {
    const results: unknown[] = [];
    for (const options of [
      {hostPath: undefined},
      {connectRejects: true},
      {platform: 'win32', file: Buffer.from('nothing')},
    ]) {
      const scene = sceneOf(options);
      const kind = gpgRelayKind(scene.dependencies, SOCKET);
      const first = await outcomeOf(kind.connect(new AbortController().signal));
      const second = await outcomeOf(
        kind.connect(new AbortController().signal),
      );
      results.push([
        first,
        second,
        scene.told,
        scene.sink.lines.map(line => line.message),
      ]);
    }
    deepStrictEqual(results, [
      [
        'rejected',
        'rejected',
        [''],
        Array<string>(2).fill(
          'the GnuPG agent at no path did not accept a connection',
        ),
      ],
      [
        'rejected',
        'rejected',
        ['/run/user/1000/gnupg/S.gpg-agent.extra'],
        Array<string>(2).fill(
          'the GnuPG agent at /run/user/1000/gnupg/S.gpg-agent.extra did not accept a connection',
        ),
      ],
      [
        'rejected',
        'rejected',
        ['/run/user/1000/gnupg/S.gpg-agent.extra'],
        Array<string>(2).fill(
          'the GnuPG agent at /run/user/1000/gnupg/S.gpg-agent.extra did not accept a connection',
        ),
      ],
    ]);
  });

  it('F-1004 AC-6: a connect that is cancelled tells the user nothing', async () => {
    const scene = sceneOf({connectRejects: true});
    const cancellation = new AbortController();
    cancellation.abort();
    const outcome = await outcomeOf(
      gpgRelayKind(scene.dependencies, SOCKET).connect(cancellation.signal),
    );
    deepStrictEqual([outcome, scene.told], ['rejected', []]);
  });

  it('F-1004 AC-17: a stream whose first connect is refused, when the host has a home folder, has the agent started once and connects again, and tells the user nothing', async () => {
    const scene = sceneOf({refuseFirst: true, launches: true});
    await gpgRelayKind(scene.dependencies, SOCKET).connect(
      new AbortController().signal,
    );
    deepStrictEqual(
      [scene.asked, scene.told],
      [
        [
          'path',
          'unix /run/user/1000/gnupg/S.gpg-agent.extra',
          'launch',
          'unix /run/user/1000/gnupg/S.gpg-agent.extra',
        ],
        [],
      ],
    );
  });

  it('F-1004 AC-17: with no home folder on the host the first refusal fails at once, with no second connect, and tells the user once', async () => {
    const scene = sceneOf({refuseFirst: true});
    const outcome = await outcomeOf(
      gpgRelayKind(scene.dependencies, SOCKET).connect(
        new AbortController().signal,
      ),
    );
    deepStrictEqual(
      [outcome, scene.asked, scene.told],
      [
        'rejected',
        ['path', 'unix /run/user/1000/gnupg/S.gpg-agent.extra', 'launch'],
        ['/run/user/1000/gnupg/S.gpg-agent.extra'],
      ],
    );
  });

  it('F-1004 AC-17: a connect that is refused again after the agent was started fails and tells the user once', async () => {
    const scene = sceneOf({connectRejects: true, launches: true});
    const outcome = await outcomeOf(
      gpgRelayKind(scene.dependencies, SOCKET).connect(
        new AbortController().signal,
      ),
    );
    deepStrictEqual(
      [
        outcome,
        scene.asked.filter(each => each === 'launch').length,
        scene.told,
      ],
      ['rejected', 1, ['/run/user/1000/gnupg/S.gpg-agent.extra']],
    );
  });
});

describe('the keyboxd relay kind (F-1004 6.5, brief-personalization §3a.4)', () => {
  /** The kind `keyboxd` over a dependency set whose first connect fails `failures` times, and whose launch is counted. */
  function keyboxdScene(failures: number, launches: {count: number}) {
    const scene = sceneOf({});
    let remaining = failures;
    scene.dependencies.connectUnix = () => {
      if (remaining > 0) {
        remaining -= 1;
        return Promise.reject(new Error('no keyboxd yet'));
      }
      return Promise.resolve(scene.end.end);
    };
    scene.dependencies.launchHost = () => {
      launches.count += 1;
      return Promise.resolve(true);
    };
    return scene;
  }

  it('F-1004 AC-16, AC-22: the kind is named keyboxd at the container’s exact socket, and a connect that is refused first starts the host’s keyboxd once and connects again', async () => {
    const launches = {count: 0};
    const scene = keyboxdScene(1, launches);
    const kind = gpgRelayKind(
      scene.dependencies,
      '/home/node/.gnupg/S.keyboxd',
      'keyboxd',
    );
    const end = await kind.connect(new AbortController().signal);
    deepStrictEqual(
      [
        kind.kind,
        kind.exactPath,
        end === scene.end.end,
        launches.count,
        scene.told,
      ],
      ['keyboxd', '/home/node/.gnupg/S.keyboxd', true, 1, []],
    );
  });

  it('F-1004 AC-22: a connect that is refused again after the start fails, the start having run once and not again, and the user is told once', async () => {
    const launches = {count: 0};
    const scene = keyboxdScene(2, launches);
    const kind = gpgRelayKind(scene.dependencies, SOCKET, 'keyboxd');
    const signal = new AbortController().signal;
    deepStrictEqual(
      [
        await outcomeOf(kind.connect(signal)),
        launches.count,
        scene.told.length,
      ],
      ['rejected', 1, 1],
    );
  });

  it('F-1004 AC-1: a kind with no start to run fails on the first refusal without one', async () => {
    const scene = sceneOf({connectRejects: true});
    delete scene.dependencies.launchHost;
    const kind = gpgRelayKind(scene.dependencies, SOCKET);
    deepStrictEqual(
      [kind.kind, await outcomeOf(kind.connect(new AbortController().signal))],
      ['gpg', 'rejected'],
    );
  });
});
