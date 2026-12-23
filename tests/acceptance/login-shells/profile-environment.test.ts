import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  connected,
  connectedWithin,
  connectionLog,
  inWindow,
  onHostAs,
  openWindow,
  reloadWindow,
  terminalNames,
  waitFor,
} from '../windows/harness.ts';
import {INSTALL_MILLISECONDS, setting} from '../windows/maintenance.ts';
import {
  FAILURE_BUTTONS,
  failedOn,
  freshServer,
  removeHomeFiles,
  takeEnvironment,
  taskEnvironment,
  writeHomeFile,
} from './shell-support.ts';

/** The account the rows connect as: its login shell is bash, and node is on its PATH. */
const USER = 'harness-bash';

/** Opens window `name` on the account, with its folder in the account's home, and waits until it is connected. */
async function openAccountWindow(name: string): Promise<void> {
  await openWindow(USER, name, USER);
  await connectedWithin(name, INSTALL_MILLISECONDS, USER);
}

/** Whether `file` exists on the host, as the account. */
async function exists(file: string): Promise<boolean> {
  return onHostAs(USER, 'test', '-e', file).then(
    () => true,
    () => false,
  );
}

/** Whether no SSH session of host user `user` is open: the helper of a window ends a short grace after the window closes, and a window opened inside the grace reuses its session instead of connecting. */
async function sessionsEnded(user: string): Promise<boolean> {
  const open = await onHostAs(
    user,
    'sh',
    '-c',
    `ps -o args | grep -c '[s]shd.*: ${user}@' || true`,
  );
  return open.trim() === '0';
}

/** Closes `window`, waits until the SSH sessions of `user` have ended, and opens it again with `open`, so that the connect is a later one. */
async function connectAgain(
  user: string,
  window: string,
  open: () => Promise<void>,
): Promise<void> {
  await closeWindow(window);
  await waitFor(
    `the SSH sessions of ${user} to end`,
    () => sessionsEnded(user),
    30_000,
  );
  await open();
}

/** The lines of a run record that a connect wrote: the others are the editor's probe of the shell environment. */
function connectRunsIn(recorded: string[]): number {
  return recorded.filter(line => line === 'connect').length;
}

/** The environment a new terminal of `window` has: the shell writes it to a file, so that no line of a terminal is read. */
async function terminalEnvironment(
  window: string,
  label: string,
): Promise<Record<string, string>> {
  const file = `/tmp/${label}-terminal-env`;
  const before = (await terminalNames(window)).length;
  await inWindow(window, 'workbench.action.terminal.new');
  await waitFor(
    `a new terminal in ${window}`,
    async () => (await terminalNames(window)).length > before,
    30_000,
  );
  await inWindow(window, 'workbench.action.terminal.sendSequence', {
    text: `env > ${file}\n`,
  });
  await waitFor(`${file} to be written`, () => exists(file), 30_000);
  return takeEnvironment(USER, file);
}

/** The environment a debuggee started by `window` has: the program writes it to a file. */
async function debuggeeEnvironment(
  window: string,
  label: string,
): Promise<Record<string, string>> {
  const file = `/tmp/${label}-debuggee-env`;
  await writeHomeFile(
    USER,
    `${window}/app.js`,
    `require('fs').writeFileSync('${file}', Object.entries(process.env).map(([name, value]) => name + '=' + value).join('\\n'));\n`,
  );
  await writeHomeFile(
    USER,
    `${window}/.vscode/launch.json`,
    JSON.stringify({
      version: '0.2.0',
      configurations: [
        {
          type: 'node',
          request: 'launch',
          name: 'Run app',
          program: '${workspaceFolder}/app.js',
        },
      ],
    }),
  );
  await inWindow(window, 'workbench.action.debug.start');
  await waitFor(`${file} to be written`, () => exists(file), 60_000);
  return takeEnvironment(USER, file);
}

