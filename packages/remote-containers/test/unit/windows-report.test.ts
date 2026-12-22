import {deepStrictEqual} from 'node:assert';
import {
  windowsReportLines,
  windowsReportOf,
} from '../../src/engine/windows-report.ts';

describe('the log of this Windows after a Docker program was not found (card #2157 part B, F-0207 AC-12)', () => {
  it('F-0207 5.0 step 3: WSL present gives the build and its default distribution and version', () => {
    deepStrictEqual(
      windowsReportLines(26200, {
        kind: 'ran',
        status: 0,
        text: 'Default Distribution: Ubuntu-24.04\r\nDefault Version: 2\r\n',
      }),
      [
        'Windows build: 26200',
        'WSL status: installed, default distribution Ubuntu-24.04, default version 2',
      ],
    );
  });

  it('F-0207 5.0 step 3: WSL without a default says none, and an unknown build says so', () => {
    deepStrictEqual(
      windowsReportLines(undefined, {kind: 'ran', status: 0, text: ''}),
      [
        'Windows build: unknown',
        'WSL status: installed, default distribution none, default version unknown',
      ],
    );
  });

  it('F-0207 6.5 step 5: WSL not installed carries WSL’s own message, on one line', () => {
    deepStrictEqual(
      windowsReportLines(22631, {
        kind: 'ran',
        status: 1,
        text: 'The Windows Subsystem for Linux is not installed.\r\nYou can install by running wsl.exe --install.\r\nhttps://aka.ms/wslinstall\r\n',
      }),
      [
        'Windows build: 22631',
        'WSL status: not installed (exit 1): The Windows Subsystem for Linux is not installed. You can install by running wsl.exe --install. https://aka.ms/wslinstall',
      ],
    );
  });

  it('F-1301 AC-5: a wsl.exe that could not run says why', () => {
    deepStrictEqual(
      windowsReportLines(22631, {
        kind: 'failed',
        failure: {
          kind: 'wslMissing',
          detail: 'C:\\Windows\\System32\\wsl.exe does not exist',
        },
      }),
      [
        'Windows build: 22631',
        'WSL status: wsl.exe did not run: C:\\Windows\\System32\\wsl.exe does not exist',
      ],
    );
  });

  it('F-0207 AC-12: the report asks wsl.exe for its status once, with the cancellation', async () => {
    const asked: unknown[] = [];
    const cancellation = new AbortController().signal;
    const lines = await windowsReportOf(
      {
        runner: {
          manage: request => {
            asked.push(request);
            return Promise.resolve({kind: 'ran', status: 0, text: ''});
          },
        },
        windowsBuild: 26200,
      },
      cancellation,
    );
    deepStrictEqual(
      [asked, lines[0]],
      [[{verb: 'status', operands: [], cancellation}], 'Windows build: 26200'],
    );
  });
});
