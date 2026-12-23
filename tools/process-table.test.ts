import {deepStrictEqual} from 'node:assert';
import {
  chainIn,
  clientProcessCommand,
  clientProcessesOf,
  commandArgumentsOf,
  commandOutput,
  describedIn,
  editorMainIdsIn,
  helperIdsIn,
  hostProcessTableCommand,
  lineOf,
  parseProcessTable,
  pgrepFoundNone,
  runsProgram,
  type HostProcess,
} from '../tests/acceptance/windows/process-table.ts';

const COMMAND = hostProcessTableCommand();

const EARLY = '2026-12-22T10:00:00.0000000Z';
const LATER = '2026-12-22T10:05:00.0000000Z';

function table(): HostProcess[] {
  return [
    {processId: '4', parentId: '0', commandLine: '', created: EARLY},
    {
      processId: '100',
      parentId: '4',
      commandLine:
        '"C:\\Program Files\\Editor\\editor.exe" --user-data-dir="C:\\Run Folder\\user data"',
      created: EARLY,
    },
    {
      processId: '101',
      parentId: '100',
      commandLine:
        '"C:\\Program Files\\Editor\\editor.exe" --type=renderer --user-data-dir="C:\\Run Folder\\user data"',
      created: LATER,
    },
    {
      processId: '200',
      parentId: '999',
      commandLine:
        '"C:\\Program Files\\Editor\\editor.exe" C:\\ext\\shutdown-helper.js',
      created: LATER,
    },
  ];
}

describe('the host process table the shutdown rows read on Windows (card #5436)', () => {
  it('reads one entry of the JSON array with a command line that holds spaces, quotes and a null', () => {
    deepStrictEqual(
      parseProcessTable(
        JSON.stringify([
          {
            ProcessId: 7,
            ParentProcessId: 4,
            CommandLine: 'a "b c" d',
            CreationDate: EARLY,
          },
          {
            ProcessId: 8,
            ParentProcessId: 7,
            CommandLine: null,
            CreationDate: null,
          },
        ]),
        COMMAND,
      ),
      [
        {
          processId: '7',
          parentId: '4',
          commandLine: 'a "b c" d',
          created: EARLY,
        },
        {processId: '8', parentId: '7', commandLine: '', created: ''},
      ],
    );
  });

  it('fails naming the command on an empty table, on text that is not JSON and on an entry without a process id', () => {
    const messages = [
      '',
      'not json',
      '[]',
      '[{"ParentProcessId":1}]',
      '[{"ProcessId":1,"ParentProcessId":0,"CommandLine":null}]',
    ].map(output => {
      try {
        parseProcessTable(output, COMMAND);
        return 'read';
      } catch (caught) {
        return String(caught).includes(lineOf(COMMAND));
      }
    });
    deepStrictEqual(messages, [true, true, true, true, true]);
  });

  it('finds the helper by the script in its command line and no other process', () => {
    deepStrictEqual(helperIdsIn(table()), ['200']);
  });

  it('finds the editor’s main process by its user data folder, quoted or not, in any case, and not its renderer', () => {
    deepStrictEqual(
      [
        editorMainIdsIn(table(), 'C:\\Run Folder\\user data'),
        editorMainIdsIn(table(), 'c:\\run folder\\USER DATA'),
        editorMainIdsIn(table(), 'C:\\Elsewhere'),
      ],
      [['100'], ['100'], []],
    );
  });

  it('ends a chain at a parent the table no longer holds, as the helper’s creator has ended', () => {
    deepStrictEqual(
      [chainIn(table(), '200'), chainIn(table(), '101')],
      [
        {chain: ['200'], reused: []},
        {chain: ['101', '100', '4'], reused: []},
      ],
    );
  });

  it('ends a chain that loops and gives none for a process the table does not hold', () => {
    deepStrictEqual(
      [
        chainIn(
          [
            {processId: '1', parentId: '2', commandLine: '', created: EARLY},
            {processId: '2', parentId: '1', commandLine: '', created: EARLY},
          ],
          '1',
        ),
        chainIn(table(), '555'),
      ],
      [
        {chain: ['1', '2'], reused: []},
        {chain: [], reused: []},
      ],
    );
  });

  it('stops at a parent that began after its child, since the host gave that id to another process, and says which', () => {
    deepStrictEqual(
      chainIn(
        [
          {processId: '300', parentId: '400', commandLine: '', created: EARLY},
          {processId: '400', parentId: '4', commandLine: '', created: LATER},
          {processId: '4', parentId: '0', commandLine: '', created: EARLY},
        ],
        '300',
      ),
      {chain: ['300'], reused: ['400']},
    );
  });

  it('describes a process by its id, parent and command line, and one that ended between the list and the read as gone', () => {
    deepStrictEqual(
      describedIn(table(), ['200', '300']),
      '200 999 "C:\\Program Files\\Editor\\editor.exe" C:\\ext\\shutdown-helper.js; 300 gone',
    );
  });

  it('reads the exit 1 of pgrep as no match and any other failure as a failure', () => {
    deepStrictEqual(
      [
        pgrepFoundNone({code: 1}),
        pgrepFoundNone({code: 'ENOENT'}),
        pgrepFoundNone(null),
      ],
      [true, false, false],
    );
  });
});

