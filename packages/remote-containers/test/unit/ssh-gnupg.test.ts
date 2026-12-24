import {deepStrictEqual} from 'node:assert';
import type {HostChannel, ScriptRequest} from 'lib-host';
import type {GpgAgentLaunch} from '../../src/relays/host-gpg.ts';
import type {ExecConnection, ExecReadStream} from 'lib-server';
import {
  type SshFileSystem,
  sshGnupgOf,
  sshRelayPartsOf,
} from '../../src/relays/ssh-gnupg.ts';

const NEVER = new AbortController().signal;
const HOME = '/home/engine/.gnupg';
const EXTRA_SOCKET = '/home/engine/.gnupg/S.gpg-agent.extra';

/** What the host's `gpgconf` printed for `--list-dirs <name>`, and how its launch and the script ended. */
interface Answers {
  directories: Record<string, string[]>;
  status: number;
  launchStatus: number;
  exported: string[];
  exportStatus: number;
  failure: string | undefined;
}

/** A host whose channel answers `answers`, the scripts it was asked to run, and the files of its file system. */
function hostOf(files: Record<string, string>) {
  const answers: Answers = {
    directories: {homedir: [HOME], 'agent-extra-socket': [EXTRA_SOCKET]},
    status: 0,
    launchStatus: 0,
    exported: [],
    exportStatus: 0,
    failure: undefined,
  };
  const scripts: ScriptRequest[] = [];
  const reads: string[] = [];
  const connects: string[] = [];
  const ends: string[] = [];
  const stream: {
    listeners: Array<(bytes: Uint8Array) => void>;
    close: () => void;
    closed: Promise<void>;
  } = {listeners: [], close: () => undefined, closed: Promise.resolve()};
  stream.closed = new Promise(resolve => {
    stream.close = resolve;
  });
  const channel: HostChannel = {
    runScript: (request, onLine) => {
      scripts.push(request);
      if (answers.failure !== undefined) {
        return Promise.resolve({
          kind: 'failed',
          failure: {kind: 'spawnFailed', detail: answers.failure},
        });
      }
      const name = request.environment.REMOTE_OSS_GPG_DIRECTORY;
      const exporting = request.script.includes('--export');
      const lines = exporting
        ? answers.exported
        : name === undefined
          ? ['gpgconf: busy']
          : (answers.directories[name] ?? []);
      for (const line of lines) {
        onLine(line);
      }
      return Promise.resolve({
        kind: 'exited',
        status: exporting
          ? answers.exportStatus
          : name === undefined
            ? answers.launchStatus
            : answers.status,
      });
    },
    copyToHost: () => Promise.reject(new Error('no copy in a row')),
    identity: () => 'devbox',
    platformHint: () => 'linux',
  };
  const server: SshFileSystem = {
    // eslint-disable-next-line id-length -- the editor's name for the member
    fs: {
      read: file => {
        reads.push(file);
        const text = files[file];
        if (text === undefined) {
          return Promise.reject(new Error('file not found'));
        }
        const stream: ExecReadStream = {
          onDidReceiveMessage: listener => {
            listener(Buffer.from(text));
            return {dispose: () => undefined};
          },
          onEnd: Promise.resolve(),
        };
        return Promise.resolve(stream);
      },
      connect: socket => {
        connects.push(socket);
        const connection: ExecConnection = {
          stream: {
            onDidReceiveMessage: listener => {
              stream.listeners.push(listener);
              return {dispose: () => undefined};
            },
            onEnd: stream.closed,
            write: bytes => {
              ends.push(`write ${Buffer.from(bytes).toString()}`);
            },
            end: () => {
              ends.push('end');
            },
          },
          done: new Promise(() => undefined),
        };
        return Promise.resolve(connection);
      },
    },
  };
  return {
    answers,
    scripts,
    reads,
    connects,
    ends,
    stream,
    hostGnupg: sshGnupgOf(server, channel),
  };
}

