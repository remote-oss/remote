import {strictEqual} from 'node:assert';
import {withoutGit} from './git-folder.ts';

const PROGRAM_FILES = 'C:\\Program Files';

describe('the search path without Git for Windows (card #4300)', () => {
  it('the entries under Git’s folder are taken off, the others stay in their order', () => {
    strictEqual(
      withoutGit(
        'C:\\Windows\\System32;C:\\Program Files\\Git\\cmd;C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32\\OpenSSH\\',
        'win32',
        PROGRAM_FILES,
      ),
      'C:\\Windows\\System32;C:\\Windows\\System32\\OpenSSH\\',
    );
  });

  it('the letter case and a trailing separator do not matter, and the folder Git itself is taken off', () => {
    strictEqual(
      withoutGit(
        'c:\\program files\\git;C:\\PROGRAM FILES\\GIT\\bin\\;C:\\Tools',
        'win32',
        PROGRAM_FILES,
      ),
      'C:\\Tools',
    );
  });

  it('a folder whose name only begins like Git’s stays', () => {
    strictEqual(
      withoutGit('C:\\Program Files\\GitExtras\\bin', 'win32', PROGRAM_FILES),
      'C:\\Program Files\\GitExtras\\bin',
    );
  });

  it('another platform, or an unknown Program Files, leaves the search path as it is', () => {
    strictEqual(
      [
        withoutGit('/usr/bin:/opt/Git/bin', 'linux', PROGRAM_FILES),
        withoutGit('C:\\Program Files\\Git\\cmd', 'win32', ''),
      ].join('|'),
      '/usr/bin:/opt/Git/bin|C:\\Program Files\\Git\\cmd',
    );
  });
});
