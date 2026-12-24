import {deepStrictEqual} from 'node:assert';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {localChannel} from 'lib-host/testing/local-channel';
import {
  RecordingChannel,
  type ScriptEnding,
} from 'lib-host/testing/recording-channel';
import {
  dockerHelperText,
  dockerOnPath,
  readDockerFile,
  setDockerCredentials,
} from '../../src/personalization/docker-credentials.ts';
import {endingChannel} from './ending-channel.fixture.ts';
import {describeHostScriptRuns} from '../../../../tools/platform-scope.ts';

const NEVER = new AbortController().signal;
const VALUE = 'dev-containers-3526aaa4-84e7-483c-9907-b150715f1e47';
const OTHER = 'dev-containers-0c0f6bd1-2f4a-4b0e-a1a5-3d5ddc4d8f10';
const FILES = {
  nodePath: '/home/dev/.server/node',
  clientPath: '/home/dev/.server/relay-ipc.js',
};

/** A channel whose scripts end one after the other as `answers` say: their lines and ending. */
function scripted(
  answers: ReadonlyArray<{lines?: string[]; ending: ScriptEnding}>,
): RecordingChannel {
  return new RecordingChannel({
    identity: 'c1',
    platformHint: 'linux',
    scripts: answers.map(answer => ({
      interpreter: 'posixShell' as const,
      matches: () => true,
      lines: answer.lines ?? [],
      ending: answer.ending,
    })),
  });
}

/** The scripts a channel ran, with their input and environment. */
function ranBy(channel: RecordingChannel) {
  return channel.calls.flatMap(call =>
    call.operation === 'runScript' ? [call.request] : [],
  );
}

const EXIT_0: ScriptEnding = {kind: 'exit', status: 0};

/** Runs the step with the scripted channels and the fixed value. */
function stepOf(user: RecordingChannel, root: RecordingChannel) {
  return setDockerCredentials(
    {userChannel: user, rootChannel: root, value: VALUE, ...FILES},
    NEVER,
  );
}

