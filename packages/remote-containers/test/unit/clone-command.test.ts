import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import {
  type CloneCommandPorts,
  type CloneTrustAnswer,
  type CloneTrustPorts,
  cloneFromLink,
  cloneInUniqueVolume,
  cloneSample,
  resolveConsented,
  cloneTrustAnswerOf,
} from '../../src/volumes/clone-command.ts';
import type {PrecheckOutcome} from '../../src/volumes/precheck.ts';
import type {PickedRepository} from '../../src/volumes/source-pick.ts';
import {cloneSourceOf} from '../../src/volumes/clone-source.ts';
import {uniqueVolumeName} from '../../src/volumes/volume-name.ts';
import {volumeTargetOf} from '../../src/volumes/volume-payload.ts';
import {trustPortsOf} from './clone-trust.fixture.ts';

/** How a scene's ports answer. */
interface Answers {
  accepted: boolean;
  trust: CloneTrustAnswer;
  engineReady: boolean;
  /** The text typed, the GitHub row with what its picker gives, or a dismissed pick. */
  typed: string | {github: PickedRepository | undefined} | undefined;
  precheck: PrecheckOutcome;
  currentRepository: string | undefined;
  /** The file of the host a clone of any URL would build from, when no configuration of its own. */
  external: string | undefined;
  /** The outer hop of the window the clone opens, when the window is nested in a host. */
  outerHop?: string;
}

/** Runs the command over ports that answer as `changes` says, and gives what it did, in order. */
async function runWith(
  changes: Partial<Answers> = {},
  link?: string,
  entry: 'command' | 'linkHandler' | 'sample' = 'command',
  repeated = false,
  logged: string[] = [],
): Promise<string[]> {
  const answers: Answers = {
    accepted: true,
    trust: 'gotIt',
    engineReady: true,
    typed: 'https://github.com/o/r/tree/main',
    precheck: 'reachable',
    currentRepository: undefined,
    external: undefined,
    ...changes,
  };
  const calls: string[] = [];
  const sink = new MemorySink();
  const ports: CloneCommandPorts = {
    trust: trustPortsOf(answers, calls),
    engineReady: () => {
      calls.push('engine');
      return Promise.resolve(answers.engineReady);
    },
    pickSource: () => {
      calls.push('pick');
      const {typed} = answers;
      return Promise.resolve(
        typeof typed === 'object'
          ? {kind: 'github' as const}
          : typed === undefined
            ? undefined
            : {kind: 'typed' as const, text: typed},
      );
    },
    pickGithub: () => {
      calls.push('github');
      const {typed} = answers;
      return Promise.resolve(
        typeof typed === 'object' ? typed.github : undefined,
      );
    },
    precheck: (source, origin) => {
      calls.push(`precheck ${source.urlToClone} ${origin}`);
      return Promise.resolve(answers.precheck);
    },
    cannotAccess: repository => {
      calls.push(`cannotAccess ${repository}`);
      return Promise.resolve();
    },
    currentRepository: () => answers.currentRepository,
    engine: () => ({context: 'ctx1'}),
    externalConfiguration: () => Promise.resolve(answers.external),
    clearRecoveryNotice: volumeName => {
      calls.push(`clear ${volumeName}`);
      return Promise.resolve();
    },
    outerHop: () => answers.outerHop,
    recordTyped: payload => {
      calls.push(`typed ${JSON.stringify(volumeTargetOf(payload))}`);
      return Promise.resolve();
    },
    recordSample: url => {
      calls.push(`sample ${url}`);
      return Promise.resolve();
    },
    reload: uri => {
      if (answers.outerHop !== undefined) {
        calls.push(`reload ${uri}`);
        return Promise.resolve();
      }
      const [authority, folder] = uri
        .slice('vscode-remote://dev-container+'.length)
        .split('/workspaces/');
      calls.push(
        `reload ${String(folder)} ${JSON.stringify(volumeTargetOf(authority ?? ''))}`,
      );
      return Promise.resolve();
    },
    logger: createLogger(sink, {minimumLevel: () => 'info'}),
  };
  const cancellation = new AbortController().signal;
  if (entry === 'linkHandler') {
    await cloneFromLink(ports, String(link), repeated, cancellation);
  } else if (entry === 'sample') {
    await cloneSample(ports, String(link));
  } else {
    await cloneInUniqueVolume(ports, cancellation, link);
  }
  logged.push(...sink.lines.map(line => line.message));
  return calls;
}