describe('the GnuPG of an SSH host (card #5878, F-1004 AC-21, brief-personalization §3a.2)', () => {
  it('F-1004 AC-21, BR-4: the keyring is the host’s three files, read from the host’s file system in the order pubring.kbx, pubring.gpg, trustdb.gpg, from the home gpgconf names', async () => {
    const {hostGnupg, reads} = hostOf({
      [`${HOME}/pubring.kbx`]: 'kbx bytes',
      [`${HOME}/pubring.gpg`]: 'gpg bytes',
      [`${HOME}/trustdb.gpg`]: 'trust bytes',
    });
    const keyring = await hostGnupg.keyring(NEVER);
    deepStrictEqual(
      [
        keyring.keyboxd,
        keyring.files.map(file => [file.name, file.bytes.toString()]),
        reads,
      ],
      [
        false,
        [
          ['pubring.kbx', 'kbx bytes'],
          ['pubring.gpg', 'gpg bytes'],
          ['trustdb.gpg', 'trust bytes'],
        ],
        [
          `${HOME}/common.conf`,
          `${HOME}/pubring.kbx`,
          `${HOME}/pubring.gpg`,
          `${HOME}/trustdb.gpg`,
        ],
      ],
    );
  });

  it('F-1004 AC-21, AC-29: a file the host lacks is skipped and creates nothing, and a host with no files has none', async () => {
    const {hostGnupg} = hostOf({[`${HOME}/trustdb.gpg`]: 'trust bytes'});
    const none = hostOf({});
    deepStrictEqual(
      [
        (await hostGnupg.keyring(NEVER)).files.map(file => file.name),
        (await none.hostGnupg.keyring(NEVER)).files,
      ],
      [['trustdb.gpg'], []],
    );
  });

  it('F-1004 AC-16: a host whose common.conf has the line use-keyboxd is in keyboxd mode and gives trustdb.gpg alone', async () => {
    const {hostGnupg} = hostOf({
      [`${HOME}/common.conf`]: '# note\nuse-keyboxd\n',
      [`${HOME}/pubring.kbx`]: 'kbx bytes',
      [`${HOME}/trustdb.gpg`]: 'trust bytes',
    });
    const keyring = await hostGnupg.keyring(NEVER);
    deepStrictEqual(
      [keyring.keyboxd, keyring.files.map(file => file.name)],
      [true, ['trustdb.gpg']],
    );
  });

  it('F-1004 AC-21, AC-25: a host whose gpgconf names no home, names two lines, names a relative path or fails has no keyring and no socket, and a script that cannot run is the same', async () => {
    const outcomes: unknown[] = [];
    for (const change of [
      (answers: Answers, name: string) => {
        answers.directories[name] = [];
      },
      (answers: Answers, name: string) => {
        answers.directories[name] = ['/one', '/two'];
      },
      (answers: Answers, name: string) => {
        answers.directories[name] = ['relative/path'];
      },
      (answers: Answers) => {
        answers.status = 2;
      },
      (answers: Answers) => {
        answers.failure = 'no sh';
      },
    ]) {
      const {hostGnupg, answers} = hostOf({
        [`${HOME}/pubring.kbx`]: 'kbx bytes',
      });
      change(answers, 'homedir');
      change(answers, 'agent-extra-socket');
      outcomes.push([
        await hostGnupg.keyring(NEVER),
        await hostGnupg.socket('agent-extra-socket', NEVER),
      ]);
    }
    deepStrictEqual(
      outcomes,
      Array.from({length: 5}, () => [{keyboxd: false, files: []}, undefined]),
    );
  });

  it('F-1004 AC-21: the agent’s extra socket and keyboxd’s socket are the paths gpgconf names, asked as one item each, as the host’s shell runs it with the standard error left out', async () => {
    const {hostGnupg, answers, scripts} = hostOf({});
    answers.directories['keyboxd-socket'] = ['/home/engine/.gnupg/S.keyboxd'];
    const socket = await hostGnupg.socket('agent-extra-socket', NEVER);
    const keyboxd = await hostGnupg.socket('keyboxd-socket', NEVER);
    deepStrictEqual(
      [
        socket,
        keyboxd,
        scripts.map(script => script.environment.REMOTE_OSS_GPG_DIRECTORY),
        scripts[0]?.script,
        scripts[0]?.interpreter,
      ],
      [
        EXTRA_SOCKET,
        '/home/engine/.gnupg/S.keyboxd',
        ['agent-extra-socket', 'keyboxd-socket'],
        'gpgconf --list-dirs "$REMOTE_OSS_GPG_DIRECTORY" 2>/dev/null',
        'posixShell',
      ],
    );
  });

  it('F-1004 AC-21: a stream’s host end is a connection to the socket path on the host through its file system, and what it writes and ends reaches that connection', async () => {
    const {hostGnupg, connects, ends} = hostOf({});
    const end = await hostGnupg.connect(EXTRA_SOCKET, NEVER);
    end.write(Buffer.from('hello'));
    end.end();
    deepStrictEqual([connects, ends], [[EXTRA_SOCKET], ['write hello', 'end']]);
  });

  it('F-1004 AC-21: what the host’s socket sends reaches the stream, a write is accepted at once, and the end of the host’s stream is the stream’s close', async () => {
    const {hostGnupg, stream} = hostOf({});
    const end = await hostGnupg.connect(EXTRA_SOCKET, NEVER);
    const heard: string[] = [];
    end.onData(bytes => {
      heard.push(Buffer.from(bytes).toString());
    });
    end.onDrain(() => heard.push('drain'));
    end.onClose(() => heard.push('close'));
    for (const listener of stream.listeners) {
      listener(Buffer.from('reply'));
    }
    stream.close();
    await stream.closed;
    await new Promise(resolve => setImmediate(resolve));
    deepStrictEqual(
      [end.write(Buffer.from('x')), heard],
      [true, ['reply', 'close']],
    );
  });

  it('F-1004 AC-21: a connection that completes after the stream was cancelled is ended and rejected', async () => {
    const {hostGnupg, ends} = hostOf({});
    const cancelled = new AbortController();
    cancelled.abort();
    const outcome = await hostGnupg
      .connect(EXTRA_SOCKET, cancelled.signal)
      .then(
        () => 'connected',
        (caught: unknown) => String(caught),
      );
    deepStrictEqual(
      [outcome, ends],
      ['Error: the connection was cancelled', ['end']],
    );
  });

  it('F-1004 AC-17: the launch starts the agent when the host has its home folder, names a host without one, and says why a launch failed', async () => {
    const started = hostOf({});
    const missing = hostOf({});
    missing.answers.launchStatus = 5;
    const failing = hostOf({});
    failing.answers.launchStatus = 1;
    const unrun = hostOf({});
    unrun.answers.failure = 'no sh';
    deepStrictEqual(
      [
        await started.hostGnupg.launch('gpg-agent', NEVER),
        await missing.hostGnupg.launch('gpg-agent', NEVER),
        await failing.hostGnupg.launch('gpg-agent', NEVER),
        await unrun.hostGnupg.launch('gpg-agent', NEVER),
        started.scripts[0]?.script.includes('gpgconf --launch'),
        started.scripts[0]?.environment.REMOTE_OSS_GPG_COMPONENT,
      ],
      [
        {kind: 'launched'},
        {kind: 'no-home'},
        {
          kind: 'failed',
          detail: 'gpgconf --launch gpg-agent ended with status 1',
        },
        {kind: 'failed', detail: 'no sh'},
        true,
        'gpg-agent',
      ],
    );
  });

  it('F-1004 AC-21, AC-18: the launch of keyboxd asks the host to launch keyboxd, as the same script with its component, and the host’s home folder is still tested first', async () => {
    const {hostGnupg, scripts} = hostOf({});
    await hostGnupg.launch('keyboxd', NEVER);
    deepStrictEqual(
      [
        scripts[0]?.environment.REMOTE_OSS_GPG_COMPONENT,
        scripts[0]?.script.split('\n').slice(0, 2),
      ],
      [
        'keyboxd',
        [
          'home=$(gpgconf --list-dirs homedir) || exit 4',
          '[ -d "$home" ] || exit 5',
        ],
      ],
    );
  });

  it('F-1004 AC-20, AC-21: the host’s keys are its armored export as printed, with a line end, and none when it exports nothing, fails, or cannot run', async () => {
    const {hostGnupg, answers, scripts} = hostOf({});
    answers.exported = [
      '-----BEGIN PGP PUBLIC KEY BLOCK-----',
      'SSH HOST KEYS',
    ];
    const exported = await hostGnupg.exportKeys(NEVER);
    const none = hostOf({});
    const failing = hostOf({});
    failing.answers.exported = ['KEYS'];
    failing.answers.exportStatus = 2;
    const unrun = hostOf({});
    unrun.answers.failure = 'no sh';
    deepStrictEqual(
      [
        exported,
        scripts[0]?.script,
        await none.hostGnupg.exportKeys(NEVER),
        await failing.hostGnupg.exportKeys(NEVER),
        await unrun.hostGnupg.exportKeys(NEVER),
      ],
      [
        '-----BEGIN PGP PUBLIC KEY BLOCK-----\nSSH HOST KEYS\n',
        'gpg --batch --armor --export 2>/dev/null',
        undefined,
        undefined,
        undefined,
      ],
    );
  });

  it('F-1004 AC-21: a home with a space and a percent sign is used as gpgconf prints it, for the keyring and for the socket, which the single-name form leaves unescaped', async () => {
    const home = '/home/a b%c/.gnupg';
    const {hostGnupg, answers, reads} = hostOf({
      [`${home}/pubring.kbx`]: 'kbx bytes',
    });
    answers.directories.homedir = [home];
    answers.directories['agent-extra-socket'] = [`${home}/S.gpg-agent.extra`];
    const keyring = await hostGnupg.keyring(NEVER);
    deepStrictEqual(
      [
        keyring.files.map(file => file.name),
        reads[0],
        await hostGnupg.socket('agent-extra-socket', NEVER),
      ],
      [['pubring.kbx'], `${home}/common.conf`, `${home}/S.gpg-agent.extra`],
    );
  });

  /** What the relay parts of `kind` asked of `hostGnupg`, in order, with the launch's answer. */
  async function relayPartsRun(
    kind: 'gpg' | 'keyboxd',
    launched: GpgAgentLaunch,
  ) {
    const asked: string[] = [];
    const parts = sshRelayPartsOf(
      {
        keyring: () => Promise.reject(new Error('no keyring in a row')),
        socket: name => {
          asked.push(`socket ${name}`);
          return Promise.resolve(`/host/${name}`);
        },
        connect: socket => {
          asked.push(`connect ${socket}`);
          return Promise.reject(new Error('no host end in a row'));
        },
        launch: component => {
          asked.push(`launch ${component}`);
          return Promise.resolve(launched);
        },
        exportKeys: () => Promise.reject(new Error('no export in a row')),
      },
      kind,
    );
    const path = await parts.hostSocketPath(NEVER);
    await parts.connectUnix('/host/socket', NEVER).catch(() => undefined);
    return {
      platform: parts.platform,
      path,
      launched: await parts.launchHost?.(NEVER),
      asked,
    };
  }

  it('F-1004 AC-21: the gpg kind of an SSH host asks for its agent’s extra socket, connects through the host, and launches its gpg-agent, which counts when it started', async () => {
    deepStrictEqual(
      [
        await relayPartsRun('gpg', {kind: 'launched'}),
        (await relayPartsRun('gpg', {kind: 'no-home'})).launched,
        (await relayPartsRun('gpg', {kind: 'failed', detail: 'x'})).launched,
      ],
      [
        {
          platform: 'linux',
          path: '/host/agent-extra-socket',
          launched: true,
          asked: [
            'socket agent-extra-socket',
            'connect /host/socket',
            'launch gpg-agent',
          ],
        },
        false,
        false,
      ],
    );
  });

  it('F-1004 AC-21, AC-18: the keyboxd kind of an SSH host asks for its keyboxd socket and launches its keyboxd, and goes on to the connect whatever the launch came to', async () => {
    deepStrictEqual(
      [
        await relayPartsRun('keyboxd', {kind: 'failed', detail: 'x'}),
        (await relayPartsRun('keyboxd', {kind: 'launched'})).launched,
      ],
      [
        {
          platform: 'linux',
          path: '/host/keyboxd-socket',
          launched: true,
          asked: [
            'socket keyboxd-socket',
            'connect /host/socket',
            'launch keyboxd',
          ],
        },
        true,
      ],
    );
  });
});
