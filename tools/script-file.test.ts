/**
 * @fileoverview The rows for the launch's script and signal files (card tooling-26): the append is atomic, so a
 * reader during the append sees the old list or the new one, and the signal of a held entry is created by name,
 * the reserved one refused.
 */

import {deepStrictEqual, strictEqual, throws} from 'node:assert';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Worker} from 'node:worker_threads';
import {
  appendScriptTo,
  rewriteScript,
  scriptTextOf,
  signalFile,
  startScript,
  type AppendedEntry,
} from './script-file.ts';

describe('script-file (card tooling-26)', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(path.join(tmpdir(), 'script-file-'));
  });

  afterEach(() => {
    rmSync(workspace, {recursive: true, force: true});
  });

  describe("the script's defaults on the client (athena's ruling on #5197, Q4)", () => {
    const ENTRY: AppendedEntry = {surface: 'pick', match: 'sure', answer: 'no'};

    it('a new script on a Windows client answers the platform pick with linux by default; on Linux and macOS it has no defaults', () => {
      deepStrictEqual(
        ['win32', 'linux', 'darwin'].map(
          platform =>
            JSON.parse(
              scriptTextOf([ENTRY], platform as NodeJS.Platform),
            ) as unknown,
        ),
        [
          {defaults: {platformPick: 'linux'}, entries: [ENTRY]},
          {entries: [ENTRY]},
          {entries: [ENTRY]},
        ],
      );
    });

    it("a launch's script starts empty with the client's defaults, and a script the run wrote before is kept", () => {
      const fresh = path.join(workspace, 'fresh-script.json');
      const written = path.join(workspace, 'written-script.json');
      writeFileSync(written, JSON.stringify({entries: [ENTRY]}));
      startScript(fresh, 'win32');
      startScript(written, 'win32');
      deepStrictEqual(
        [fresh, written].map(
          file => JSON.parse(readFileSync(file, 'utf8')) as unknown,
        ),
        [{defaults: {platformPick: 'linux'}, entries: []}, {entries: [ENTRY]}],
      );
    });

    it('a rewrite and an append keep the defaults the script holds, and a script written without them stays without', () => {
      const withDefaults = path.join(workspace, 'defaults-script.json');
      const without = path.join(workspace, 'plain-script.json');
      writeFileSync(withDefaults, scriptTextOf([ENTRY], 'win32'));
      writeFileSync(without, scriptTextOf([ENTRY], 'linux'));
      for (const file of [withDefaults, without]) {
        rewriteScript(file, () => []);
        appendScriptTo(file, [ENTRY]);
      }
      deepStrictEqual(
        [withDefaults, without].map(
          file => JSON.parse(readFileSync(file, 'utf8')) as unknown,
        ),
        [
          {defaults: {platformPick: 'linux'}, entries: [ENTRY]},
          {entries: [ENTRY]},
        ],
      );
    });
  });

  describe('appendScriptTo', () => {
    const FIRST: AppendedEntry = {
      surface: 'pick',
      match: 'authenticity',
      answer: 'yes',
    };
    const SECOND: AppendedEntry = {
      surface: 'pick',
      match: 'sure',
      answer: 'no',
    };

    it('appends to the list the script holds', () => {
      const script = path.join(workspace, 'script.json');
      writeFileSync(script, JSON.stringify({entries: [FIRST]}));
      appendScriptTo(script, [SECOND]);
      deepStrictEqual(JSON.parse(readFileSync(script, 'utf8')), {
        entries: [FIRST, SECOND],
      });
    });

    /** The code of the failure `action` ends in, none when it ends well. */
    function codeOfFailure(action: () => void): string | undefined {
      try {
        action();
        return undefined;
      } catch (caught) {
        return (caught as NodeJS.ErrnoException).code;
      }
    }

    /** A rename that fails with `code` for its first `failures` calls, and then renames. */
    function failingRename(
      code: string,
      failures: number,
    ): {rename: (source: string, target: string) => void; calls: () => number} {
      let calls = 0;
      return {
        calls: () => calls,
        rename: (source, target) => {
          calls += 1;
          if (calls <= failures) {
            throw Object.assign(new Error(`${code}: busy`), {code});
          }
          renameSync(source, target);
        },
      };
    }

    it('tries a rename again while a reader holds the script open, as Windows refuses it for that instant', () => {
      const script = path.join(workspace, 'script.json');
      const busy = failingRename('EPERM', 2);
      appendScriptTo(script, [FIRST], busy.rename);
      deepStrictEqual(
        [JSON.parse(readFileSync(script, 'utf8')), busy.calls()],
        [{entries: [FIRST]}, 3],
      );
    });

    it('gives up on a rename that stays refused, and on a failure that is not a busy file', () => {
      const script = path.join(workspace, 'script.json');
      const always = failingRename('EBUSY', Number.POSITIVE_INFINITY);
      const missing = failingRename('ENOENT', 1);
      deepStrictEqual(
        [
          codeOfFailure(() => {
            appendScriptTo(script, [FIRST], always.rename);
          }),
          always.calls(),
          codeOfFailure(() => {
            appendScriptTo(script, [FIRST], missing.rename);
          }),
          missing.calls(),
        ],
        ['EBUSY', 50, 'ENOENT', 1],
      );
    });

    it('starts the list when the script does not exist yet', () => {
      const script = path.join(workspace, 'script.json');
      appendScriptTo(script, [FIRST]);
      deepStrictEqual(JSON.parse(readFileSync(script, 'utf8')), {
        entries: [FIRST],
      });
    });

    it('keeps a hostPick entry unchanged, whether it answers a label, a typed text or a dismissal', () => {
      const script = path.join(workspace, 'script.json');
      const entries: AppendedEntry[] = [
        {surface: 'hostPick', match: 'host', answer: {label: 'harness'}},
        {surface: 'hostPick', match: 'host', answer: {typed: 'ssh@host'}},
        {surface: 'hostPick', match: 'host', answer: 'dismiss'},
      ];
      appendScriptTo(script, entries);
      deepStrictEqual(JSON.parse(readFileSync(script, 'utf8')), {entries});
    });

    it('keeps a filePick entry unchanged, whether it answers a label or a dismissal', () => {
      const script = path.join(workspace, 'script.json');
      const entries: AppendedEntry[] = [
        {surface: 'filePick', match: 'file', answer: {label: '/run/config'}},
        {surface: 'filePick', match: 'file', answer: 'dismiss'},
      ];
      appendScriptTo(script, entries);
      deepStrictEqual(JSON.parse(readFileSync(script, 'utf8')), {entries});
    });

    it('leaves no partial file: a reader during the append sees the old or the new list', async function () {
      this.timeout(30_000);
      const script = path.join(workspace, 'script.json');
      const stopFile = path.join(workspace, 'stop');
      writeFileSync(script, JSON.stringify({entries: []}));
      // The reader: it loops over the script until the stop file exists, posting every read and every failure.
      const worker = new Worker(
        [
          "const {parentPort} = require('node:worker_threads');",
          "const {existsSync, readFileSync} = require('node:fs');",
          "parentPort.on('message', ([scriptFile, stopFile]) => {",
          '  while (!existsSync(stopFile)) {',
          '    try {',
          "      const {entries} = JSON.parse(readFileSync(scriptFile, 'utf8'));",
          '      parentPort.postMessage({ok: true, count: entries.length});',
          '    } catch {',
          '      parentPort.postMessage({ok: false, count: -1});',
          '    }',
          '  }',
          '  parentPort.close();',
          '});',
        ].join('\n'),
        {eval: true},
      );
      const observed: Array<{ok: boolean; count: number}> = [];
      let workerError: Error | undefined;
      const finished = new Promise<void>(resolve => {
        worker.on('exit', () => {
          resolve();
        });
      });
      worker.on('error', (error: Error) => {
        workerError = error;
      });
      worker.on('message', (message: {ok: boolean; count: number}) => {
        observed.push(message);
      });
      worker.postMessage([script, stopFile]);
      // A turn of the event loop between the appends, so the reader reads between them.
      const appends = 100;
      const appended: AppendedEntry[] = Array.from(
        {length: appends},
        (each, index) => ({
          surface: 'pick',
          match: `m${String(index)}`,
          answer: 'yes',
        }),
      );
      for (const entry of appended) {
        appendScriptTo(script, [entry]);
        await new Promise(resolve => {
          setTimeout(resolve, 1);
        });
      }
      writeFileSync(stopFile, '');
      await finished;
      const issues: string[] = [];
      if (workerError !== undefined) {
        issues.push(`the reader worker died: ${workerError.message}`);
      }
      // Every read of the script parsed: a partial write would fail the reader's JSON parse.
      for (const each of observed) {
        if (!each.ok) {
          issues.push('a reader saw a partial file');
        }
      }
      // And every read held the old list or a newer one: the counts never shrink, and none passes the final list.
      let previous = -1;
      for (const count of observed.map(each => each.count)) {
        if (count < previous) {
          issues.push('the reader saw the list shrink');
        }
        if (count > appends) {
          issues.push('a reader saw a list of a size the append never held');
        }
        previous = count;
      }
      const finalScript = JSON.parse(readFileSync(script, 'utf8')) as {
        entries: AppendedEntry[];
      };
      if (finalScript.entries.length !== appends) {
        issues.push('the final list is not the appended one');
      }
      if (
        existsSync(
          path.join(workspace, `script.json.${String(process.pid)}.tmp`),
        )
      ) {
        issues.push('the temporary file is left behind');
      }
      deepStrictEqual(issues, []);
    });
  });

  describe('signalFile', () => {
    it('creates the signal file in the run signals folder', () => {
      signalFile(path.join(workspace, 'signals'), 'h1-go');
      strictEqual(existsSync(path.join(workspace, 'signals', 'h1-go')), true);
    });

    it('refuses the reserved name never', () => {
      throws(
        () => {
          signalFile(path.join(workspace, 'signals'), 'never');
        },
        {
          message:
            "the signal name 'never' is reserved for an answer that must never come",
        },
      );
    });
  });
});
