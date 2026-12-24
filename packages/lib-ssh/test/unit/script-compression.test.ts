import {deepStrictEqual} from 'node:assert';
import {spawnSync} from 'node:child_process';
import {gunzipSync} from 'node:zlib';
import {FakeClock} from 'lib-helper/testing/fake-clock';
import {
  commandsFor,
  decodingOf,
  type ShellRun,
  ShellRuns,
} from '../../src/connection-server/shell-runs.ts';
import {
  compressedLines,
  DECODED_SCRIPT_WORD,
  decodingCommand,
  SCRIPT_VARIABLE,
} from '../../src/connection-server/script-compression.ts';

const COMPRESSED: ShellRun = {
  script: 'echo hello\n',
  environment: {},
  inputBase64: null,
  deadlineMilliseconds: 1000,
  compressed: true,
};

/** A script with what a plain `sh -c` word has to carry: quotes, expansions, backslashes, blank lines and non-ASCII. */
const AWKWARD =
  "echo 'it'\\''s' \"$HOME\" `date` $(id) \\\n\n\n  # a line\nprintf '%s' héllo ✓\n\n";

/** What a real `sh` prints for `commands` after `before` ran; the output as text. */
function shOutput(commands: string): string {
  return spawnSync('/bin/sh', [], {input: commands}).stdout.toString();
}

describe('a script sent compressed (card #6010)', () => {
  describe('the text', () => {
    it('is the gzip of the script, as base64 lines', () => {
      deepStrictEqual(
        gunzipSync(
          Buffer.from(compressedLines(AWKWARD).join(''), 'base64'),
        ).toString('utf8'),
        AWKWARD,
      );
    });

    it('is the same lines every time, with no name and no time in the gzip header', () => {
      const header = Buffer.from(compressedLines(AWKWARD).join(''), 'base64')
        .subarray(0, 10)
        .toString('hex');
      deepStrictEqual(
        [
          compressedLines(AWKWARD).join('') ===
            compressedLines(AWKWARD).join(''),
          header,
        ],
        [true, '1f8b0800000000000203'],
      );
    });

    it('has no line a terminal would cut: the command is lines of at most 120 characters', () => {
      deepStrictEqual(
        Math.max(
          ...decodingCommand(AWKWARD.repeat(200))
            .split('\n')
            .map(line => line.length),
        ) <= 120,
        true,
      );
    });
  });

  describe('the decoding in a real sh', () => {
    it('gives the script back as the word sh -c receives, with its line breaks, quotes and non-ASCII', () => {
      deepStrictEqual(
        shOutput(
          `${decodingCommand(AWKWARD)}\nprintf '%s' ${DECODED_SCRIPT_WORD}\n`,
        ),
        AWKWARD,
      );
    });

    it('runs the script: its output, its exit status and its environment', () => {
      const run: ShellRun = {
        ...COMPRESSED,
        script: 'echo "$GREETING"; exit 3',
        environment: {GREETING: "it's"},
      };
      deepStrictEqual(shOutput(commandsFor('m1', run)).split('\n'), [
        'm1:start',
        "it's",
        'm1:end 3',
        '',
      ]);
    });

    it('gives the script its input on standard input', () => {
      const run: ShellRun = {
        ...COMPRESSED,
        script: 'cat',
        inputBase64: Buffer.from('from the input').toString('base64'),
      };
      deepStrictEqual(shOutput(commandsFor('m2', run)).split('\n'), [
        'm2:start',
        'from the inputm2:end 0',
        '',
      ]);
    });

    it('leaves no variable of its own in the session once the run has ended', () => {
      deepStrictEqual(
        shOutput(
          `${commandsFor('m3', COMPRESSED)}printf '[%s]' "\${${SCRIPT_VARIABLE}-gone}"\n`,
        ).split('\n')[3],
        '[gone]',
      );
    });
  });

  describe('the run', () => {
    it('is not compressed unless it is asked to be', () => {
      deepStrictEqual(decodingOf({...COMPRESSED, compressed: false}), '');
    });

    it('never compresses the release of a session lock, which runs no script', () => {
      deepStrictEqual(
        decodingOf({
          ...COMPRESSED,
          sessionLock: {path: '/tmp/x/host.lock', action: 'release'},
        }),
        '',
      );
    });

    it('compresses a run that takes the session lock', () => {
      deepStrictEqual(
        decodingOf({
          ...COMPRESSED,
          sessionLock: {path: '/tmp/x/host.lock', action: 'open'},
        }) === decodingCommand(COMPRESSED.script),
        true,
      );
    });

    it('is written to a session of PowerShell as it is: that session has its own commands', () => {
      const written: string[] = [];
      const runs = new ShellRuns({
        write: text => written.push(text),
        scheduler: new FakeClock().scheduler(),
        interpreter: 'powershell',
        newMarker: () => 'p1',
        onWedged: () => undefined,
      });
      void runs.execute(COMPRESSED, () => undefined);
      deepStrictEqual(
        written.some(text => text.includes(SCRIPT_VARIABLE)),
        false,
      );
    });
  });

  describe('the lines the terminal echoes back', () => {
    function lines(echoed: string[]): string[] {
      const heard: string[] = [];
      const runs = new ShellRuns({
        write: () => undefined,
        scheduler: new FakeClock().scheduler(),
        interpreter: 'posixShell',
        newMarker: () => 'm1',
        onWedged: () => undefined,
      });
      void runs.execute(COMPRESSED, line => heard.push(line));
      for (const line of ['m1:start', ...echoed, 'hello', 'm1:end 0']) {
        runs.hear(line);
      }
      return heard;
    }

    it('are not the script’s output: the compressed text does not reach the log', () => {
      deepStrictEqual(
        lines(
          decodingOf(COMPRESSED)
            .split('\n')
            .map(line => `${line}\r`),
        ),
        ['hello'],
      );
    });

    it('are not dropped when they are not the command’s lines: what the script prints stays', () => {
      deepStrictEqual(lines(['an echo of another kind']), [
        'an echo of another kind',
        'hello',
      ]);
    });
  });
});
