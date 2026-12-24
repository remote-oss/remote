import {deepStrictEqual} from 'node:assert';
import {
  configuredProgram,
  NODE_PROGRAM_LOOKUP,
  type ProgramLookup,
  programFoundOnPath,
  programOnPath,
  systemProgramPath,
  systemRootOf,
} from '../../src/program-path.ts';

/** Whether `text` is a drive path or a UNC path, as the module reads one. */
function isAbsolute(text: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/])/u.test(text);
}

/** A Windows lookup over `files`, and the files it was asked about. */
function lookupOver(files: string[], windows = true) {
  const known = new Set(files);
  const asked: string[] = [];
  const lookup: ProgramLookup = {
    windows,
    isFile: file => {
      asked.push(file);
      return known.has(file);
    },
  };
  return {lookup, asked};
}

describe('Windows programs by absolute path (card #5277, ADR-0018)', () => {
  it('SystemRoot is read by its name in any case, and is unset, relative or an absolute path', () => {
    deepStrictEqual(
      [
        {},
        {SystemRoot: undefined},
        {SystemRoot: 'Win'},
        {SYSTEMROOT: 'D:\\W'},
        {Systemroot: '\\\\server\\share\\W'},
      ].map(environment => systemRootOf(environment)),
      [
        {kind: 'unset'},
        {kind: 'unset'},
        {kind: 'relative'},
        {kind: 'absolute', root: 'D:\\W'},
        {kind: 'absolute', root: '\\\\server\\share\\W'},
      ],
    );
  });

  it('a system program is under the System32 folder of SystemRoot', () => {
    deepStrictEqual(
      systemProgramPath('taskkill.exe', {SystemRoot: 'D:\\Win'}),
      'D:\\Win\\System32\\taskkill.exe',
    );
  });

  it('a system program is under C:\\Windows when there is no SystemRoot', () => {
    deepStrictEqual(
      systemProgramPath('taskkill.exe', {}),
      'C:\\Windows\\System32\\taskkill.exe',
    );
  });

  it('SystemRoot is read without regard to the case of its name', () => {
    deepStrictEqual(
      [{SYSTEMROOT: 'D:\\Win'}, {systemroot: 'D:\\Win'}].map(environment =>
        systemProgramPath('taskkill.exe', environment),
      ),
      ['D:\\Win\\System32\\taskkill.exe', 'D:\\Win\\System32\\taskkill.exe'],
    );
  });

  it('a SystemRoot that is no absolute path is not used', () => {
    deepStrictEqual(
      systemProgramPath('taskkill.exe', {SystemRoot: 'Win'}),
      'C:\\Windows\\System32\\taskkill.exe',
    );
  });

  it('a 32-bit process on 64-bit Windows, which PROCESSOR_ARCHITEW6432 marks, starts system programs from Sysnative', () => {
    deepStrictEqual(
      systemProgramPath('taskkill.exe', {
        SystemRoot: 'D:\\Win',
        PROCESSOR_ARCHITEW6432: 'AMD64',
      }),
      'D:\\Win\\Sysnative\\taskkill.exe',
    );
  });

  it('a system program name may hold folders', () => {
    deepStrictEqual(
      systemProgramPath('WindowsPowerShell\\v1.0\\powershell.exe', {
        SystemRoot: 'C:\\Windows',
      }),
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
  });

  it('a program is the first folder of PATH that holds it, with .exe added', () => {
    const {lookup} = lookupOver(['C:\\b\\git.exe']);
    deepStrictEqual(
      programOnPath('git', {PATH: 'C:\\a;C:\\b'}, lookup),
      'C:\\b\\git.exe',
    );
  });

  it('in one folder .com comes before .exe', () => {
    const {lookup} = lookupOver(['C:\\a\\git.com', 'C:\\a\\git.exe']);
    deepStrictEqual(
      programOnPath('git', {PATH: 'C:\\a'}, lookup),
      'C:\\a\\git.com',
    );
  });

  it('the order of the folders beats the order of the extensions', () => {
    const {lookup} = lookupOver(['C:\\a\\git.exe', 'C:\\b\\git.com']);
    deepStrictEqual(
      programOnPath('git', {PATH: 'C:\\a;C:\\b'}, lookup),
      'C:\\a\\git.exe',
    );
  });

  it('a name with an extension is looked up as it is, and gets none added', () => {
    const both = lookupOver(['C:\\a\\ssh.exe', 'C:\\a\\ssh.exe.exe']);
    const added = lookupOver(['C:\\a\\ssh.exe.com']);
    deepStrictEqual(
      [
        programOnPath('ssh.exe', {PATH: 'C:\\a'}, both.lookup),
        programOnPath('ssh.exe', {PATH: 'C:\\a'}, added.lookup),
      ],
      ['C:\\a\\ssh.exe', undefined],
    );
  });

  it('the current folder is never searched: an entry that is empty or no absolute path is skipped and never asked', () => {
    const {lookup, asked} = lookupOver([
      '.\\git.exe',
      'git.exe',
      'bin\\git.exe',
      'C:\\b\\git.exe',
    ]);
    deepStrictEqual(
      {
        found: programOnPath('git', {PATH: '.;;bin;C:\\b'}, lookup),
        relativeAsked: asked.filter(file => !isAbsolute(file)),
      },
      {found: 'C:\\b\\git.exe', relativeAsked: []},
    );
  });

  it('a folder of PATH in double quotes is read without them', () => {
    const {lookup} = lookupOver(['C:\\Program Files\\Git\\cmd\\git.exe']);
    deepStrictEqual(
      programOnPath('git', {PATH: '"C:\\Program Files\\Git\\cmd"'}, lookup),
      'C:\\Program Files\\Git\\cmd\\git.exe',
    );
  });

  it('a %VAR% in PATH is not expanded', () => {
    const {lookup} = lookupOver(['C:\\Windows\\System32\\where.exe']);
    deepStrictEqual(
      programOnPath(
        'where',
        {PATH: '%SystemRoot%\\System32', SystemRoot: 'C:\\Windows'},
        lookup,
      ),
      undefined,
    );
  });

  it('PATHEXT is not read: a .cmd or .bat file is not a program found', () => {
    const {lookup} = lookupOver(['C:\\a\\docker.cmd', 'C:\\a\\docker.bat']);
    deepStrictEqual(
      programOnPath(
        'docker',
        {PATH: 'C:\\a', PATHEXT: '.COM;.EXE;.BAT;.CMD'},
        lookup,
      ),
      undefined,
    );
  });

  it('PATH is read as Path when only that is there, and PATH wins when both are', () => {
    const {lookup} = lookupOver(['C:\\a\\git.exe', 'C:\\b\\git.exe']);
    deepStrictEqual(
      [
        programOnPath('git', {Path: 'C:\\a'}, lookup),
        programOnPath('git', {Path: 'C:\\a', PATH: 'C:\\b'}, lookup),
        programOnPath('git', {PATH: 'C:\\b', Path: 'C:\\a'}, lookup),
      ],
      ['C:\\a\\git.exe', 'C:\\b\\git.exe', 'C:\\b\\git.exe'],
    );
  });

  it('a UNC folder of PATH is searched', () => {
    const {lookup} = lookupOver(['\\\\srv\\tools\\git.exe']);
    deepStrictEqual(
      programOnPath('git', {PATH: '\\\\srv\\tools'}, lookup),
      '\\\\srv\\tools\\git.exe',
    );
  });

  it('no PATH, and an empty PATH, find nothing', () => {
    const {lookup} = lookupOver(['C:\\a\\git.exe']);
    deepStrictEqual(
      [
        programOnPath('git', {}, lookup),
        programOnPath('git', {PATH: ''}, lookup),
      ],
      [undefined, undefined],
    );
  });

  it('a name that is empty or holds a separator or a drive colon finds nothing, and asks the system nothing', () => {
    const {lookup, asked} = lookupOver(['C:\\a\\git.exe']);
    deepStrictEqual(
      {
        found: ['', 'bin\\git', './git', 'C:git'].map(name =>
          programOnPath(name, {PATH: 'C:\\a'}, lookup),
        ),
        asked,
      },
      {found: [undefined, undefined, undefined, undefined], asked: []},
    );
  });

  it('a client that is not Windows gets the name as it is, and asks the system nothing', () => {
    const {lookup, asked} = lookupOver([], false);
    deepStrictEqual(
      {found: programOnPath('git', {PATH: '/usr/bin'}, lookup), asked},
      {found: 'git', asked: []},
    );
  });

  it('a configured program that is an absolute path, drive or UNC, is that path as given, and asks the system nothing', () => {
    const {lookup, asked} = lookupOver([]);
    deepStrictEqual(
      {
        programs: ['C:\\Tools\\ssh.exe', '\\\\srv\\t\\ssh.exe'].map(value =>
          configuredProgram(value, {}, lookup),
        ),
        asked,
      },
      {
        programs: [
          {kind: 'program', program: 'C:\\Tools\\ssh.exe'},
          {kind: 'program', program: '\\\\srv\\t\\ssh.exe'},
        ],
        asked: [],
      },
    );
  });

  it('a configured bare name is the program PATH holds, or not found', () => {
    const found = lookupOver(['C:\\a\\ssh.exe']);
    const missing = lookupOver([]);
    deepStrictEqual(
      [
        configuredProgram('ssh', {PATH: 'C:\\a'}, found.lookup),
        configuredProgram('ssh', {PATH: 'C:\\a'}, missing.lookup),
      ],
      [{kind: 'program', program: 'C:\\a\\ssh.exe'}, {kind: 'notFound'}],
    );
  });

  it('a configured program that is relative is refused, whichever way it is written', () => {
    const {lookup} = lookupOver(['C:\\a\\ssh.exe', 'C:\\a\\bin\\ssh.exe']);
    deepStrictEqual(
      ['.\\ssh.exe', 'bin\\ssh', 'bin/ssh', 'C:ssh.exe'].map(value =>
        configuredProgram(value, {PATH: 'C:\\a'}, lookup),
      ),
      [
        {kind: 'relative'},
        {kind: 'relative'},
        {kind: 'relative'},
        {kind: 'relative'},
      ],
    );
  });

  it('an empty configured program is not found, on both platforms', () => {
    deepStrictEqual(
      [true, false].map(windows =>
        configuredProgram('', {}, lookupOver([], windows).lookup),
      ),
      [{kind: 'notFound'}, {kind: 'notFound'}],
    );
  });

  it('a configured program on a client that is not Windows is as given', () => {
    const {lookup} = lookupOver([], false);
    deepStrictEqual(configuredProgram('./ssh', {}, lookup), {
      kind: 'program',
      program: './ssh',
    });
  });

  it('the lookup over this process takes a file for one, a folder and a missing path for none, and is Windows on Windows', () => {
    deepStrictEqual(
      {
        file: NODE_PROGRAM_LOOKUP.isFile(import.meta.filename),
        folder: NODE_PROGRAM_LOOKUP.isFile(import.meta.dirname),
        missing: NODE_PROGRAM_LOOKUP.isFile(
          `${import.meta.filename}.does-not-exist`,
        ),
        windows: NODE_PROGRAM_LOOKUP.windows === (process.platform === 'win32'),
      },
      {file: true, folder: false, missing: false, windows: true},
    );
  });

  it('c5952-found-second: a file in the second absolute folder of PATH is found on a client that is not Windows', () => {
    const {lookup, asked} = lookupOver(['/usr/bin/docker-credential-x'], false);
    deepStrictEqual(
      [
        programFoundOnPath(
          'docker-credential-x',
          {PATH: '/opt/bin:/usr/bin'},
          lookup,
        ),
        asked,
      ],
      [true, ['/opt/bin/docker-credential-x', '/usr/bin/docker-credential-x']],
    );
  });

  it('c5952-found-missing: a name that no folder of PATH holds is not found', () => {
    const {lookup} = lookupOver(['/elsewhere/docker-credential-x'], false);
    deepStrictEqual(
      programFoundOnPath(
        'docker-credential-x',
        {PATH: '/opt/bin:/usr/bin'},
        lookup,
      ),
      false,
    );
  });

  it('c5952-found-relative: an empty entry and a relative entry of PATH are skipped even when the lookup would say yes', () => {
    const {lookup, asked} = lookupOver(
      ['bin/tool', 'tool', '/tool', './tool'],
      false,
    );
    deepStrictEqual(
      [programFoundOnPath('tool', {PATH: ':bin::.'}, lookup), asked],
      [false, []],
    );
  });

  it('c5952-found-name: a name that is empty or holds a slash is never found, and an unset or empty PATH finds nothing', () => {
    const {lookup, asked} = lookupOver(['/bin/a/b', '/bin/'], false);
    deepStrictEqual(
      [
        programFoundOnPath('a/b', {PATH: '/bin'}, lookup),
        programFoundOnPath('', {PATH: '/bin'}, lookup),
        programFoundOnPath('tool', {}, lookup),
        programFoundOnPath('tool', {PATH: ''}, lookup),
        asked,
      ],
      [false, false, false, false, []],
    );
  });

  it('c5952-found-windows: on a Windows client it is the program programOnPath finds', () => {
    const {lookup} = lookupOver(['C:\\a\\tool.exe']);
    deepStrictEqual(
      [
        programFoundOnPath('tool', {PATH: 'C:\\b;C:\\a'}, lookup),
        programFoundOnPath('other', {PATH: 'C:\\b;C:\\a'}, lookup),
      ],
      [true, false],
    );
  });
});
