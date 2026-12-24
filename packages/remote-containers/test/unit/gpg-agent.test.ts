import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {type HostChannel} from 'lib-host';
import {localChannel} from 'lib-host/testing/local-channel';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  containerGnupgOf,
  copyKeyring,
  gpgTargetOf,
  importKeys,
  KEYBOXD_COMMON_CONF,
  type KeyringFile,
} from '../../src/personalization/gpg-agent.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';
import {endingChannel} from './ending-channel.fixture.ts';

const NEVER = new AbortController().signal;

/** The files of a keyring, with `text` as their content. */
function keyring(text = 'host'): KeyringFile[] {
  return [
    {name: 'pubring.kbx', bytes: Buffer.from(`${text} keys`)},
    {name: 'trustdb.gpg', bytes: Buffer.from(`${text} trust`)},
  ];
}

describe('the container’s end of GPG agent forwarding (F-1004, brief-personalization §3.2)', () => {
  it('F-1004 AC-1, BR-12: the container’s own gpgconf is asked for the agent socket and the home as the remote user, and the two lines it prints are the target', async () => {
    const channel = endingChannel({kind: 'exit', status: 0}, [
      'socket /run/user/1000/gnupg/S.gpg-agent',
      'home /home/node/.gnupg',
    ]);
    deepStrictEqual(await gpgTargetOf(channel, NEVER), {
      kind: 'found',
      target: {
        socket: '/run/user/1000/gnupg/S.gpg-agent',
        home: '/home/node/.gnupg',
      },
    });
  });

  it('F-1004 AC-25: a container whose programs of GnuPG are not all there is absent, and one whose gpgconf fails, prints a path that is not absolute or cannot be run is a failure with its reason', async () => {
    const results = [];
    for (const [ending, lines] of [
      [{kind: 'exit', status: 3}, []],
      [{kind: 'exit', status: 4}, []],
      [
        {kind: 'exit', status: 0},
        ['socket relative/S.gpg-agent', 'home /home/node/.gnupg'],
      ],
      [{kind: 'exit', status: 0}, ['socket /x/S.gpg-agent']],
      [
        {
          kind: 'fail',
          failure: {kind: 'channelClosed', detail: 'the exec broke'},
        },
        [],
      ],
    ] as const) {
      results.push(await gpgTargetOf(endingChannel(ending, [...lines]), NEVER));
    }
    const unnamed = {
      kind: 'failed',
      detail:
        'gpgconf did not name the agent socket and the home folder (exit 0)',
    };
    deepStrictEqual(results, [
      {kind: 'absent'},
      {
        kind: 'failed',
        detail:
          'gpgconf did not name the agent socket and the home folder (exit 4)',
      },
      unnamed,
      unnamed,
      {kind: 'failed', detail: 'the exec broke'},
    ]);
  });

  describe('the copy of the keyring files', () => {
    /** The log of a copy through `channel`, as `level: message` lines. */
    async function logOf(channel: HostChannel): Promise<string[]> {
      const sink = new MemorySink();
      await copyKeyring({
        channel,
        home: '/home/node/.gnupg',
        files: keyring(),
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
        cancellation: NEVER,
      });
      return sink.lines.map(line => `${line.level}: ${line.message}`);
    }

    it('F-1004 AC-2: each file the script reports as written is logged, one that was there is not, and a failing script or channel is a warning that ends only its own file', async () => {
      const broken = {
        runScript: () => Promise.reject(new Error('the channel broke')),
      } as unknown as HostChannel;
      deepStrictEqual(
        [
          await logOf(endingChannel({kind: 'exit', status: 0}, ['wrote'], 2)),
          await logOf(endingChannel({kind: 'exit', status: 0}, [], 2)),
          await logOf(endingChannel({kind: 'exit', status: 6}, [], 2)),
          await logOf(
            endingChannel(
              {
                kind: 'fail',
                failure: {kind: 'channelClosed', detail: 'the exec broke'},
              },
              [],
              2,
            ),
          ),
          await logOf(broken),
        ],
        [
          [
            'info: pubring.kbx was copied into the container',
            'info: trustdb.gpg was copied into the container',
          ],
          [],
          [
            'warn: pubring.kbx was not copied: its script ended with status 6',
            'warn: trustdb.gpg was not copied: its script ended with status 6',
          ],
          [
            'warn: pubring.kbx was not copied: the exec broke',
            'warn: trustdb.gpg was not copied: the exec broke',
          ],
          [
            'warn: pubring.kbx was not copied: Error: the channel broke',
            'warn: trustdb.gpg was not copied: Error: the channel broke',
          ],
        ],
      );
    });
  });

  describe('the import and the reading of the container’s home through a channel that fails', () => {
    const broken = {
      runScript: () => Promise.reject(new Error('the channel broke')),
    } as unknown as HostChannel;
    /** A channel whose script fails to run with `detail`. */
    function failed(detail: string): HostChannel {
      return endingChannel(
        {kind: 'fail', failure: {kind: 'channelClosed', detail}},
        [],
      );
    }

    /** The log of an import of some keys through `channel`, as `level: message` lines. */
    async function importLog(channel: HostChannel): Promise<string[]> {
      const sink = new MemorySink();
      await importKeys({
        channel,
        home: '/home/node/.gnupg',
        keys: 'HOST KEYS',
        logger: createLogger(sink, {minimumLevel: () => 'info'}),
        cancellation: NEVER,
      });
      return sink.lines.map(line => `${line.level}: ${line.message}`);
    }

    it('F-1004 AC-20: an import is one log line, an info when it ended with 0, a warning with its status when not, one with the channel’s detail when it failed and one with the error when the channel broke, and none holds key data', async () => {
      deepStrictEqual(
        [
          await importLog(endingChannel({kind: 'exit', status: 0}, [])),
          await importLog(endingChannel({kind: 'exit', status: 2}, [])),
          await importLog(failed('the exec broke')),
          await importLog(broken),
        ],
        [
          ["info: the host's public keys were imported into the container"],
          [
            "warn: the host's public keys were not imported: the import ended with status 2",
          ],
          ["warn: the host's public keys were not imported: the exec broke"],
          [
            "warn: the host's public keys were not imported: Error: the channel broke",
          ],
        ],
      );
    });

    it('F-1004 AC-20: a reading of the container’s home that fails, breaks or ends with a status is neither keyboxd mode nor a store', async () => {
      const readings = [];
      for (const channel of [
        endingChannel({kind: 'exit', status: 1}, ['store', 'conf use-keyboxd']),
        failed('the exec broke'),
        broken,
      ]) {
        readings.push(
          await containerGnupgOf(channel, '/home/node/.gnupg', NEVER),
        );
      }
      deepStrictEqual(readings, [
        {keyboxd: false, store: false},
        {keyboxd: false, store: false},
        {keyboxd: false, store: false},
      ]);
    });
  });

  describeHostScriptRuns(
    'run by a real shell, in a folder standing for the container',
    () => {
      let folder = '';
      let home = '';
      let previousPath: string | undefined;

      beforeEach(() => {
        folder = mkdtempSync(path.join(tmpdir(), 'gpg-agent-'));
        home = path.join(folder, 'home', '.gnupg');
        previousPath = process.env.PATH;
      });

      afterEach(() => {
        process.env.PATH = previousPath;
        rmSync(folder, {recursive: true, force: true});
      });

      function channel() {
        return localChannel({identity: 'here', platform: 'linux'});
      }

      /** Copies `files` into the home, and the log it wrote. */
      async function copy(files: KeyringFile[]): Promise<string[]> {
        const sink = new MemorySink();
        await copyKeyring({
          channel: channel(),
          home,
          files,
          logger: createLogger(sink, {minimumLevel: () => 'info'}),
          cancellation: NEVER,
        });
        return sink.lines.map(line => line.message);
      }

      it('F-1004 AC-2, AC-30: the files are copied byte for byte into a home that is made mode 0700, each mode 0600, and the log says so', async () => {
        const log = await copy(keyring());
        deepStrictEqual(
          [
            log,
            (statSync(home).mode & 0o777).toString(8),
            readFileSync(path.join(home, 'pubring.kbx'), 'utf8'),
            readFileSync(path.join(home, 'trustdb.gpg'), 'utf8'),
            (statSync(path.join(home, 'pubring.kbx')).mode & 0o777).toString(8),
            existsSync(path.join(folder, 'home', '.gnupg-alt')),
          ],
          [
            [
              'pubring.kbx was copied into the container',
              'trustdb.gpg was copied into the container',
            ],
            '700',
            'host keys',
            'host trust',
            '600',
            false,
          ],
        );
      });

      it('F-1004 AC-7: a file that is there, a link included, is left byte for byte and timestamp for timestamp, and only the absent one is copied', async () => {
        mkdirSync(home, {recursive: true});
        chmodSync(home, 0o755);
        const kept = path.join(home, 'pubring.kbx');
        writeFileSync(kept, 'container keys');
        utimesSync(kept, 1_000_000, 1_000_000);
        const log = await copy(keyring());
        rmSync(path.join(home, 'trustdb.gpg'));
        symlinkSync(
          path.join(folder, 'nowhere'),
          path.join(home, 'trustdb.gpg'),
        );
        const second = await copy(keyring());
        deepStrictEqual(
          [
            log,
            readFileSync(kept, 'utf8'),
            statSync(kept).mtimeMs,
            (statSync(home).mode & 0o777).toString(8),
            second,
            existsSync(path.join(folder, 'nowhere')),
          ],
          [
            ['trustdb.gpg was copied into the container'],
            'container keys',
            1_000_000_000,
            '755',
            [],
            false,
          ],
        );
      });

      it('F-1004 AC-2: a home that cannot be made fails each copy with the script’s status, and nothing is written', async () => {
        writeFileSync(path.join(folder, 'home'), 'a file');
        const log = await copy(keyring());
        deepStrictEqual(log, [
          'pubring.kbx was not copied: its script ended with status 6',
          'trustdb.gpg was not copied: its script ended with status 6',
        ]);
      });

      /** Puts executables named `names` in a folder that is first on the `PATH`, each printing `output` for its arguments. */
      function programs(names: string[], gpgconf = ''): void {
        const binFolder = path.join(folder, 'bin');
        mkdirSync(binFolder, {recursive: true});
        for (const name of names) {
          writeFileSync(
            path.join(binFolder, name),
            name === 'gpgconf' ? gpgconf : '#!/bin/sh\nexit 0\n',
          );
          chmodSync(path.join(binFolder, name), 0o755);
        }
        process.env.PATH = binFolder;
      }

      it('F-1004 AC-1, AC-25, BR-12: with gpg, gpgconf and gpg-agent on the remote user’s PATH the answer is what gpgconf prints for the socket and the home, and with any of the three missing the container is absent', async () => {
        const answer = `#!/bin/sh\ncase "$2" in\nagent-socket) echo /run/user/1000/gnupg/S.gpg-agent;;\nhomedir) echo ${home};;\nesac\n`;
        const results = [];
        for (const names of [
          ['gpg', 'gpgconf', 'gpg-agent'],
          ['gpg', 'gpgconf'],
          ['gpgconf', 'gpg-agent'],
        ]) {
          rmSync(path.join(folder, 'bin'), {recursive: true, force: true});
          programs(names, answer);
          results.push(await gpgTargetOf(channel(), NEVER));
        }
        deepStrictEqual(results, [
          {
            kind: 'found',
            target: {socket: '/run/user/1000/gnupg/S.gpg-agent', home},
          },
          {kind: 'absent'},
          {kind: 'absent'},
        ]);
      });

      it('F-1004 BR-4a, AC-18: the container’s gpgconf is asked for the keyboxd socket too, and a socket it prints that is not an absolute path, or none, leaves the target without one', async () => {
        const results = [];
        for (const keyboxd of [
          'echo /run/user/1000/gnupg/S.keyboxd',
          'echo relative/S.keyboxd',
          'exit 1',
        ]) {
          rmSync(path.join(folder, 'bin'), {recursive: true, force: true});
          programs(
            ['gpg', 'gpgconf', 'gpg-agent'],
            `#!/bin/sh\ncase "$2" in\nagent-socket) echo /run/user/1000/gnupg/S.gpg-agent;;\nhomedir) echo ${home};;\nkeyboxd-socket) ${keyboxd};;\nesac\n`,
          );
          results.push(await gpgTargetOf(channel(), NEVER));
        }
        const socket = '/run/user/1000/gnupg/S.gpg-agent';
        deepStrictEqual(results, [
          {
            kind: 'found',
            target: {
              socket,
              home,
              keyboxdSocket: '/run/user/1000/gnupg/S.keyboxd',
            },
          },
          {kind: 'found', target: {socket, home}},
          {kind: 'found', target: {socket, home}},
        ]);
      });

      it('F-1004 AC-18, AC-20, AC-22: the keyboxd configuration is use-keyboxd and a line break, mode 0644, written as a file the container lacks and never over one it has, a link included', async () => {
        const log = await copy([KEYBOXD_COMMON_CONF]);
        const written = path.join(home, 'common.conf');
        const fresh = [
          readFileSync(written, 'utf8'),
          (statSync(written).mode & 0o777).toString(8),
          (statSync(home).mode & 0o777).toString(8),
        ];
        writeFileSync(written, 'keyboxd-program-path /x\n');
        const again = await copy([KEYBOXD_COMMON_CONF]);
        rmSync(written);
        symlinkSync(path.join(folder, 'nowhere'), written);
        const linked = await copy([KEYBOXD_COMMON_CONF]);
        deepStrictEqual(
          [log, fresh, again, linked, existsSync(path.join(folder, 'nowhere'))],
          [
            ['common.conf was copied into the container'],
            ['use-keyboxd\n', '644', '700'],
            [],
            [],
            false,
          ],
        );
      });

      it('F-1004 AC-20: the container’s home reading is keyboxd mode when a line of its common.conf reads use-keyboxd, whatever the lines around it, and the store when public-keys.d has pubring.db, and a home with neither, or no home, reads as neither', async () => {
        const results = [];
        for (const files of [
          {},
          {'common.conf': '# use-keyboxd\n'},
          {'common.conf': 'x\n  use-keyboxd  \ny\n'},
          {'common.conf': 'use-keyboxd\n', 'public-keys.d/pubring.db': 'db'},
        ] as Array<Record<string, string>>) {
          rmSync(home, {recursive: true, force: true});
          mkdirSync(path.join(home, 'public-keys.d'), {recursive: true});
          for (const [name, text] of Object.entries(files)) {
            writeFileSync(path.join(home, name), text);
          }
          results.push(await containerGnupgOf(channel(), home, NEVER));
        }
        rmSync(home, {recursive: true, force: true});
        results.push(await containerGnupgOf(channel(), home, NEVER));
        deepStrictEqual(results, [
          {keyboxd: false, store: false},
          {keyboxd: false, store: false},
          {keyboxd: true, store: false},
          {keyboxd: true, store: true},
          {keyboxd: false, store: false},
        ]);
      });
    },
  );
});
