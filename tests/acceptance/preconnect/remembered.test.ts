import {mkdirSync, rmSync, utimesSync} from 'node:fs';
import {deepStrictEqual} from 'node:assert';
import {closeAllButLocal} from '../windows/maintenance.ts';
import path from 'node:path';
import {appendScript, connectionLog} from '../windows/harness.ts';
import {IS_LINUX_CLIENT} from '../../../tools/platform-scope.ts';
import {tableShown} from '../windows/troubleshooting-support.ts';
import {
  allowRead,
  answerEntry,
  denyRead,
  dialogLines,
  dismissals,
  failureOf,
  fixtureFolder,
  logSince,
  markerOf,
  openConnected,
  platformScript,
  withSetting,
  writeScript,
} from './support.ts';

/** The row's script `<base>`, which adds the line `<line>` to its marker each time it runs. */
function addingScript(base: string, line = 'ran'): string {
  return platformScript(
    base,
    `echo ${line} >> "$MARKER"`,
    `Add-Content -LiteralPath $MARKER -Value '${line}'`,
  );
}

/** The row's script `<base>`, which writes the line `ran` as its marker. */
function ranOnceScript(base: string): string {
  return platformScript(
    base,
    'echo ran > "$MARKER"',
    "Set-Content -LiteralPath $MARKER -Value 'ran'",
  );
}

/** The questions the dialog of window `window` was shown with. */
function asked(window: string): string[] {
  return dialogLines(window)
    .filter(line => line.held !== true)
    .map(line => line.question);
}

const PLAIN = 'Execute pre-connection script?';
const CHANGED = 'Pre-connection script has changed since last confirmation';

