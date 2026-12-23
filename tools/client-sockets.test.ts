import {deepStrictEqual} from 'node:assert';
import {
  clientSocketCommand,
  clientSocketsOf,
  socketLine,
  socketsReadout,
  type ClientSocket,
} from '../tests/acceptance/windows/client-sockets.ts';

const SS_COMMAND = clientSocketCommand('linux');
const WINDOWS_COMMAND = clientSocketCommand('win32');

/** The message `action` fails with, empty when it ends well. */
function failureOf(action: () => unknown): string {
  try {
    action();
    return '';
  } catch (caught) {
    return (caught as Error).message;
  }
}

describe("the client's sockets, one form on every platform (athena's ruling on #5197, Q5)", () => {
  it('lists them with ss on Linux and with Get-NetTCPConnection and the owning process names on Windows', () => {
    deepStrictEqual(
      [
        SS_COMMAND,
        WINDOWS_COMMAND.program,
        WINDOWS_COMMAND.programArguments.slice(0, 2),
        WINDOWS_COMMAND.programArguments[2]?.includes('Get-NetTCPConnection'),
      ],
      [
        {program: 'ss', programArguments: ['-tanpH']},
        'powershell.exe',
        ['-NoProfile', '-Command'],
        true,
      ],
    );
  });

  it("reads ss's listeners and connections, IPv6 in brackets, a listener's * peer as port 0, and one with no process", () => {
    const output = [
      'LISTEN 0      4096       127.0.0.1:41000      0.0.0.0:*    users:(("ssh",pid=4242,fd=5))',
      'LISTEN 0      511            [::1]:8000          [::]:*    users:(("codium",pid=77,fd=40),("codium",pid=78,fd=40))',
      'ESTAB  0      0          127.0.0.1:52000    127.0.0.1:2222  users:(("ssh",pid=4242,fd=3))',
      'TIME-WAIT 0   0          127.0.0.1:52010    127.0.0.1:2222',
      '',
    ].join('\n');
    deepStrictEqual(clientSocketsOf(output, SS_COMMAND, 'linux'), [
      {
        state: 'listen',
        localAddress: '127.0.0.1',
        localPort: 41000,
        peerAddress: '0.0.0.0',
        peerPort: 0,
        program: 'ssh',
        processId: 4242,
      },
      {
        state: 'listen',
        localAddress: '::1',
        localPort: 8000,
        peerAddress: '::',
        peerPort: 0,
        program: 'codium',
        processId: 77,
      },
      {
        state: 'established',
        localAddress: '127.0.0.1',
        localPort: 52000,
        peerAddress: '127.0.0.1',
        peerPort: 2222,
        program: 'ssh',
        processId: 4242,
      },
      {
        state: 'timewait',
        localAddress: '127.0.0.1',
        localPort: 52010,
        peerAddress: '127.0.0.1',
        peerPort: 2222,
        program: '',
        processId: undefined,
      },
    ]);
  });

  it("reads Windows' list in the same form, a connection whose process is gone with no name", () => {
    const output = JSON.stringify([
      {
        State: 'Established',
        LocalAddress: '127.0.0.1',
        LocalPort: 52000,
        RemoteAddress: '127.0.0.1',
        RemotePort: 2222,
        OwningProcess: 4242,
        Program: 'ssh',
      },
      {
        State: 'Listen',
        LocalAddress: '::',
        LocalPort: 135,
        RemoteAddress: '::',
        RemotePort: 0,
        OwningProcess: 900,
        Program: null,
      },
    ]);
    deepStrictEqual(clientSocketsOf(output, WINDOWS_COMMAND, 'win32'), [
      {
        state: 'established',
        localAddress: '127.0.0.1',
        localPort: 52000,
        peerAddress: '127.0.0.1',
        peerPort: 2222,
        program: 'ssh',
        processId: 4242,
      },
      {
        state: 'listen',
        localAddress: '::',
        localPort: 135,
        peerAddress: '::',
        peerPort: 0,
        program: '',
        processId: 900,
      },
    ]);
  });

  it("fails naming the command on Windows output that is not JSON, not a list, or holds an entry without its fields, and reads ss's empty output as no socket", () => {
    deepStrictEqual(
      [
        failureOf(() =>
          clientSocketsOf(
            'Get-NetTCPConnection: denied',
            WINDOWS_COMMAND,
            'win32',
          ),
        ),
        failureOf(() =>
          clientSocketsOf('{"State": "Listen"}', WINDOWS_COMMAND, 'win32'),
        ),
        failureOf(() =>
          clientSocketsOf(
            '[{"State": "Listen", "LocalPort": 22}]',
            WINDOWS_COMMAND,
            'win32',
          ),
        ),
        clientSocketsOf('', SS_COMMAND, 'linux'),
      ].map(each =>
        typeof each === 'string'
          ? [
              each.includes('powershell.exe -NoProfile'),
              /not JSON|not a list/u.exec(each)?.[0],
            ]
          : each,
      ),
      [[true, 'not JSON'], [true, 'not a list'], [true, 'not a list'], []],
    );
  });

  it('says a socket in one line, with its process when the platform names it', () => {
    deepStrictEqual(
      clientSocketsOf(
        'ESTAB 0 0 127.0.0.1:52000 127.0.0.1:2222 users:(("ssh",pid=4242,fd=3))\nLISTEN 0 4096 0.0.0.0:22 0.0.0.0:*',
        SS_COMMAND,
        'linux',
      ).map(socketLine),
      [
        'established 127.0.0.1:52000 127.0.0.1:2222 ssh(4242)',
        'listen 0.0.0.0:22 0.0.0.0:0',
      ],
    );
  });

  it('reads out the sockets a readout keeps, joined as it asks, and says a failed read in their place', () => {
    const sockets: ClientSocket[] = clientSocketsOf(
      'LISTEN 0 4096 127.0.0.1:41000 0.0.0.0:* users:(("ssh",pid=4242,fd=5))\nESTAB 0 0 127.0.0.1:52000 127.0.0.1:41000',
      SS_COMMAND,
      'linux',
    );
    deepStrictEqual(
      [
        socketsReadout(
          socket => socket.localPort === 41000 || socket.peerPort === 41000,
          ' | ',
          () => sockets,
        ),
        socketsReadout(
          socket => socket.state === 'listen',
          '\n',
          () => sockets,
        ),
        socketsReadout(
          () => true,
          '\n',
          () => {
            throw new Error('ss: not found');
          },
        ),
      ],
      [
        'listen 127.0.0.1:41000 0.0.0.0:0 ssh(4242) | established 127.0.0.1:52000 127.0.0.1:41000',
        'listen 127.0.0.1:41000 0.0.0.0:0 ssh(4242)',
        '(unreadable: Error: ss: not found)',
      ],
    );
  });
});
