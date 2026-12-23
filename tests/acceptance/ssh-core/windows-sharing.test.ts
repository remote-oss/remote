/**
 * @fileoverview A Windows client turns off the connection sharing of the user's configuration for the connection (card
 * #5798, F-2102 BR-14, AC-41): the Windows OpenSSH client has no connection sharing, so a host that asks for it
 * connects as one that does not, with no control socket, no notification and the configuration file unchanged.
 */

import {deepStrictEqual} from 'node:assert';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {
  connectWith,
  hostBlock,
  writeConfig,
} from '../windows/config-keywords-support.ts';
import {connectionLog, recordLines, variable} from '../windows/harness.ts';
import {clientProcesses} from '../windows/host-processes.ts';

const SHARED = 'c-5798-shared';
const PLAIN = 'c-5798-plain';

/** What a connect of window `name` to its own block of `extra` lines showed the user, and what it left. */
interface Connected {
  /** Why the connect did not end connected; none when it did. */
  failure: string | undefined;
  prompts: string[];
  toasts: string[];
  connectLog: string[];
  fileBefore: string;
  fileAfter: string;
  /** The command lines of the client's processes that read the host's own configuration file, as seen while the window connected. */
  sshLines: string[];
}

/** The command lines of the client's processes that read the configuration file named after `name`. */
function readingConfigOf(name: string): string[] {
  return clientProcesses()
    .map(each => each.commandLine)
    .filter(line => line.includes(`${name}.config`));
}

/**
 * Connects window `name` to the host block with `extra` lines and gives what it asked, showed and wrote. The command
 * lines of the ssh processes are sampled while the window connects, so a connect that fails still has its lines read.
 */
async function connected(
  name: string,
  extra: readonly string[],
): Promise<Connected> {
  const file = writeConfig(name, [hostBlock(name, extra)]);
  const fileBefore = readFileSync(file, 'utf8');
  // A window of the same name keeps the lines of its earlier connects; this connect's are the ones after them.
  const recordedBefore = recordLines(undefined, name).length;
  const sampled = new Set<string>();
  const state = {sampling: true};
  const sampler = (async () => {
    while (state.sampling) {
      for (const line of readingConfigOf(name)) {
        sampled.add(line);
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  })();
  try {
    return await connectWith(
      name,
      extra,
      'connects',
      outcome => ({
        failure: undefined,
        prompts: recordLines(undefined, name)
          .slice(recordedBefore)
          .map(line => `${line.surface}:${line.question}`),
        toasts: outcome.toasts,
        connectLog: outcome.connectLog,
        fileBefore,
        fileAfter: readFileSync(file, 'utf8'),
        sshLines: [...sampled, ...readingConfigOf(name)],
      }),
      {file},
    );
  } catch (failure) {
    return {
      failure: String(failure).split('\n')[0] ?? '',
      prompts: [],
      toasts: [],
      connectLog: connectionLog().filter(line => line.includes(name)),
      fileBefore,
      fileAfter: readFileSync(file, 'utf8'),
      sshLines: [...sampled],
    };
  } finally {
    state.sampling = false;
    await sampler;
  }
}

/** Skips the suite off a Windows client: F-2102 BR-14 is a Windows client criterion. */
function skipOffWindows(context: Mocha.Context): void {
  if (process.platform !== 'win32') {
    context.skip();
  }
}

describe('a Windows client turns off the connection sharing (F-2102 BR-14)', function () {
  this.timeout(300_000);

  before(function () {
    skipOffWindows(this);
  });

  it('F-2102 AC-41 (c-5798-sharing-off): a host with ControlMaster auto, a ControlPath and ControlPersist 600 connects with the same prompts as without them, creates no socket, shows no notice about them, leaves its file as it was, and the log names the keywords turned off', async () => {
    const folder = variable('HARNESS_RUN_FOLDER');
    // The first connect to the harness host installs its server, which a later one finds; the prompts compared are
    // those of two connects that both find it.
    await connected(PLAIN, []);
    const plain = await connected(PLAIN, []);
    const shared = await connected(SHARED, [
      'ControlMaster auto',
      `ControlPath ${path.win32.join(folder, 'cm-%r@%h-%p')}`,
      'ControlPersist 600',
    ]);
    const sockets = readdirSync(folder).filter(entry =>
      entry.startsWith('cm-'),
    );
    deepStrictEqual(
      {
        failures: [plain.failure, shared.failure],
        prompts: shared.prompts,
        sockets,
        notices: shared.toasts.filter(toast =>
          /ControlMaster|ControlPath|sharing/iu.test(toast),
        ),
        unchanged: shared.fileBefore === shared.fileAfter,
        sshRuns: shared.sshLines.length > 0,
        withoutOptions: shared.sshLines.filter(
          line =>
            !line.includes('ControlMaster=no') ||
            !line.includes('ControlPath=none'),
        ),
        plainLines: plain.connectLog.filter(line =>
          line.includes('turned off'),
        ),
        sharedLines: shared.connectLog.filter(line =>
          line.includes('turned off'),
        ),
      },
      {
        failures: [undefined, undefined],
        prompts: plain.prompts.map(prompt => prompt.replace(PLAIN, SHARED)),
        sockets: [],
        notices: [],
        unchanged: true,
        sshRuns: true,
        withoutOptions: [],
        plainLines: [],
        sharedLines: [
          `the configuration's ControlMaster and ControlPath were turned off for ${SHARED}: the Windows OpenSSH client has no connection sharing`,
        ],
      },
    );
  });
});
