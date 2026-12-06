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
import {notificationCentre} from '../windows/renderer.ts';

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

  it('F-6101 AC-1 (wsl-quiet-start): a new window with WSL and its distros shows no notification of the extension and starts none of the distros', async () => {
    const {installed, wsl2, wsl1} = distros();
    // The default distro is the one a bare `wsl.exe` starts, so it is one of the two this launch made and can be stopped.
    runCommand('wsl.exe', ['--set-default', wsl1]);
    try {
      for (const name of [wsl2, wsl1]) {
        runCommand('wsl.exe', ['--terminate', name]);
      }
      const before = runningAmong([wsl2, wsl1]);
      const known = openEmptyWindows();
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
        running: runningAmong([wsl2, wsl1]),
      };
      await closeWindow(opened);
      deepStrictEqual(shown, {before: [], notifications: [], running: []});
    } finally {
      runCommand('wsl.exe', ['--set-default', installed]);
    }
  });
});