describe('the Docker credential helper of a connection (F-1005, card #5712)', () => {
  it('F-1005 AC-4 and AC-5: the container has a docker when the remote user’s shell finds one by `command -v`, whatever it does, and has none when it does not', async () => {
    const found = endingChannel(EXIT_0);
    const missing = endingChannel({kind: 'exit', status: 1});
    deepStrictEqual(
      [
        await dockerOnPath(found, NEVER),
        await dockerOnPath(missing, NEVER),
        ranBy(found).map(request => request.script),
      ],
      [
        {kind: 'done', value: true},
        {kind: 'done', value: false},
        ['command -v docker >/dev/null 2>&1'],
      ],
    );
  });

  it('F-1005 AC-4: a channel that cannot run the check fails with the reason', async () => {
    const channel = endingChannel({
      kind: 'fail',
      failure: {kind: 'channelClosed', detail: 'the exec broke'},
    });
    deepStrictEqual(await dockerOnPath(channel, NEVER), {
      kind: 'failed',
      detail: 'the exec broke',
    });
  });

  it('F-1005 POST-2: the helper runs the server’s node on the client with the subcommand, and a path with a quote is one word', () => {
    deepStrictEqual(
      [
        dockerHelperText(FILES),
        dockerHelperText({
          nodePath: "/home/d v/it's/node",
          clientPath: '/c.js',
        }).split('\n')[1],
      ],
      [
        `#!/bin/sh\nexec '/home/dev/.server/node' '/home/dev/.server/relay-ipc.js' docker-credential "$1"\n`,
        `exec '/home/d v/it'\\''s/node' '/c.js' docker-credential "$1"`,
      ],
    );
  });

  it('F-1005 BR-19: the helper is made before the file is written, as root, and the file as the remote user, with the text and path as the step’s input and environment', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {ending: EXIT_0},
      {ending: EXIT_0},
    ]);
    const root = scripted([{ending: EXIT_0}]);
    const outcome = await stepOf(user, root);
    const [helper] = ranBy(root);
    const written = ranBy(user)[2];
    deepStrictEqual(
      [
        outcome,
        helper?.environment,
        helper?.input,
        written?.environment,
        written?.input,
        ranBy(user).length,
      ],
      [
        {
          kind: 'done',
          value: {
            kind: 'set',
            helper: `/usr/local/bin/docker-credential-${VALUE}`,
            wroteFile: true,
          },
        },
        {REMOTE_OSS_HELPER: `/usr/local/bin/docker-credential-${VALUE}`},
        {kind: 'text', text: dockerHelperText(FILES)},
        {REMOTE_OSS_FILE: '/home/vscode/.docker/config.json'},
        {
          kind: 'text',
          text: `{\n\t"credsStore": "${VALUE}"\n}\n\n`,
        },
        3,
      ],
    );
  });

  it('F-1005 AC-6: a foreign credsStore ends the step before anything is made: no helper script runs and the file is not written', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {
        lines: [
          'file:present',
          Buffer.from('{"credsStore":"existing-fake"}').toString('base64'),
        ],
        ending: EXIT_0,
      },
    ]);
    const root = scripted([]);
    deepStrictEqual(
      [await stepOf(user, root), ranBy(root).length, ranBy(user).length],
      [{kind: 'done', value: {kind: 'kept'}}, 0, 2],
    );
  });

  it('F-1005 AC-32: JSON that is no object makes the helper and writes no file', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {
        lines: ['file:present', Buffer.from('[]').toString('base64')],
        ending: EXIT_0,
      },
    ]);
    const root = scripted([{ending: EXIT_0}]);
    deepStrictEqual(
      [await stepOf(user, root), ranBy(root).length, ranBy(user).length],
      [
        {
          kind: 'done',
          value: {
            kind: 'set',
            helper: `/usr/local/bin/docker-credential-${VALUE}`,
            wroteFile: false,
          },
        },
        1,
        2,
      ],
    );
  });

  it('F-1005 7.E7 and BR-19: a helper that can’t be made fails the step with what the shell said, and the file is not written', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {ending: EXIT_0},
    ]);
    const root = scripted([
      {
        lines: ['sh: cant create /usr/local/bin/x.part: Read-only file system'],
        ending: {kind: 'exit', status: 1},
      },
    ]);
    deepStrictEqual(
      [await stepOf(user, root), ranBy(user).length],
      [
        {
          kind: 'failed',
          detail:
            'the Docker credential helper was not made (exit 1: sh: cant create /usr/local/bin/x.part: Read-only file system)',
        },
        2,
      ],
    );
  });

  it('F-1005 7.E6: a file that can’t be written fails the step and the helper stays', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {ending: EXIT_0},
      {lines: ['mkdir: File exists'], ending: {kind: 'exit', status: 1}},
    ]);
    const root = scripted([{ending: EXIT_0}]);
    deepStrictEqual(
      [await stepOf(user, root), ranBy(root).length],
      [
        {
          kind: 'failed',
          detail:
            'the Docker configuration was not written (exit 1: mkdir: File exists)',
        },
        1,
      ],
    );
  });

  it('F-1005 7.E8: a home folder that is not read, or is not an absolute path, fails the step before anything is made', async () => {
    const results = [];
    for (const answer of [
      {lines: ['/home/vscode'], ending: {kind: 'exit', status: 2} as const},
      {lines: ['relative'], ending: EXIT_0},
      {lines: [], ending: EXIT_0},
    ]) {
      const root = scripted([]);
      results.push([
        await setDockerCredentials(
          {
            userChannel: scripted([answer]),
            rootChannel: root,
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
        ranBy(root).length,
      ]);
    }
    deepStrictEqual(
      results,
      [2, 'relative', '']
        .map(() => [
          {
            kind: 'failed',
            detail: "the remote user's home folder was not read (exit 0)",
          },
          0,
        ])
        .map((entry, index) =>
          index === 0
            ? [
                {
                  kind: 'failed',
                  detail: "the remote user's home folder was not read (exit 2)",
                },
                0,
              ]
            : entry,
        ),
    );
  });

  it('F-1005 7.E4: a configuration file that is not read fails the step before anything is made', async () => {
    const root = scripted([]);
    deepStrictEqual(
      [
        await setDockerCredentials(
          {
            userChannel: scripted([
              {lines: ['/home/vscode'], ending: EXIT_0},
              {ending: {kind: 'exit', status: 3}},
            ]),
            rootChannel: root,
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
        ranBy(root).length,
      ],
      [
        {
          kind: 'failed',
          detail:
            'the Docker configuration was not read: /home/vscode/.docker/config.json is not a file',
        },
        0,
      ],
    );
  });

  it('F-1005 7.E6 and 7.E7: a channel that fails at the home, the reading, the helper or the file is a failed step with its detail, and the helper stays when only the file fails', async () => {
    const gone: ScriptEnding = {
      kind: 'fail',
      failure: {kind: 'channelClosed', detail: 'gone'},
    };
    const home = {lines: ['/home/vscode'], ending: EXIT_0};
    const present = {lines: ['file:present', ''], ending: EXIT_0};
    const cases = [
      {user: [{ending: gone}], root: []},
      {user: [home, {ending: gone}], root: []},
      {user: [home, present], root: [{ending: gone}]},
      {user: [home, present, {ending: gone}], root: [{ending: EXIT_0}]},
    ];
    const results = [];
    for (const each of cases) {
      const root = scripted(each.root);
      results.push([
        await setDockerCredentials(
          {
            userChannel: scripted(each.user),
            rootChannel: root,
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
        ranBy(root).length,
      ]);
    }
    deepStrictEqual(results, [
      [{kind: 'failed', detail: 'gone'}, 0],
      [
        {
          kind: 'failed',
          detail: 'the Docker configuration was not read: gone',
        },
        0,
      ],
      [{kind: 'failed', detail: 'gone'}, 1],
      [{kind: 'failed', detail: 'gone'}, 1],
    ]);
  });

  it('F-1005 BR-12: a configuration file that is there and empty is read as 0 bytes, which an absent file is not', async () => {
    const user = scripted([
      {lines: ['/home/vscode'], ending: EXIT_0},
      {lines: ['file:present'], ending: EXIT_0},
      {ending: EXIT_0},
    ]);
    await setDockerCredentials(
      {
        userChannel: user,
        rootChannel: scripted([{ending: EXIT_0}]),
        value: VALUE,
        ...FILES,
      },
      NEVER,
    );
    deepStrictEqual(ranBy(user)[2]?.input, {
      kind: 'text',
      text: `{\n\t"credsStore": "${VALUE}"\n}\n`,
    });
  });

  it('F-1005 7.E4 and 7.E7: a reading that ends with another status, and a helper that fails without a word, are failed steps with their statuses alone', async () => {
    const home = {lines: ['/home/vscode'], ending: EXIT_0};
    const silent = scripted([{ending: {kind: 'exit', status: 1}}]);
    deepStrictEqual(
      [
        await setDockerCredentials(
          {
            userChannel: scripted([home, {ending: {kind: 'exit', status: 2}}]),
            rootChannel: scripted([]),
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
        await setDockerCredentials(
          {
            userChannel: scripted([home, {ending: EXIT_0}]),
            rootChannel: silent,
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
      ],
      [
        {
          kind: 'failed',
          detail:
            'the Docker configuration was not read: settings file not read (exit 2)',
        },
        {
          kind: 'failed',
          detail: 'the Docker credential helper was not made (exit 1)',
        },
      ],
    );
  });

  it('F-1005 7.E4: a reading that finds a marker where the file is, which only a marker given to the reading can, is a failed step before anything is made', async () => {
    const root = scripted([]);
    deepStrictEqual(
      [
        await setDockerCredentials(
          {
            userChannel: scripted([
              {lines: ['/home/vscode'], ending: EXIT_0},
              {lines: ['marker:present'], ending: EXIT_0},
            ]),
            rootChannel: root,
            value: VALUE,
            ...FILES,
          },
          NEVER,
        ),
        ranBy(root).length,
      ],
      [
        {
          kind: 'failed',
          detail:
            'the Docker configuration was not read: the reading found a marker, not the file',
        },
        0,
      ],
    );
  });

  it('F-1005 AC-19, AC-40: the file of the user’s home is read as text, and none when the home is not read, the file is not there or its reading fails', async () => {
    const home = {lines: ['/home/dev'], ending: EXIT_0};
    function present(text: string) {
      return {
        lines: ['file:present', Buffer.from(text).toString('base64')],
        ending: EXIT_0,
      };
    }
    deepStrictEqual(
      [
        await readDockerFile(
          scripted([home, present('{"credsStore": "desktop"}')]),
          NEVER,
        ),
        await readDockerFile(scripted([home, {ending: EXIT_0}]), NEVER),
        await readDockerFile(
          scripted([home, {ending: {kind: 'exit', status: 2}}]),
          NEVER,
        ),
        await readDockerFile(
          scripted([{ending: {kind: 'exit', status: 1}}]),
          NEVER,
        ),
      ],
      ['{"credsStore": "desktop"}', undefined, undefined, undefined],
    );
  });

  describeHostScriptRuns(
    'run by a real shell, in a folder standing for the container',
    () => {
      let folder = '';
      let home = '';
      let helpers = '';
      let previous: string | undefined;

      beforeEach(() => {
        folder = mkdtempSync(path.join(tmpdir(), 'docker-credentials-'));
        home = path.join(folder, 'home');
        helpers = path.join(folder, 'bin');
        mkdirSync(home);
        mkdirSync(helpers);
        previous = process.env.HOME;
        process.env.HOME = home;
      });

      afterEach(() => {
        if (previous === undefined) {
          delete process.env.HOME;
        } else {
          process.env.HOME = previous;
        }
        rmSync(folder, {recursive: true, force: true});
      });

      function channel() {
        return localChannel({identity: 'here', platform: 'linux'});
      }

      /** Runs the step in the scratch folder with `value`. */
      function connect(value = VALUE) {
        return setDockerCredentials(
          {
            userChannel: channel(),
            rootChannel: channel(),
            value,
            helperFolder: helpers,
            ...FILES,
          },
          NEVER,
        );
      }

      function configurationText(): string {
        return readFileSync(path.join(home, '.docker', 'config.json'), 'utf8');
      }

      function mode(file: string): string {
        return (statSync(file).mode & 0o777).toString(8);
      }

      it('F-1005 AC-1 and AC-46: with no file, the folder is 755, the file 644 with the 74-byte single-key text, and the helper 755 with the wrapper’s text', async () => {
        const outcome = await connect();
        const helper = path.join(helpers, `docker-credential-${VALUE}`);
        deepStrictEqual(
          [
            outcome.kind,
            configurationText(),
            Buffer.byteLength(configurationText()),
            mode(path.join(home, '.docker')),
            mode(path.join(home, '.docker', 'config.json')),
            mode(helper),
            readFileSync(helper, 'utf8'),
            readdirSync(helpers),
          ],
          [
            'done',
            `{\n\t"credsStore": "${VALUE}"\n}\n\n`,
            74,
            '755',
            '644',
            '755',
            dockerHelperText(FILES),
            [`docker-credential-${VALUE}`],
          ],
        );
      });

      it('F-1005 AC-8 and AC-33: a reconnect makes a new helper beside the earlier one, and the file is one byte longer with only the value changed', async () => {
        await connect();
        const first = configurationText();
        await connect(OTHER);
        deepStrictEqual(
          [
            readdirSync(helpers).sort(),
            configurationText().length - first.length,
            configurationText().replace(OTHER, VALUE).replace(/\n$/u, ''),
          ],
          [
            [`docker-credential-${OTHER}`, `docker-credential-${VALUE}`].sort(),
            1,
            first,
          ],
        );
      });

      it('F-1005 AC-6: a foreign credsStore leaves the file as it is and makes no helper', async () => {
        mkdirSync(path.join(home, '.docker'));
        writeFileSync(
          path.join(home, '.docker', 'config.json'),
          '{"credsStore":"existing-fake"}',
        );
        deepStrictEqual(
          [(await connect()).kind, configurationText(), readdirSync(helpers)],
          ['done', '{"credsStore":"existing-fake"}', []],
        );
      });

      it('F-1005 AC-34: a .docker that is a plain file stays as it is, the helper is made and the step fails', async () => {
        writeFileSync(path.join(home, '.docker'), 'plain');
        const outcome = await connect();
        deepStrictEqual(
          [
            outcome.kind,
            readFileSync(path.join(home, '.docker'), 'utf8'),
            readdirSync(helpers),
          ],
          ['failed', 'plain', [`docker-credential-${VALUE}`]],
        );
      });

      it('F-1005 AC-34: a config.json that the user can’t write stays as it is, the helper is made and the step fails', function () {
        if (process.getuid?.() === 0) {
          this.skip();
        }
        mkdirSync(path.join(home, '.docker'));
        const file = path.join(home, '.docker', 'config.json');
        writeFileSync(file, '{"a":1}');
        chmodSync(file, 0o444);
        return connect().then(outcome => {
          deepStrictEqual(
            [outcome.kind, readFileSync(file, 'utf8'), readdirSync(helpers)],
            ['failed', '{"a":1}', [`docker-credential-${VALUE}`]],
          );
        });
      });

      it('F-1005 AC-35 and 7.E7: a folder of helpers that can’t be written to fails the step with no .docker folder made and no file written', async () => {
        rmSync(helpers, {recursive: true});
        const outcome = await connect();
        deepStrictEqual(
          [outcome.kind, existsSync(path.join(home, '.docker'))],
          ['failed', false],
        );
      });

      it('F-1005 AC-32: a file holding [] stays as it is and the helper is made', async () => {
        mkdirSync(path.join(home, '.docker'));
        writeFileSync(path.join(home, '.docker', 'config.json'), '[]');
        deepStrictEqual(
          [(await connect()).kind, configurationText(), readdirSync(helpers)],
          ['done', '[]', [`docker-credential-${VALUE}`]],
        );
      });

      it('F-1005 BR-20: the folder named by DOCKER_CONFIG is neither created nor read: the file is the home’s', async () => {
        const elsewhere = path.join(folder, 'elsewhere');
        const before = process.env.DOCKER_CONFIG;
        process.env.DOCKER_CONFIG = elsewhere;
        try {
          await connect();
        } finally {
          if (before === undefined) {
            delete process.env.DOCKER_CONFIG;
          } else {
            process.env.DOCKER_CONFIG = before;
          }
        }
        deepStrictEqual(
          [existsSync(elsewhere), configurationText().includes(VALUE)],
          [false, true],
        );
      });
    },
  );
});
