/**
 * @fileoverview A catch-all ProxyJump that also applies to the jump alias (card #2664, F-2310 AC-32): the connect asks for no input, fails
 * with the reason-less failure dialog, and when it has failed no ssh process of the attempt is left. The ssh the product
 * starts is a wrapper that starts at most `START_LIMIT` ssh processes, because the runner's own process limit does not
 * hold for the user; on a Windows client it is the one of recursion-wrapper.ts that each hop comes back through.
 */

import {execFile} from 'node:child_process';
import {mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {deepStrictEqual} from 'node:assert';
import {
  appendScript,
  closeWindow,
  openWindow,
  readUserSettings,
  recordLines,
  restoreUserSettings,
  userSettings,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {dismissals} from '../windows/maintenance.ts';
import {harnessLines} from '../windows/config-keywords-support.ts';
import {clientProcesses} from '../windows/host-processes.ts';
import {skipWhereNoLocalServer} from '../windows/client-skips.ts';
import {windowsProgram} from '../windows/engine-fixture.ts';
import {recursionWrapper} from '../windows/recursion-wrapper.ts';

const execFileAsync = promisify(execFile);

/** How many ssh processes the wrapper lets an attempt start before it fails them as a full process table would. */
const START_LIMIT = 40;

/** The lines of this user's processes whose command line names `alias`, ssh processes only. */
function sshOf(alias: string): Promise<string[]> {
  const lines = clientProcesses(['-u', String(process.getuid?.() ?? 0)]).map(
    each => `${each.processId} ${each.commandLine}`,
  );
  return Promise.resolve(
    lines.filter(
      line =>
        line.includes(alias) && /\bssh\b/.test(line) && !line.includes('ps -u'),
    ),
  );
}

/** How many ssh processes the wrapper lets an attempt start before it holds the next ones. */
const BLOCK_AFTER = 2;

/** The ssh processes of `alias` that are left once they had `seconds` to end: none, when the attempt ended them. */
async function waitUntilNone(
  alias: string,
  seconds: number,
): Promise<string[]> {
  let left = await sshOf(alias);
  for (
    let attempt = 0;
    attempt < seconds * 2 && left.length > 0;
    attempt += 1
  ) {
    await new Promise(resolve => setTimeout(resolve, 500));
    left = await sshOf(alias);
  }
  return left;
}

describe('a ProxyJump that recurses (card #2664, F-2310 AC-32)', function () {
  this.timeout(600_000);
  let saved: string | undefined;

  before(() => {
    saved = readUserSettings();
  });

  after(() => {
    restoreUserSettings(saved);
  });

  /**
   * The attempt of `mode` over the recursing configuration. With `blocking`, the wrapper holds the ssh it is asked to
   * start after `BLOCK_AFTER`, as a stuck ProxyCommand does, so a chain of ssh processes is alive when
   * the attempt ends with its dialog; otherwise it fails them after `START_LIMIT`. Either way, no ssh process of the
   * attempt is left, and the held ones are ended at the row's end whatever its outcome.
   */
  async function recursionOf(
    mode: 'server' | 'terminal',
    settings: Record<string, unknown>,
    blocking: boolean,
  ): Promise<void> {
    const alias = `c2664-${mode}${blocking ? '-held' : ''}`;
    const jump = `jump-${alias}`;
    const marker = `held-${alias}`;
    const runFolder = variable('HARNESS_RUN_FOLDER');
    const binFolder = path.join(runFolder, `ssh-path-${alias}`);
    const starts = path.join(runFolder, `ssh-starts-${alias}`);
    // A rerun in the same run folder starts its count at none, or the cap would be reached before the attempt.
    rmSync(starts, {recursive: true, force: true});
    mkdirSync(binFolder, {recursive: true});
    mkdirSync(starts, {recursive: true});
    const wrapper = recursionWrapper({
      folder: binFolder,
      starts,
      real:
        process.platform === 'win32'
          ? windowsProgram('ssh')
          : (await execFileAsync('which', ['ssh'])).stdout.trim(),
      limit: blocking ? BLOCK_AFTER : START_LIMIT,
      past: blocking ? 'hold' : 'fail',
      marker,
    });
    const file = path.join(runFolder, `${alias}.config`);
    writeFileSync(
      file,
      [
        `Host ${alias}`,
        ...harnessLines(),
        '',
        `Host ${jump}`,
        ...harnessLines(),
        '',
        'Host *',
        `  ProxyJump ${jump}`,
        '',
      ].join('\n'),
    );
    await userSettings({
      'remote.SSH.configFile': file,
      'remote.SSH.path': wrapper,
      'remote.SSH.remotePlatform': {[alias]: 'linux'},
      ...settings,
    });
    const mark = Date.now();
    appendScript(dismissals(alias));
    await openWindow(alias, alias);
    try {
      await waitFor(
        'the failure dialog',
        () =>
          recordLines('failureDialog', alias).some(line => line.time >= mark),
        180_000,
      );
      const dialog = recordLines('failureDialog', alias).find(
        line => line.time >= mark,
      );
      if (blocking) {
        deepStrictEqual(await waitUntilNone(alias, 5), []);
        return;
      }
      const left = await waitUntilNone(alias, 10);
      deepStrictEqual(
        {
          question: dialog?.question,
          left,
          limited: readdirSync(starts).length >= START_LIMIT,
          asked: ['maskedInput', 'pick'].flatMap(surface =>
            recordLines(surface, alias)
              .filter(line => line.time >= mark)
              .map(line => `${surface}: ${line.question}`),
          ),
        },
        {
          question: `Could not establish connection to "${alias}".`,
          left: [],
          limited: true,
          asked: [],
        },
      );
    } finally {
      await closeWindow(alias).catch(() => undefined);
      for (const line of await sshOf(alias)) {
        try {
          process.kill(Number(line.trim().split(' ')[0]), 'SIGKILL');
        } catch {
          // The process ended on its own.
        }
      }
    }
  }

  it('F-2310 AC-32 (c2664-recursion-server): in the local-server mode, with a catch-all ProxyJump that applies to the jump alias, no input is asked, the dialog has no reason and no ssh process of the attempt stays', async function () {
    skipWhereNoLocalServer(this);
    await recursionOf('server', {}, false);
  });

  it('F-2310 AC-32 (c2664-recursion-terminal): in the terminal mode, with a catch-all ProxyJump that applies to the jump alias, no input is asked, the dialog has no reason and no ssh process of the attempt stays', async () => {
    await recursionOf('terminal', {'remote.SSH.useLocalServer': false}, false);
  });

  it('card #2664 (c2664-held-chain-server): in the local-server mode, when the attempt ends with its chain of ssh processes alive, none of them is left within 5 s of the dialog', async function () {
    skipWhereNoLocalServer(this);
    await recursionOf('server', {}, true);
  });

  it('card #2664 (c2664-held-chain-terminal): in the terminal mode, when the attempt ends with its chain of ssh processes alive, none of them is left within 5 s of the dialog', async () => {
    await recursionOf('terminal', {'remote.SSH.useLocalServer': false}, true);
  });
});
