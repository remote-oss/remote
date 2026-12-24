import {deepStrictEqual, strictEqual} from 'node:assert';
import {readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {redact} from 'lib-log';
import {
  answerDialog,
  chooseQuickPickRow,
  dialogOf,
  editorGroups,
  notificationCentre,
  pressEscape,
  paletteRun,
  pressQuickPickBack,
  quickPickFacts,
  quickPickOf,
  waitForDialog,
} from '../windows/renderer.ts';
import {forbiddenShown} from '../windows/compose-forbidden.ts';
import {
  CONFIGURATION,
  chooseWorkspace,
  closeScreen,
  configurationOf,
  filesIn,
  fromEntry,
  pickShown,
  rowsOf,
  startCommand,
  takeFeatureScreen,
  withWindow,
  written,
} from '../windows/authoring-support.ts';
import {
  removeComposeContainers,
  withComposeString,
} from '../windows/compose-support.ts';
import {
  containersLog,
  containersLogSince,
  ownedState,
  reopenStarted,
  waitFor,
} from '../windows/harness.ts';

/** The wizard's command, as the Command Palette lists it: core shows a command-error dialog for a command picked there. */
const WIZARD_COMMAND =
  'Dev Containers: Add Dev Container Configuration Files...';

/** The generic dialog of a setup that fails (F-0410's). */
const GENERIC_DIALOG = 'An error occurred setting up the container.';

/** The placeholder of the service pick. */
const SERVICE_PLACEHOLDER = 'Select a service';

/** The placeholder of the chooser. */
const CHOOSER_PLACEHOLDER =
  'How would you like to create your container configuration?';

/** The compose file the template writes beside the configuration. */
const GENERATED = '.devcontainer/docker-compose.yml';

/** A compose file with the services `names`, each a keep-alive Alpine. */
function composeWith(...names: string[]): string {
  return `services:\n${names.map(name => `  ${name}:\n    image: alpine\n    command: sleep infinity\n`).join('')}`;
}

/** The log line of a Compose that failed its `config`: its own error follows, in the words of its version. */
const COMPOSE_FAILED = 'compose: Compose config ended with status 1:';

/**
 * The end of the log line that names the compose file `file` as holding a service without a name, as the log has it:
 * the logger masks a run of 32 or more word characters, which a CI run's folder name is, so the path is logged with
 * that folder as `[redacted]`.
 */
function namelessEnd(file: string): string {
  return redact(` ${file} has a service without a name`, []);
}

/** Replaces `from` with `becomes` in `file`, which must hold `from` exactly once. */
function replacedOnce(file: string, from: string, becomes: string): void {
  const parts = readFileSync(file, 'utf8').split(from);
  strictEqual(parts.length, 2, `${file} holds ${JSON.stringify(from)} once`);
  writeFileSync(file, parts.join(becomes));
}

/** The key line of the generated compose file's first service. */
function generatedKey(folder: string): string | undefined {
  return readFileSync(path.join(folder, GENERATED), 'utf8')
    .split('\n')
    .find(line => /^ {2}[^ #].*:\s*$/.test(line) || line === '  :');
}

describe('the wizard on an existing Compose file (card containers-145)', function () {
  this.timeout(600_000);

  it('F-0413 AC-3, F-0801 AC-21, F-0802 AC-32 (c145-two): two services give Select a service in file order, the first focused, with Back, and the pick is the service of both written files', async () => {
    const original = composeWith('web', 'db');
    await withWindow(
      'c145-two',
      {'docker-compose.yml': original},
      async (window, folder) => {
        await fromEntry(window, 'docker-compose.yml');
        await pickShown(window, SERVICE_PLACEHOLDER);
        const facts = await quickPickFacts(window);
        const rows = await rowsOf(window);
        await chooseQuickPickRow(window, 'db');
        await takeFeatureScreen(window);
        await written(path.join(folder, GENERATED));
        const configuration = await configurationOf(folder);
        deepStrictEqual(
          [
            facts?.title,
            facts?.titleButtons.map(button => button.startsWith('Back')),
            facts?.multiSelect,
            rows.map(([label, description, , focused]) => [
              label,
              description,
              focused,
            ]),
            configuration.dockerComposeFile,
            configuration.service,
            generatedKey(folder),
            readFileSync(path.join(folder, 'docker-compose.yml'), 'utf8'),
            filesIn(folder),
          ],
          [
            'Add Dev Container Configuration Files',
            [true],
            false,
            [
              ['web', '', true],
              ['db', '', false],
            ],
            ['../docker-compose.yml', 'docker-compose.yml'],
            'db',
            '  db:',
            original,
            [CONFIGURATION, GENERATED, 'docker-compose.yml'].sort(),
          ],
        );
      },
    );
  });

  it('F-0413 AC-50 (c5895-service-state): the service picked in the wizard is in no state key or value, only in the written devcontainer.json', async () => {
    const chosen = 'c5895-chosen';
    let service = '';
    await withWindow(
      'c5895-service-state',
      {'docker-compose.yml': composeWith('c5895-web', chosen)},
      async (window, folder) => {
        await fromEntry(window, 'docker-compose.yml');
        await pickShown(window, SERVICE_PLACEHOLDER);
        await chooseQuickPickRow(window, chosen);
        await takeFeatureScreen(window);
        await written(path.join(folder, GENERATED));
        service = String((await configurationOf(folder)).service);
      },
    );
    const state = Object.entries(ownedState());
    deepStrictEqual(
      {
        service,
        holding: state
          .filter(
            ([key, value]) => key.includes(chosen) || value.includes(chosen),
          )
          .map(([key]) => key),
      },
      {service: chosen, holding: []},
    );
  });

  it('F-0413 AC-54, F-0801 AC-11, AC-21, AC-33 (c145-solo): one service in compose.yaml gives no service pick, the Features pick next, and the file first in dockerComposeFile', async () => {
    await withWindow(
      'c145-solo',
      {'compose.yaml': composeWith('app')},
      async (window, folder) => {
        await fromEntry(window, 'compose.yaml');
        await takeFeatureScreen(window);
        await written(path.join(folder, GENERATED));
        const configuration = await configurationOf(folder);
        deepStrictEqual(
          [
            configuration.name,
            configuration.dockerComposeFile,
            configuration.service,
            configuration.workspaceFolder,
            generatedKey(folder),
          ],
          [
            'Existing Docker Compose (Extend)',
            ['../compose.yaml', 'docker-compose.yml'],
            'app',
            '/workspaces/${localWorkspaceFolderBasename}',
            '  app:',
          ],
        );
      },
    );
  });

  it('F-0413 AC-4 (c145-list): a services list offers its indices', async () => {
    await withWindow(
      'c145-list',
      {'docker-compose.yml': 'services:\n  - a\n  - b\n'},
      async window => {
        await fromEntry(window, 'docker-compose.yml');
        await pickShown(window, SERVICE_PLACEHOLDER);
        const labels = (await rowsOf(window)).map(([label]) => label);
        await closeScreen(window);
        deepStrictEqual(labels, ['0', '1']);
      },
    );
  });

  it('F-0413 AC-4 (c145-none): no service gives no pick, "service": "" and the nameless placeholder in the generated file', async () => {
    await withWindow(
      'c145-none',
      {'docker-compose.yml': 'services: {}\n'},
      async (window, folder) => {
        await fromEntry(window, 'docker-compose.yml');
        await takeFeatureScreen(window);
        await written(path.join(folder, GENERATED));
        const configuration = await configurationOf(folder);
        deepStrictEqual(
          [configuration.service, generatedKey(folder)],
          ['', '  :'],
        );
      },
    );
  });

  it('F-0413 AC-27 (c5920-unnamed-service): the zero-service configuration of the wizard fails Reopen with the generic dialog and a log-only parse error naming the generated file, and naming the service ends that error', async () => {
    try {
      await withWindow(
        'c5920-unnamed-service',
        {'docker-compose.yml': 'services: {}\n'},
        async (window, folder) => {
          await fromEntry(window, 'docker-compose.yml');
          await takeFeatureScreen(window);
          await written(path.join(folder, GENERATED));
          const firstMark = containersLog().length;
          await reopenStarted(window);
          const first = await waitForDialog(window, 90_000);
          const firstLines = containersLogSince(firstMark);
          await answerDialog(window, 'Edit devcontainer.json Locally');
          await waitFor(
            `window ${window} to be local with its two editor groups`,
            async () => (await editorGroups(window)).length === 2,
            30_000,
          );
          replacedOnce(
            path.join(folder, GENERATED),
            '\n  :\n',
            '\n  c5920-named:\n',
          );
          replacedOnce(
            path.join(folder, '.devcontainer', 'devcontainer.json'),
            '"service": ""',
            '"service": "c5920-named"',
          );
          const secondMark = containersLog().length;
          await reopenStarted(window);
          const second = await waitForDialog(window, 90_000).catch(
            () => undefined,
          );
          const secondLines = containersLogSince(secondMark);
          if (second !== undefined) {
            await pressEscape(window);
          }
          deepStrictEqual(
            {
              text: [first.message, first.details]
                .filter(line => line !== '')
                .join(' | '),
              namingLines: firstLines.filter(line =>
                line.endsWith(namelessEnd(path.join(folder, GENERATED))),
              ).length,
              composeFailures: firstLines.filter(line =>
                line.startsWith(COMPOSE_FAILED),
              ).length,
              invalidFile: firstLines.some(line =>
                line.includes('Invalid docker-compose file'),
              ),
              afterNaming: secondLines.filter(line =>
                line.includes('has a service without a name'),
              ),
              forbidden:
                (await forbiddenShown(window, firstMark, first)) ||
                (second !== undefined &&
                  (await forbiddenShown(window, secondMark, second))),
            },
            {
              text: GENERIC_DIALOG,
              namingLines: 1,
              composeFailures: 1,
              invalidFile: false,
              afterNaming: [],
              forbidden: false,
            },
          );
        },
      );
    } finally {
      await removeComposeContainers();
    }
  });

  it('F-0413 AC-13 (c5894-wizard-yaml): a compose file with a YAML error picked in the wizard gives core’s command-error dialog with the YAML diagnostic and one OK, leaving the wizard’s quick input open, and nothing is written', async () => {
    await withWindow(
      'c5894-wizard-yaml',
      {'docker-compose.yml': 'services: [unclosed\n'},
      async (window, folder) => {
        const mark = containersLog().length;
        await fromEntry(window, 'docker-compose.yml', picked =>
          paletteRun(picked, WIZARD_COMMAND),
        );
        const dialog = await waitForDialog(window, 60_000);
        const underDialog = (await quickPickOf(window))?.placeholder;
        await answerDialog(window, 'OK');
        await new Promise(resolve => setTimeout(resolve, 3000));
        const afterOk = (await quickPickOf(window))?.placeholder;
        deepStrictEqual(
          {
            message: dialog.message,
            quickInput: {underDialog, afterOk},
            buttons: dialog.buttons,
            detail: {
              given: dialog.details !== '',
              composeString: withComposeString(dialog.details),
            },
            files: filesIn(folder),
            forbidden: await forbiddenShown(window, mark, dialog),
          },
          {
            message: `Command '${WIZARD_COMMAND}' resulted in an error`,
            quickInput: {
              underDialog: CHOOSER_PLACEHOLDER,
              afterOk: CHOOSER_PLACEHOLDER,
            },
            buttons: ['OK'],
            detail: {given: true, composeString: false},
            files: ['docker-compose.yml'],
            forbidden: false,
          },
          JSON.stringify(dialog),
        );
      },
    );
  });

  it('F-0413 AC-61 (c145-back): Back on the service pick shows the chooser again with its rows, and nothing is written', async () => {
    await withWindow(
      'c145-back',
      {'docker-compose.yml': composeWith('web', 'db')},
      async (window, folder) => {
        await fromEntry(window, 'docker-compose.yml');
        await pickShown(window, SERVICE_PLACEHOLDER);
        await pressQuickPickBack(window);
        await pickShown(window, CHOOSER_PLACEHOLDER);
        const labels = (await rowsOf(window)).map(([label]) => label);
        await closeScreen(window);
        deepStrictEqual(
          [labels, filesIn(folder)],
          [
            [
              'From a predefined container configuration template...',
              "From 'docker-compose.yml'",
              'Learn More',
            ],
            ['docker-compose.yml'],
          ],
        );
      },
    );
  });

  it('F-0413 AC-26 (c145-escape): Escape on the service pick ends the wizard silently, with nothing written', async () => {
    await withWindow(
      'c145-escape',
      {'docker-compose.yml': composeWith('web', 'db')},
      async (window, folder) => {
        await fromEntry(window, 'docker-compose.yml');
        await pickShown(window, SERVICE_PLACEHOLDER);
        await pressEscape(window);
        await new Promise(resolve => setTimeout(resolve, 3000));
        deepStrictEqual(
          [
            await quickPickOf(window),
            await dialogOf(window),
            (await notificationCentre(window)).length,
            filesIn(folder),
          ],
          [undefined, undefined, 0, ['docker-compose.yml']],
        );
      },
    );
  });

  it('F-0801 AC-32, F-0802 AC-23, AC-36 (c145-families): the chooser lists the Dockerfile family, then the Compose family, each by character code, with the detail naming the file', async () => {
    await withWindow(
      'c145-families',
      {
        DOCKERFILE: 'FROM alpine\n',
        'Dockerfile.dev': 'FROM alpine\n',
        'compose.yml': composeWith('app'),
        'docker-compose.override.yml': composeWith('app'),
        'compose.json': '{}',
        Containerfile: 'FROM alpine\n',
      },
      async window => {
        await startCommand(window);
        await chooseWorkspace(window);
        await pickShown(window, CHOOSER_PLACEHOLDER);
        const rows = await rowsOf(window);
        await closeScreen(window);
        deepStrictEqual(
          rows.map(([label, , detail]) => [label, detail]),
          [
            [
              'From a predefined container configuration template...',
              'Use a base configuration from the container template registry',
            ],
            [
              "From 'DOCKERFILE'",
              "Refer to the existing 'DOCKERFILE' in the container configuration",
            ],
            [
              "From 'Dockerfile.dev'",
              "Refer to the existing 'Dockerfile.dev' in the container configuration",
            ],
            [
              "From 'compose.yml'",
              "Refer to the existing 'compose.yml' in the container configuration",
            ],
            [
              "From 'docker-compose.override.yml'",
              "Refer to the existing 'docker-compose.override.yml' in the container configuration",
            ],
            ['Learn More', ''],
          ],
        );
      },
    );
  });
});
