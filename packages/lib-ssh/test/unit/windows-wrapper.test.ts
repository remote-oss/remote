import {deepStrictEqual} from 'node:assert';
import {
  argumentsFileText,
  windowsWrapperCommand,
  windowsWrapperScript,
} from '../../src/terminal/windows-wrapper.ts';

describe('the Windows login wrapper script (card #3820)', () => {
  it('names the two files as single-quoted literals, a quote in a path doubled', () => {
    const lines = windowsWrapperScript(
      "C:\\Users\\o'brien\\argv.json",
      'C:\\Temp\\status',
    ).split('\n');
    deepStrictEqual(lines.slice(1, 3), [
      "$argvFile = 'C:\\Users\\o''brien\\argv.json'",
      "$statusFile = 'C:\\Temp\\status'",
    ]);
  });

  it('puts a path with a dollar sign or a backtick in a literal that PowerShell does not expand', () => {
    const lines = windowsWrapperScript('C:\\a$b\\`c', 'C:\\s').split('\n');
    deepStrictEqual(lines[1], "$argvFile = 'C:\\a$b\\`c'");
  });

  it('leaves no placeholder in the script, whatever the paths hold', () => {
    const script = windowsWrapperScript('{STATUS}$&', '{ARGV}');
    deepStrictEqual(
      [script.includes("= '{STATUS}$&'"), script.includes("= '{ARGV}'")],
      [true, true],
    );
  });

  it('runs windows PowerShell by its full path under SystemRoot (c5278-wrapper-path) without a profile or a prompt on the script as UTF-16LE base64, which the execution policy does not apply to', () => {
    const command = windowsWrapperCommand('C:\\a', 'C:\\s', {
      SystemRoot: 'D:\\WinNT',
    });
    deepStrictEqual(
      [
        command.shellPath,
        command.shellArgs.slice(0, 3),
        Buffer.from(command.shellArgs[3] ?? '', 'base64').toString('utf16le'),
        command.shellArgs.length,
      ],
      [
        'D:\\WinNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand'],
        windowsWrapperScript('C:\\a', 'C:\\s'),
        4,
      ],
    );
  });

  it('waits for the program on its process object, not with Start-Process -Wait, after reading its handle (c5971-wrapper-wait)', () => {
    const lines = windowsWrapperScript('C:\\a', 'C:\\s')
      .split('\n')
      .map(line => line.trim())
      .filter(
        line =>
          line.startsWith('$process = ') ||
          line === '$null = $process.Handle' ||
          line.startsWith('Wait-Process') ||
          line === '$status = $process.ExitCode',
      );
    deepStrictEqual(lines, [
      '$process = Start-Process -FilePath $items[0] -NoNewWindow -PassThru',
      '$process = Start-Process -FilePath $items[0] -ArgumentList $line -NoNewWindow -PassThru',
      '$null = $process.Handle',
      'Wait-Process -InputObject $process',
      '$status = $process.ExitCode',
    ]);
  });

  it('writes each argument followed by a NUL, the program first, and nothing for no argument, and refuses a NUL inside one (c5971-nul-text)', () => {
    let refusal = '';
    try {
      argumentsFileText(['ssh', 'a\0b']);
    } catch (error) {
      refusal = error instanceof Error ? error.message : '';
    }
    deepStrictEqual(
      [
        argumentsFileText(['ssh']),
        argumentsFileText(['ssh', '', 'x y', '']),
        argumentsFileText([]),
        refusal,
      ],
      [
        'ssh\0',
        'ssh\0\0x y\0\0',
        '',
        'an argument of ssh holds a NUL, which a Windows command line cannot carry',
      ],
    );
  });

  it('uses no cmdlet but the four that need no module to load, since a cmdlet of a module that loads on first use costs about 0.9 s on a first start (c5971-wrapper-cmdlets)', () => {
    const names = new Set(
      windowsWrapperScript('C:\\a', 'C:\\s').match(
        /\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b/g,
      ),
    );
    deepStrictEqual([...names].sort(), [
      'Get-Content',
      'Set-Content',
      'Start-Process',
      'Wait-Process',
    ]);
  });
});