describe('the environment of an account whose login shell is bash (card connect-125, #1600)', function () {
  this.timeout(600_000);

  after(async () => {
    await removeHomeFiles(USER, '.profile', '.bashrc', 'f2508-injection');
  });

  it("F-2704 AC-34 (alpine-profile-bash): the default mode's connect runs the .bash_profile of a bash that reads none at least once, on the first connect and on a later one, and its export reaches a terminal and a shell task", async () => {
    const runs = `/home/${USER}/c3368-runs`;
    await freshServer(USER);
    await removeHomeFiles(
      USER,
      '.bash_login',
      '.profile',
      '.bashrc',
      'c3368-runs',
    );
    // Each run of the file records whether its shell is interactive: the connect's is not, the editor's probe of the
    // shell environment is.
    await writeHomeFile(
      USER,
      '.bash_profile',
      `case $- in *i*) echo interactive ;; *) echo connect ;; esac >> ${runs}\nexport C3368_PROFILE=present\n`,
    );
    await openAccountWindow('c3368-profile');
    try {
      const terminal = await terminalEnvironment('c3368-profile', 'c3368');
      const task = await taskEnvironment('c3368-profile', USER, 'c3368');
      const recorded = (await onHostAs(USER, 'cat', runs)).split('\n');
      const first = connectRunsIn(recorded);
      await connectAgain(USER, 'c3368-profile', () =>
        openAccountWindow('c3368-profile'),
      );
      const later = connectRunsIn(
        (await onHostAs(USER, 'cat', runs)).split('\n'),
      );
      deepStrictEqual(
        {
          first: first >= 1,
          later: later - first >= 1,
          probed: recorded.includes('interactive'),
          terminal: terminal.C3368_PROFILE,
          task: task.C3368_PROFILE,
        },
        {
          first: true,
          later: true,
          probed: true,
          terminal: 'present',
          task: 'present',
        },
      );
    } finally {
      await closeWindow('c3368-profile').catch(() => undefined);
      await removeHomeFiles(USER, '.bash_profile', 'c3368-runs');
    }
  });

  it('F-2704 AC-11 (alpine-read): a .bash_profile that reads a line takes the hand-over line, as Debian’s own read does, so the connect ends with the timeout dialog and the window does not connect', async () => {
    await setting('remote.SSH.connectTimeout', 10);
    await freshServer(USER);
    await removeHomeFiles(USER, '.bash_login', '.profile', '.bashrc');
    await writeHomeFile(USER, '.bash_profile', 'read answer\n');
    try {
      const failed = await failedOn(USER, 'c3368-read', 60_000);
      deepStrictEqual(
        [
          failed.dialog.question,
          failed.dialog.buttons,
          await connected('c3368-read'),
        ],
        [
          'Could not establish connection to "harness-bash": Connecting with SSH timed out.',
          FAILURE_BUTTONS,
          false,
        ],
      );
    } finally {
      await closeWindow('c3368-read').catch(() => undefined);
      await removeHomeFiles(USER, '.bash_profile');
      await setting('remote.SSH.connectTimeout', undefined);
    }
  });

  /** What a connect shows when the `.bash_profile` the bootstrap sources ends the session before the host reports its platform. */
  async function endedBy(
    profile: string,
    window: string,
  ): Promise<Record<string, unknown>> {
    await freshServer(USER);
    await removeHomeFiles(USER, '.bash_login', '.profile', '.bashrc');
    await writeHomeFile(USER, '.bash_profile', profile);
    const mark = connectionLog().length;
    try {
      const failed = await failedOn(USER, window, 60_000);
      return {
        question: failed.dialog.question,
        buttons: failed.dialog.buttons,
        quick: failed.dialog.sinceConnectStarted < 5000,
        logged: connectionLog()
          .slice(mark)
          .some(line =>
            line.includes(
              'the SSH session ended before the host reported its platform',
            ),
          ),
        connected: await connected(window),
      };
    } finally {
      await closeWindow(window).catch(() => undefined);
      await removeHomeFiles(USER, '.bash_profile');
    }
  }

  const ENDED = {
    question: 'Could not establish connection to "harness-bash".',
    buttons: FAILURE_BUTTONS,
    quick: true,
    logged: true,
    connected: false,
  };

  it('#3574 (alpine-exit): a .bash_profile that ends the shell ends the connect within 5 s with the dialog of AC-13, and never waits', async () => {
    deepStrictEqual(await endedBy('exit 3\n', 'c3574-exit'), ENDED);
  });

  it('F-2508 AC-7 (c125-injection): the documented VSCODE_INJECTION condition of ~/.bashrc matches while a VS Code terminal starts', async () => {
    await freshServer(USER);
    await removeHomeFiles(USER, '.bash_profile', '.bash_login', '.profile');
    await writeHomeFile(
      USER,
      '.bashrc',
      'if [[ "$VSCODE_INJECTION" == "1" ]]; then echo matched > "$HOME/f2508-injection"; fi\n',
    );
    await openAccountWindow('c125-injection');
    try {
      await inWindow('c125-injection', 'workbench.action.terminal.new');
      await waitFor(
        'the condition to match',
        () => exists(`/home/${USER}/f2508-injection`),
        30_000,
      );
      deepStrictEqual(
        (await onHostAs(USER, 'cat', `/home/${USER}/f2508-injection`)).trim(),
        'matched',
      );
    } finally {
      await closeWindow('c125-injection').catch(() => undefined);
    }
  });

  describe('a value exported in ~/.profile', () => {
    before(async () => {
      await freshServer(USER);
      await removeHomeFiles(USER, '.bash_profile', '.bash_login');
      await writeHomeFile(USER, '.profile', 'export F2508_PROFILE=one\n');
      await writeHomeFile(USER, '.bashrc', 'export F2508_RC=one\n');
      await openAccountWindow('c125-profile');
    });

    it('F-2508 AC-2 (c125-profile): a terminal, a shell task and a debuggee see a variable exported only in ~/.profile before the server starts', async () => {
      const terminal = await terminalEnvironment('c125-profile', 'ac2');
      const task = await taskEnvironment('c125-profile', USER, 'ac2');
      const debuggee = await debuggeeEnvironment('c125-profile', 'ac2');
      deepStrictEqual(
        [terminal.F2508_PROFILE, task.F2508_PROFILE, debuggee.F2508_PROFILE],
        ['one', 'one', 'one'],
      );
    });

    it('F-2508 AC-18 (c125-profile-changed): after ~/.profile changes on the host a new terminal and a reload still see the old login value, and a ~/.bashrc change is seen', async () => {
      await writeHomeFile(USER, '.profile', 'export F2508_PROFILE=two\n');
      await writeHomeFile(USER, '.bashrc', 'export F2508_RC=two\n');
      const fresh = await terminalEnvironment('c125-profile', 'ac18a');
      await reloadWindow('c125-profile');
      await connectedWithin('c125-profile', INSTALL_MILLISECONDS, USER);
      const reloaded = await terminalEnvironment('c125-profile', 'ac18b');
      deepStrictEqual(
        [
          fresh.F2508_PROFILE,
          fresh.F2508_RC,
          reloaded.F2508_PROFILE,
          reloaded.F2508_RC,
        ],
        ['one', 'two', 'one', 'two'],
      );
    });

    it('F-2508 AC-37 (c125-profile-restart): after every server process of the host has ended, a window that connects again has the new ~/.profile value in a new terminal', async () => {
      await closeWindow('c125-profile');
      await freshServer(USER);
      await openAccountWindow('c125-profile-restart');
      try {
        const terminal = await terminalEnvironment(
          'c125-profile-restart',
          'ac37',
        );
        deepStrictEqual(terminal.F2508_PROFILE, 'two');
      } finally {
        await closeWindow('c125-profile-restart').catch(() => undefined);
      }
    });

    after(async () => {
      await closeWindow('c125-profile').catch(() => undefined);
    });
  });
});

