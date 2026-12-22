import {deepStrictEqual} from 'node:assert';
import {
  killCommandOf,
  processIsGone,
  processTableCommand,
  recordedStateOf,
} from '../tests/acceptance/windows/process-control.ts';
import {processTreeOfTable} from './process-tree.ts';

/** Probes that know the processes `alive` on `/proc`, and that signal as `signalError` says. */
function probes(alive: number[], signalError?: string) {
  return {
    procExists: (processId: number) => alive.includes(processId),
    signal: () => {
      if (signalError !== undefined) {
        throw Object.assign(new Error(signalError), {code: signalError});
      }
    },
  };
}

describe('the processes the killed-window rows look at (#3561)', () => {
  it('#3561: a process is gone on Linux when its /proc folder is, and on Windows and macOS when a signal 0 finds no such process', () => {
    deepStrictEqual(
      [
        processIsGone(7, 'linux', probes([7])),
        processIsGone(7, 'linux', probes([])),
        processIsGone(7, 'win32', probes([])),
        processIsGone(7, 'win32', probes([], 'ESRCH')),
        processIsGone(7, 'darwin', probes([])),
        processIsGone(7, 'darwin', probes([], 'ESRCH')),
      ],
      [false, true, false, true, false, true],
    );
  });

  it('#3561: a Windows or macOS process that answers EPERM runs', () => {
    deepStrictEqual(
      [
        processIsGone(7, 'win32', probes([], 'EPERM')),
        processIsGone(7, 'darwin', probes([], 'EPERM')),
      ],
      [false, false],
    );
  });

  it('#3561: the commands list the table and kill one process, with or without its tree', () => {
    deepStrictEqual(
      [processTableCommand(), killCommandOf(4321), killCommandOf(4321, true)],
      [
        {
          program: 'powershell.exe',
          programArguments: [
            '-NoProfile',
            '-Command',
            'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }',
          ],
        },
        {program: 'taskkill', programArguments: ['/PID', '4321', '/F']},
        {program: 'taskkill', programArguments: ['/PID', '4321', '/T', '/F']},
      ],
    );
  });

  it('#3561: the table of ids and parents makes a tree, and a line that is not two ids (three numbers, text before or after two) is left out', () => {
    deepStrictEqual(
      [
        ...processTreeOfTable(
          '4 0\r\n 100 4\n\nnot a row\n200 100 \n7 8 9\n10 11 text\ntext 12 13\n',
        ).values(),
      ],
      [
        {processId: 4, parent: 0, group: 0},
        {processId: 100, parent: 4, group: 0},
        {processId: 200, parent: 100, group: 0},
      ],
    );
  });

  it('the recorded processes of a window are none when it recorded no pid file, live while one runs, and ended once every one has', () => {
    deepStrictEqual(
      [
        recordedStateOf(undefined),
        recordedStateOf([{live: false}, {live: true}]),
        recordedStateOf([{live: false}, {live: false}]),
      ],
      ['none', 'live', 'ended'],
    );
  });
});
