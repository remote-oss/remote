import {deepStrictEqual} from 'node:assert';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
  HELPER_LOG_BYTES,
  helperLogFileOf,
  helperLogLine,
  type LogFiles,
  NODE_LOG_FILES,
} from '../../src/shutdown/helper-log.ts';

/** Log files in memory, of `sizes` to start with, with what was done to them. */
function filesOf(sizes: Record<string, number> = {}) {
  const done: string[] = [];
  const files: LogFiles = {
    size: file => sizes[file],
    append: (file, text) => {
      done.push(`append ${file} ${text}`);
    },
    rename: (source, target) => {
      done.push(`rename ${source} ${target}`);
    },
  };
  return {files, done};
}

describe('the shutdown helper log (#3440)', () => {
  it('#3440: the log is the global storage file shutdown-helper.log', () => {
    deepStrictEqual(
      helperLogFileOf('/s'),
      path.join('/s', 'shutdown-helper.log'),
    );
  });

  it('#3440: each line is appended with its time, its controls and line ends escaped, one entry a line', () => {
    const {files, done} = filesOf();
    helperLogLine('/s/h.log', files, () => 0)('a\u001bline\nforged');
    deepStrictEqual(done, [
      'append /s/h.log 1970-01-01T00:00:00.000Z a\\u{1b}line\\nforged\n',
    ]);
  });

  it('#3440: a file at its bound is kept as .1 and the line starts a new one; a smaller one is appended to', () => {
    const atBound = filesOf({'/s/h.log': HELPER_LOG_BYTES});
    helperLogLine('/s/h.log', atBound.files, () => 0)('x');
    const below = filesOf({'/s/h.log': HELPER_LOG_BYTES - 1});
    helperLogLine('/s/h.log', below.files, () => 0)('x');
    deepStrictEqual(
      [atBound.done, below.done.length],
      [
        [
          'rename /s/h.log /s/h.log.1',
          'append /s/h.log 1970-01-01T00:00:00.000Z x\n',
        ],
        1,
      ],
    );
  });

  it('#3452: an append that fails once and then succeeds writes the line once, after exactly two tries', () => {
    const written: string[] = [];
    let tries = 0;
    const flaky: LogFiles = {
      size: () => undefined,
      append: (file, text) => {
        tries += 1;
        if (tries === 1) {
          throw new Error('sharing violation');
        }
        written.push(`${file} ${text}`);
      },
      rename: () => undefined,
    };
    helperLogLine('/s/h.log', flaky, () => 0)('x');
    deepStrictEqual(
      [tries, written],
      [2, ['/s/h.log 1970-01-01T00:00:00.000Z x\n']],
    );
  });

  it('#3452: an append that keeps failing is dropped after exactly two tries, without a throw', () => {
    let tried = 0;
    const failing: LogFiles = {
      size: () => undefined,
      append: () => {
        tried += 1;
        throw new Error('disk full');
      },
      rename: () => undefined,
    };
    helperLogLine('/s/h.log', failing, () => 0)('x');
    deepStrictEqual(tried, 2);
  });

  it('#3440: on the host, a missing file has no size, an append creates it, and a rename moves it', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'helper-log-'));
    try {
      const file = path.join(folder, 'h.log');
      const before = NODE_LOG_FILES.size(file);
      NODE_LOG_FILES.append(file, 'one\n');
      const after = NODE_LOG_FILES.size(file);
      NODE_LOG_FILES.rename(file, `${file}.1`);
      deepStrictEqual(
        [before, after, existsSync(file), readFileSync(`${file}.1`, 'utf8')],
        [undefined, 4, false, 'one\n'],
      );
    } finally {
      rmSync(folder, {recursive: true, force: true});
    }
  });
});
