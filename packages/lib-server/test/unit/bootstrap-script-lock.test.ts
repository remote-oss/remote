/**
 * @fileoverview The POSIX bootstrap script's rows for a server that is already there, and the lock, run for real over stand-in tools.
 */

import {deepStrictEqual} from 'node:assert';
import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  openSync,
  symlinkSync,
  unlinkSync,
  mkdirSync,
  mkdtempSync,
  utimesSync,
  readdirSync,
  rmSync,
  statSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {scriptFor, type ScriptParameters} from '../../src/index.ts';
import {POSIX_FUNCTIONS} from '../../src/scripts/posix-functions.ts';
import {lockPathScript} from '../../src/scripts/posix-script.ts';
import {
  blockOf,
  callsOf,
  type FakeHost,
  installFolder,
  parametersFor,
  runScript,
  single,
} from './fake-host.ts';
import {
  holdLinkLock,
  installHostHooks,
  lockInTemporaryFolder,
  serverFactsOf,
  statusAndFacts,
  statusOf,
} from './bootstrap-script.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

describeHostScriptRuns('the POSIX bootstrap script', () => {
  let host: FakeHost;
  const useHost = installHostHooks(made => {
    host = made;
  });

  describe('a server that is already there, and the lock', function () {
    this.timeout(60_000);

    function dataFolder(): string {
      return path.join(host.home, '.server-data');
    }

    const children: ChildProcess[] = [];

    afterEach(() => {
      for (const child of children.splice(0)) {
        child.kill('SIGKILL');
      }
    });

    /** Starts a process that outlives the call, and returns it. */
    function background(
      command: string,
      commandArguments: readonly string[],
      environment: Record<string, string>,
      logFile?: string,
    ): ChildProcess {
      const output = logFile === undefined ? 'ignore' : openSync(logFile, 'w');
      const child = spawn(command, commandArguments, {
        env: {...host.environment, ...environment},
        stdio: ['ignore', output, output],
        detached: true,
      });
      if (typeof output === 'number') {
        closeSync(output);
      }
      children.push(child);
      return child;
    }

    function startedCount(): number {
      const file = host.environment.SERVER_STARTS ?? '';
      return existsSync(file)
        ? readFileSync(file, 'utf8').trim().split('\n').length
        : 0;
    }

    /** A server of an earlier start that is still on its way to ready: its pid, log and token are recorded. */
    function installWithSlowServer(): void {
      runScript(host, single('install'), parametersFor());
      const slow = background(
        path.join(installFolder(host), 'bin', 'launcher'),
        [],
        {SERVER_READY_AFTER: '1'},
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.log',
        ),
      );
      writeFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.pid',
        ),
        `${String(slow.pid)}\n`,
      );
      writeFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.token',
        ),
        'token-of-the-first-start',
      );
    }

    it('F-2409.BR-8: a recorded pid that is not the server is not taken for it', () => {
      runScript(host, single('install'), parametersFor());
      const stranger = background('/bin/sleep', ['300'], {});
      writeFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.pid',
        ),
        `${String(stranger.pid)}\n`,
      );
      writeFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.log',
        ),
        'Extension host agent listening on 4242\n',
      );
      deepStrictEqual(
        statusAndFacts(host, single('start'), parametersFor(), ['server.port']),
        {status: 'Ok', 'server.port': '4321'},
      );
    });

    it('F-2409.BR-8: a start never answers with an empty connection token', () => {
      runScript(host, single('install'), parametersFor());
      runScript(host, single('start'), parametersFor());
      const block = blockOf(host, single('start'), parametersFor());
      deepStrictEqual(
        block === 'none' ? '' : (block.serverFacts.token ?? '').length > 0,
        true,
      );
    });

    it('F-2409.BR-8: a server that is still starting is waited for, not started a second time', () => {
      installWithSlowServer();
      const parameters = parametersFor();
      parameters.start.readySeconds = 4;
      runScript(host, single('start'), parameters);
      deepStrictEqual(startedCount(), 1);
    });

    it('F-2409.BR-8: a server that is still starting becomes the answer once it is ready', () => {
      installWithSlowServer();
      const parameters = parametersFor();
      parameters.start.readySeconds = 4;
      deepStrictEqual(
        statusAndFacts(host, single('start'), parameters, ['server.port']),
        {status: 'Ok', 'server.port': '4321'},
      );
    });

    it('#668 R1: a start whose token file cannot be written is a write failure naming it', () => {
      runScript(host, single('install'), parametersFor());
      chmodSync(dataFolder(), 0o555);
      const facts = serverFactsOf(host, single('start'), parametersFor());
      chmodSync(dataFolder(), 0o755);
      deepStrictEqual(
        facts.writeFailedPath,
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.token',
        ),
      );
    });

    it('F-2408.BR-3: a start waits on the host lock another window holds', () => {
      runScript(host, single('install'), parametersFor());
      holdLinkLock(host);
      deepStrictEqual(
        statusOf(host, single('start'), parametersFor()),
        'LockBusy',
      );
    });

    /** The lock path and method the lock path script prints for `parameters`. */
    function printedLock(parameters: ScriptParameters): string[] {
      return spawnSync('/bin/sh', ['-s'], {
        input: lockPathScript(parameters),
        env: host.environment,
        encoding: 'utf8',
      })
        .stdout.split('\n')
        .filter(line => line !== '');
    }

    it('F-2408 BR-4: the lock path script prints the method and the path of the script’s own lock, in the install folder and in the temporary folder, and makes the folder', () => {
      useHost(['wget', 'flock']);
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      const inFolder = printedLock(parameters);
      const folderExists = existsSync(installFolder(host));
      const inTemporary = lockInTemporaryFolder(host, parametersFor());
      const temporaryParameters = parametersFor();
      temporaryParameters.lock.method = 'flock';
      lockInTemporaryFolder(host, temporaryParameters);
      deepStrictEqual(
        [inFolder, folderExists, printedLock(temporaryParameters)],
        [
          [
            'lock-method=flock',
            `lock-path=${path.join(installFolder(host), 'boot-lock.user.abc1230000000000000000000000000000000000')}`,
          ],
          true,
          ['lock-method=flock', `lock-path=${inTemporary}`],
        ],
      );
    });

    it('F-2408 BR-4: the lock path script names the link method when the host has no flock', () => {
      useHost(['wget']);
      deepStrictEqual(printedLock(parametersFor())[0], 'lock-method=link');
    });

    /** The install of `parameters` run by a shell that has descriptor 9 open on the lock file, as a session shell has. */
    function installWithSessionFd(environment: Record<string, string> = {}): {
      status: string;
      held: string | undefined;
    } {
      const lock = path.join(
        installFolder(host),
        'boot-lock.user.abc1230000000000000000000000000000000000',
      );
      mkdirSync(installFolder(host), {recursive: true});
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      const block = blockOf(host, single('install'), parameters, {
        environment,
        rewriteScript: text => `exec 9>>'${lock}'\n${text}`,
      });
      return block === 'none'
        ? {status: 'none', held: undefined}
        : {status: block.status, held: block.serverFacts.lockHeld};
    }

    it('F-2408 BR-4: an install run with descriptor 9 open locks that descriptor and reports the lock held', () => {
      useHost(['wget', 'flock']);
      deepStrictEqual(installWithSessionFd(), {
        status: 'Ok',
        held: 'yes',
      });
    });

    it('F-2408 BR-4: an install run with descriptor 9 open while the lock is busy ends as LockBusy and reports no lock held', () => {
      useHost(['wget', 'flock']);
      deepStrictEqual(installWithSessionFd({STUB_FLOCK_BUSY: 'yes'}), {
        status: 'LockBusy',
        held: undefined,
      });
    });

    it('F-2408 BR-4: an install run with no descriptor 9 opens its own and reports no lock held, as before', () => {
      useHost(['wget', 'flock']);
      const block = blockOf(host, single('install'), parametersFor());
      deepStrictEqual(
        block === 'none' ? block : [block.status, block.serverFacts.lockHeld],
        ['Ok', undefined],
      );
    });

    /** The flock method on the baseline parameters of the host. */
    function flockParameters(): ScriptParameters {
      const parameters = parametersFor();
      parameters.lock.method = 'flock';
      return parameters;
    }

    /** The status, whether the server was reused and whether the lock was reported held, of a start's block. */
    function startFacts(block: ReturnType<typeof blockOf>): unknown {
      return block === 'none'
        ? block
        : [block.status, block.serverFacts.reused, block.serverFacts.lockHeld];
    }

    /** Installs and starts the server of the baseline parameters, and gives how many times `flock` was run so far. */
    function withRunningServer(): number {
      runScript(host, single('install'), flockParameters());
      runScript(host, single('start'), flockParameters());
      return flockRuns();
    }

    /** How many times the host's `flock` was run so far. */
    function flockRuns(): number {
      return callsOf(host).filter(call => call.startsWith('flock ')).length;
    }

    /** A second install of an installed server under `options`: its status, whether it reported the lock held, and its `flock` runs. */
    function secondInstall(options: Parameters<typeof blockOf>[3]): unknown {
      runScript(host, single('install'), flockParameters());
      const before = flockRuns();
      const block = blockOf(
        host,
        single('install'),
        flockParameters(),
        options,
      );
      return [
        block === 'none' ? block : [block.status, block.serverFacts.lockHeld],
        flockRuns() - before,
      ];
    }

    it('ruling-2913-lock-only-to-write: an install that finds the server installed takes no lock, even where the lock is busy, and reports none held', () => {
      useHost(['wget', 'flock']);
      deepStrictEqual(secondInstall({environment: {STUB_FLOCK_BUSY: 'yes'}}), [
        ['Ok', undefined],
        0,
      ]);
    });

    it('ruling-2913-lock-only-to-write: an install that has to install still takes the lock, and a busy lock ends it as LockBusy', () => {
      useHost(['wget', 'flock']);
      const block = blockOf(host, single('install'), flockParameters(), {
        environment: {STUB_FLOCK_BUSY: 'yes'},
      });
      deepStrictEqual(block === 'none' ? block : block.status, 'LockBusy');
    });

    it('ruling-2913-lock-only-to-write: a start that finds a live server of its commit reuses it without the lock, even where the lock is busy', () => {
      useHost(['wget', 'flock']);
      const before = withRunningServer();
      const block = blockOf(host, single('start'), flockParameters(), {
        environment: {STUB_FLOCK_BUSY: 'yes'},
      });
      deepStrictEqual(
        [startFacts(block), flockRuns() - before],
        [['Ok', 'yes', undefined], 0],
      );
    });

    it('ruling-2913-lock-only-to-write: an install that waited for the lock and finds the server installed meanwhile leaves Ok without installing, after taking the lock once', () => {
      useHost(['wget', 'flock']);
      deepStrictEqual(
        secondInstall({
          // The launcher is out of sight until the lock is taken, as when another window installed while the step waited.
          rewriteScript: text =>
            text.replace(
              '\nleave_if_installed\ntake_lock_or_finish "$COMMIT"\n',
              '\nmv "$INSTALL_DIR/$LAUNCHER" "$INSTALL_DIR/$LAUNCHER.away"\nleave_if_installed\ntake_lock_or_finish "$COMMIT"\nmv "$INSTALL_DIR/$LAUNCHER.away" "$INSTALL_DIR/$LAUNCHER"\n',
            ),
        }),
        // The first check did not see the server, so the lock was taken once and the second check found it.
        [['Ok', undefined], 1],
      );
    });

    it('ruling-2913-lock-one-meaning: a launch beside a session-held install lock takes only its own start lock, never descriptor 9', () => {
      useHost(['wget', 'flock']);
      runScript(host, single('install'), flockParameters());
      const before = callsOf(host).length;
      const lock = path.join(
        installFolder(host),
        'boot-lock.user.abc1230000000000000000000000000000000000',
      );
      const block = blockOf(host, single('start'), flockParameters(), {
        rewriteScript: text => `exec 9>>'${lock}'\n${text}`,
      });
      deepStrictEqual(
        [
          startFacts(block),
          callsOf(host)
            .slice(before)
            .filter(call => call.startsWith('flock ')),
          existsSync(
            path.join(
              dataFolder(),
              '.abc1230000000000000000000000000000000000.start.lock',
            ),
          ),
        ],
        [['Ok', 'no', undefined], ['flock -n 8'], true],
      );
    });

    it('ruling-2913-lock-one-meaning: in a real sh, a clean-up run with the session lock on descriptor 9 keeps an old install whose own lock another process holds, and removes one nobody holds', function () {
      const flockFound = spawnSync('sh', ['-c', 'command -v flock'], {
        encoding: 'utf8',
      }).stdout.trim();
      if (flockFound === '') {
        this.skip();
      }
      useHost(['wget']);
      const withFlock = {
        PATH: `${path.dirname(flockFound)}:${host.environment.PATH ?? ''}`,
      };
      const parameters = flockParameters();
      parameters.cleanup = {kind: 'keepNewest', count: 1};
      const binFolder = path.join(dataFolder(), 'bin');
      const current = 'abc1230000000000000000000000000000000000';
      const held = 'd'.repeat(40);
      const free = 'e'.repeat(40);
      for (const name of [current, held, free]) {
        mkdirSync(path.join(binFolder, name), {recursive: true});
      }
      utimesSync(path.join(binFolder, held), 1_600_000_100, 1_600_000_100);
      utimesSync(path.join(binFolder, free), 1_600_000_000, 1_600_000_000);
      function lockOf(name: string): string {
        return path.join(binFolder, name, `boot-lock.user.${name}`);
      }
      background(
        '/bin/sh',
        [
          '-c',
          `exec 8>>'${lockOf(held)}'; flock -n 8 && : >'${lockOf(held)}.up'; sleep 20`,
        ],
        withFlock,
      );
      untilUp(lockOf(held));
      runScript(host, single('cleanup'), parameters, {
        environment: withFlock,
        rewriteScript: text =>
          `exec 9>>'${lockOf(current)}'; flock -n 9\n${text}`,
      });
      deepStrictEqual(readdirSync(binFolder).sort(), [current, held].sort());
    });

    it('ruling-2913-unheld-release: an install whose folder another session removed just before its lock open makes the folder again, so the open does not fail the install', () => {
      useHost(['wget', 'flock']);
      const block = blockOf(host, single('install'), flockParameters(), {
        rewriteScript: text =>
          text.replace(
            'leave_if_installed\ntake_lock_or_finish "$COMMIT"',
            'rm -rf "$INSTALL_DIR"\nleave_if_installed\ntake_lock_or_finish "$COMMIT"',
          ),
      });
      deepStrictEqual(block === 'none' ? block : block.status, 'Ok');
    });

    it('ruling-2913-lock-one-meaning: the server a launch starts holds no descriptor of the start lock or of the install lock, so no lock outlives the step', function () {
      if (!existsSync('/proc/self/fd')) {
        this.skip();
      }
      useHost(['wget', 'flock']);
      runScript(host, single('install'), flockParameters());
      const lock = path.join(
        installFolder(host),
        'boot-lock.user.abc1230000000000000000000000000000000000',
      );
      runScript(host, single('start'), flockParameters(), {
        rewriteScript: text => `exec 9>>'${lock}'\n${text}`,
      });
      const serverPid = readFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.pid',
        ),
        'utf8',
      ).trim();
      deepStrictEqual(
        // Descriptor 1 is the server's log: it is there while the process is alive, so the two absences are not a dead pid's.
        ['1', '8', '9'].map(descriptor =>
          existsSync(`/proc/${serverPid}/fd/${descriptor}`),
        ),
        [true, false, false],
      );
    });

    it('ruling-2913-lock-one-meaning: the start lock is in the data folder under an internal name, not a vscode-remote-lock file', () => {
      useHost(['wget', 'flock']);
      runScript(host, single('install'), flockParameters());
      runScript(host, single('start'), flockParameters());
      deepStrictEqual(
        readdirSync(dataFolder()).filter(name => name.endsWith('.start.lock')),
        ['.abc1230000000000000000000000000000000000.start.lock'],
      );
    });

    it('ruling-2913-lock-one-meaning: a start that has to launch still takes a lock, and a busy start lock ends it as LockBusy naming the start lock', () => {
      useHost(['wget', 'flock']);
      runScript(host, single('install'), flockParameters());
      const block = blockOf(host, single('start'), flockParameters(), {
        environment: {STUB_FLOCK_BUSY: 'yes'},
      });
      deepStrictEqual(
        block === 'none'
          ? block
          : [block.status, block.serverFacts.lockPath?.endsWith('.start.lock')],
        ['LockBusy', true],
      );
    });

    it('ruling-2913-lock-only-to-write: a start that waited for the lock and finds that another window launched the server meanwhile reuses it and launches nothing', () => {
      useHost(['wget', 'flock']);
      const before = withRunningServer();
      const block = blockOf(host, single('start'), flockParameters(), {
        // The pid file is out of sight until the lock is taken, as when the server was launched while the step waited.
        rewriteScript: text =>
          text
            .replace(
              '\nRUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)\n',
              '\nmv "$PID_FILE" "$PID_FILE.away"\nRUNNING_PID=$(cat "$PID_FILE" 2>/dev/null)\n',
            )
            .replace(
              '  take_start_lock_or_finish\n',
              '  take_start_lock_or_finish\n  mv "$PID_FILE.away" "$PID_FILE"\n',
            ),
      });
      deepStrictEqual(
        [
          startFacts(block),
          // The lock was taken once: the first check did not see the server, so the rewrite took effect.
          flockRuns() - before,
        ],
        [['Ok', 'yes', undefined], 1],
      );
    });

    for (const shell of ['/bin/sh', '/bin/dash']) {
      for (const method of ['flock', 'link'] as const) {
        it(`#668 R3: a lock that cannot be opened is a write failure naming the lock file under ${shell}, by ${method}`, () => {
          useHost(['wget', 'flock']);
          mkdirSync(installFolder(host), {recursive: true});
          chmodSync(installFolder(host), 0o555);
          const parameters = parametersFor();
          parameters.lock.method = method;
          const block = blockOf(host, single('install'), parameters, {shell});
          chmodSync(installFolder(host), 0o755);
          deepStrictEqual(
            block === 'none'
              ? block
              : [
                  block.status,
                  block.serverFacts.writeFailedPath,
                  (block.serverFacts.writeFailedError ?? '') !== '',
                ],
            [
              'CreateInstallDirFailed',
              path.join(
                installFolder(host),
                'boot-lock.user.abc1230000000000000000000000000000000000',
              ),
              true,
            ],
          );
        });
      }
    }

    it('#668 R3: a lock path that is a directory in a writable install folder is a write failure naming the lock path', () => {
      const lock = path.join(
        installFolder(host),
        'boot-lock.user.abc1230000000000000000000000000000000000',
      );
      mkdirSync(lock, {recursive: true});
      const facts = serverFactsOf(host, single('install'), parametersFor());
      deepStrictEqual(
        [
          facts.writeFailedPath,
          (facts.writeFailedError ?? '') !== '',
          facts.lockPath,
          facts.lockInTemporary,
        ],
        [lock, true, lock, 'no'],
      );
    });

    it('#668 R3: the same install with the lock in the temporary folder goes through', () => {
      mkdirSync(
        path.join(
          installFolder(host),
          'boot-lock.user.abc1230000000000000000000000000000000000',
        ),
        {
          recursive: true,
        },
      );
      const parameters = parametersFor();
      lockInTemporaryFolder(host, parameters);
      deepStrictEqual(statusOf(host, single('install'), parameters), 'Ok');
    });

    /** Points the script's `lock_path` at a file of the row's own, once the lock functions are sourced. */
    function lockPathAt(target: string): (script: string) => string {
      return script => {
        const anchor = 'leave_if_installed\ntake_lock_or_finish "$COMMIT"\n';
        const anchorAt = script.indexOf(anchor);
        if (anchorAt === -1) {
          throw new Error('the install step holds no lock call to point at');
        }
        return `${script.slice(0, anchorAt)}lock_path() {\n  echo '${target}'\n}\n${script.slice(anchorAt)}`;
      };
    }

    for (const method of ['flock', 'link'] as const) {
      it(`F-2408 AC-41: a foreign /tmp lock file holds the install as LockBusy naming it under ${method}, and the file is left as it is`, () => {
        useHost(['wget', 'flock']);
        const parameters = parametersFor();
        lockInTemporaryFolder(host, parameters);
        parameters.lock.method = method;
        const statBefore = statSync('/etc/passwd');
        const block = blockOf(host, single('install'), parameters, {
          rewriteScript: lockPathAt('/etc/passwd'),
        });
        const statAfter = statSync('/etc/passwd');
        deepStrictEqual(
          block === 'none'
            ? block
            : [
                block.status,
                block.serverFacts.lockPath,
                statAfter.size === statBefore.size &&
                  statAfter.mtimeMs === statBefore.mtimeMs,
              ],
          ['LockBusy', '/etc/passwd', true],
        );
      });
    }

    it('F-2408 AC-41: a temporary lock file the user owns but cannot write still ends as a write failure naming it', () => {
      useHost(['wget', 'flock']);
      const folder = mkdtempSync(path.join(tmpdir(), 'lock-'));
      const lock = path.join(
        folder,
        'boot-lock.user.abc1230000000000000000000000000000000000',
      );
      writeFileSync(lock, '');
      chmodSync(lock, 0o444);
      const parameters = parametersFor();
      lockInTemporaryFolder(host, parameters);
      const block = blockOf(host, single('install'), parameters, {
        rewriteScript: lockPathAt(lock),
      });
      rmSync(folder, {recursive: true, force: true});
      deepStrictEqual(
        block === 'none'
          ? block
          : [block.status, block.serverFacts.writeFailedPath],
        ['CreateInstallDirFailed', lock],
      );
    });

    it('#668 R1: an install folder that cannot be made is a write failure naming it', () => {
      mkdirSync(path.join(host.home, '.server-data', 'bin'), {recursive: true});
      chmodSync(path.join(host.home, '.server-data', 'bin'), 0o555);
      const facts = serverFactsOf(host, single('install'), parametersFor());
      chmodSync(path.join(host.home, '.server-data', 'bin'), 0o755);
      deepStrictEqual(
        [
          facts.writeFailedPath,
          (facts.writeFailedError ?? '') !== '',
          facts.lockPath,
          facts.lockInTemporary,
        ],
        [installFolder(host), true, undefined, undefined],
      );
    });

    it('#668 R4: a link lock held by another window reports the lock file', () => {
      const lock = holdLinkLock(host);
      deepStrictEqual(
        serverFactsOf(host, single('install'), parametersFor()).lockPath,
        lock,
      );
    });

    /** Runs an install whose /tmp lock is a symlink to a file that must stay as it is. */
    function installOverSymlinkedLock(): {
      status: string;
      facts: Record<string, string>;
      victim: string;
    } {
      const victim = path.join(path.dirname(host.callsFile), 'victim.txt');
      writeFileSync(victim, 'keep me');
      const parameters = parametersFor();
      const link = lockInTemporaryFolder(host, parameters);
      symlinkSync(victim, link);
      const block = blockOf(host, single('install'), parameters);
      unlinkSync(link);
      return {
        status: block === 'none' ? block : block.status,
        facts: block === 'none' ? {} : block.serverFacts,
        victim,
      };
    }

    /** Starts an install whose download takes a while, interrupts the shell with `signal`, and waits for it to end. */
    async function installInterruptedBy(
      signal: NodeJS.Signals,
      shellProgram: string,
    ): Promise<void> {
      const shell = spawn(shellProgram, ['-s'], {
        env: {...host.environment, STUB_FETCH_SLEEP: '1'},
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      shell.stdin.end(
        scriptFor(single('install'), 'posixShell', parametersFor()),
      );
      const lock = path.join(
        installFolder(host),
        'boot-lock.user.abc1230000000000000000000000000000000000.target',
      );
      for (let wait = 0; wait < 50 && !existsSync(lock); wait++) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      shell.kill(signal);
      await new Promise(resolve => shell.once('exit', resolve));
    }

    for (const shellProgram of ['/bin/sh', '/bin/dash']) {
      for (const signal of ['SIGTERM', 'SIGHUP'] as const) {
        it(`F-2408.BR-4: an install interrupted by ${signal} under ${shellProgram} does not leave its link lock behind`, async () => {
          await installInterruptedBy(signal, shellProgram);
          deepStrictEqual(
            existsSync(
              path.join(
                installFolder(host),
                'boot-lock.user.abc1230000000000000000000000000000000000.target',
              ),
            ),
            false,
          );
        });
      }
    }

    it('F-2408.BR-4: a lock another window holds is not released by an install that gave up on it', () => {
      const lock = holdLinkLock(host);
      runScript(host, single('install'), parametersFor());
      deepStrictEqual(existsSync(`${lock}.target`), true);
    });

    it('#668 R3: a lock in the temporary folder that is a symlink is refused as not a regular file', () => {
      const outcome = installOverSymlinkedLock();
      deepStrictEqual(
        [outcome.status, outcome.facts.writeFailedError],
        ['CreateInstallDirFailed', 'not a regular file'],
      );
    });

    it('F-2408.BR-2: a lock in the temporary folder that is a symlink leaves its target alone', () => {
      const outcome = installOverSymlinkedLock();
      deepStrictEqual(readFileSync(outcome.victim, 'utf8'), 'keep me');
    });

    /** Runs an install whose /tmp lock path `prepare` has set up first; the lock path is cleared afterwards. */
    function installOverPlanted(
      prepare: (lock: string) => void,
      method: 'flock' | 'link' = 'flock',
    ): {
      status: string;
      facts: Record<string, string>;
      content: string | undefined;
    } {
      const parameters = parametersFor();
      parameters.lock.method = method;
      const lock = lockInTemporaryFolder(host, parameters);
      try {
        prepare(lock);
        const block = blockOf(host, single('install'), parameters);
        return {
          status: block === 'none' ? block : block.status,
          facts: block === 'none' ? {} : block.serverFacts,
          content: statSync(lock).isFile()
            ? readFileSync(lock, 'utf8')
            : undefined,
        };
      } finally {
        rmSync(lock, {recursive: true, force: true});
        rmSync(`${lock}.target`, {force: true});
      }
    }

    /** Puts a stand-in `id` first on the PATH that reports another user's number, so that the user's own file looks foreign. */
    function actAsAnotherUser(): void {
      const stand = path.join(host.tools, 'id');
      rmSync(stand, {force: true});
      writeFileSync(stand, '#!/bin/sh\necho 4242\n');
      chmodSync(stand, 0o755);
    }

    it('#4140 (b9f3c08): a directory at the lock path of the temporary folder is refused as not a regular file, and is left as it is', () => {
      const outcome = installOverPlanted(lock => {
        mkdirSync(lock);
        writeFileSync(path.join(lock, 'inside'), 'keep me');
      });
      deepStrictEqual(
        [outcome.status, outcome.facts.writeFailedError],
        ['CreateInstallDirFailed', 'not a regular file'],
      );
    });

    for (const method of ['flock', 'link'] as const) {
      it(`#4140 (b9f3c08): a file another user owns at the lock path of the temporary folder is refused under ${method}, and is left as it is`, () => {
        useHost(method === 'flock' ? ['wget', 'flock'] : ['wget']);
        const outcome = installOverPlanted(lock => {
          writeFileSync(lock, 'keep me');
          actAsAnotherUser();
        }, method);
        deepStrictEqual(
          [outcome.status, outcome.facts.writeFailedError, outcome.content],
          ['CreateInstallDirFailed', 'not a file of the user alone', 'keep me'],
        );
      });
    }

    for (const method of ['flock', 'link'] as const) {
      it(`#4140 (b9f3c08): a lock file this install makes, which then reads as another user's, is refused under ${method}`, () => {
        useHost(method === 'flock' ? ['wget', 'flock'] : ['wget']);
        const outcome = installOverPlanted(() => {
          actAsAnotherUser();
        }, method);
        deepStrictEqual(
          [outcome.status, outcome.facts.writeFailedError],
          ['CreateInstallDirFailed', 'not a file of the user alone'],
        );
      });
    }

    it('F-2411.BR-3: kill leaves a process alone whose pid is only recorded', () => {
      runScript(host, single('install'), parametersFor());
      const marker = path.join(path.dirname(host.callsFile), 'got-signal');
      const stranger = background('/bin/sh', ['-c', trapScript(marker)], {});
      untilUp(marker);
      writeFileSync(
        path.join(
          dataFolder(),
          '.abc1230000000000000000000000000000000000.pid',
        ),
        `${String(stranger.pid)}\n`,
      );
      runScript(host, single('kill'), parametersFor());
      spawnSync('/bin/sleep', ['1.5']);
      deepStrictEqual(existsSync(marker), false);
    });

    /** The marker file a process writes when it is sent TERM. */
    function markerOf(name: string): string {
      return path.join(path.dirname(host.callsFile), `got-signal-${name}`);
    }

    /**
     * The script of a process that records the TERM it gets and otherwise waits. It writes `<marker>.up` once the trap is
     * in place, and `wait` lets the trap run at once instead of after the current sleep.
     */
    function trapScript(marker: string): string {
      return `trap 'echo got >"${marker}"; exit 0' TERM; : >"${marker}.up"; while :; do sleep 1 & wait $!; done`;
    }

    /** The marker files of `markers`, a path or a record of paths. */
    function markerPaths(markers: string | Record<string, string>): string[] {
      return typeof markers === 'string' ? [markers] : Object.values(markers);
    }

    /** Waits, for up to five seconds, until every marker of `markers` has a file with the `suffix`; fails naming the ones that do not. */
    function untilFiles(
      markers: string | Record<string, string>,
      suffix: string,
      what: string,
    ): void {
      function missing(): string[] {
        return markerPaths(markers).filter(
          marker => !existsSync(`${marker}${suffix}`),
        );
      }
      const deadline = Date.now() + 5000;
      while (missing().length > 0 && Date.now() < deadline) {
        spawnSync('/bin/sleep', ['0.02']);
      }
      if (missing().length > 0) {
        throw new Error(
          `${what} within 5 s: ${missing()
            .map(marker => path.basename(marker))
            .join(', ')}`,
        );
      }
    }

    /** Waits until every process of `markers` has put its trap in place. */
    function untilUp(markers: string | Record<string, string>): void {
      untilFiles(markers, '.up', 'no trap was put in place');
    }

    /** Waits until every process of `markers` has recorded the TERM it was sent. */
    function untilSignalled(markers: string | Record<string, string>): void {
      untilFiles(markers, '', 'no TERM was recorded');
    }

    /** Starts a shell as `program` with these arguments after its script; returns the marker its TERM writes. */
    function started(
      name: string,
      program: string,
      commandArguments: readonly string[] = [],
    ): string {
      const marker = markerOf(name);
      const child = spawn(
        '/bin/sh',
        ['-c', trapScript(marker), ...commandArguments],
        {
          env: host.environment,
          stdio: 'ignore',
          detached: true,
          argv0: program,
        },
      );
      children.push(child);
      return marker;
    }

    /** The launcher's script, under cli/servers/, as the server's own is. */
    function launcherScript(): string {
      return path.join(
        dataFolder(),
        'cli',
        'servers',
        'Stable-abc1230000000000000000000000000000000000',
        'server',
        'bin',
        'launcher',
      );
    }

    /**
     * Starts `script` with a shell, named `program` in the command line, so that the script is its argv[1]; the script
     * records the TERM it gets. Returns the marker.
     */
    function startedScript(
      name: string,
      program: string,
      script: string,
    ): string {
      const marker = markerOf(name);
      mkdirSync(path.dirname(script), {recursive: true});
      writeFileSync(script, trapScript(marker));
      children.push(
        spawn('/bin/sh', [script], {
          env: host.environment,
          stdio: 'ignore',
          detached: true,
          argv0: program,
        }),
      );
      return marker;
    }

    /**
     * Runs the step and waits a fixed time for signals to arrive, so that a marker that is not there means no TERM was
     * sent: for the rows whose point is that a process is left alone.
     */
    function afterStep(
      step: 'kill' | 'uninstall',
      markers: Record<string, string>,
      parameters: ScriptParameters = parametersFor(),
    ): string[] {
      runScript(host, single(step), parameters);
      spawnSync('/bin/sleep', ['1.5']);
      return Object.keys(markers).filter(name =>
        existsSync(markers[name] ?? ''),
      );
    }

    /**
     * Runs the step and waits until every process of `markers` has recorded its TERM: for the rows whose point is that
     * the processes are stopped.
     */
    function afterStepSignalled(
      step: 'kill' | 'uninstall',
      markers: Record<string, string>,
      parameters: ScriptParameters = parametersFor(),
    ): string[] {
      runScript(host, single(step), parameters);
      untilSignalled(markers);
      return Object.keys(markers);
    }

    function serverFile(): string {
      return `${dataFolder()}/cli/servers/Stable-abc1230000000000000000000000000000000000/server/node`;
    }

    /** The custom root of the connect-75 rows, as the host's install setting names it. */
    function custom(): string {
      return path.join(host.home, 'custom');
    }

    it('F-2411.BR-3: kill stops the server of the CLI path, which runs a file under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {server: started('server', serverFile())};
      untilUp(markers);
      deepStrictEqual(afterStepSignalled('kill', markers), ['server']);
    });

    it("F-2411.BR-3: kill stops the server's launcher, a shell running a script under cli/servers/", () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        launcher: startedScript('launcher', 'sh', launcherScript()),
      };
      untilUp(markers);
      deepStrictEqual(afterStepSignalled('kill', markers), ['launcher']);
    });

    it('F-2412 AC-27: kill leaves a sleep that only names a path under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        sleeper: started('sleeper', 'sleep', ['30', serverFile()]),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves an editor that only names a path under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {editor: started('editor', 'vim', [serverFile()])};
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves a program that is not a shell and has a script under cli/servers/ as its first argument', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        editor: startedScript('editor', 'vim', launcherScript()),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves a shell that is not one of the four, running a script under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        fish: startedScript('fish', '/usr/bin/fish', launcherScript()),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves a program whose file only contains the path under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        copy: started('copy', `/copy${serverFile()}`),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves a shell whose script only contains the path under cli/servers/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        copy: startedScript(
          'copy',
          'sh',
          path.join(dataFolder(), 'copy', launcherScript()),
        ),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2412 AC-27: kill leaves a node that runs another file', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        other: started('other', '/usr/bin/node', ['/home/user/app.js']),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    /** The install's own `node`, under bin/<commit>/, which every process of a direct install's server runs. */
    function installNode(): string {
      return `${dataFolder()}/bin/abc1230000000000000000000000000000000000/node`;
    }

    it('F-2411.BR-3: kill stops an extension host under bin/ that no pid file names', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        extensionHost: started('extensionHost', installNode(), [
          `${dataFolder()}/bin/abc1230000000000000000000000000000000000/out/bootstrap-fork`,
          '--type=extensionHost',
        ]),
      };
      untilUp(markers);
      deepStrictEqual(afterStepSignalled('kill', markers), ['extensionHost']);
    });

    it('F-2411.BR-3: kill stops a file watcher whose parent has gone', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        fileWatcher: started('fileWatcher', installNode(), [
          `${dataFolder()}/bin/abc1230000000000000000000000000000000000/out/bootstrap-fork`,
          '--type=fileWatcher',
        ]),
      };
      untilUp(markers);
      deepStrictEqual(afterStepSignalled('kill', markers), ['fileWatcher']);
    });

    it('F-2411.BR-3: kill stops a launcher shell running a script under bin/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        launcher: startedScript(
          'launcher',
          'sh',
          path.join(
            dataFolder(),
            'bin',
            'abc1230000000000000000000000000000000000',
            'bin',
            'code-server',
          ),
        ),
      };
      untilUp(markers);
      deepStrictEqual(afterStepSignalled('kill', markers), ['launcher']);
    });

    it('F-2412 AC-27: kill leaves a sleep that only names a path under bin/', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        sleeper: started('sleeper', 'sleep', ['30', installNode()]),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2411.BR-3: kill leaves the exec-server launcher', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        launcher: started(
          'launcher',
          `${dataFolder()}/code-abc1230000000000000000000000000000000000`,
        ),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it("F-2411.BR-3: kill leaves the CLI's command-shell and its supervisor", () => {
      runScript(host, single('install'), parametersFor());
      const cliFile = `${dataFolder()}/codium-cli`;
      const markers = {
        shell: started('shell', cliFile, [
          'command-shell',
          '--cli-data-dir',
          `${dataFolder()}/cli`,
        ]),
        supervisor: started('supervisor', cliFile, [
          '--cli-data-dir',
          `${dataFolder()}/cli`,
          'agent',
          'host',
        ]),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('kill', markers), []);
    });

    it('F-2411.BR-4: kill keeps cli/servers/, the connection token and the agent-host token, and removes bin/', () => {
      runScript(host, single('install'), parametersFor());
      mkdirSync(
        path.join(
          dataFolder(),
          'cli',
          'servers',
          'Stable-abc1230000000000000000000000000000000000',
        ),
        {
          recursive: true,
        },
      );
      for (const token of ['connection-token', 'agent-host-token']) {
        writeFileSync(path.join(dataFolder(), 'cli', token), 'token');
      }
      runScript(host, single('kill'), parametersFor());
      deepStrictEqual(
        [
          existsSync(
            path.join(
              dataFolder(),
              'cli',
              'servers',
              'Stable-abc1230000000000000000000000000000000000',
            ),
          ),
          existsSync(path.join(dataFolder(), 'cli', 'connection-token')),
          existsSync(path.join(dataFolder(), 'cli', 'agent-host-token')),
          existsSync(path.join(dataFolder(), 'bin')),
        ],
        [true, true, true, false],
      );
    });

    it('F-2412.BR-3: uninstall stops the server of the CLI path too', () => {
      runScript(host, single('install'), parametersFor());
      const marker = started('server', serverFile());
      untilUp(marker);
      runScript(host, single('uninstall'), parametersFor());
      untilSignalled(marker);
      deepStrictEqual(existsSync(marker), true);
    });

    /**
     * Starts a `server` at `serverPath`, waits for its trap, then uninstalls with the custom root: the markers that
     * got their TERM.
     */
    function customRootUninstall(serverPath: string): string[] {
      const marker = started('server', serverPath);
      untilUp(marker);
      return afterStepSignalled(
        'uninstall',
        {server: marker},
        {
          ...parametersFor(),
          installRoot: custom(),
        },
      );
    }

    it("F-2412.BR-3: with a custom root, uninstall stops the custom folder's server", () => {
      deepStrictEqual(
        customRootUninstall(
          path.join(
            custom(),
            '.server-data',
            'cli',
            'servers',
            'Stable-abc1230000000000000000000000000000000000',
            'server',
            'node',
          ),
        ),
        ['server'],
      );
    });

    it("F-2412.BR-3: with a custom root, uninstall stops the home folder's server too", () => {
      deepStrictEqual(customRootUninstall(serverFile()), ['server']);
    });

    it('F-2412 AC-27: uninstall stops the server and leaves the launcher, a node, a MainThread and a process that names the server folder', () => {
      runScript(host, single('install'), parametersFor());
      const markers = {
        server: started('server', serverFile()),
        launcher: started(
          'launcher',
          path.join(
            dataFolder(),
            'code-abc1230000000000000000000000000000000000',
          ),
        ),
        node: started('node', '/usr/bin/node', ['/home/user/app.js']),
        mainThread: started('mainThread', 'MainThread'),
        naming: started('naming', 'sleep', ['30', serverFile()]),
      };
      untilUp(markers);
      deepStrictEqual(afterStep('uninstall', markers), ['server']);
    });

    it('V1: a fact value with a line end cannot forge a result line', () => {
      const block = blockOf(host, single('probe'), parametersFor(), {
        environment: {DISPLAY: ':0\nstatus=Ok\nserver.port=1'},
      });
      deepStrictEqual(
        block === 'none' ? 'none' : block.serverFacts.port,
        undefined,
      );
    });
  });
});

