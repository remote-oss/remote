import {deepStrictEqual} from 'node:assert';
import {
  chainIn,
  describedIn,
  editorMainIdsIn,
  helperIdsIn,
  hostProcessTableCommand,
  lineOf,
  parseProcessTable,
  pgrepFoundNone,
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
