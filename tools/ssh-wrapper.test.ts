import {deepStrictEqual} from 'node:assert';
import {
  askingWrapperText,
  pathWithFirst,
  programOnPath,
  wrapperName,
  wrapperText,
} from '../tests/acceptance/windows/ssh-wrapper.ts';

/** A file test that finds exactly `files`. */
function present(files: string[]): (file: string) => boolean {
  return file => files.includes(file);
}

describe('the run’s ssh wrapper (#4590)', () => {
  it('#4590: the wrapper is a file named ssh on Linux and macOS and ssh.cmd on Windows, whose lookup finds no executable without an extension', () => {
    deepStrictEqual(
      [wrapperName('linux'), wrapperName('darwin'), wrapperName('win32')],
      ['ssh', 'ssh', 'ssh.cmd'],
    );
  });

  it('#4590: the wrapper runs the real ssh with the run’s configuration file and the arguments it was given, as a shell script elsewhere and as a command file on Windows', () => {
    deepStrictEqual(
      [
        wrapperText('/usr/bin/ssh', '/run/ssh_config', 'linux'),
        wrapperText('C:\\ssh.exe', 'C:\\run\\ssh_config', 'win32'),
      ],
      [
        "#!/bin/sh\nexec '/usr/bin/ssh' -F '/run/ssh_config' \"$@\"\n",
        '@echo off\r\n"C:\\ssh.exe" -F "C:\\run\\ssh_config" %*\r\n',
      ],
    );
  });

  it('#4590: the asking wrapper runs the real ssh only on the right answer and otherwise refuses with status 255, in both forms', () => {
    deepStrictEqual(
      [
        askingWrapperText('/s', '/c', 'pw', 'linux'),
        askingWrapperText('C:\\s.exe', 'C:\\c', 'pw', 'win32'),
      ],
      [
        [
          '#!/bin/sh',
          'answer=$("$SSH_ASKPASS" "")',
          'if [ "$answer" = \'pw\' ]; then',
          "  exec '/s' -F '/c' \"$@\"",
          'fi',
          "echo 'Permission denied (password).' >&2",
          'exit 255',
          '',
        ].join('\n'),
        [
          '@echo off',
          'set "answer="',
          'for /f "usebackq delims=" %%a in (`""%SSH_ASKPASS%" """`) do set "answer=%%a"',
          'if not "%answer%"=="pw" goto refused',
          '"C:\\s.exe" -F "C:\\c" %*',
          'exit /b %errorlevel%',
          ':refused',
          'echo Permission denied (password). 1>&2',
          'exit /b 255',
          '',
        ].join('\r\n'),
      ],
    );
  });

  it('#4590: the wrapper’s folder goes first on the PATH, joined by a colon elsewhere and a semicolon on Windows', () => {
    deepStrictEqual(
      [
        pathWithFirst('/run/bin', '/usr/bin:/bin', 'linux'),
        pathWithFirst('C:\\run\\bin', 'C:\\Windows;C:\\Tools', 'win32'),
      ],
      ['/run/bin:/usr/bin:/bin', 'C:\\run\\bin;C:\\Windows;C:\\Tools'],
    );
  });

  it('#4590: a program is found on the PATH outside the run’s folder, by its name elsewhere and as an .exe on Windows, and none is none', () => {
    deepStrictEqual(
      [
        programOnPath(
          'ssh',
          '/run/bin:/usr/bin',
          '/run',
          'linux',
          present(['/run/bin/ssh', '/usr/bin/ssh']),
        ),
        programOnPath(
          'ssh',
          'C:\\run\\bin;C:\\Windows\\OpenSSH',
          'C:\\run',
          'win32',
          present(['C:\\run\\bin\\ssh.exe', 'C:\\Windows\\OpenSSH\\ssh.exe']),
        ),
        programOnPath('ssh', '/usr/bin', '/run', 'linux', present([])),
      ],
      ['/usr/bin/ssh', 'C:\\Windows\\OpenSSH\\ssh.exe', undefined],
    );
  });
});