/** The `externalConfiguration` member of the target each reload of `calls` carries. */
function carriedBy(calls: string[]): Array<string | undefined> {
  return calls
    .filter(call => call.startsWith('reload'))
    .map(
      call =>
        (
          JSON.parse(call.slice(call.indexOf('{'))) as {
            externalConfiguration?: string;
          }
        ).externalConfiguration,
    );
}

/** The name of the volume a clone of `repository` makes, which the notice of its recovery window is cleared for. */
function volumeOf(repository: string): string {
  const source = cloneSourceOf(repository, 'typed');
  if ('refused' in source) {
    throw new Error('the repository of the rows is accepted');
  }
  return uniqueVolumeName(source);
}

describe('Clone Repository in Container Volume, up to the reload (card containers-151)', () => {
  it('F-0701 5.0, BR-12: a reachable source is recorded as typed, then reloads the window into the unique volume’s payload, the engine pinned', async () => {
    deepStrictEqual(await runWith(), [
      'engine',
      'pick',
      'precheck https://github.com/o/r typed',
      `clear ${volumeOf('https://github.com/o/r/tree/main')}`,
      `typed ${JSON.stringify({
        kind: 'volume',
        repositoryPath: 'https://github.com/o/r/tree/main',
        volumeName: '__UNIQUE__',
        folder: 'r',
        cloneInfo: {urlToClone: 'https://github.com/o/r', ref: 'main'},
        inspectVolume: false,
        context: 'ctx1',
      })}`,
      `reload r ${JSON.stringify({
        kind: 'volume',
        repositoryPath: 'https://github.com/o/r/tree/main',
        volumeName: '__UNIQUE__',
        folder: 'r',
        cloneInfo: {urlToClone: 'https://github.com/o/r', ref: 'main'},
        inspectVolume: false,
        context: 'ctx1',
      })}`,
    ]);
  });

  it('F-0102 AC-12: a clone whose URL has a configuration under a root carries its file in the payload, from the command and from a link, so a reload builds from the same file', async () => {
    const file = '/roots/github.com/o/r/.devcontainer/devcontainer.json';
    deepStrictEqual(
      [
        carriedBy(await runWith({external: file})),
        carriedBy(
          await runWith(
            {external: file},
            'https://github.com/o/r',
            'linkHandler',
          ),
        ),
        carriedBy(await runWith()),
      ],
      [[file], [file], [undefined]],
    );
  });

  it('F-0410 AC-17 (card #4403): a new clone makes the recovery notice of its volume show again, before the window reloads, from the command and from a link; a clone that ends early clears nothing', async () => {
    const command = await runWith();
    const link = await runWith(
      {accepted: true},
      'https://github.com/o/r',
      'linkHandler',
    );
    const unreachable = await runWith({precheck: 'unreachable'});
    const name = volumeOf('https://github.com/o/r/tree/main');
    deepStrictEqual(
      [
        command.indexOf(`clear ${name}`) <
          command.findIndex(each => each.startsWith('reload')),
        link.some(each => each.startsWith('clear ')),
        unreachable.some(each => each.startsWith('clear ')),
      ],
      [true, true, false],
    );
  });

  it('F-1302 AC-12: in a window on an SSH host, the window the clone opens is the volume’s authority with the host’s hop, and the typed record is the volume’s payload alone', async () => {
    const calls = await runWith({outerHop: 'ssh-remote+devbox'});
    const reload = calls.at(-1) ?? '';
    deepStrictEqual(
      [
        reload.startsWith('reload vscode-remote://dev-container+'),
        reload.includes('@ssh-remote+devbox/workspaces/r'),
        calls.some(call => call.startsWith('typed {"kind":"volume"')),
      ],
      [true, true, true],
    );
  });

  it('F-1302 AC-12: a link cloned from a window on an SSH host opens the hop’s authority too', async () => {
    const calls = await runWith(
      {outerHop: 'ssh-remote+devbox'},
      'https://github.com/o/r',
      'linkHandler',
    );
    deepStrictEqual(
      calls.at(-1)?.includes('@ssh-remote+devbox/workspaces/r'),
      true,
    );
  });

  it('F-0701 BR-4: the confirmation is asked the first time; Got It is remembered and goes on', async () => {
    deepStrictEqual((await runWith({accepted: false})).slice(0, 3), [
      'trust',
      'remember',
      'engine',
    ]);
  });

  it('F-0106: Cancel ends the attempt, and Learn More opens our page and ends it, with nothing remembered', async () => {
    deepStrictEqual(
      [
        await runWith({accepted: false, trust: 'cancel'}),
        await runWith({accepted: false, trust: 'learnMore'}),
      ],
      [['trust'], ['trust', 'learnMore']],
    );
  });

  it('F-0106 AC-11: the confirmation registers Got It before Learn More, so that core shows it as Learn More | Cancel | Got It with Got It primary, and each answer maps', async () => {
    const shown: Array<[string, string, readonly string[]]> = [];
    async function answerTo(
      chosen: string | undefined,
    ): Promise<CloneTrustAnswer> {
      return cloneTrustAnswerOf({
        show: (message, detail, buttons) => {
          shown.push([message, detail, buttons]);
          return Promise.resolve(chosen);
        },
        translate: template => template,
      });
    }
    const answers = [
      await answerTo('Got It'),
      await answerTo('Learn More'),
      await answerTo(undefined),
    ];
    deepStrictEqual(
      [shown[0], answers],
      [
        [
          'Cloning a repository in a Dev Container may execute arbitrary code.',
          'Only clone a repository in a Dev Container if you trust its authors.',
          ['Got It', 'Learn More'],
        ],
        ['gotIt', 'learnMore', 'cancel'],
      ],
    );
  });

  it('F-0106 AC-9: the confirmation’s message, detail and both buttons go through the translation, and the answer is read from the translated buttons', async () => {
    const shown: Array<[string, string, readonly string[]]> = [];
    function answerTo(chosen: string | undefined): Promise<CloneTrustAnswer> {
      return cloneTrustAnswerOf({
        show: (message, detail, buttons) => {
          shown.push([message, detail, buttons]);
          return Promise.resolve(chosen);
        },
        translate: template => `[${template}]`,
      });
    }
    const answers = [
      await answerTo('[Got It]'),
      await answerTo('[Learn More]'),
      await answerTo('Got It'),
      await answerTo(undefined),
    ];
    deepStrictEqual(
      [shown[0], answers],
      [
        [
          '[Cloning a repository in a Dev Container may execute arbitrary code.]',
          '[Only clone a repository in a Dev Container if you trust its authors.]',
          ['[Got It]', '[Learn More]'],
        ],
        ['gotIt', 'learnMore', 'cancel', 'cancel'],
      ],
    );
  });

  it('an engine that isn’t ready ends the attempt before the pick', async () => {
    deepStrictEqual(await runWith({engineReady: false}), ['engine']);
  });

  it('F-0205 AC-2a: the first confirmation comes first, then the engine check, and a check that stops shows no source pick', async () => {
    deepStrictEqual(await runWith({accepted: false, engineReady: false}), [
      'trust',
      'remember',
      'engine',
    ]);
  });

  it('a dismissed pick ends the attempt', async () => {
    deepStrictEqual(await runWith({typed: undefined}), ['engine', 'pick']);
  });

  it('F-0701 7.E1: an unreachable source shows S052 with the source after shorthand expansion, and no reload', async () => {
    deepStrictEqual(await runWith({typed: ' o/r ', precheck: 'unreachable'}), [
      'engine',
      'pick',
      'precheck https://github.com/o/r typed',
      'cannotAccess https://github.com/o/r',
    ]);
  });

  it('a refused source shows S052 with the text as typed, and starts no git', async () => {
    deepStrictEqual(await runWith({typed: ' --upload-pack=x '}), [
      'engine',
      'pick',
      'cannotAccess --upload-pack=x',
    ]);
  });

  it('a cancelled check ends the attempt silently', async () => {
    deepStrictEqual(await runWith({precheck: 'cancelled'}), [
      'engine',
      'pick',
      'precheck https://github.com/o/r typed',
    ]);
  });

  it('F-0701 BR-3: the same repository from its own window does nothing', async () => {
    deepStrictEqual(
      await runWith({currentRepository: 'https://github.com/o/r/tree/main'}),
      ['engine', 'pick'],
    );
  });

  it('F-0708 6.4: a link skips the pick and the record of a typed source, is checked as a link, and reloads into the same kind of payload', async () => {
    const calls = await runWith({}, 'https://github.com/o/r.git');
    deepStrictEqual(
      [
        calls.slice(0, 2),
        calls.some(call => call.startsWith('typed ')),
        calls.some(call => call === 'pick'),
        calls.at(-1)?.startsWith('reload r '),
      ],
      [
        ['engine', 'precheck https://github.com/o/r.git link'],
        false,
        false,
        true,
      ],
    );
  });

  it('F-0708 6.4: a link that the clone refuses ends with the repository named and nothing checked', async () => {
    deepStrictEqual(await runWith({}, '/home/u/repo'), [
      'engine',
      'cannotAccess /home/u/repo',
    ]);
  });

  it('F-0701 6.3: the GitHub row picks a repository and a branch, which clones as their branch URL; a GitHub pick left ends the attempt', async () => {
    const [picked, bare, left] = await Promise.all([
      runWith({
        typed: {github: {url: 'https://github.com/o/r.git', branch: 'dev'}},
      }),
      runWith({typed: {github: {url: 'https://github.com/o/r.git'}}}),
      runWith({typed: {github: undefined}}),
    ]);
    deepStrictEqual(
      [picked.slice(0, 4), bare.slice(0, 4), left],
      [
        ['engine', 'pick', 'github', 'precheck https://github.com/o/r typed'],
        [
          'engine',
          'pick',
          'github',
          'precheck https://github.com/o/r.git typed',
        ],
        ['engine', 'pick', 'github'],
      ],
    );
  });
});

