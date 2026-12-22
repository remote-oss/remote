import {deepStrictEqual} from 'node:assert';
import {rmSync, writeFileSync} from 'node:fs';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {
  appendScript,
  connectedWithin,
  isOpen,
  openWindow,
  recordLines,
  reloadWindow,
  signal,
  waitFor,
} from '../windows/harness.ts';
import {
  answerEntry,
  dialogLines,
  failureOf,
  dismissals,
  markerOf,
  markerPathOf,
  openConnected,
  platformScript,
  withSetting,
} from './support.ts';

/** The numbers on the lines of a script's marker. */
function pidsOf(script: string): number[] {
  return (markerOf(script) ?? '')
    .split('\n')
    .filter(line => /^\d+$/.test(line))
    .map(Number);
}

/** The `count` numbers the script wrote to its marker; a marker that holds any other gives the row's failure, naming it. */
function markedNumbers(script: string, count: number): number[] {
  const numbers = pidsOf(script);
  if (numbers.length !== count) {
    throw new Error(
      `the marker ${script}.marker holds ${JSON.stringify(markerOf(script))}, not ${String(count)} numbers`,
    );
  }
  return numbers;
}

/** The first words of the marker's lines that end with ` <processId>`, in order: what that script process reported. */
function stagesOf(script: string, processId: number): string[] {
  return (markerOf(script) ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.endsWith(` ${String(processId)}`))
    .map(line => line.split(' ')[0] ?? '');
}

/** Whether a process with this id runs. */
function alive(processId: number): boolean {
  try {
    process.kill(processId, 0);
    return true;
  } catch {
    return false;
  }
}

/** Ends the processes, whatever their state. */
function end(processIds: readonly number[]): void {
  for (const processId of processIds) {
    try {
      process.kill(processId, 'SIGKILL');
    } catch {
      // The process has ended already.
    }
  }
}

/** The dialog lines that were shown, not the ones that wait. */
function shown(window: string): number {
  return dialogLines(window).filter(line => line.held !== true).length;
}

const SECOND = 1000;