describe('the pre-connection scripts the user trusts (card connect-87)', function () {
  this.timeout(300_000);

  afterEach(closeAllButLocal);

  /** The files a row took the read permission from, given back after it. */
  const unreadable: string[] = [];
  afterEach(() => {
    for (const file of unreadable.splice(0)) {
      allowRead(file);
    }
  });

  it("F-2108 AC-13, AC-14 (changed): changed contents ask again with the message that says so; Allow keeps asking and Don't Ask Again stops it", async () => {
    const script = addingScript('changed', 'one');
    appendScript([
      answerEntry('pc14a', "Allow and Don't Ask Again"),
      answerEntry('pc14b', 'Allow'),
      answerEntry('pc14c', 'Allow'),
      answerEntry('pc14d', "Allow and Don't Ask Again"),
    ]);
    const mark = connectionLog().length;
    await withSetting(script, async () => {
      await openConnected('pc14a');
      addingScript('changed', 'two');
      await openConnected('pc14b');
      await openConnected('pc14c');
      await openConnected('pc14d');
      await openConnected('pc14e');
    });
    deepStrictEqual(
      [
        ['pc14a', 'pc14b', 'pc14c', 'pc14d', 'pc14e'].map(asked),
        logSince(mark).filter(line => line.includes('contents have changed'))
          .length,
        markerOf(script),
      ],
      [
        [[PLAIN], [CHANGED], [CHANGED], [CHANGED], []],
        3,
        'one\ntwo\ntwo\ntwo\ntwo\n',
      ],
    );
  });

  it('F-2108 AC-15 (object): an object keyed by the alias runs; a key in another case, and a pattern, ask nothing', async () => {
    const script = addingScript('keyed');
    const other = addingScript('other-case');
    appendScript([answerEntry('pc15a', 'Allow')]);
    await withSetting({harness: script}, () => openConnected('pc15a'));
    await withSetting({Harness: other, '*': other}, () =>
      openConnected('pc15b'),
    );
    deepStrictEqual(
      [asked('pc15a'), asked('pc15b'), markerOf(script), markerOf(other)],
      [[PLAIN], [], 'ran\n', undefined],
    );
  });

  it('F-2108 AC-29 (python): an executable file with an interpreter line of its own runs, whatever its name', async function () {
    // F-2108 AC-29 is given a Linux client.
    if (!IS_LINUX_CLIENT) {
      this.skip();
    }
    const script = writeScript('named.py', 'echo ran > "$MARKER"');
    appendScript([answerEntry('pc29', 'Allow')]);
    await withSetting(script, () => openConnected('pc29'));
    deepStrictEqual(markerOf(script), 'ran\n');
  });

  it("F-2108 AC-36 (unreadable): Don't Ask Again on a missing path, a folder and a file without read permission fails with the file read's detail, runs nothing, and the next connect asks again", async () => {
    const missing = path.join(fixtureFolder(), 'gone-36.sh');
    const folder = path.join(fixtureFolder(), 'folder-36');
    mkdirSync(folder, {recursive: true});
    const locked = ranOnceScript('locked-36');
    unreadable.push(locked);
    denyRead(locked);
    appendScript([
      ...['a', 'b', 'c'].flatMap(letter => [
        answerEntry(`pc36${letter}`, "Allow and Don't Ask Again"),
        ...dismissals(`pc36${letter}`),
      ]),
    ]);
    const details = [];
    for (const [letter, target] of [
      ['a', missing],
      ['b', folder],
      ['c', locked],
    ] as const) {
      details.push(
        (await withSetting(target, () => failureOf(`pc36${letter}`))).question,
      );
    }
    deepStrictEqual(
      [details, markerOf(locked), markerOf(missing)],
      [
        [
          `Could not establish connection to "harness": ENOENT: no such file or directory, open '${missing}'.`,
          `Could not establish connection to "harness": EISDIR: illegal operation on a directory, read.`,
          // Windows refuses the read with ERROR_ACCESS_DENIED, which libuv gives as EPERM (src/win/error.c): the detail
          // is the file read's error, whose form on Linux is EACCES.
          process.platform === 'win32'
            ? `Could not establish connection to "harness": EPERM: operation not permitted, open '${locked}'.`
            : `Could not establish connection to "harness": EACCES: permission denied, open '${locked}'.`,
        ],
        undefined,
        undefined,
      ],
    );
  });

  it("F-2108 AC-35 (deleted-table): after Don't Ask Again a deleted script fails the next connect at once with the file read's detail and no dialog, the table names the failure, and the entry is still there: the same file put back runs with no dialog", async () => {
    const script = addingScript('deleted-35');
    appendScript([
      answerEntry('pc35a', "Allow and Don't Ask Again"),
      ...dismissals('pc35b'),
    ]);
    await withSetting(script, () => openConnected('pc35a'));
    rmSync(script);
    const detail = (await withSetting(script, () => failureOf('pc35b')))
      .question;
    const {first} = await tableShown('pc35b');
    addingScript('deleted-35');
    await withSetting(script, () => openConnected('pc35c'));
    deepStrictEqual(
      [
        detail,
        first[0],
        first[1]?.replaceAll(' ', ''),
        asked('pc35b'),
        asked('pc35c'),
        markerOf(script),
      ],
      [
        `Could not establish connection to "harness": ENOENT: no such file or directory, open '${script}'.`,
        'PreconnectScriptFailure',
        `Thepre-connectscripthasfailed(ENOENT:nosuchfileordirectory,open'${script}')`.replaceAll(
          ' ',
          '',
        ),
        [],
        [],
        'ran\nran\n',
      ],
    );
  });

  it('F-2108 AC-37 (space): a path with a space is shown unchanged and runs', async () => {
    const script = ranOnceScript('with space');
    appendScript([answerEntry('pc37', 'Allow')]);
    await withSetting(script, () => openConnected('pc37'));
    deepStrictEqual(
      [
        dialogLines('pc37')
          .filter(line => line.held !== true)
          .map(line => line.detail),
        markerOf(script),
      ],
      [[`'${script}' will be executed on your local machine.`], 'ran\n'],
    );
  });

  it('F-2108 AC-38 (stdin): a script that reads its input gets the end of it and the connect goes on', async () => {
    const script = platformScript(
      'reads',
      'read line\necho "done:$line" > "$MARKER"',
      '$line = [Console]::In.ReadLine()\nSet-Content -LiteralPath $MARKER -Value "done:$line"',
    );
    appendScript([answerEntry('pc38', 'Allow')]);
    await withSetting(script, () => openConnected('pc38'));
    deepStrictEqual(markerOf(script), 'done:\n');
  });

  it('F-2108 AC-39 (touched): a confirmed script whose modification time changed, with the same contents, runs with no dialog', async () => {
    const script = addingScript('touched');
    appendScript([answerEntry('pc39a', "Allow and Don't Ask Again")]);
    await withSetting(script, async () => {
      await openConnected('pc39a');
      utimesSync(script, new Date(2020, 0, 1), new Date(2020, 0, 1));
      await openConnected('pc39b');
    });
    deepStrictEqual(
      [asked('pc39a'), asked('pc39b'), markerOf(script)],
      [[PLAIN], [], 'ran\nran\n'],
    );
  });
});