describeHostScriptRuns('the descriptor lock, run for real (card #2855)', () => {
  /** The `lock_descriptor` function of the script, run by `sh` on `body` with descriptor 9 open on a lock file. */
  function lockDescriptorOutput(body: string): string {
    const folder = mkdtempSync(path.join(tmpdir(), 'lock-'));
    const file = path.join(folder, 'host.lock');
    const text = [
      ...POSIX_FUNCTIONS.lock,
      `LOCK_CANDIDATE='${file}'`,
      `exec 9>>"$LOCK_CANDIDATE"`,
      body,
      'lock_descriptor',
      'echo "status=$?"',
      '[ "$LOCK_CANDIDATE" -ef /dev/fd/9 ] && echo same || echo different',
    ].join('\n');
    return spawnSync('/bin/sh', ['-c', text], {encoding: 'utf8'}).stdout.trim();
  }

  it('ruling-2913-lock-one-meaning: the descriptor lock of a path that is still its file succeeds on that file', function () {
    if (spawnSync('sh', ['-c', 'command -v flock']).status !== 0) {
      this.skip();
    }
    deepStrictEqual(lockDescriptorOutput(':').split('\n'), [
      'status=0',
      'same',
    ]);
  });

  it('ruling-2913-unheld-release: a lock folder that went away after the descriptor was opened is made again by the reopen, and the lock ends on the file at the path', function () {
    if (spawnSync('sh', ['-c', 'command -v flock']).status !== 0) {
      this.skip();
    }
    deepStrictEqual(
      lockDescriptorOutput('rm -rf "${LOCK_CANDIDATE%/*}"').split('\n'),
      ['status=0', 'same'],
    );
  });

  it('ruling-2913-lock-one-meaning: a lock path that another file took after the descriptor was opened is reopened, and the lock ends on the file at the path', function () {
    if (spawnSync('sh', ['-c', 'command -v flock']).status !== 0) {
      this.skip();
    }
    deepStrictEqual(
      lockDescriptorOutput(
        'rm -f "$LOCK_CANDIDATE"; : >"$LOCK_CANDIDATE"',
      ).split('\n'),
      ['status=0', 'same'],
    );
  });
});

