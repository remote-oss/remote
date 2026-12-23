import {deepStrictEqual} from 'node:assert';
import type {PlatformHint} from 'lib-host';
import {
  hostBaseOf,
  type HostBase,
  shellVariantsToRun,
} from '../../../tools/host-variants.ts';
import {startHost, type RunningHost} from './host-fixture.ts';
import {openSharedSession} from './shared-session.ts';

/** The home of the user harness on the host. */
const HOME = '/home/harness';

/** The file every startup file appends its own name to, one line per run. */
const RUNS_FILE = `${HOME}/runs`;

/** The startup files a login shell may read, each of which records its runs in {@link RUNS_FILE}. */
const STARTUP_FILES: Readonly<Record<string, readonly string[]>> = {
  '/bin/sh': ['.profile'],
  '/usr/bin/dash': ['.profile'],
  '/bin/bash': ['.bash_profile', '.bashrc'],
  '/bin/zsh': ['.zshenv', '.zprofile', '.zlogin', '.zshrc'],
  '/usr/bin/fish': ['.config/fish/config.fish'],
  '/bin/tcsh': ['.tcshrc', '.login', '.cshrc'],
};

/** How a connect starts the session: with the platform unknown (default mode), or known (a remote command). */
type Mode = 'default' | 'command';

const PLATFORM_OF_MODE: Readonly<Record<Mode, PlatformHint>> = {
  default: 'unknown',
  command: 'linux',
};

/**
 * How many times each startup file runs on one connect, measured on the host bases (#3368's matrix):
 * - in the default mode, only the login shell the host starts with no remote command reads them;
 * - in the command mode, the host's `<shell> -c` reads the files a shell reads on every start, and the bootstrap's
 *   login shell reads the login files and those again.
 *
 * Alpine's bash started as `-bash` and non-interactive reads none of its files, so in the default mode the bootstrap
 * gives it the one read it missed (card #3574): `.bash_profile` runs once there too, and `.bashrc` is not read. A
 * command sshd runs (`bash -c`) reads no `~/.bashrc` on Alpine, and Debian-built bash, as Ubuntu's, reads it. fish opens only with its platform known
 * (F-2206 7.E5), so it has no default-mode row.
 */
function expectedRuns(
  base: HostBase,
  shell: string,
  mode: Mode,
): Readonly<Record<string, number>> | undefined {
  const alpine = base === 'alpine';
  switch (shell) {
    case '/bin/sh':
    case '/usr/bin/dash':
      return {'.profile': 1};
    case '/bin/bash':
      if (mode === 'default') {
        return {'.bash_profile': 1, '.bashrc': 0};
      }
      return {'.bash_profile': 1, '.bashrc': alpine ? 0 : 1};
    case '/bin/zsh':
      return {
        '.zshenv': mode === 'default' ? 1 : 2,
        '.zprofile': 1,
        '.zlogin': 1,
        '.zshrc': 0,
      };
    case '/usr/bin/fish':
      return mode === 'default' ? undefined : {'.config/fish/config.fish': 2};
    case '/bin/tcsh':
      return {'.tcshrc': mode === 'default' ? 1 : 2, '.login': 1, '.cshrc': 0};
    default:
      return undefined;
  }
}

/** Places each startup file as one that records its run, keeping any file of that name to put back after. */
function placeRecorders(host: RunningHost, files: readonly string[]): void {
  for (const file of files) {
    host.onHost(
      'sh',
      '-c',
      'mkdir -p "$(dirname "$1")" && { [ ! -e "$1" ] || mv "$1" "$1.kept"; } && printf "echo %s >> %s\\n" "$2" "$3" > "$1"',
      'sh',
      `${HOME}/${file}`,
      file,
      RUNS_FILE,
    );
  }
  host.onHost('rm', '-f', RUNS_FILE);
}