describe('an "Open in Dev Containers" link, up to the reload (card containers-154)', () => {
  /** The link handler over a profile that never gave the warning, with `changes`. */
  function linked(
    link: string,
    changes: Partial<Answers> = {},
    repeated = false,
    logged: string[] = [],
  ): Promise<string[]> {
    return runWith(
      {accepted: false, ...changes},
      link,
      'linkHandler',
      repeated,
      logged,
    );
  }

  it('F-0706 AC-15: a repeated link that passes both checks asks the warning and then opens nothing, and logs one line', async () => {
    const logged: string[] = [];
    deepStrictEqual(
      [
        await linked('https://github.com/o/r.git', {}, true, logged),
        logged.filter(line => line.includes('more than once')),
      ],
      [
        [
          'engine',
          'precheck https://github.com/o/r.git link',
          'trust',
          'remember',
        ],
        ['the link names its repository more than once; nothing is opened'],
      ],
    );
  });

  it('F-0706 AC-15, 7.E1: a repeated link whose first value is unreachable shows S052 and asks no warning', async () => {
    deepStrictEqual(
      await linked(
        'https://github.com/o/r.git',
        {precheck: 'unreachable'},
        true,
      ),
      [
        'engine',
        'precheck https://github.com/o/r.git link',
        'cannotAccess https://github.com/o/r.git',
      ],
    );
  });

  it('F-0706 AC-5, BR-10: a reachable link is checked before the warning, then reloads with no pick and no typed record', async () => {
    const calls = await linked('https://github.com/o/r.git');
    deepStrictEqual(
      [calls.slice(0, 4), calls.at(-1)?.startsWith('reload r '), calls.length],
      [
        [
          'engine',
          'precheck https://github.com/o/r.git link',
          'trust',
          'remember',
        ],
        true,
        6,
      ],
    );
  });

  it('F-0706 AC-17: an unreachable link shows S052 with no warning', async () => {
    deepStrictEqual(
      await linked('https://github.com/o/r.git', {precheck: 'unreachable'}),
      [
        'engine',
        'precheck https://github.com/o/r.git link',
        'cannotAccess https://github.com/o/r.git',
      ],
    );
  });

  it('F-0706 AC-4, AC-10: a link the clone refuses shows S052 with the value as given, no check and no warning', async () => {
    deepStrictEqual(await linked(' ftp://h/r '), [
      'engine',
      'cannotAccess ftp://h/r',
    ]);
  });

  it('F-0706 AC-21: an owner/repo link is expanded before the check', async () => {
    deepStrictEqual((await linked('o/r', {accepted: true})).slice(0, 2), [
      'engine',
      'precheck https://github.com/o/r link',
    ]);
  });

  it('F-0706 AC-20: the link of the window’s own repository does nothing', async () => {
    deepStrictEqual(
      await linked('https://github.com/o/r', {
        currentRepository: 'https://github.com/o/r',
      }),
      ['engine'],
    );
  });

  it('an engine that isn’t ready, a cancelled check and a refused warning each end the attempt before the reload', async () => {
    deepStrictEqual(
      [
        await linked('o/r', {engineReady: false}),
        await linked('o/r', {precheck: 'cancelled'}),
        await linked('o/r', {trust: 'cancel'}),
      ],
      [
        ['engine'],
        ['engine', 'precheck https://github.com/o/r link'],
        ['engine', 'precheck https://github.com/o/r link', 'trust'],
      ],
    );
  });
});