describe('the pre-connection script that takes its time (card connect-87)', function () {
  this.timeout(900_000);

  afterEach(closeAllButLocal);

  it('F-2108 AC-5 (waits): a dialog nobody answers stays open for two minutes, with no failure and no script, and runs the script when allowed', async () => {
    const script = platformScript(
      'waits',
      'echo ran > "$MARKER"',
      "Set-Content -LiteralPath $MARKER -Value 'ran'",
    );
    appendScript([{...answerEntry('pw5', 'Allow'), after: 'f2108-allow-pw5'}]);
    await withSetting(script, async () => {
      await openWindow('harness', 'pw5');
      await new Promise(resolve => setTimeout(resolve, 120 * SECOND));
      const waiting = [
        markerOf(script),
        recordLines('failureDialog', 'pw5').length,
        isOpen('pw5'),
      ];
      signal('f2108-allow-pw5');
      await connectedWithin('pw5', 120 * SECOND);
      deepStrictEqual(
        [waiting, markerOf(script)],
        [[undefined, 0, true], 'ran\n'],
      );
    });
  });

  it('F-2108 AC-8 (long): a script that runs for 150 seconds holds the connect, which goes on when it ends', async () => {
    const script = platformScript(
      'long',
      'date +%s > "$MARKER"\nsleep 150\ndate +%s >> "$MARKER"',
      [
        'Set-Content -LiteralPath $MARKER -Value ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())',
        'Start-Sleep -Seconds 150',
        'Add-Content -LiteralPath $MARKER -Value ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())',
      ].join('\n'),
    );
    appendScript([answerEntry('pw8', 'Allow')]);
    await withSetting(script, async () => {
      await openWindow('harness', 'pw8');
      await connectedWithin('pw8', 200 * SECOND);
    });
    const [began = 0, ended = 0] = markedNumbers(script, 2);
    deepStrictEqual(ended - began >= 150, true);
  });

  it('F-2108 AC-9 (reload): a reload asks again', async () => {
    const script = platformScript(
      'reload',
      'echo ran >> "$MARKER"',
      "Add-Content -LiteralPath $MARKER -Value 'ran'",
    );
    appendScript([answerEntry('pw9', 'Allow'), answerEntry('pw9', 'Allow')]);
    await withSetting(script, async () => {
      await openConnected('pw9');
      await reloadWindow('pw9');
      await connectedWithin('pw9', 120 * SECOND);
    });
    deepStrictEqual([shown('pw9'), markerOf(script)], [2, 'ran\nran\n']);
  });

  it('F-2108 AC-34 (reload-running): a script a reload leaves running goes on and ends by itself, and Allow after the reload starts a second one', async () => {
    const script = platformScript(
      'running',
      'echo $$ >> "$MARKER"\nsleep 60\necho end >> "$MARKER"',
      "Add-Content -LiteralPath $MARKER -Value $PID\nStart-Sleep -Seconds 60\nAdd-Content -LiteralPath $MARKER -Value 'end'",
    );
    appendScript([answerEntry('pw34', 'Allow'), answerEntry('pw34', 'Allow')]);
    try {
      await withSetting(script, async () => {
        await openWindow('harness', 'pw34');
        await waitFor(
          'the first script to start',
          () => Promise.resolve(pidsOf(script).length === 1),
          60 * SECOND,
        );
        await reloadWindow('pw34');
        await waitFor(
          'the second script to start',
          () => Promise.resolve(pidsOf(script).length === 2),
          60 * SECOND,
        );
        const [first = 0, second = 0] = pidsOf(script);
        deepStrictEqual(
          [alive(first), alive(second), first !== second],
          [true, true, true],
        );
        await connectedWithin('pw34', 200 * SECOND);
      });
    } finally {
      end(pidsOf(script));
    }
  });

  // HELD by remote-oss/remote-ssh#106 (does the reference's script survive a write after the reload?). On Linux this row
  // is red today: the script is ended by SIGPIPE at its first write once its window's host has gone. It decides nothing
  // until that question is answered: if the answer is no, the row is rewritten or removed; if yes, it is the proof of
  // the fix.
  it('F-2108 AC-34 (reload-writes): a script that writes to stdout and stderr after the reload has ended its window’s host still runs to completion', async () => {
    const script = platformScript(
      'writes',
      [
        'echo $$ >> "$MARKER"',
        'while [ ! -e "$MARKER.go" ]; do sleep 1; done',
        'echo after-reload',
        'echo "out $$" >> "$MARKER"',
        'echo after-reload >&2',
        'echo "err $$" >> "$MARKER"',
        'echo "end $$" >> "$MARKER"',
      ].join('\n'),
      [
        'Add-Content -LiteralPath $MARKER -Value $PID',
        'while (-not (Test-Path -LiteralPath "$MARKER.go")) { Start-Sleep -Seconds 1 }',
        "Write-Output 'after-reload'",
        'Add-Content -LiteralPath $MARKER -Value "out $PID"',
        "[Console]::Error.WriteLine('after-reload')",
        'Add-Content -LiteralPath $MARKER -Value "err $PID"',
        'Add-Content -LiteralPath $MARKER -Value "end $PID"',
      ].join('\n'),
    );
    const goFile = `${markerPathOf(script)}.go`;
    appendScript([
      answerEntry('pw34w', 'Allow'),
      answerEntry('pw34w', 'Allow'),
    ]);
    try {
      await withSetting(script, async () => {
        await openWindow('harness', 'pw34w');
        await waitFor(
          'the first script to start',
          () => Promise.resolve(pidsOf(script).length === 1),
          60 * SECOND,
        );
        await reloadWindow('pw34w');
        await waitFor(
          'the second script to start, so that the first one’s host has gone',
          () => Promise.resolve(pidsOf(script).length === 2),
          60 * SECOND,
        );
        const [first = 0, second = 0] = pidsOf(script);
        writeFileSync(goFile, '');
        await waitFor(
          'the second script to end',
          () =>
            Promise.resolve(
              (markerOf(script) ?? '').includes(`end ${String(second)}`),
            ),
          60 * SECOND,
        );
        await new Promise(resolve => setTimeout(resolve, 5 * SECOND));
        deepStrictEqual(
          [stagesOf(script, first), stagesOf(script, second)],
          [
            ['out', 'err', 'end'],
            ['out', 'err', 'end'],
          ],
        );
        await connectedWithin('pw34w', 200 * SECOND);
      });
    } finally {
      end(pidsOf(script));
      rmSync(goFile, {force: true});
    }
  });

  it('F-2108 AC-40 (two-windows): two windows ask once each, answering one leaves the other held, and each script runs once', async () => {
    const script = platformScript(
      'two',
      'echo $$ >> "$MARKER"\nsleep 5',
      'Add-Content -LiteralPath $MARKER -Value $PID\nStart-Sleep -Seconds 5',
    );
    appendScript([
      answerEntry('pw40a', 'Allow'),
      {...answerEntry('pw40b', 'Allow'), after: 'f2108-allow-pw40b'},
    ]);
    try {
      await withSetting(script, async () => {
        await openWindow('harness', 'pw40a');
        await openWindow('harness', 'pw40b');
        await connectedWithin('pw40a', 120 * SECOND);
        const whileWaiting = [
          pidsOf(script).length,
          recordLines('preconnectDialog', 'pw40b').filter(
            line => line.held === true,
          ).length,
        ];
        signal('f2108-allow-pw40b');
        await connectedWithin('pw40b', 120 * SECOND);
        deepStrictEqual(
          [whileWaiting, pidsOf(script).length, new Set(pidsOf(script)).size],
          [[1, 1], 2, 2],
        );
      });
    } finally {
      end(pidsOf(script));
    }
  });

  it('F-2108 AC-42 (bound): a script that outlasts five minutes fails the connect within the bound and is left running', async () => {
    const script = platformScript(
      'bound',
      'echo $$ >> "$MARKER"\nsleep 400',
      'Add-Content -LiteralPath $MARKER -Value $PID\nStart-Sleep -Seconds 400',
    );
    appendScript([answerEntry('pw42', 'Allow'), ...dismissals('pw42')]);
    const began = Date.now();
    try {
      const dialog = await withSetting(script, () =>
        failureOf('pw42', 'harness', 340 * SECOND),
      );
      const [processId = 0] = markedNumbers(script, 1);
      deepStrictEqual(
        [
          dialog.question.startsWith(
            'Could not establish connection to "harness"',
          ),
          Date.now() - began <= 330 * SECOND,
          alive(processId),
        ],
        [true, true, true],
      );
    } finally {
      end(pidsOf(script));
    }
  });
});
