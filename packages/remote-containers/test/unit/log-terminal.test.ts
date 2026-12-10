import {deepStrictEqual} from 'node:assert';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createLogger} from 'lib-log';
import {createActivationLog} from '../../src/logging/activation-log.ts';
import {
  createLogTerminal,
  type LogPseudoterminal,
  LOG_TERMINAL_NAME,
} from '../../src/logging/log-terminal.ts';

const START = Date.UTC(2026, 9, 2, 4, 43, 28, 609);

/** What the fake editor was asked: each terminal made, with what it wrote, and how often it was shown. */
interface Scene {
  made: Array<{
    name: string;
    pseudoterminal: LogPseudoterminal;
    written: string[];
    stopListening(): void;
  }>;
  shown: number;
  /** The argument of each `show`. */
  shows: Array<boolean | undefined>;
  options: unknown[];
}

/** Runs `body` over a log in a folder of its own, a logger over it, and a window that makes terminals as `scene` notes. */
async function inWindow(
  body: (window: {
    scene: Scene;
    write: (message: string) => void;
    reveal: (preserveFocus?: boolean) => void;
    log: ReturnType<typeof createActivationLog>;
  }) => void | Promise<void>,
): Promise<void> {
  const folder = mkdtempSync(path.join(tmpdir(), 'log-terminal-'));
  try {
    const log = createActivationLog(folder, START);
    let now = START;
    const logger = createLogger(log, {
      minimumLevel: () => 'info',
      clock: () => now,
    });
    const scene: Scene = {made: [], shown: 0, shows: [], options: []};
    const terminal = createLogTerminal(
      {
        createTerminal: options => {
          scene.options.push(Object.keys(options).sort());
          const written: string[] = [];
          const listening = options.pty.onDidWrite(text => {
            written.push(text);
          });
          scene.made.push({
            name: options.name,
            pseudoterminal: options.pty,
            written,
            stopListening: () => {
              listening.dispose();
            },
          });
          return {
            show: preserveFocus => {
              scene.shown += 1;
              scene.shows.push(preserveFocus);
            },
          };
        },
      },
      log,
    );
    await body({
      scene,
      write: message => {
        now += 10;
        logger.info(message);
      },
      reveal: terminal.reveal,
      log,
    });
  } finally {
    rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 20,
    });
  }
}

/** Waits until `written` holds `count` texts. */
async function waitForTexts(written: string[], count: number): Promise<void> {
  for (let tries = 0; tries < 500 && written.length < count; tries += 1) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

describe('the log terminal (card containers-186, F-0104 BR-1, BR-1a, AC-3)', () => {
  it('F-0104 BR-1, BR-1a, AC-3: the first reveal makes one terminal named Dev Containers with only a name and a pseudoterminal, no location, and shows it; a second reveal shows the same one', async () => {
    await inWindow(({scene, reveal}) => {
      reveal();
      reveal();
      deepStrictEqual(
        [
          scene.made.map(each => each.name),
          scene.options,
          scene.shown,
          LOG_TERMINAL_NAME,
        ],
        [['Dev Containers'], [['name', 'pty']], 2, 'Dev Containers'],
      );
    });
  });

  it('a reveal that keeps the focus makes the one terminal and shows it with preserveFocus true', async () => {
    await inWindow(({scene, reveal}) => {
      reveal(true);
      deepStrictEqual([scene.made.length, scene.shows], [1, [true]]);
    });
  });

  it('a reveal with no argument shows with preserveFocus false, and the next one that keeps the focus reuses that terminal and shows with it true', async () => {
    await inWindow(({scene, reveal}) => {
      reveal();
      reveal(true);
      deepStrictEqual([scene.made.length, scene.shows], [1, [false, true]]);
    });
  });

  it('F-0104 BR-1, AC-19, AC-27: opened, the terminal shows the activation’s lines from the first, each ending in a carriage return and a line feed, then each line as it is written', async () => {
    await inWindow(async ({scene, write, reveal}) => {
      write('one');
      write('two');
      reveal();
      scene.made[0]?.pseudoterminal.open();
      await waitForTexts(scene.made[0]?.written ?? [], 2);
      write('three');
      await waitForTexts(scene.made[0]?.written ?? [], 3);
      deepStrictEqual(scene.made[0]?.written, [
        '[10 ms] [info] one\r\n',
        '[20 ms] [info] two\r\n',
        '[30 ms] [info] three\r\n',
      ]);
    });
  });

  it('F-0104 BR-1: a line written while the file is being read shows once, after the lines the file held', async () => {
    await inWindow(async ({scene, write, reveal}) => {
      write('one');
      reveal();
      scene.made[0]?.pseudoterminal.open();
      write('two');
      await waitForTexts(scene.made[0]?.written ?? [], 2);
      deepStrictEqual(scene.made[0]?.written, [
        '[10 ms] [info] one\r\n',
        '[20 ms] [info] two\r\n',
      ]);
    });
  });

  it('F-0104 BR-1: a log with no line yet shows nothing, then the first line', async () => {
    await inWindow(async ({scene, write, reveal}) => {
      reveal();
      scene.made[0]?.pseudoterminal.open();
      write('late');
      await waitForTexts(scene.made[0]?.written ?? [], 1);
      deepStrictEqual(scene.made[0]?.written, ['[10 ms] [info] late\r\n']);
    });
  });

  it('F-0104 BR-1, AC-27: a terminal that was closed gets nothing more, and the next reveal makes a new one that replays from the start', async () => {
    await inWindow(async ({scene, write, reveal}) => {
      write('one');
      reveal();
      scene.made[0]?.pseudoterminal.open();
      await waitForTexts(scene.made[0]?.written ?? [], 1);
      scene.made[0]?.pseudoterminal.close();
      write('two');
      reveal();
      scene.made[1]?.pseudoterminal.open();
      await waitForTexts(scene.made[1]?.written ?? [], 2);
      deepStrictEqual(
        [scene.made.length, scene.made[0]?.written, scene.made[1]?.written],
        [
          2,
          ['[10 ms] [info] one\r\n'],
          ['[10 ms] [info] one\r\n', '[20 ms] [info] two\r\n'],
        ],
      );
    });
  });

  it('a terminal closed before it opened is closed without a listener to undo', async () => {
    await inWindow(({scene, reveal}) => {
      reveal();
      scene.made[0]?.pseudoterminal.close();
      reveal();
      deepStrictEqual(scene.made.length, 2);
    });
  });

  it('a listener of the pseudoterminal that stopped listening hears no more lines', async () => {
    await inWindow(async ({scene, write, reveal}) => {
      reveal();
      scene.made[0]?.pseudoterminal.open();
      write('heard');
      await waitForTexts(scene.made[0]?.written ?? [], 1);
      scene.made[0]?.stopListening();
      write('unheard');
      await new Promise(resolve => setTimeout(resolve, 20));
      deepStrictEqual(scene.made[0]?.written, ['[10 ms] [info] heard\r\n']);
    });
  });
});
