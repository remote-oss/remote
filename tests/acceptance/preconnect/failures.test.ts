import {deepStrictEqual} from 'node:assert';
import {explainedFailure, section} from '../windows/connect-failure.ts';
import {closeAllButLocal} from '../windows/maintenance.ts';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {
  appendScript,
  connectedWithin,
  connectionLog,
  openWindow,
  readUserSettings,
  recordLines,
  variable,
  waitFor,
} from '../windows/harness.ts';
import {runCommand} from '../../../tools/command-runner.ts';
import {tableShown} from '../windows/troubleshooting-support.ts';
import {
  answerEntry,
  dialogLines,
  dismissals,
  failureOf,
  fixtureFolder,
  logSince,
  markerOf,
  openConnected,
  platformScript,
  withSetting,
  writeScript,
} from './support.ts';

/** The extension of a script the client can run: a Windows client runs only a .ps1 file (F-2108 AC-28). */
const SCRIPT_EXTENSION = process.platform === 'win32' ? 'ps1' : 'sh';

/** The question of a failure dialog on the host `harness` with this text after the host's name. */
function failedWith(text: string): string {
  return `Could not establish connection to "harness": ${text}.`;
}

/**
 * What Windows PowerShell 5.1 prints for `command`, run with no `PSModulePath`: started from a PowerShell 7 step it
 * would inherit that one's module folders, load PowerShell 7's security module for the policy commands and print nothing.
 */
function inWindowsPowerShell(command: string): string {
  const saved = process.env.PSModulePath;
  delete process.env.PSModulePath;
  try {
    return runCommand('powershell.exe', ['-NoProfile', '-Command', command])
      .stdout;
  } finally {
    if (saved !== undefined) {
      process.env.PSModulePath = saved;
    }
  }
}