describe("the client's processes, the one list of every platform (athena's ruling on #5197, Q5)", () => {
  it('lists them from the process table on Windows, and elsewhere from ps over every process or the selection a row names', () => {
    deepStrictEqual(
      [
        clientProcessCommand('win32'),
        clientProcessCommand('linux'),
        clientProcessCommand('darwin', ['-u', '1000']),
      ],
      [
        COMMAND,
        {program: 'ps', programArguments: ['-e', '-o', 'pid=,ppid=,args=']},
        {
          program: 'ps',
          programArguments: ['-u', '1000', '-o', 'pid=,ppid=,args='],
        },
      ],
    );
  });

  it("reads ps's padded lines with a command line of spaces, and no line that is not a process", () => {
    const psCommand = clientProcessCommand('linux');
    deepStrictEqual(
      clientProcessesOf(
        '    1     0 /sbin/init splash\n 4242  4200 ssh -F /run/ssh_config -T harness\n\nwarning: no line\n',
        psCommand,
        'linux',
      ),
      [
        {
          processId: '1',
          parentId: '0',
          commandLine: '/sbin/init splash',
          created: '',
        },
        {
          processId: '4242',
          parentId: '4200',
          commandLine: 'ssh -F /run/ssh_config -T harness',
          created: '',
        },
      ],
    );
  });

  it('reads the JSON table on Windows, and fails on one that is not a table as the shutdown rows do', () => {
    const output = JSON.stringify([
      {
        ProcessId: 7,
        ParentProcessId: 4,
        CommandLine: 'ssh.exe -T harness',
        CreationDate: EARLY,
      },
    ]);
    let failure = '';
    try {
      clientProcessesOf('', COMMAND, 'win32');
    } catch (caught) {
      failure = (caught as Error).message;
    }
    deepStrictEqual(
      [
        clientProcessesOf(output, COMMAND, 'win32'),
        failure.includes('not JSON'),
      ],
      [
        [
          {
            processId: '7',
            parentId: '4',
            commandLine: 'ssh.exe -T harness',
            created: EARLY,
          },
        ],
        true,
      ],
    );
  });

  it('splits a command line at spaces and tabs outside quotes, keeping a quoted space, an empty quoted argument and the backslashes of a path', () => {
    deepStrictEqual(
      commandArgumentsOf(
        '"C:\\Program Files\\OpenSSH\\ssh.exe"  -F C:\\run\\ssh_config\t-T "" harness ',
      ),
      [
        'C:\\Program Files\\OpenSSH\\ssh.exe',
        '-F',
        'C:\\run\\ssh_config',
        '-T',
        '',
        'harness',
      ],
    );
  });

  it('reads two backslashes before a quote as one and the quote as a bound, three as one and a quote of the argument, and keeps trailing ones', () => {
    deepStrictEqual(
      [
        commandArgumentsOf('a\\\\"b c" d'),
        commandArgumentsOf('a\\\\\\"b c'),
        commandArgumentsOf('dir\\'),
        commandArgumentsOf('   '),
      ],
      [['a\\b c', 'd'], ['a\\"b', 'c'], ['dir\\'], []],
    );
  });

  it('tells a program by the last part of its path, in either slash form, with or without .exe, in any case', () => {
    deepStrictEqual(
      [
        'ssh',
        '/usr/bin/ssh',
        'C:\\Windows\\System32\\OpenSSH\\SSH.EXE',
        'ssh-agent',
        '/usr/bin/sshd',
        '',
      ].map(argument => runsProgram(argument, 'ssh')),
      [true, true, true, false, false, false],
    );
  });
});

describe('the output of a command the readers run', () => {
  it('is what the command printed, and a command that fails or cannot start throws naming its line', () => {
    function failureOf(program: string, programArguments: string[]): string {
      try {
        commandOutput({program, programArguments});
        return '';
      } catch (caught) {
        return /^`[^`]*` failed/u.exec((caught as Error).message)?.[0] ?? '';
      }
    }
    deepStrictEqual(
      [
        commandOutput({
          program: process.execPath,
          programArguments: ['-e', 'process.stdout.write("listed")'],
        }),
        failureOf(process.execPath, ['-e', 'process.exit(3)']),
        failureOf('no-such-program-of-the-run', ['-x']),
      ],
      [
        'listed',
        `\`${process.execPath} -e process.exit(3)\` failed`,
        '`no-such-program-of-the-run -x` failed',
      ],
    );
  });
});
