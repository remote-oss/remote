import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import {
  closeWindow,
  inWindow,
  launchConfigurationsIn,
  onHost,
  openWindow,
  rendererLines,
  startDebuggingIn,
  userSettingsFile,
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

/** Reads `read`, or fails after `milliseconds`. */
async function within(
  read: () => Promise<string>,
  milliseconds = NOTE_MILLISECONDS,
): Promise<string> {
  return Promise.race([
    read(),
    new Promise<string>((never, reject) => {
      setTimeout(() => {
        reject(new Error(`no answer in ${String(milliseconds / 1000)} s`));
      }, milliseconds);
    }),
  ]);
}

/** The text of the user settings file, or a word for its absence. */
function userSettingsText(): string {
  try {
    return readFileSync(userSettingsFile(), 'utf8');
  } catch {
    return '(no settings file)';
  }
}

/**
 * What the window and the remote extension host say of a debug session that did not start, for the message of a red:
 * the page's text, a dialog, a pick and the notifications the window shows, and the lines of the host's debugger logs.
 */
async function debugStartNotes(
  name: string,
  settingsBefore: string,
): Promise<string> {
  const reads = (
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
  return [
    reads,
    await settledSection('the user settings before the connect', () =>
      Promise.resolve(settingsBefore),
    ),
    await settledSection('the user settings now', () =>
      Promise.resolve(userSettingsText()),
    ),
  ].join('\n');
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
    const settingsBefore = userSettingsText();
    await openWindow('harness', 'c80-debug');
    let debugStarted: boolean | undefined;
    const configurationSeen = {
      snippet: '',
      afterMilliseconds: -1,
      launchBefore: 'not read',
    };
    try {
      try {
        // The session is started by the configuration's name, as the Run and Debug view starts it when the user picks it.
        // The command that starts the selected configuration can, in the first second after a connect, find none selected
        // and ask which debugger to use, though the window holds the folder's launch configuration.
        const opened = Date.now();
        await inWindow('c80-debug', 'workbench.view.debug');
        await waitFor(
          'the Run and Debug view to show the launch configuration',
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
        configurationSeen.launchBefore = JSON.stringify(
          await launchConfigurationsIn('c80-debug'),
        );
        console.log(
          `F-2508 AC-12: the launch configurations the window holds just before the start: ${configurationSeen.launchBefore}`,
        );
        const clicked = Date.now();
        debugStarted = await startDebuggingIn('c80-debug', 0, 'Run app');
        const returned = Date.now();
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
          `F-2508 AC-12: the start by name returned ${String(returned - clicked)} ms after the click, and the program stopped and printed ${String(Date.now() - clicked)} ms after it`,
        );
      } catch (caught) {
        throw await explainedFailure(
          caught,
          async () =>
            `the page showed "Run app" ${String(configurationSeen.afterMilliseconds)} ms after the Run and Debug view was opened, around: ${JSON.stringify(configurationSeen.snippet)}\nthe launch configurations the window held just before the start: ${configurationSeen.launchBefore}\n${await debugStartNotes('c80-debug', settingsBefore)}`,
        );
      }
      const text = await pageText('c80-debug');
      deepStrictEqual(
        [
          debugStarted,
          text.includes(`c80-printed-on-${host}`),
          text.includes('debugging paused'),
          text.includes('app.js:2'),
        ],
        [true, true, true, true],
      );
    } finally {
      await inWindow('c80-debug', 'workbench.action.debug.stop').catch(
        () => undefined,
      );
      await closeWindow('c80-debug').catch(() => undefined);
    }
  });
});
