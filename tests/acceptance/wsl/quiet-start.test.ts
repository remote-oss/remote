import {deepStrictEqual} from 'node:assert';
import {setTimeout as delay} from 'node:timers/promises';
import {type WslDistros, wslText} from '../../../tools/acceptance-wsl.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {
  closeWindow,
  inWindow,
  openEmptyWindows,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {notificationCentre, rememberPage} from '../windows/renderer.ts';

/** How long a new window gets to start the extension and anything it would start, before the row reads. */
const QUIET_MILLISECONDS = 20_000;

/** The distros of `names` that are running now, by `wsl.exe -l --running -q`. */
function runningAmong(names: readonly string[]): string[] {
  const result = runCommand('wsl.exe', ['-l', '--running', '-q']);
  const lines = wslText(`${result.stdout}${result.stderr}`)
    .split('\n')
    .map(line => line.trim());
  return names.filter(name => lines.includes(name));
}

/**
 * Samples the running distros of `names` every second until stopped: `stop` gives every one of them that any sample
 * listed. A distro that WSL stops by itself a few seconds after a short start still shows in a sample.
 */
function sampler(names: readonly string[]): {stop(): Promise<string[]>} {
  const stopping = new AbortController();
  const seen = new Set<string>();
  const sampled = (async () => {
    while (!stopping.signal.aborted) {
      for (const name of runningAmong(names)) {
        seen.add(name);
      }
      await delay(1000);
    }
  })();
  return {
    stop: async () => {
      stopping.abort();
      await sampled;
      for (const name of runningAmong(names)) {
        seen.add(name);
      }
      return [...seen];
    },
  };
}

describe('the WSL extension in a window that does nothing WSL-related (card #4464, F-6101)', function () {
  this.timeout(300_000);
  function distros(): WslDistros {
    return JSON.parse(variable('HARNESS_WSL_DISTROS')) as WslDistros;
  }

  before(function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
  });

  it('F-6101 AC-1 (wsl-quiet-start): a new window with WSL and its distros shows no notification of the extension and no sample, taken every second from the command that opens it to the read, lists either of the two own distros of the launch as running', async () => {
    const {installed, wsl2, wsl1} = distros();
    // The default distro is the one a bare `wsl.exe` starts, so it is one of the two this launch made and can be stopped.
    runCommand('wsl.exe', ['--set-default', wsl1]);
    try {
      for (const name of [wsl2, wsl1]) {
        runCommand('wsl.exe', ['--terminate', name]);
      }
      const before = runningAmong([wsl2, wsl1]);
      // The new window's page has the title of the local window's, so the local one is remembered before it opens.
      await rememberPage('local');
      const known = openEmptyWindows();
      const samples = sampler([wsl2, wsl1]);
      await inWindow('local', 'workbench.action.newWindow');
      let opened = '';
      await waitFor(
        'the new empty window',
        () => {
          opened = openEmptyWindows().find(each => !known.includes(each)) ?? '';
          return opened !== '';
        },
        60_000,
      );
      await delay(QUIET_MILLISECONDS);
      const shown = {
        before,
        notifications: await notificationCentre(opened),
        running: await samples.stop(),
      };
      await closeWindow(opened);
      deepStrictEqual(shown, {before: [], notifications: [], running: []});
    } finally {
      runCommand('wsl.exe', ['--set-default', installed]);
    }
  });
});
