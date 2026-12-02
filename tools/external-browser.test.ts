import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BROWSER_NAME,
  BROWSER_SETTING,
  openStandIn,
  recordedUrls,
  WINDOWS_BROWSER_FILE,
  windowsBrowserStandIn,
  withBrowser,
} from '../tests/acceptance/windows/external-browser.ts';

/** Runs the recording `open` with each of `calls` in a scratch run folder and gives what it recorded and what it passed to the system's `open`. */
function called(...calls: string[][]): {recorded: string[]; passed: string[]} {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'external-browser-'));
  mkdirSync(path.join(folder, 'browser-bin'));
  const system = path.join(folder, 'system-open');
  writeFileSync(
    system,
    '#!/bin/sh\nfor each in "$@"; do printf \'%s\\n\' "$each" >> "$(dirname "$0")/passed"; done\n',
  );
  chmodSync(system, 0o755);
  const stand = path.join(folder, 'browser-bin', 'open');
  writeFileSync(stand, openStandIn(system));
  chmodSync(stand, 0o755);
  for (const words of calls) {
    execFileSync(existsSync('/bin/dash') ? '/bin/dash' : 'sh', [
      stand,
      ...words,
    ]);
  }
  function read(file: string): string[] {
    return existsSync(file)
      ? readFileSync(file, 'utf8')
          .split('\n')
          .filter(line => line !== '')
      : [];
  }
  return {
    recorded: read(path.join(folder, 'browser-urls')),
    passed: read(path.join(folder, 'passed')),
  };
}

describe('the recording open that catches a link on macOS (card #3122)', () => {
  const link = 'https://example.test/a b?x=1&y=2';

  it('#3122: a call for the recording browser records the link, whole, and reaches no other program', () => {
    deepStrictEqual(called(['-a', BROWSER_NAME, link]), {
      recorded: [link],
      passed: [],
    });
  });

  it('#3122: the links of several calls are recorded one to a line, in order', () => {
    deepStrictEqual(
      called(
        ['-a', BROWSER_NAME, 'https://one.test/'],
        ['-a', BROWSER_NAME, 'https://two.test/'],
      ).recorded,
      ['https://one.test/', 'https://two.test/'],
    );
  });

  it('#3122: a call for another application, or for none, goes to the system’s open unchanged and records nothing', () => {
    deepStrictEqual(
      [
        called(['-a', 'Safari', link]),
        called([link]),
        called(['-b', BROWSER_NAME, link]),
      ],
      [
        {recorded: [], passed: ['-a', 'Safari', link]},
        {recorded: [], passed: [link]},
        {recorded: [], passed: ['-b', BROWSER_NAME, link]},
      ],
    );
  });

  it('#3122: the settings name the recording browser, over any browser they named, and keep the rest', () => {
    deepStrictEqual(
      [
        withBrowser({}),
        withBrowser({'editor.fontSize': 12, [BROWSER_SETTING]: 'chrome'}),
      ],
      [
        {[BROWSER_SETTING]: BROWSER_NAME},
        {'editor.fontSize': 12, [BROWSER_SETTING]: BROWSER_NAME},
      ],
    );
  });

  it('#3545: the Windows recording browser takes its first argument without quotes, through a quoted set and delayed expansion, into the run folder’s browser-urls, with CRLF line ends', () => {
    deepStrictEqual(
      [WINDOWS_BROWSER_FILE, windowsBrowserStandIn().split('\r\n')],
      [
        'acceptance-browser.cmd',
        [
          '@echo off',
          'setlocal EnableDelayedExpansion',
          'set "link=%~1"',
          '>> "%~dp0..\\browser-urls" echo(!link!',
          '',
        ],
      ],
    );
  });

  it('#3545: the recorded addresses are read whichever line ending wrote them', () => {
    deepStrictEqual(
      [
        recordedUrls('https://a.test/\nhttps://b.test/?x=1&y=2\n'),
        recordedUrls('https://a.test/\r\nhttps://b.test/\r\n\r\n'),
        recordedUrls(''),
      ],
      [
        ['https://a.test/', 'https://b.test/?x=1&y=2'],
        ['https://a.test/', 'https://b.test/'],
        [],
      ],
    );
  });
});