/** Removes the recorders and puts back the files they took the place of. */
function removeRecorders(host: RunningHost, files: readonly string[]): void {
  for (const file of files) {
    host.onHost(
      'sh',
      '-c',
      'rm -f "$1" && { [ ! -e "$1.kept" ] || mv "$1.kept" "$1"; }',
      'sh',
      `${HOME}/${file}`,
    );
  }
  host.onHost('rm', '-f', RUNS_FILE);
}

/** The host a `before` hook started, or a failure that says it did not start. */
function started(host: RunningHost | undefined): RunningHost {
  if (host === undefined) {
    throw new Error('the host did not start');
  }
  return host;
}

/** How many times each file ran, by its line count in the runs file. */
function runsOf(
  host: RunningHost,
  files: readonly string[],
): Record<string, number> {
  const lines = host
    .onHost('sh', '-c', 'cat "$1" 2>/dev/null || true', 'sh', RUNS_FILE)
    .split('\n');
  return Object.fromEntries(
    files.map(file => [file, lines.filter(line => line === file).length]),
  );
}

/** Opens a session on `host` with the platform of `mode`, and gives how many times each file ran while it opened. */
async function runsOnConnect(
  host: RunningHost,
  files: readonly string[],
  platform: PlatformHint,
): Promise<Record<string, number>> {
  placeRecorders(host, files);
  const session = await openSharedSession(host, platform);
  try {
    return runsOf(host, files);
  } finally {
    await session.stop();
    removeRecorders(host, files);
  }
}

describe('#3368, F-2704 AC-14: a connect runs each startup file as many times as its mode reads it', function () {
  this.timeout(240_000);
  const base = hostBaseOf(process.env);

  for (const shell of shellVariantsToRun(process.env).filter(
    each => STARTUP_FILES[each] !== undefined,
  )) {
    const files = STARTUP_FILES[shell] ?? [];
    describe(`login shell ${shell} on ${base}`, () => {
      let host: RunningHost | undefined;

      before(async () => {
        host = await startHost({shell});
      });

      after(() => {
        host?.stop();
      });

      if (shell === '/bin/bash') {
        it('#3574, F-2704 AC-34: a later connect to the same host runs .bash_profile once again, and no .bashrc', async () => {
          const running = started(host);
          const first = await runsOnConnect(running, files, 'unknown');
          const later = await runsOnConnect(running, files, 'unknown');
          deepStrictEqual(
            [first, later],
            [
              {'.bash_profile': 1, '.bashrc': 0},
              {'.bash_profile': 1, '.bashrc': 0},
            ],
          );
        });
      }

      for (const mode of ['default', 'command'] as const) {
        const expected = expectedRuns(base, shell, mode);
        if (expected === undefined) {
          continue;
        }
        it(`#3368: in the ${mode} mode each startup file runs ${JSON.stringify(expected)}`, async () => {
          deepStrictEqual(
            await runsOnConnect(started(host), files, PLATFORM_OF_MODE[mode]),
            expected,
          );
        });
      }
    });
  }
});

describe('#3368, ruling-3368-reference-opening: with the host’s RemoteCommand in effect the default mode still applies the login files', function () {
  this.timeout(240_000);
  let host: RunningHost | undefined;

  before(async () => {
    const commanded = await startHost({shell: '/bin/sh'});
    host = commanded;
    // A RemoteCommand that starts a shell which is no login shell, so only the bootstrap's login shell reads the files.
    commanded.appendConfig('Host harness\n  RemoteCommand /bin/sh\n');
  });

  after(() => {
    host?.stop();
  });

  it('#3368: the session the RemoteCommand starts reads no startup file, and the bootstrap runs .profile once', async () => {
    const running = started(host);
    const base = running.baseOf('harness');
    const withCommand: RunningHost = {
      ...running,
      base: {
        ...base,
        settings: {...base.settings, remoteCommandInEffect: true},
      },
    };
    deepStrictEqual(
      [
        base.effective.remoteCommand,
        await runsOnConnect(withCommand, ['.profile'], 'unknown'),
      ],
      ['/bin/sh', {'.profile': 1}],
    );
  });
});