describe('the startup file of an account whose login shell is ash (F-2704 AC-34)', function () {
  this.timeout(600_000);

  it("F-2704 AC-34 (alpine-profile-ash): the default mode's connect runs the .profile of the busybox ash account at least once, on the first connect and on a later one", async () => {
    const runs = '/home/harness/c34-ash-runs';
    await freshServer('harness');
    await removeHomeFiles('harness', 'c34-ash-runs');
    // Each run of the file records whether its shell is interactive: the connect's is not.
    await writeHomeFile(
      'harness',
      '.profile',
      `case $- in *i*) echo interactive ;; *) echo connect ;; esac >> ${runs}\n`,
    );
    try {
      await openWindow('harness', 'c34-ash');
      await connectedWithin('c34-ash', INSTALL_MILLISECONDS, 'harness');
      const first = connectRunsIn(
        (await onHostAs('harness', 'cat', runs)).split('\n'),
      );
      await connectAgain('harness', 'c34-ash', async () => {
        await openWindow('harness', 'c34-ash');
        await connectedWithin('c34-ash', INSTALL_MILLISECONDS, 'harness');
      });
      const later = connectRunsIn(
        (await onHostAs('harness', 'cat', runs)).split('\n'),
      );
      deepStrictEqual(
        {first: first >= 1, later: later - first >= 1},
        {first: true, later: true},
      );
    } finally {
      await closeWindow('c34-ash').catch(() => undefined);
      await removeHomeFiles('harness', '.profile', 'c34-ash-runs');
    }
  });
});
