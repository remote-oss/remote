import {deepStrictEqual, strictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  browserFolderOf,
  browserOriginsCommand,
  reducedOrigins,
  browsersStartedIn,
  processListingCommand,
  withBrowserStandIn,
  writeBrowserStandIn,
} from './browser-stand-in.ts';
import {describeHostScriptRuns} from './platform-scope.ts';

describe('the recording browser every launch has on its PATH (card #3545)', () => {
  it('#3545: the stand-in goes after the folders a launch put first itself and before the run’s search path, not twice, and last on a PATH that does not end in the search path', () => {
    const runFolder = '/run';
    const folder = browserFolderOf(runFolder);
    function join(...parts: string[]): string {
      return parts.join(path.delimiter);
    }
    const search = '/usr/bin';
    function pathOf(own: string | undefined): string | undefined {
      return withBrowserStandIn(
        own === undefined ? {} : {PATH: own},
        runFolder,
        search,
      ).PATH;
    }
    deepStrictEqual(
      [
        pathOf(undefined),
        pathOf(join('/run/xdg-bin', search)),
        pathOf(join('/a', '/b', search)),
        pathOf('/run/nodocker-bin'),
        pathOf('/x/usr/bin'),
        pathOf(join(folder, search)),
        pathOf(search),
        pathOf(join('/a', folder, search)),
        withBrowserStandIn({HOME: '/h'}, runFolder, search),
        withBrowserStandIn({}, runFolder, '').PATH,
      ],
      [
        join(folder, search),
        join('/run/xdg-bin', folder, search),
        join('/a', '/b', folder, search),
        join('/run/nodocker-bin', folder),
        join('/x/usr/bin', folder),
        join(folder, search),
        join(folder, search),
        join('/a', folder, search),
        {HOME: '/h', PATH: join(folder, search)},
        folder,
      ],
    );
  });

  it('#5355: a PATH that names the browser folder holds it once when the run folder is not written as it resolves: relative, or on Windows without its drive', () => {
    const search = '/usr/bin';
    const relative = browserFolderOf('run');
    deepStrictEqual(
      [
        withBrowserStandIn(
          {PATH: [relative, search].join(path.delimiter)},
          'run',
          search,
        ).PATH,
        withBrowserStandIn(
          {PATH: ['/a', relative, search].join(path.delimiter)},
          'run',
          search,
        ).PATH,
      ],
      [
        [relative, search].join(path.delimiter),
        ['/a', relative, search].join(path.delimiter),
      ],
    );
  });

  it('#5197: on Windows a PATH that names the browser folder with a `/` holds it once, where the launch put it, written with backslashes; one that does not name it gets it as on Linux', () => {
    const run = 'C:\\run';
    const search = 'C:\\tools;C:\\Windows';
    function pathOf(own: string | undefined): string | undefined {
      return withBrowserStandIn(
        own === undefined ? {} : {PATH: own},
        run,
        search,
        path.win32,
      ).PATH;
    }
    deepStrictEqual(
      [
        browserFolderOf(run, path.win32),
        pathOf(`C:\\run/browser-bin;${search}`),
        pathOf(`C:\\own;C:\\run/browser-bin;${search}`),
        pathOf(`C:\\run/browser-bin;C:\\run\\browser-bin;${search}`),
        pathOf(`C:\\own;${search}`),
        pathOf(undefined),
      ],
      [
        'C:\\run\\browser-bin',
        `C:\\run\\browser-bin;${search}`,
        `C:\\own;C:\\run\\browser-bin;${search}`,
        `C:\\run\\browser-bin;${search}`,
        `C:\\own;C:\\run\\browser-bin;${search}`,
        `C:\\run\\browser-bin;${search}`,
      ],
    );
  });

  it('#3545: the browser folder holds the xdg-open, the open and the Windows recording browser, and the xdg-open starts with its shebang', () => {
    const runFolder = mkdtempSync(path.join(os.tmpdir(), 'browser-stand-in-'));
    writeBrowserStandIn(runFolder);
    deepStrictEqual(
      [
        ...['xdg-open', 'open', 'acceptance-browser.cmd'].map(name =>
          existsSync(path.join(browserFolderOf(runFolder), name)),
        ),
        readFileSync(
          path.join(browserFolderOf(runFolder), 'xdg-open'),
          'utf8',
        ).split('\n')[0],
      ],
      [true, true, true, '#!/bin/sh'],
    );
  });

  const listing = [
    '    1     2-03:04:05 systemd',
    ' 4100        12:30 codium-insiders',
    ' 4101        12:29 chrome_crashpad_handler',
    ' 5200           00:40 chrome',
    ' 5300           05:10 firefox',
    ' 5400        03:00:10 google-chrome',
    ' 5500           01:00 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ' 5600           00:20 Safari',
    'garbage line',
  ].join('\n');

  it('#3545: a browser started within the run is named, one running before it, an editor’s helper and a line that is not a process are not', () => {
    deepStrictEqual(browsersStartedIn(listing, 600), [
      '5200 chrome',
      '5300 firefox',
      '5500 Google Chrome',
      '5600 Safari',
    ]);
  });

  it('#3545: the run’s length bounds how old a browser may be, with a margin of a few seconds', () => {
    deepStrictEqual(
      [
        browsersStartedIn(listing, 30),
        browsersStartedIn(listing, 36),
        browsersStartedIn(listing, 100_000).map(line => line.split(' ')[0]),
      ],
      [
        ['5600 Safari'],
        ['5200 chrome', '5600 Safari'],
        ['5200', '5300', '5400', '5500', '5600'],
      ],
    );
  });

  it('#3545: every name of the set of browsers is found: the Linux, macOS and Windows names of Chrome, Chromium, Firefox, Edge, Brave, Opera, Vivaldi, Epiphany and Safari', () => {
    const names = [
      'chrome',
      'google-chrome',
      'google-chrome-stable',
      'chromium',
      'chromium-browser',
      'firefox',
      'epiphany',
      'brave',
      'brave-browser',
      'msedge',
      'microsoft-edge',
      'opera',
      'vivaldi',
      'Google Chrome',
      'Safari',
      'Firefox',
      'Microsoft Edge',
      'Brave Browser',
    ];
    deepStrictEqual(
      names.map(name => browsersStartedIn(`700 00:10 ${name}`, 60)),
      names.map(name => [`700 ${name}`]),
    );
  });

  it('#3545: an elapsed time of days counts as days: a browser two days old is not the run’s, whatever its clock reads', () => {
    const listing = '800 2-03:04:05 chrome';
    deepStrictEqual(
      [
        browsersStartedIn(listing, 100_000),
        browsersStartedIn(listing, 200_000),
        browsersStartedIn('801 1-00:00:00 chrome', 86_000),
        browsersStartedIn('801 1-00:00:00 chrome', 86_400),
      ],
      [[], ['800 chrome'], [], ['801 chrome']],
    );
  });

  it('#3545: the process table is listed by ps on Linux and macOS and through PowerShell on Windows', () => {
    deepStrictEqual(
      (['linux', 'darwin', 'win32'] as const).map(platform => {
        const {program, programArguments} = processListingCommand(platform);
        return [program, programArguments[0]];
      }),
      [
        ['ps', '-A'],
        ['ps', '-A'],
        ['powershell.exe', '-NoProfile'],
      ],
    );
  });

  it('#3545: the Windows listing, run under PowerShell, gives lines the parse reads, this process among them', function () {
    const {programArguments} = processListingCommand('win32');
    let listing: string;
    try {
      listing = execFileSync('pwsh', programArguments, {encoding: 'utf8'});
    } catch {
      this.skip();
    }
    const mine = listing
      .split('\n')
      .filter(line => line.startsWith(`${String(process.pid)} `));
    deepStrictEqual(
      [
        mine.length,
        /^\d+ \d+-\d\d:\d\d:\d\d \S+$/.test(mine[0]?.trim() ?? ''),
        browsersStartedIn(`${String(process.pid)} 0-00:00:03 chrome`, 60),
      ],
      [1, true, [`${String(process.pid)} chrome`]],
    );
  });

  it('#3545: the command that says where browsers came from names each process, and only by its number', () => {
    const started = ['1964 firefox', '6400 firefox'];
    const windows = browserOriginsCommand('win32', started);
    const posix = browserOriginsCommand('linux', started);
    deepStrictEqual(
      [
        windows.program,
        windows.programArguments[2]?.includes(
          '-Filter "ProcessId=1964 or ProcessId=6400"',
        ),
        windows.programArguments[2]?.includes('$_.ParentProcessId'),
        windows.programArguments[2]?.includes('$_.CommandLine'),
        posix,
        browserOriginsCommand('darwin', ['7 "; rm -rf x']).programArguments,
      ],
      [
        'powershell.exe',
        true,
        true,
        true,
        {
          program: 'ps',
          programArguments: [
            '-o',
            'pid=,ppid=,lstart=,args=',
            '-p',
            '1964,6400',
          ],
        },
        ['-o', 'pid=,ppid=,lstart=,args=', '-p', '7'],
      ],
    );
  });

  it('#3545: a browser’s origin is printed with its program and the host of a URL it was given, and never an argument, path, query, user or fragment', () => {
    const windows = [
      '1964\t3000\texplorer\t2026-12-05T13:45:41.0000000Z\t"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "https://user:secret@example.test:8443/cb?code=AUTHCODE&state=STATE#frag" "file:///C:/Users/run/secret.html" --token=SECRET vscode://publisher.ext/path?code=1',
      '6400\t1964\t\t2026-12-05T13:45:42.0000000Z\t',
    ].join('\r\n');
    const posix =
      '  4242  4100 Sat Dec  5 13:45:19 2026 /usr/bin/firefox --new-window http://127.0.0.1:5000/?code=AUTHCODE&state=STATE mailto:someone@example.test';
    const shown = [
      reducedOrigins('win32', windows),
      reducedOrigins('linux', posix),
      reducedOrigins('linux', 'not a listing line'),
      reducedOrigins('linux', ''),
    ];
    const expected = [
      [
        '1964 parent 3000 explorer 2026-12-05T13:45:41.0000000Z program C:\\Program Files\\Mozilla Firefox\\firefox.exe address https://example.test:8443 address file: address vscode://publisher.ext',
        '6400 parent 1964  2026-12-05T13:45:42.0000000Z program ',
      ].join('\n'),
      '4242 parent 4100 Sat Dec  5 13:45:19 2026 program /usr/bin/firefox address http://127.0.0.1:5000',
      '? parent ? program ',
      '',
    ];
    deepStrictEqual(
      [
        shown,
        shown.filter(text =>
          /AUTHCODE|STATE|secret|SECRET|frag|someone|cb\?/iu.test(text),
        ),
      ],
      [expected, []],
    );
  });

  it('#3545: a tab in a command line, a backslash in an address and a second @ in its user keep nothing of the link past its host', () => {
    function line(commandLine: string): string {
      return `1964\t3000\texplorer\t2026-12-05T13:45:41.0000000Z\t${commandLine}`;
    }
    const shown = [
      reducedOrigins(
        'win32',
        line('"C:\\firefox.exe" "https://tabhost/?code=TABSECRET\tTAILSECRET"'),
      ),
      reducedOrigins(
        'win32',
        line('"C:\\firefox.exe" https://slashhost\\cb\\BACKSECRET?code=x'),
      ),
      reducedOrigins(
        'win32',
        line('"C:\\firefox.exe" https://usr:PASSWD@SECOND@userhost/x'),
      ),
    ];
    deepStrictEqual(
      [
        shown.map(text => text.split(' address ')[1]),
        shown.filter(text =>
          /TABSECRET|TAILSECRET|BACKSECRET|PASSWD|SECOND|code=/u.test(text),
        ),
      ],
      [['https://tabhost', 'https://slashhost', 'https://userhost'], []],
    );
  });
});

describeHostScriptRuns('the recording xdg-open (card #3545)', () => {
  it('#3545: the written xdg-open records the address it is asked to open, whole, beside the run folder', () => {
    const runFolder = mkdtempSync(path.join(os.tmpdir(), 'browser-stand-in-'));
    writeBrowserStandIn(runFolder);
    execFileSync('sh', [
      '-c',
      '"$0" "$1"',
      path.join(browserFolderOf(runFolder), 'xdg-open'),
      'https://example.test/a b?x=1&y=2',
    ]);
    strictEqual(
      readFileSync(path.join(runFolder, 'browser-urls'), 'utf8'),
      'https://example.test/a b?x=1&y=2\n',
    );
  });
});