describe('what a lock-holding script leaves running (F-2408 BR-4, card #2855)', () => {
  it('F-2408 BR-4: every server and CLI launch of the POSIX scripts closes descriptor 9, so a server never holds the session lock', () => {
    const launches = (['start', 'startCli'] as const).flatMap(kind =>
      scriptFor(single(kind), 'posixShell', parametersFor())
        .split('\n')
        .filter(line => line.includes('nohup ')),
    );
    deepStrictEqual(
      [launches.length > 0, launches.every(line => line.endsWith(' 9>&- &'))],
      [true, true],
    );
  });
});

describeHostScriptRuns(
  'what a lock-holding script leaves running (F-2408 BR-4, card #2855)',
  () => {
    it('F-2408 BR-4: in a real sh, a child left running by a script that holds descriptor 9 leaves the lock free once the shell exits when it closed the descriptor, and held when it did not', function () {
      if (spawnSync('sh', ['-c', 'command -v flock']).status !== 0) {
        this.skip();
      }
      const folder = mkdtempSync(path.join(tmpdir(), 'lock-'));
      function outcome(closing: string): string {
        const file = path.join(
          folder,
          `held${closing === '' ? 'open' : 'shut'}`,
        );
        const script = `exec 9>>'${file}'; flock -n 9; sleep 3 ${closing} </dev/null >/dev/null 2>&1 &`;
        spawnSync('/bin/sh', ['-c', script]);
        const probe = spawnSync('sh', [
          '-c',
          `exec 7>>'${file}'; flock -n 7 && echo free || echo busy`,
        ]);
        return probe.stdout.toString().trim();
      }
      deepStrictEqual([outcome('9>&-'), outcome('')], ['free', 'busy']);
    });
  },
);
