/**
 * @fileoverview The grace time of the server a connect starts on the run's macOS SSH host (card #4112, F-2413 AC-27):
 * the client's own machine, reached as `mac-self` through the sshd of the hosted macOS runner. The host is the machine
 * the rows run on, so its processes are read with `ps` and `pgrep` here, as the Linux rows read them in the host's
 * container.
 */

import {deepStrictEqual} from 'node:assert';
import {execFile} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {
  closeWindow,
  connectionLog,
  inWindow,
  readUserSettings,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
  windowEvents,
  windowState,
} from '../windows/harness.ts';
import {matchesOf} from '../windows/process-matches.ts';

const execFileAsync = promisify(execFile);

/** The setting of the feature. */
const GRACE = 'remote.SSH.reconnectionGraceTime';

/** The folder the server installs in on the host, and the pattern of the command line of its start (the bracket keeps `pgrep` from matching itself). */
const SERVER_FOLDER = path.join(homedir(), '.vscodium-server-insiders');
const SERVER_START = `${SERVER_FOLDER}/.* [-]-start-server`;

/** The process ids of the host's servers, one per line, or none. */
async function serverPids(): Promise<string[]> {
  return (
    await matchesOf(async () => {
      const {stdout} = await execFileAsync('pgrep', ['-f', SERVER_START]);
      return stdout;
    })
  )
    .split('\n')
    .filter(each => each !== '');
}

/** Ends every server of the host and waits until none runs, so that the next connect starts one. */
async function noServers(): Promise<void> {
  await execFileAsync('pkill', ['-f', SERVER_START]).catch(() => undefined);
  await waitFor(
    'no server process on the host',
    async () => (await serverPids()).length === 0,
    60_000,
  );
}

/** The command line of process `pid`, as `ps` prints it. */
async function commandOf(processId: string): Promise<string> {
  const {stdout} = await execFileAsync('ps', [
    '-o',
    'command=',
    '-p',
    processId,
  ]);
  return stdout.trim();
}

/** The grace time of the command line, in seconds as its option gives it, or none. */
function graceOf(command: string): string | undefined {
  return /--reconnection-grace-time\s+(\S+)/.exec(command)?.[1];
}

/**
 * Opens window `name` on a folder of that name in the home of the host's account and waits until it is on the remote and
 * has resolved.
 */
async function openOnHome(name: string): Promise<void> {
  const folder = path.join(homedir(), name);
  mkdirSync(folder, {recursive: true});
  const mark = connectionLog().length;
  await inWindow(
    'local',
    'acceptance.agent.openWindow',
    `vscode-remote://ssh-remote+mac-self${folder}`,
  );
  await waitFor(
    `window ${name} to be on the remote`,
    async () =>
      windowEvents(name).some(each => each.event === 'activated') &&
      (await windowState(name)).remoteName === 'ssh-remote' &&
      connectionLog()
        .slice(mark)
        .some(line => line.startsWith('Resolved ssh-remote+')),
    480_000,
  );
}

describe('the server a connect starts on the macOS SSH host (card #4112)', function () {
  this.timeout(1_800_000);
  let saved: string | undefined;

  before(() => {
    saved = readUserSettings();
  });

  afterEach(() => {
    restoreUserSettings(saved);
  });

  it('F-2413 AC-27 (c-mac-host-grace): with 60 the server a connect starts on a macOS host runs with that grace time, in the exec server mode (the default), in the legacy mode and with the local server off', async () => {
    const seen: Array<[string, Array<string | undefined>]> = [];
    const listed: string[] = [];
    for (const [mode, settings] of [
      ['default', {}],
      ['legacy', {'remote.SSH.useExecServer': false}],
      ['terminal', {'remote.SSH.useLocalServer': false}],
    ] as const) {
      const name = `c-mac-host-grace-${mode}`;
      await noServers();
      restoreUserSettings(saved);
      await userSettings({
        'remote.SSH.serverDownloadUrlTemplate': `${variable('HARNESS_DOWNLOADS_LOCAL')}/ok/\${os}-\${arch}/\${commit}`,
        [GRACE]: 60,
        ...settings,
      });
      try {
        await openOnHome(name);
        const pids = await serverPids();
        const commands = await Promise.all(pids.map(commandOf));
        listed.push(`${mode}: ${JSON.stringify(commands)}`);
        seen.push([mode, [...new Set(commands.map(graceOf))]]);
      } finally {
        await closeWindow(name).catch(() => undefined);
      }
    }
    deepStrictEqual(
      seen,
      [
        ['default', ['60']],
        ['legacy', ['60']],
        ['terminal', ['60']],
      ],
      `the host's matching processes: ${listed.join('; ')}`,
    );
  });
});
