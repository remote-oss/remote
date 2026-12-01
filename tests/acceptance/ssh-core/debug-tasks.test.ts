import {deepStrictEqual} from 'node:assert';
import {
  closeWindow,
  inWindow,
  onHost,
  openWindow,
  rendererLines,
  waitFor,
} from '../windows/harness.ts';
import {explainedFailure, settledSection} from '../windows/connect-failure.ts';
import {
  dialogOf,
  notificationCentre,
  notifications,
  pageText,
  quickPickOf,
} from '../windows/renderer.ts';

/** How long each read of the explanation of a failed start may take, in milliseconds: a hung window must not hold it. */
const NOTE_MILLISECONDS = 20_000;

/** How many of the last lines of the window's renderer log the explanation keeps. */
const RENDERER_LINES = 60;

/** The longest page text the explanation keeps. */
const PAGE_TEXT_LIMIT = 4000;

/** Reads `read`, or fails after {@link NOTE_MILLISECONDS}. */
async function within(read: () => Promise<string>): Promise<string> {
  return Promise.race([
    read(),
    new Promise<string>((never, reject) => {
      setTimeout(() => {
        reject(new Error(`no answer in ${String(NOTE_MILLISECONDS / 1000)} s`));
      }, NOTE_MILLISECONDS);
    }),
  ]);
}

/**
 * What the window and the remote extension host say of a debug session that did not start, for the message of a red:
 * the page's text, a dialog, a pick and the notifications the window shows, and the lines of the host's debugger logs.
 */
async function debugStartNotes(name: string): Promise<string> {
  return (
    await Promise.all([
      settledSection("the window's page text", () =>
        within(async () => (await pageText(name)).slice(0, PAGE_TEXT_LIMIT)),
      ),
      settledSection('the dialog', () =>
        within(async () => JSON.stringify(await dialogOf(name))),
      ),
      settledSection('the quick pick', () =>
        within(async () => JSON.stringify(await quickPickOf(name))),
      ),
      settledSection('the notifications', () =>
        within(async () => JSON.stringify(await notifications(name))),
      ),
      settledSection('the notification centre', () =>
        within(async () => JSON.stringify(await notificationCentre(name))),
      ),
      settledSection("the last lines of the window's renderer log", () =>
        within(() =>
          Promise.resolve(
            rendererLines(name)
              .slice(-RENDERER_LINES)
              .map(line => line.slice(0, 240))
              .join('\n'),
          ),
        ),
      ),
      settledSection(
        "the lines of the host's remote agent, extension host and debugger logs",
        () =>
          within(() =>
            onHost(
              'sh',
              '-c',
              'find /home /root \\( -name remoteagent.log -o -name remoteexthost.log -o -ipath \'*js-debug*\' -name \'*.log\' \\) -exec ls -t {} + 2>/dev/null | head -6 | while IFS= read -r file; do echo "== $file"; tail -n 60 "$file" | cut -c1-240; done',
            ),
          ),
      ),
    ])
  ).join('\n');
}

/** The shell reading how many remote extension host logs the host has, and whether the newest has started its extensions. */
const HOST_LOGS_COMMAND =
  'find /home /root -name remoteexthost.log 2>/dev/null | grep -c .; newest=$(find /home /root -name remoteexthost.log -exec ls -t {} + 2>/dev/null | head -1); grep -c \'Eager extensions activated\' "$newest" 2>/dev/null; true';

/** How many remote extension host logs the host has, and whether the newest has started its extensions. */
async function remoteHostLogs(): Promise<{count: number; started: boolean}> {
  const [count, started] = (await onHost('sh', '-c', HOST_LOGS_COMMAND))
    .trim()
    .split('\n')
    .map(Number);
  return {count: count ?? 0, started: (started ?? 0) > 0};
}

/** Writes `text` to `path` on the host, making the folder first. */
async function writeOnHost(path: string, text: string): Promise<void> {
  await onHost(
    'sh',
    '-c',
    `mkdir -p "$(dirname '${path}')" && cat > '${path}' <<'EOF'\n${text}\nEOF`,
  );
}

describe('debugging in an SSH window (card coverage-80)', function () {
  this.timeout(300_000);

  it('F-2508 AC-12 (c80-debug): a node launch configuration runs the program on the host, stops at the debugger statement and prints in the Debug Console', async () => {
    const root = '/home/harness/c80-debug';
    const host = (await onHost('hostname')).trim();
    await writeOnHost(
      `${root}/app.js`,
      `console.log('c80-printed-on-' + require('os').hostname());\ndebugger;\nsetTimeout(() => undefined, 60000);`,
    );
    await writeOnHost(
      `${root}/.vscode/launch.json`,
      JSON.stringify({
        version: '0.2.0',
        configurations: [
          {
            type: 'node',
            request: 'launch',
            name: 'Run app',
            program: '${workspaceFolder}/app.js',
          },
        ],
      }),
    );
    const hostsBefore = (await remoteHostLogs()).count;
    await openWindow('harness', 'c80-debug');
    const configurationSeen = {snippet: '', afterMilliseconds: -1};
    try {
      try {
        // Until the window has read the folder's launch.json, debug.start finds no configuration and asks which debugger to
        // use; the Run and Debug view names the configuration once it is read.
        // The debugger is the remote extension host's: a launch configuration read before that host has started its extensions
        // is dropped when they register, and debug.start then asks which debugger to use.
        await waitFor(
          "the window's remote extension host to have started its extensions",
          async () => {
            const logs = await remoteHostLogs();
            return logs.count > hostsBefore && logs.started;
          },
          60_000,
        );
        const opened = Date.now();
        await inWindow('c80-debug', 'workbench.view.debug');
        await waitFor(
          'the launch configuration to be loaded',
          async () => {
            const page = await pageText('c80-debug');
            const position = page.indexOf('Run app');
            if (position >= 0 && configurationSeen.snippet === '') {
              configurationSeen.snippet = page.slice(
                Math.max(0, position - 60),
                position + 80,
              );
            }
            return position >= 0;
          },
          60_000,
        );
        configurationSeen.afterMilliseconds = Date.now() - opened;
        const clicked = Date.now();
        await inWindow('c80-debug', 'workbench.action.debug.start');
        const started = Date.now();
        await waitFor(
          'the program to stop and print',
          async () => {
            const text = await pageText('c80-debug');
            return (
              text.includes(`c80-printed-on-${host}`) &&
              text.includes('debugging paused')
            );
          },
          90_000,
        );
        console.log(
          `F-2508 AC-12: debug.start finished ${String(started - clicked)} ms after the click, and the program stopped and printed ${String(Date.now() - clicked)} ms after it`,
        );
      } catch (caught) {
        throw await explainedFailure(
          caught,
          async () =>
            `the page showed "Run app" ${String(configurationSeen.afterMilliseconds)} ms after the Run and Debug view was opened, around: ${JSON.stringify(configurationSeen.snippet)}\n${await debugStartNotes('c80-debug')}`,
        );
      }
      const text = await pageText('c80-debug');
      deepStrictEqual(
        [
          text.includes(`c80-printed-on-${host}`),
          text.includes('debugging paused'),
          text.includes('app.js:2'),
        ],
        [true, true, true],
      );
    } finally {
      await inWindow('c80-debug', 'workbench.action.debug.stop').catch(
        () => undefined,
      );
      await closeWindow('c80-debug').catch(() => undefined);
    }
  });
});