describe('the pre-connection script that fails the connect (card connect-87)', function () {
  this.timeout(300_000);

  afterEach(closeAllButLocal);

  it('F-2108 AC-19, AC-21 (exit-one): a script that exits with 1 fails the connect with the status, the dialog offers the three buttons, and the log has the output, the error and the summary', async () => {
    const script = platformScript(
      'exit-one',
      'echo out-line\necho err-line >&2\nexit 1',
      '[Console]::Out.Write("out-line`n")\n[Console]::Error.Write("err-line`n")\nexit 1',
    );
    appendScript([answerEntry('pf19', 'Allow'), ...dismissals('pf19')]);
    const mark = connectionLog().length;
    const dialog = await withSetting(script, () => failureOf('pf19'));
    deepStrictEqual(
      [
        dialog.question,
        dialog.buttons,
        logSince(mark).filter(
          line =>
            line.includes('[preconnect') ||
            line.includes('the pre-connection script failed') ||
            line.includes('[PreconnectScriptFailure]'),
        ),
      ],
      [
        failedWith('non-zero exit code 1'),
        // windows-form: the failure dialog's own order, the same on Linux and on Windows (hosted run 48465567185)
        ['Close Remote', 'Retry', 'More Actions...'],
        [
          '[preconnect] out-line',
          '[preconnect (stderr)] err-line',
          'the pre-connection script failed: non-zero exit code 1',
          '[PreconnectScriptFailure]: The pre-connect script has failed (non-zero exit code 1)',
        ],
      ],
    );
  });

  it('F-2108 AC-22 (retry): Retry asks again', async () => {
    const script = platformScript(
      'retry',
      'echo ran >> "$MARKER"\nexit 1',
      "Add-Content -LiteralPath $MARKER -Value 'ran'\nexit 1",
    );
    appendScript([
      answerEntry('pf22', 'Allow'),
      {
        surface: 'failureDialog',
        match: 'Could not establish connection',
        answer: {button: 'Retry'},
        window: 'pf22',
      },
      answerEntry('pf22', 'Skip'),
    ]);
    await withSetting(script, async () => {
      await openWindow('harness', 'pf22');
      await connectedWithin('pf22', 120_000);
    });
    deepStrictEqual(
      [
        recordLines('preconnectDialog', 'pf22').filter(
          line => line.held !== true,
        ).length,
        markerOf(script),
      ],
      [2, 'ran\n'],
    );
  });

  it("F-2108 AC-23 (retry-remembered): after Don't Ask Again on a failing script, Retry runs it with no dialog", async () => {
    const script = platformScript(
      'retry-always',
      'echo ran >> "$MARKER"\nexit 1',
      "Add-Content -LiteralPath $MARKER -Value 'ran'\nexit 1",
    );
    appendScript([
      answerEntry('pf23', "Allow and Don't Ask Again"),
      {
        surface: 'failureDialog',
        match: 'Could not establish connection',
        answer: {button: 'Retry'},
        window: 'pf23',
      },
      ...dismissals('pf23'),
    ]);
    const mark = connectionLog().length;
    await withSetting(script, async () => {
      await openWindow('harness', 'pf23');
      // On a timeout the failure also says what the window recorded and logged, which tells whether Retry started a
      // second attempt at all (card #2719): the record of pf23 as the scripted answers left it, the script's marker and
      // the end of the connection log since the row began.
      await waitFor(
        'the second failure dialog of pf23',
        () => recordLines('failureDialog', 'pf23').length >= 2,
        180_000,
      ).catch(async (caught: unknown) => {
        throw await explainedFailure(caught, () =>
          Promise.resolve(
            [
              section('the record of pf23', () =>
                recordLines(undefined, 'pf23')
                  .map(line => JSON.stringify(line))
                  .join('\n'),
              ),
              section("the script's marker", () => String(markerOf(script))),
              section('the connection log since the row began', () =>
                logSince(mark).slice(-60).join('\n'),
              ),
            ].join('\n'),
          ),
        );
      });
    });
    deepStrictEqual(
      [
        recordLines('preconnectDialog', 'pf23').filter(
          line => line.held !== true,
        ).length,
        markerOf(script),
      ],
      [1, 'ran\nran\n'],
    );
  });

  it('F-2108 AC-24 (signal): a script killed by a signal fails the connect with the signal detail', async function () {
    if (process.platform === 'win32') {
      // A POSIX Given: a signal and the execute permission have no Windows form (athena, #5168).
      this.skip();
    }
    const script = writeScript('signal.sh', 'kill -9 $$');
    appendScript([answerEntry('pf24', 'Allow'), ...dismissals('pf24')]);
    const dialog = await withSetting(script, () => failureOf('pf24'));
    const {first} = await tableShown('pf24');
    deepStrictEqual(
      [dialog.question, first.slice(0, 2)],
      [
        failedWith('ended by a signal'),
        [
          'PreconnectScriptFailure',
          'The pre-connect script has failed (ended by a signal)',
        ],
      ],
    );
  });

  it('F-2108 AC-25 (not-executable): a file without the execute permission, and a folder, fail with the system’s spawn error and run nothing', async function () {
    if (process.platform === 'win32') {
      // A POSIX Given: a signal and the execute permission have no Windows form (athena, #5168).
      this.skip();
    }
    const plain = writeScript('plain.sh', 'echo ran > "$MARKER"', 0o644);
    const folder = path.join(fixtureFolder(), 'a-folder');
    mkdirSync(folder, {recursive: true});
    appendScript([
      answerEntry('pf25a', 'Allow'),
      ...dismissals('pf25a'),
      answerEntry('pf25b', 'Allow'),
      ...dismissals('pf25b'),
    ]);
    const questions = [
      (await withSetting(plain, () => failureOf('pf25a'))).question,
      (await withSetting(folder, () => failureOf('pf25b'))).question,
    ];
    // A long path wraps inside its cell, so the cell is compared without its spaces.
    const {first} = await tableShown('pf25b');
    deepStrictEqual(
      [questions, markerOf(plain), first[0], first[1]?.replaceAll(' ', '')],
      [
        [
          failedWith(`spawn ${plain} EACCES`),
          failedWith(`spawn ${folder} EACCES`),
        ],
        undefined,
        'PreconnectScriptFailure',
        `Thepre-connectscripthasfailed(spawn${folder}EACCES)`.replaceAll(
          ' ',
          '',
        ),
      ],
    );
  });

  it('F-2108 AC-18, AC-26 (missing): a path that does not exist is asked about first, and then fails as not found; a relative one is named as written', async () => {
    const missing = path.join(
      fixtureFolder(),
      `does-not-exist.${SCRIPT_EXTENSION}`,
    );
    appendScript([
      answerEntry('pf26a', 'Allow'),
      ...dismissals('pf26a'),
      answerEntry('pf26b', 'Allow'),
      ...dismissals('pf26b'),
    ]);
    const absolute = await withSetting(missing, () => failureOf('pf26a'));
    const relative = await withSetting(
      `f2108-missing.${SCRIPT_EXTENSION}`,
      () => failureOf('pf26b'),
    );
    deepStrictEqual(
      [
        absolute.question,
        relative.question,
        dialogLines('pf26a').filter(line => line.held !== true).length,
      ],
      [
        failedWith(`script not found: ${missing}`),
        failedWith(`script not found: f2108-missing.${SCRIPT_EXTENSION}`),
        1,
      ],
    );
  });

  it('F-2108 AC-27 (not-a-path): a number or true as the entry fails with no dialog and the PreconnectScriptFailure row, the detail naming the host and the kind and the dialog ending in the single period', async () => {
    appendScript([...dismissals('pf27a'), ...dismissals('pf27b')]);
    const seen: Array<
      [string, number, string | undefined, string | undefined]
    > = [];
    for (const [name, value] of [
      ['pf27a', 7],
      ['pf27b', true],
    ] as const) {
      const dialog = await withSetting({harness: value}, () => failureOf(name));
      // The detail wraps inside its cell, so the cell is compared without its spaces.
      const {first} = await tableShown(name);
      seen.push([
        dialog.question,
        dialogLines(name).length,
        first[0],
        first[1]?.replaceAll(' ', ''),
      ]);
    }
    function detail(kind: string): string {
      return `The value of remote.SSH.preconnect for "harness" is a ${kind}, not the path of a script`;
    }
    deepStrictEqual(seen, [
      [
        failedWith(detail('number')),
        0,
        'PreconnectScriptFailure',
        `The pre-connect script has failed (${detail('number')})`.replaceAll(
          ' ',
          '',
        ),
      ],
      [
        failedWith(detail('boolean')),
        0,
        'PreconnectScriptFailure',
        `The pre-connect script has failed (${detail('boolean')})`.replaceAll(
          ' ',
          '',
        ),
      ],
    ]);
  });

  it('F-2108 AC-28 (c2108-not-ps1-after-allow): on a Windows client a file that is not a .ps1 is asked about first, and after Allow nothing is started and the failure dialog gives the unsupported script type with Close Remote, Retry and More Actions..., and the PreconnectScriptFailure row', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const script = writeScript('not-ps1.sh', 'echo ran > "$MARKER"');
    appendScript([answerEntry('pf28', 'Allow'), ...dismissals('pf28')]);
    const dialog = await withSetting(script, () => failureOf('pf28'));
    const {first} = await tableShown('pf28');
    const detail = 'Unsupported script type. Provide a .ps1 script on Windows.';
    deepStrictEqual(
      [
        dialog.question,
        dialog.buttons,
        dialogLines('pf28').filter(line => line.held !== true).length,
        first[0],
        first[1]?.replaceAll(' ', ''),
        markerOf(script),
      ],
      [
        `Could not establish connection to "harness": ${detail}`,
        // windows-form: the failure dialog's own order, the same on Linux and on Windows (hosted run 48465567185)
        ['Close Remote', 'Retry', 'More Actions...'],
        1,
        'PreconnectScriptFailure',
        `The pre-connect script has failed (${detail})`.replaceAll(' ', ''),
        undefined,
      ],
    );
  });

  it('F-2108 AC-20 (table): a script that exits with 1 leaves the PreconnectScriptFailure row of the troubleshooting table with its message and the three mitigations in order', async () => {
    const script = platformScript('table-exit-one', 'exit 1', 'exit 1');
    appendScript([answerEntry('pf20', 'Allow'), ...dismissals('pf20')]);
    await withSetting(script, () => failureOf('pf20'));
    const before = readUserSettings();
    const {header, first} = await tableShown('pf20');
    // A long cell wraps inside its column, so the mitigations are compared without their spaces.
    deepStrictEqual(
      [
        header,
        first[0],
        first[1],
        first[2]?.replaceAll(' ', ''),
        readUserSettings(),
      ],
      [
        ['Status', 'Message', 'Mitigations'],
        'PreconnectScriptFailure',
        'The pre-connect script has failed (non-zero exit code 1)',
        '•Updatetheremote.SSH.preconnectsetting•Ensuretheprovidedpathisexecutableandthescriptexitssuccessfully(exitcode0)•ChecktheRemote-SSHlogforoutputfromthescript(prefixedwith[preconnect])',
        before,
      ],
    );
  });
  it('F-2108 AC-6, AC-7 (ps1-runs): on a Windows client a .ps1 confirmed with Allow runs through PowerShell, the window connects and the log names the script', async function () {
    if (process.platform !== 'win32') {
      // A Windows client's row: the script runs through powershell.exe.
      this.skip();
    }
    const script = writeScript(
      'ps1-runs.ps1',
      "Set-Content -LiteralPath $MARKER -Value 'ran'",
    );
    appendScript([answerEntry('pf7a', 'Allow')]);
    const mark = connectionLog().length;
    await withSetting(script, () => openConnected('pf7a'));
    const lines = logSince(mark);
    // The connection log redacts the run's folder, so the line is told by its start and the script's own name.
    const named = lines.filter(
      line =>
        line.startsWith('running the pre-connection script ') &&
        line.endsWith(`\\f2108\\${path.win32.basename(script)}`),
    );
    deepStrictEqual(
      [
        markerOf(script),
        named.length,
        // What the log holds of the script when no line names it, so that a red row shows it.
        named.length === 0
          ? lines.filter(line => /pre-?connect/i.test(line))
          : [],
      ],
      ['ran\n', 1, []],
    );
  });

  it('F-2108 AC-6 (c5464-crlf): on a Windows client a .ps1 that writes lines the way PowerShell does, to standard output and to standard error, has each in the log as its text alone, with no carriage return, and the window connects', async function () {
    if (process.platform !== 'win32') {
      // A Windows client's row: PowerShell ends its lines with a carriage return and a line feed.
      this.skip();
    }
    const script = writeScript(
      'crlf-lines.ps1',
      [
        "Write-Output 'out-line'",
        "[Console]::Error.WriteLine('err-line')",
      ].join('\n'),
    );
    appendScript([answerEntry('pf7c', 'Allow')]);
    const mark = connectionLog().length;
    await withSetting(script, () => openConnected('pf7c'));
    deepStrictEqual(
      logSince(mark).filter(line => line.includes('[preconnect')),
      ['[preconnect] out-line', '[preconnect (stderr)] err-line'],
    );
  });

  it('F-2108 AC-6 (ps1-spaced): on a Windows client a .ps1 whose name holds a space and an ampersand runs through PowerShell as one path, and the window connects', async function () {
    if (process.platform !== 'win32') {
      // A Windows client's row: the script runs through powershell.exe.
      this.skip();
    }
    const script = writeScript(
      'ps1 spaced & ran.ps1',
      "Set-Content -LiteralPath $MARKER -Value 'ran'",
    );
    appendScript([answerEntry('pf7d', 'Allow')]);
    await withSetting(script, () => openConnected('pf7d'));
    deepStrictEqual(markerOf(script), 'ran\n');
  });

  it('F-2108 AC-19 (ps1-all-signed): on a Windows client under the AllSigned policy an unsigned .ps1 fails the connect, PowerShell’s refusal is in the log and the script does not run', async function () {
    if (process.platform !== 'win32') {
      // A Windows client's row: the script runs through powershell.exe.
      this.skip();
    }
    const before = inWindowsPowerShell(
      'Get-ExecutionPolicy -Scope CurrentUser',
    ).trim();
    inWindowsPowerShell(
      'Set-ExecutionPolicy AllSigned -Scope CurrentUser -Force',
    );
    try {
      const effective = inWindowsPowerShell(
        'Get-ExecutionPolicy -Scope CurrentUser',
      ).trim();
      if (before === '' || effective !== 'AllSigned') {
        throw new Error(
          `the AllSigned policy is not set for the current user: it was "${before}", it is "${effective}"`,
        );
      }
      const script = writeScript(
        'ps1-all-signed.ps1',
        "Set-Content -LiteralPath $MARKER -Value 'ran'",
      );
      appendScript([answerEntry('pf7b', 'Allow'), ...dismissals('pf7b')]);
      const mark = connectionLog().length;
      const dialog = await withSetting(script, () => failureOf('pf7b'));
      // The wrapper writes PowerShell's refusal as one marker line of standard error, which the log shows and the failure dialog carries.
      const refused =
        /\[preconnect \(stderr\)\] remote-oss-preconnect-refused:[^]*(cannot be loaded|digitally signed)/.test(
          logSince(mark).join('\n'),
        );
      deepStrictEqual(
        [
          dialog.question.startsWith(
            'Could not establish connection to "harness": ',
          ),
          /cannot be loaded|digitally signed/.test(dialog.question),
          refused,
          markerOf(script),
        ],
        [true, true, true, undefined],
      );
    } finally {
      inWindowsPowerShell(
        `Set-ExecutionPolicy ${before} -Scope CurrentUser -Force`,
      );
    }
  });

  it('F-2108 AC-43 (c2108-desktop-edition): on a Windows client with PowerShell 7 installed the script runs in Windows PowerShell 5.1, with no arguments and the editor’s installation folder as its working directory, its output is in the log after the line naming it, and the window connects', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    // The row tells 5.1 from 7 only where 7 is installed: a runner without it stops here.
    function sevenIsInstalled(): boolean {
      try {
        return (
          runCommand('pwsh', [
            '-NoProfile',
            '-Command',
            '$PSVersionTable.PSEdition',
          ]).stdout.trim() === 'Core'
        );
      } catch {
        return false;
      }
    }
    const script = writeScript(
      'desktop-edition.ps1',
      [
        'Add-Content -LiteralPath $MARKER -Value $PSVersionTable.PSEdition',
        'Add-Content -LiteralPath $MARKER -Value $args.Count',
        'Add-Content -LiteralPath $MARKER -Value $PWD.Path',
        'Write-Output $PSVersionTable.PSEdition',
      ].join('\n'),
    );
    appendScript([answerEntry('pf43', 'Allow')]);
    const mark = connectionLog().length;
    await withSetting(script, () => openConnected('pf43'));
    const lines = logSince(mark);
    const named = lines.findIndex(
      line =>
        line.startsWith('running the pre-connection script ') &&
        line.endsWith(`\\f2108\\${path.win32.basename(script)}`),
    );
    deepStrictEqual(
      [
        sevenIsInstalled(),
        markerOf(script),
        named >= 0 &&
          lines.slice(named + 1).some(line => line === '[preconnect] Desktop'),
      ],
      [
        true,
        `Desktop\n0\n${path.win32.dirname(variable('HARNESS_EDITOR_EXECUTABLE'))}\n`,
        true,
      ],
    );
  });

  it('F-2108 AC-44 (c2108-refused): on a Windows client under the RemoteSigned policy a .ps1 with a downloaded-file mark is not run, and the connection fails with the failure dialog whose detail carries PowerShell’s refusal', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const before = inWindowsPowerShell(
      'Get-ExecutionPolicy -Scope CurrentUser',
    ).trim();
    inWindowsPowerShell(
      'Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force',
    );
    try {
      const effective = inWindowsPowerShell(
        'Get-ExecutionPolicy -Scope CurrentUser',
      ).trim();
      if (before === '' || effective !== 'RemoteSigned') {
        throw new Error(
          `the RemoteSigned policy is not set for the current user: it was "${before}", it is "${effective}"`,
        );
      }
      const script = writeScript(
        'refused.ps1',
        "Set-Content -LiteralPath $MARKER -Value 'ran'",
      );
      // The mark of a file that came from the Internet: the zone identifier stream with ZoneId 3.
      inWindowsPowerShell(
        `Set-Content -LiteralPath '${script.replaceAll("'", "''")}' -Stream Zone.Identifier -Value ('[ZoneTransfer]' + [char]13 + [char]10 + 'ZoneId=3')`,
      );
      appendScript([answerEntry('pf44', 'Allow'), ...dismissals('pf44')]);
      const dialog = await withSetting(script, () => failureOf('pf44'));
      deepStrictEqual(
        [
          dialog.question.startsWith(
            'Could not establish connection to "harness": ',
          ),
          /is not digitally signed|cannot be loaded/.test(dialog.question),
          dialog.question.includes('non-zero exit code'),
          dialog.buttons,
          markerOf(script),
        ],
        [
          true,
          true,
          false,
          // windows-form: the failure dialog's own order, the same on Linux and on Windows (hosted run 48465567185)
          ['Close Remote', 'Retry', 'More Actions...'],
          undefined,
        ],
      );
    } finally {
      inWindowsPowerShell(
        `Set-ExecutionPolicy ${before} -Scope CurrentUser -Force`,
      );
    }
  });

  it('F-2108 AC-45 (c2108-relative): on a Windows client a relative path that does not resolve, ending in .ps1 or not, fails as not found, as configured, and neither the absolute-path hint nor the unsupported script type is shown', async function () {
    if (process.platform !== 'win32') {
      this.skip();
    }
    const results: unknown[] = [];
    for (const [window, configured] of [
      ['pf45a', 'missing.ps1'],
      ['pf45b', 'missing.cmd'],
    ] as const) {
      appendScript([answerEntry(window, 'Allow'), ...dismissals(window)]);
      const dialog = await withSetting(configured, () => failureOf(window));
      const shown = recordLines(undefined, window).map(line => line.question);
      results.push([
        dialog.question,
        shown.filter(
          question =>
            question.includes('Ensure the provide path is an absolute path') ||
            question.includes('Unsupported script type'),
        ),
      ]);
      await closeAllButLocal();
    }
    deepStrictEqual(results, [
      [failedWith('script not found: missing.ps1'), []],
      [failedWith('script not found: missing.cmd'), []],
    ]);
  });
});