describe('Clone a sample, up to the reload (card containers-158)', () => {
  const SAMPLE = 'https://github.com/remote-oss/vscode-remote-try-go';

  it('F-0808 AC-2, BR-3: the sample’s address is recorded as picked from the table, then the window reloads into the unique volume’s payload with the engine pinned, and nothing is asked: no trust confirmation, no engine check, no access check', async () => {
    deepStrictEqual(await runWith({accepted: false}, SAMPLE, 'sample'), [
      `sample ${SAMPLE}`,
      `reload vscode-remote-try-go ${JSON.stringify({
        kind: 'volume',
        repositoryPath: SAMPLE,
        volumeName: '__UNIQUE__',
        folder: 'vscode-remote-try-go',
        cloneInfo: {urlToClone: SAMPLE},
        inspectVolume: false,
        context: 'ctx1',
      })}`,
    ]);
  });

  it('F-0808 AC-8: the sample the window is the clone of already does nothing', async () => {
    deepStrictEqual(
      await runWith({currentRepository: SAMPLE}, SAMPLE, 'sample'),
      [],
    );
  });

  it('F-0808 AC-8: an address the clone refuses reloads nothing', async () => {
    deepStrictEqual(
      await runWith({}, 'ext::sh -c touch% /tmp/x', 'sample'),
      [],
    );
  });

  /** The trust ports of a profile that never gave the confirmation, with the samples recorded as picked, and what they were asked. */
  function resolveScene(recorded: string[]): {
    trust: CloneTrustPorts;
    asked: string[];
  } {
    const asked: string[] = [];
    return {
      asked,
      trust: {
        accepted: () => false,
        confirm: () => {
          asked.push('confirm');
          return Promise.resolve('gotIt');
        },
        remember: () => {
          asked.push('remember');
          return Promise.resolve();
        },
        learnMore: () => {
          asked.push('learnMore');
        },
        takeSample: url => {
          const index = recorded.indexOf(url);
          if (index >= 0) {
            recorded.splice(index, 1);
          }
          return Promise.resolve(index >= 0);
        },
      },
    };
  }

  it('F-0808 AC-2: the resolve of the address picked from the table asks no confirmation in a profile that never gave it, once', async () => {
    const {trust, asked} = resolveScene([SAMPLE]);
    const first = await resolveConsented(trust, SAMPLE);
    const second = await resolveConsented(trust, SAMPLE);
    deepStrictEqual(
      [first, second, asked],
      [true, true, ['confirm', 'remember']],
    );
  });

  // The record is of the exact address the command recorded: another form of it, one that names a branch, a commit or a
  // pull request, or that differs by `.git` or a trailing slash, asks the confirmation and leaves the record for the address itself.
  for (const [name, form] of [
    ['a branch', `${SAMPLE}/tree/main`],
    ['a pull request', `${SAMPLE}/pull/7`],
    ['a commit', `${SAMPLE}/commit/0123456789abcdef0123456789abcdef01234567`],
    ['the .git form', `${SAMPLE}.git`],
    ['a trailing slash', `${SAMPLE}/`],
  ] as const) {
    it(`F-0808 AC-2: ${name} of the recorded sample’s repository asks the confirmation and leaves the record, which the exact address then uses`, async () => {
      const {trust, asked} = resolveScene([SAMPLE]);
      await resolveConsented(trust, form);
      const afterForm = [...asked];
      await resolveConsented(trust, SAMPLE);
      deepStrictEqual(
        [afterForm, asked.slice(afterForm.length)],
        [['confirm', 'remember'], []],
      );
    });
  }

  it('F-0808 AC-2: the resolve of any other address asks the confirmation as the profile’s record says, a recorded sample or not', async () => {
    const {trust, asked} = resolveScene([SAMPLE]);
    const answers = [
      await resolveConsented(trust, `${SAMPLE}-other`),
      await resolveConsented(trust, 'ext::sh -c touch% /tmp/x'),
    ];
    deepStrictEqual(
      [answers, asked],
      [
        [true, true],
        ['confirm', 'remember', 'confirm', 'remember'],
      ],
    );
  });
});
