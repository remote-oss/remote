import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  SOCKET_FOLDER_SCRIPT,
  socketFolderArguments,
  socketFolderRefusalLine,
  socketFolderVerdictOf,
} from '../../src/shutdown/host-socket-folder.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const SOCKET_NAME = 'shutdown.sock';

describe('the folder of the shutdown helper on an SSH host (card #5665)', () => {
  describe('the verdict of the script output', () => {
    it('reads the last marker line whole, after one trailing carriage return, and ignores the host text', () => {
      deepStrictEqual(
        socketFolderVerdictOf(
          'motd\nremote-oss-shutdown-folder ok /first\nremote-oss-shutdown-folder-extra ok /no\n x remote-oss-shutdown-folder ok /no\nremote-oss-shutdown-folder ok /run/user/1000\r\n',
        ),
        {kind: 'ready', folder: '/run/user/1000'},
      );
    });

    it('reads a refusal with a reason of ours', () => {
      deepStrictEqual(
        socketFolderVerdictOf('remote-oss-shutdown-folder refused not-owned\n'),
        {kind: 'refused', reason: 'not-owned'},
      );
    });

    it('gives no marker for an unknown reason, a relative path, a missing marker and empty output', () => {
      deepStrictEqual(
        [
          'remote-oss-shutdown-folder refused whatever\n',
          'remote-oss-shutdown-folder ok relative/path\n',
          'remote-oss-shutdown-folder\n',
          'nothing of ours\n',
          '',
        ].map(socketFolderVerdictOf),
        Array.from({length: 5}, () => ({kind: 'noMarker'})),
      );
    });

    it('lets a later marker replace an earlier one', () => {
      deepStrictEqual(
        socketFolderVerdictOf(
          'remote-oss-shutdown-folder ok /one\nremote-oss-shutdown-folder refused bad-socket\n',
        ),
        {kind: 'refused', reason: 'bad-socket'},
      );
    });
  });

  describe('the log line and the arguments', () => {
    it('says why the folder was refused, or that the check printed nothing', () => {
      deepStrictEqual(
        [
          socketFolderRefusalLine({kind: 'refused', reason: 'not-private'}),
          socketFolderRefusalLine({kind: 'noMarker'}),
        ],
        [
          "the shutdown helper's socket folder on the SSH host was refused (not-private): this window's container on the host won't be stopped when it closes",
          "the shutdown helper's socket folder on the SSH host was refused (the check printed no verdict): this window's container on the host won't be stopped when it closes",
        ],
      );
    });

    it('takes the runtime folder and the temporary folder of the host, with their defaults', () => {
      deepStrictEqual(
        [
          socketFolderArguments(
            {XDG_RUNTIME_DIR: '/run/user/7', TMPDIR: '/var/tmp'},
            SOCKET_NAME,
          ),
          socketFolderArguments({}, SOCKET_NAME),
        ],
        [
          ['/run/user/7', '/var/tmp', SOCKET_NAME],
          ['', '/tmp', SOCKET_NAME],
        ],
      );
    });
  });

  describeHostScriptRuns('the script, run for real', function () {
    this.timeout(30_000);
    let base = '';

    beforeEach(() => {
      base = mkdtempSync(path.join(tmpdir(), 'host-socket-folder-'));
    });

    afterEach(() => {
      rmSync(base, {recursive: true, force: true});
    });

    /** The verdict of the script run by `shell` with the folder arguments. */
    function runWith(
      shell: string,
      runtime: string,
      temporary: string,
      socketName = SOCKET_NAME,
    ): ReturnType<typeof socketFolderVerdictOf> {
      const result = spawnSync(
        'sh',
        [
          '-c',
          'exec "$0" "$@"',
          shell,
          '-c',
          SOCKET_FOLDER_SCRIPT,
          'remote-oss-shutdown',
          runtime,
          temporary,
          socketName,
        ],
        {encoding: 'utf8'},
      );
      return socketFolderVerdictOf(result.stdout);
    }

    for (const shell of ['sh', 'dash', 'bash']) {
      describe(`under ${shell}`, () => {
        it('makes the folder of the user in the temporary folder, private, and accepts it again', () => {
          const first = runWith(shell, '', base);
          const second = runWith(shell, '', base);
          deepStrictEqual(
            [
              first.kind,
              second,
              first.kind === 'ready' &&
                first.folder.startsWith(`${base}/remote-oss-`),
            ],
            ['ready', first, true],
          );
        });

        it('takes the runtime folder when the host names one and it is private', () => {
          const runtime = path.join(base, 'runtime');
          mkdirSync(runtime, {mode: 0o700});
          deepStrictEqual(runWith(shell, runtime, base), {
            kind: 'ready',
            folder: runtime,
          });
        });

        it('refuses a folder that is not private', () => {
          const runtime = path.join(base, 'open');
          mkdirSync(runtime, {mode: 0o755});
          chmodSync(runtime, 0o755);
          deepStrictEqual(runWith(shell, runtime, base), {
            kind: 'refused',
            reason: 'not-private',
          });
        });

        it('refuses a folder that is a link, even to a private folder', () => {
          const real = path.join(base, 'real');
          mkdirSync(real, {mode: 0o700});
          const link = path.join(base, 'link');
          symlinkSync(real, link);
          deepStrictEqual(runWith(shell, link, base), {
            kind: 'refused',
            reason: 'not-a-directory',
          });
        });

        it('refuses a folder that is a file', () => {
          const file = path.join(base, 'file');
          writeFileSync(file, '');
          deepStrictEqual(runWith(shell, file, base), {
            kind: 'refused',
            reason: 'not-a-directory',
          });
        });

        it('refuses a runtime folder that is not there', () => {
          deepStrictEqual(runWith(shell, path.join(base, 'absent'), base), {
            kind: 'refused',
            reason: 'cannot-create',
          });
        });

        it('refuses a temporary folder in which the folder cannot be made', () => {
          deepStrictEqual(runWith(shell, '', path.join(base, 'absent')), {
            kind: 'refused',
            reason: 'cannot-create',
          });
        });

        it('refuses a socket that is a file, and a socket that is a link', () => {
          const runtime = path.join(base, 'runtime');
          mkdirSync(runtime, {mode: 0o700});
          writeFileSync(path.join(runtime, SOCKET_NAME), '');
          const asFile = runWith(shell, runtime, base);
          rmSync(path.join(runtime, SOCKET_NAME));
          symlinkSync('/tmp', path.join(runtime, SOCKET_NAME));
          deepStrictEqual(
            [asFile, runWith(shell, runtime, base)],
            [
              {kind: 'refused', reason: 'bad-socket'},
              {kind: 'refused', reason: 'bad-socket'},
            ],
          );
        });

        it('checks no socket when none is named, even when the folder holds a file of any name', () => {
          const runtime = path.join(base, 'runtime');
          mkdirSync(runtime, {mode: 0o700});
          writeFileSync(path.join(runtime, SOCKET_NAME), '');
          deepStrictEqual(runWith(shell, runtime, base, ''), {
            kind: 'ready',
            folder: runtime,
          });
        });

        it('accepts a socket of the user that is a socket', async () => {
          const runtime = path.join(base, 'runtime');
          mkdirSync(runtime, {mode: 0o700});
          const server = createServer();
          await new Promise<void>(resolve => {
            server.listen(path.join(runtime, SOCKET_NAME), resolve);
          });
          try {
            deepStrictEqual(runWith(shell, runtime, base), {
              kind: 'ready',
              folder: runtime,
            });
          } finally {
            server.close();
          }
        });
      });
    }
  });
});
