import {deepStrictEqual} from 'node:assert';
import {
  logLinesSince,
  silentStateOf,
  type SilentStateReads,
} from '../tests/acceptance/windows/agent-silence.ts';

/** The time a log line's leading stamp names. */
function stampTime(line: string): number {
  return new Date(line.slice(0, 23)).getTime();
}

/** The reads a silent-state sentence is told from, with `over` replacing its parts. */
function reads(over: Partial<SilentStateReads>): SilentStateReads {
  return {
    name: 'local',
    last: {event: 'done', time: 9000},
    window: {
      source: 'page',
      title: '[]',
      rememberedGone: false,
      pages: undefined,
      others: undefined,
    },
    processes: [{processId: 1234, live: true}],
    mainLog: 'one | two',
    exthostLog: 'three',
    now: 21000,
    ...over,
  };
}

describe('the state of a window whose agent stopped accepting (card #3734)', () => {
  it('logLinesSince keeps the lines from the given time on, an untimed line going with the entry above it', () => {
    const text = [
      '2026-12-01 09:59:59.999 [info] before',
      '2026-12-01 10:00:00.000 [info] at',
      '2026-12-01 10:00:00.001 [info] after',
      'a line without a time',
    ].join('\n');
    const since = stampTime('2026-12-01 10:00:00.000 [info] at');
    deepStrictEqual(logLinesSince(text, since), [
      '2026-12-01 10:00:00.000 [info] at',
      '2026-12-01 10:00:00.001 [info] after',
      'a line without a time',
    ]);
  });

  it('an untimed line goes with the entry above it, before and after the given time', () => {
    const text = [
      '2026-12-01 09:59:58.000 [error] Error: activation failed',
      '    at Object.activate (/opt/extension.js:1:1)',
      '    at Object.onResolve (/opt/extension.js:2:1)',
      '2026-12-01 10:00:01.000 [error] Error: second failure',
      '    at Object.activate (/opt/extension.js:1:1)',
      '    at Object.onResolve (/opt/extension.js:2:1)',
    ].join('\n');
    const since = stampTime('2026-12-01 10:00:00.000 [info] at');
    deepStrictEqual(logLinesSince(text, since), [
      '2026-12-01 10:00:01.000 [error] Error: second failure',
      '    at Object.activate (/opt/extension.js:1:1)',
      '    at Object.onResolve (/opt/extension.js:2:1)',
    ]);
  });

  it('logLinesSince keeps a line whose time does not carry milliseconds, and what an empty text gives', () => {
    const text =
      '2026-12-01 10:00:00 [info] no milliseconds\n2026-12-01 10:00:01.002 [info] kept';
    deepStrictEqual(
      [logLinesSince(text, 0), logLinesSince('', 0)],
      [
        [
          '2026-12-01 10:00:00 [info] no milliseconds',
          '2026-12-01 10:00:01.002 [info] kept',
        ],
        [''],
      ],
    );
  });

  it('the sentence names the window, its last event, its page, its extension host and each log tail', () => {
    deepStrictEqual(
      silentStateOf(reads({})),
      'window local: its last event was done 12 s ago; its page "[]" is listed; its extension host 1234 runs; the main-process log since the last event: one | two; the extension-host log since the last event: three',
    );
  });

  it('every recorded process is named, each live or gone', () => {
    deepStrictEqual(
      silentStateOf(
        reads({
          processes: [
            {processId: 1111, live: false},
            {processId: 2222, live: true},
          ],
        }),
      ),
      'window local: its last event was done 12 s ago; its page "[]" is listed; its extension hosts: 1111 is gone, 2222 runs; the main-process log since the last event: one | two; the extension-host log since the last event: three',
    );
  });

  it('each part that cannot be read is told in its place', () => {
    deepStrictEqual(
      silentStateOf(
        reads({
          last: undefined,
          window: {
            source: 'none',
            title: undefined,
            rememberedGone: false,
            pages: undefined,
            others: undefined,
          },
          processes: undefined,
          mainLog: undefined,
          exthostLog: '',
        }),
      ),
      "window local: it recorded no agent event; the editor's list and the display could not be read; it recorded no extension host; the main-process log could not be read; the extension-host log has nothing since the last event",
    );
  });

  it('a remembered page that left the list and a gone extension host are each named', () => {
    deepStrictEqual(
      silentStateOf(
        reads({
          name: 'c7',
          last: {event: 'done', time: 0},
          window: {
            source: 'page',
            title: undefined,
            rememberedGone: true,
            pages: undefined,
            others: undefined,
          },
          processes: [{processId: 42, live: false}],
          mainLog: '',
          exthostLog: undefined,
          now: 1999,
        }),
      ),
      'window c7: its last event was done 2 s ago; its remembered page is no longer listed; its extension host 42 is gone; the main-process log has nothing since the last event; the extension-host log could not be read',
    );
  });

  it('a page nothing remembered is told with the list it sits in', () => {
    deepStrictEqual(
      silentStateOf(
        reads({
          name: 'c7',
          last: {event: 'done', time: 0},
          window: {
            source: 'page',
            title: undefined,
            rememberedGone: false,
            pages: 5,
            others: undefined,
          },
          mainLog: 'x',
          exthostLog: 'y',
          now: 0,
        }),
      ),
      'window c7: its last event was done 0 s ago; its page is not remembered; the editor lists 5 pages; its extension host 1234 runs; the main-process log since the last event: x; the extension-host log since the last event: y',
    );
  });

  it('the display is told from when the editor lists no pages of its own', () => {
    deepStrictEqual(
      [
        silentStateOf(
          reads({
            window: {
              source: 'display',
              title: 'c7 - VSCodium - Insiders',
              rememberedGone: false,
              pages: undefined,
              others: undefined,
            },
          }),
        ),
        silentStateOf(
          reads({
            window: {
              source: 'display',
              title: undefined,
              rememberedGone: false,
              pages: undefined,
              others: '502 (no name, managed)',
            },
          }),
        ),
      ],
      [
        'window local: its last event was done 12 s ago; the display lists its window titled "c7 - VSCodium - Insiders"; its extension host 1234 runs; the main-process log since the last event: one | two; the extension-host log since the last event: three',
        "window local: its last event was done 12 s ago; the display lists no window of its name; the display's windows: 502 (no name, managed); its extension host 1234 runs; the main-process log since the last event: one | two; the extension-host log since the last event: three",
      ],
    );
  });
});
