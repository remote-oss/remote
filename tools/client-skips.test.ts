import {deepStrictEqual} from 'node:assert';
import {
  NO_DISPLAY,
  NO_FDPASS,
  NO_LOCAL_SERVER,
  skipOnWindows,
  skipWhereNoDisplay,
  skipWhereNoLocalServer,
  usesLocalServer,
} from '../tests/acceptance/windows/client-skips.ts';

/** What `run` did with a context: whether it skipped the row, and the lines it printed. */
function outcomeOf(run: (context: {skip(): never}) => void): {
  skipped: boolean;
  printed: string[];
} {
  const printed: string[] = [];
  const print = console.log;
  console.log = (line: string) => {
    printed.push(line);
  };
  try {
    run({
      skip: (): never => {
        throw new Error('skipped');
      },
    });
    return {skipped: false, printed};
  } catch {
    return {skipped: true, printed};
  } finally {
    console.log = print;
  }
}

describe('the skips of rows a client cannot run (#5197)', () => {
  it('#3943: the extension uses the local connection server everywhere but on Windows', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => usesLocalServer(platform)),
      [true, true, false],
    );
  });

  it('#3943: a row about the local connection server skips on Windows alone, printing the limitation', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        outcomeOf(context => {
          skipWhereNoLocalServer(context, platform);
        }),
      ),
      [
        {skipped: false, printed: []},
        {skipped: false, printed: []},
        {skipped: true, printed: [`skipped: ${NO_LOCAL_SERVER}`]},
      ],
    );
  });

  it('#5197: a row skips on Windows alone with the reason it is given', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        outcomeOf(context => {
          skipOnWindows(context, NO_FDPASS, platform);
        }),
      ),
      [
        {skipped: false, printed: []},
        {skipped: false, printed: []},
        {skipped: true, printed: [`skipped: ${NO_FDPASS}`]},
      ],
    );
  });

  it('#5197: a row that needs an X server skips where DISPLAY is unset or empty, and runs where it names a display', () => {
    deepStrictEqual(
      [{}, {DISPLAY: ''}, {DISPLAY: ':99'}].map(environment =>
        outcomeOf(context => {
          skipWhereNoDisplay(context, environment);
        }),
      ),
      [
        {skipped: true, printed: [`skipped: ${NO_DISPLAY}`]},
        {skipped: true, printed: [`skipped: ${NO_DISPLAY}`]},
        {skipped: false, printed: []},
      ],
    );
  });
});
