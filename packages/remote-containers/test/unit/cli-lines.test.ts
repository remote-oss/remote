import {deepStrictEqual} from 'node:assert';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {
  type CliEvent,
  cliDescriptionOf,
  daemonRefusalOf,
  namesObsoleteDebian,
  NO_DEBIAN_TEXTS,
  withDebianTexts,
  noNameFailure,
  parseLogLine,
  readConfigurationResult,
  readRunUserCommandsResult,
  readSetUpResult,
  readUpResult,
} from '../../src/cli/cli-lines.ts';

const FIXTURES = path.join(
  import.meta.dirname,
  '..',
  'fixtures',
  'devcontainers-cli-0.89.0',
);

/** The lines of a recorded file. */
function recorded(name: string): string[] {
  return readFileSync(path.join(FIXTURES, name), 'utf8')
    .split('\n')
    .filter(line => line !== '');
}

/** The one line of a recorded result file. */
function resultOf(name: string): string {
  return recorded(name)[0] ?? '';
}

describe('the output of the dev container CLI (card containers-04)', () => {
  it('C3: an up success is the container, the user and the workspace folder, and the extra fields are ignored', () => {
    deepStrictEqual(readUpResult(resultOf('up-success.jsonl'), 0), {
      kind: 'up',
      containerId:
        '025da4eefd37f83611b94277ed7215eb31dc77ae6a22822bd58b3000871c6c92',
      remoteUser: 'root',
      remoteWorkspaceFolder: '/workspaces/ws1',
    });
  });

  it('F-0413 BR-4: an up success of a Compose project also gives the project name the CLI used', () => {
    deepStrictEqual(
      readUpResult(
        '{"outcome":"success","containerId":"c","remoteUser":"r","remoteWorkspaceFolder":"/w","composeProjectName":"proj"}',
        0,
      ),
      {
        kind: 'up',
        containerId: 'c',
        remoteUser: 'r',
        remoteWorkspaceFolder: '/w',
        composeProjectName: 'proj',
      },
    );
  });

  it('C3: an up success that includes the configuration gives it and its merge with the container, and a value that is no object is left out', () => {
    deepStrictEqual(
      [
        readUpResult(
          '{"outcome":"success","containerId":"c","remoteUser":"r","remoteWorkspaceFolder":"/w","configuration":{"name":"N"},"mergedConfiguration":{"remoteEnv":{"FIRST":"1"}}}',
          0,
        ),
        readUpResult(
          '{"outcome":"success","containerId":"c","remoteUser":"r","remoteWorkspaceFolder":"/w","configuration":"x","mergedConfiguration":[]}',
          0,
        ),
      ],
      [
        {
          kind: 'up',
          containerId: 'c',
          remoteUser: 'r',
          remoteWorkspaceFolder: '/w',
          configuration: {name: 'N'},
          mergedConfiguration: {remoteEnv: {FIRST: '1'}},
        },
        {
          kind: 'up',
          containerId: 'c',
          remoteUser: 'r',
          remoteWorkspaceFolder: '/w',
        },
      ],
    );
  });

  it('C3: a field of an up success that is missing or not a string is malformed, naming the field', () => {
    deepStrictEqual(
      [
        '{"outcome":"success","containerId":"c","remoteWorkspaceFolder":"/w"}',
        '{"outcome":"success","remoteUser":"r","remoteWorkspaceFolder":"/w"}',
        '{"outcome":"success","containerId":"c","remoteUser":"r","remoteWorkspaceFolder":5}',
      ].map(line => readUpResult(line, 0)),
      [
        {kind: 'malformedResult', field: 'remoteUser'},
        {kind: 'malformedResult', field: 'containerId'},
        {kind: 'malformedResult', field: 'remoteWorkspaceFolder'},
      ],
    );
  });

  it('C3: the failure of onCreateCommand is a lifecycle failure with the hook and the container', () => {
    deepStrictEqual(readUpResult(resultOf('up-error-oncreate.jsonl'), 1), {
      kind: 'lifecycleFailed',
      hook: 'onCreateCommand',
      part: undefined,
      message: 'Command failed: /bin/sh -c exit 4',
      containerId:
        'fcf59aa9b58801c6a6eeb0b70b92c6f887a54a64b0117f6666e059afa4616a15',
    });
  });

  it('C3: a part of an object-form hook that failed is named', () => {
    deepStrictEqual(
      readUpResult(
        '{"outcome":"error","message":"m","description":"build of postCreateCommand from devcontainer.json failed."}',
        1,
      ),
      {
        kind: 'lifecycleFailed',
        hook: 'postCreateCommand',
        part: 'build',
        message: 'm',
        containerId: undefined,
      },
    );
  });

  it('C3: the failure of initializeCommand is a lifecycle failure', () => {
    deepStrictEqual(
      readUpResult(
        '{"outcome":"error","message":"m","description":"The initializeCommand in the devcontainer.json failed."}',
        1,
      ),
      {
        kind: 'lifecycleFailed',
        hook: 'initializeCommand',
        part: undefined,
        message: 'm',
        containerId: undefined,
      },
    );
  });

  it('C3: a failed Dockerfile build, a failed pull and any other error are told apart', () => {
    deepStrictEqual(
      [
        readUpResult(resultOf('up-error-build.jsonl'), 1).kind,
        readUpResult(resultOf('up-error-pull.jsonl'), 1).kind,
        readUpResult(
          '{"outcome":"error","message":"something else","description":"An error occurred setting up the container."}',
          1,
        ).kind,
        readUpResult('{"outcome":"error"}', 1).kind,
      ],
      ['buildFailed', 'pullFailed', 'setupFailed', 'setupFailed'],
    );
  });

  it('F-0414 7.E10: an error result that names a disallowed Feature is a disallowed Feature, with its address and whether a container was stopped', () => {
    deepStrictEqual(
      [
        '{"outcome":"error","message":"Cannot use the x Feature","description":"d","disallowedFeatureId":"ghcr.io/o/f:1","didStopContainer":false,"learnMoreUrl":"https://example.org/f"}',
        '{"outcome":"error","message":"m","description":"d","disallowedFeatureId":"ghcr.io/o/f:1","didStopContainer":true}',
      ].map(line => readUpResult(line, 1)),
      [
        {
          kind: 'disallowedFeature',
          message: 'Cannot use the x Feature',
          featureId: 'ghcr.io/o/f:1',
          stoppedContainer: false,
          learnMoreUrl: 'https://example.org/f',
        },
        {
          kind: 'disallowedFeature',
          message: 'm',
          featureId: 'ghcr.io/o/f:1',
          stoppedContainer: true,
          learnMoreUrl: undefined,
        },
      ],
    );
  });

  it('C3: a docker build line without buildx is a build failure too', () => {
    deepStrictEqual(
      readUpResult(
        '{"outcome":"error","message":"Command failed: docker build -t x .","description":"d"}',
        1,
      ).kind,
      'buildFailed',
    );
  });

  it('C3: a process that ended without a result line, and a line that is not an object or not JSON', () => {
    deepStrictEqual(
      [
        readUpResult(undefined, 137),
        readUpResult('[1]', 0),
        readUpResult('not json', 0),
      ],
      [
        {kind: 'noResult', status: 137},
        {kind: 'malformedResult', field: 'result'},
        {kind: 'malformedResult', field: 'result'},
      ],
    );
  });

  it('C3: run-user-commands succeeds with done, skipNonBlocking and stopForPersonalization, and any other result is malformed', () => {
    deepStrictEqual(
      [
        readRunUserCommandsResult(
          resultOf('run-user-commands-success.jsonl'),
          0,
        ),
        ...['skipNonBlocking', 'stopForPersonalization', 'prebuild', 'x'].map(
          result =>
            readRunUserCommandsResult(
              `{"outcome":"success","result":"${result}"}`,
              0,
            ),
        ),
        readRunUserCommandsResult('{"outcome":"success","result":1}', 0),
      ],
      [
        {kind: 'done'},
        {kind: 'done'},
        {kind: 'done'},
        {kind: 'malformedResult', field: 'result'},
        {kind: 'malformedResult', field: 'result'},
        {kind: 'malformedResult', field: 'result'},
      ],
    );
  });

  it('F-0601 BR-13: set-up gives the merged configuration, an error line gives its failure, and anything else is malformed or no result', () => {
    deepStrictEqual(
      [
        readSetUpResult(
          '{"outcome":"success","mergedConfiguration":{"remoteUser":"vscode"}}',
          0,
        ),
        readSetUpResult(
          '{"outcome":"error","message":"no user","description":"d"}',
          1,
        ).kind,
        readSetUpResult('{"outcome":"success"}', 0),
        readSetUpResult('not json', 0),
        readSetUpResult(undefined, 1),
      ],
      [
        {kind: 'setUp', mergedConfiguration: {remoteUser: 'vscode'}},
        'setupFailed',
        {kind: 'malformedResult', field: 'mergedConfiguration'},
        {kind: 'malformedResult', field: 'result'},
        {kind: 'noResult', status: 1},
      ],
    );
  });

  it('C3: run-user-commands errors follow the same classification, and no line is no result', () => {
    deepStrictEqual(
      [
        readRunUserCommandsResult(resultOf('up-error-oncreate.jsonl'), 1).kind,
        readRunUserCommandsResult(undefined, 1),
      ],
      ['lifecycleFailed', {kind: 'noResult', status: 1}],
    );
  });

  it('C3: read-configuration gives the configuration and the workspace folder, with no consistency on Linux', () => {
    const configured = readConfigurationResult(
      resultOf('read-configuration.jsonl'),
      undefined,
    );
    deepStrictEqual(
      configured.kind === 'configuration'
        ? [
            configured.workspaceFolder,
            configured.workspaceMount,
            configured.configuration.name,
            configured.mergedConfiguration?.image,
          ]
        : configured,
      [
        '/workspaces/ws1',
        'type=bind,source=/work/ws1,target=/workspaces/ws1',
        'c3-probe',
        'alpine:3.22',
      ],
    );
  });

  it('C3: read-configuration without a workspace or a configuration is malformed, naming it', () => {
    deepStrictEqual(
      [
        readConfigurationResult('{"configuration":{}}', undefined),
        readConfigurationResult(
          '{"configuration":{},"workspace":{}}',
          undefined,
        ),
        readConfigurationResult(
          '{"workspace":{"workspaceFolder":"/w"}}',
          undefined,
        ),
      ],
      [
        {kind: 'malformedResult', field: 'workspace.workspaceFolder'},
        {kind: 'malformedResult', field: 'workspace.workspaceFolder'},
        {kind: 'malformedResult', field: 'configuration'},
      ],
    );
  });

  it('C3: read-configuration without optional fields leaves them undefined', () => {
    deepStrictEqual(
      readConfigurationResult(
        '{"configuration":{},"workspace":{"workspaceFolder":"/w"}}',
        undefined,
      ),
      {
        kind: 'configuration',
        configuration: {},
        workspaceFolder: '/w',
        workspaceMount: undefined,
        mergedConfiguration: undefined,
      },
    );
  });

  it('C3: read-configuration that ends with no line is a configuration failure with the last error, or nothing', () => {
    deepStrictEqual(
      [
        readConfigurationResult(
          undefined,
          'Error: Dev container config (/work/ws7/nope.json) not found.',
        ),
        readConfigurationResult(undefined, undefined),
      ],
      [
        {
          kind: 'configurationFailed',
          message:
            'Error: Dev container config (/work/ws7/nope.json) not found.',
        },
        {kind: 'configurationFailed', message: ''},
      ],
    );
  });

  it('C3: each recorded type of stderr line is its event', () => {
    deepStrictEqual(
      recorded('stderr-events.jsonl')
        .slice(0, 6)
        .map(parseLogLine)
        .map(event =>
          event.kind === 'log'
            ? [event.kind, event.level, event.channel]
            : [event.kind, event.name, event.status],
        ),
      [
        ['log', 3, undefined],
        ['log', 2, undefined],
        ['log', 2, undefined],
        ['log', 3, 'postCreate'],
        ['progress', 'Running postCreateCommand...', 'running'],
        ['progress', 'Running postCreateCommand...', 'succeeded'],
      ],
    );
  });

  it('C3: a progress line with its detail has the detail, and one without has none', () => {
    const [running, succeeded] = recorded('stderr-events.jsonl')
      .slice(4, 6)
      .map(parseLogLine) as [CliEvent, CliEvent];
    deepStrictEqual(
      [
        running.kind === 'progress' ? running.detail : undefined,
        succeeded.kind === 'progress' ? succeeded.detail : 'not progress',
      ],
      ['echo created > /tmp/c3-created', undefined],
    );
  });

  it('F-0415 5.1: an event keeps its type and its times', () => {
    deepStrictEqual(
      [
        parseLogLine(
          '{"type":"stop","level":2,"timestamp":120,"text":"Run: x","startTimestamp":100,"channel":"postCreate"}',
        ),
        parseLogLine(
          '{"type":"start","level":2,"timestamp":100,"text":"Run: x","channel":"postCreate"}',
        ),
        parseLogLine('{"type":"raw","text":"a\\n","timestamp":"soon"}'),
        parseLogLine('{"type":"other","text":"b"}'),
      ].map(event =>
        event.kind === 'log'
          ? [event.type, event.timestamp, event.startTimestamp]
          : undefined,
      ),
      [
        ['stop', 120, 100],
        ['start', 100, undefined],
        ['raw', undefined, undefined],
        ['text', undefined, undefined],
      ],
    );
  });

  it('C3: text with ANSI codes is kept unchanged', () => {
    const event = parseLogLine(recorded('stderr-events.jsonl')[3] ?? '');
    deepStrictEqual(
      event.kind === 'log' ? event.text : undefined,
      '\u001b[1mRunning the postCreateCommand from devcontainer.json...\u001b[0m\r\n\r\n',
    );
  });

  it('C3: a Node warning line is a log at level 3, whole', () => {
    const line = recorded('stderr-events.jsonl')[6] ?? '';
    deepStrictEqual(parseLogLine(line), {
      kind: 'log',
      level: 3,
      text: line,
      channel: undefined,
      type: 'text',
      timestamp: undefined,
      startTimestamp: undefined,
    });
  });

  it('ADR-0010: stderr lines that only look like a result or an event are plain log lines, whole', () => {
    const noise = [
      'npm WARN {"outcome":"success","containerId":"x"}',
      '  {"outcome":"error"}',
      'ERROR: Your fridge is not running',
      'see remote-oss-server-result-begin for details',
      'status=Ok',
      'motd: Permission denied (publickey) is a test',
      'ERROR: Your fridge is not running\r',
    ];
    deepStrictEqual(
      noise.map(parseLogLine),
      noise.map(line => ({
        kind: 'log',
        level: 3,
        text: line,
        channel: undefined,
        type: 'text',
        timestamp: undefined,
        startTimestamp: undefined,
      })),
    );
  });

  it('C3: a JSON line that is not an object, and an object without a level or a text, never throw', () => {
    deepStrictEqual(
      [parseLogLine('5'), parseLogLine('{"type":"text"}')],
      [
        {
          kind: 'log',
          level: 3,
          text: '5',
          channel: undefined,
          type: 'text',
          timestamp: undefined,
          startTimestamp: undefined,
        },
        {
          kind: 'log',
          level: 3,
          text: '{"type":"text"}',
          channel: undefined,
          type: 'text',
          timestamp: undefined,
          startTimestamp: undefined,
        },
      ],
    );
  });

  it('C3: a progress event without a name or a status has empty ones', () => {
    deepStrictEqual(parseLogLine('{"type":"progress"}'), {
      kind: 'progress',
      name: '',
      status: '',
      detail: undefined,
    });
  });

  it('C3: a read-configuration line that is not a JSON object is malformed', () => {
    deepStrictEqual(readConfigurationResult('not json', undefined), {
      kind: 'malformedResult',
      field: 'result',
    });
  });
});

describe('the daemon refusal (card containers-11)', () => {
  const MOUNT_MISSING =
    'docker: Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /nonexistent-c11-src';
  const MOUNT_EMPTY =
    'docker: Error response from daemon: invalid mount config for type "bind": field Source must not be empty';
  const MOUNT_RESTART =
    'Error response from daemon: invalid mount config for type "bind": bind source path does not exist: /tmp/c11src';
  const PORT_TAKEN =
    'docker: Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint laughing_pare (da74): Bind for 0.0.0.0:47321 failed: port is already allocated';

  it('F-0410 7.E1, AC-11: a bind mount Docker refuses, for any reason and with or without the docker prefix, is invalidMount', () => {
    deepStrictEqual(
      [
        MOUNT_MISSING,
        MOUNT_EMPTY,
        MOUNT_RESTART,
        'Error response from daemon: invalid mount config for type "bind": invalid mount path: \'rel\' mount path must be absolute',
      ].map(daemonRefusalOf),
      ['invalidMount', 'invalidMount', 'invalidMount', 'invalidMount'],
    );
  });

  it('F-0306 7.E5, AC-30, F-0410 7.E3: a volume mount Docker refuses, or a mount of an unknown type, is no refusal', () => {
    const volumeUndefined =
      'Error response from daemon: invalid mount config for type "volume": invalid mount path: \'undefined\' mount path must be absolute';
    deepStrictEqual(
      [
        volumeUndefined,
        `docker: ${volumeUndefined}`,
        'Error response from daemon: invalid mount config for type "tmpfs": invalid mount path: \'rel\' mount path must be absolute',
        'Error response from daemon: invalid mount config for type "cluster": mount type unknown',
      ].map(daemonRefusalOf),
      [undefined, undefined, undefined, undefined],
    );
  });

  it('F-0410 7.E2, AC-12: a port that is already allocated is portAllocated, with or without the docker prefix', () => {
    deepStrictEqual(
      [PORT_TAKEN, PORT_TAKEN.slice('docker: '.length)].map(daemonRefusalOf),
      ['portAllocated', 'portAllocated'],
    );
  });

  it('F-0410 7.E2, AC-12: the wording of Docker 28 for a port that is taken, failed to bind host port … address already in use, is portAllocated too', () => {
    const taken =
      'Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint angry_cohen (1e85834bf3fa): failed to bind host port for 0.0.0.0:32770:172.17.0.5:8000/tcp: address already in use';
    deepStrictEqual(
      [taken, `docker: ${taken}`, `${taken} (retrying)`].map(daemonRefusalOf),
      ['portAllocated', 'portAllocated', undefined],
    );
  });

  it('F-0413 7.E6, AC-18 (c5857-docker-29): the wording of Docker 29 for a host port that is taken, failed to bind host port <address>:<port>/tcp: address already in use, is portAllocated too, and the same words without /tcp are not', () => {
    const taken =
      'Error response from daemon: failed to set up container networking: driver failed programming external connectivity on endpoint c5841-port_devcontainer-app-1 (09424e7a251403d9ddc0b40c536a2d9dd6abc548a17a28fa73b313bb152a26f4): failed to bind host port 0.0.0.0:33979/tcp: address already in use';
    deepStrictEqual(
      [
        taken,
        `docker: ${taken}`,
        `${taken} (retrying)`,
        taken.replace('/tcp', ''),
      ].map(daemonRefusalOf),
      ['portAllocated', 'portAllocated', undefined, undefined],
    );
  });

  it('ADR-0010: a line with text before the daemon words, another daemon error, text after the port words, or nothing is no refusal', () => {
    deepStrictEqual(
      [
        `[hook] ${MOUNT_MISSING}`,
        'Error response from daemon: No such container: x',
        `${PORT_TAKEN} (retrying)`,
        '',
      ].map(daemonRefusalOf),
      [undefined, undefined, undefined, undefined],
    );
  });
});

describe('the CLI’s own account of a failure (card containers-149)', () => {
  it('F-0410 AC-21: the description comes first, then the message, then the log’s text', () => {
    deepStrictEqual(
      [
        cliDescriptionOf({
          kind: 'setupFailed',
          message: 'm',
          description: 'd',
          containerId: undefined,
        }),
        cliDescriptionOf({
          kind: 'setupFailed',
          message: 'm',
          description: '',
          containerId: undefined,
        }),
        cliDescriptionOf({kind: 'configurationFailed', message: 'x'}),
        cliDescriptionOf({kind: 'configurationFailed', message: ''}),
        cliDescriptionOf({kind: 'noResult', status: 1}),
      ],
      [
        'd',
        'm',
        'x',
        'configurationFailed, with no reason from the CLI',
        'noResult',
      ],
    );
  });
});

describe('noNameFailure (F-0304 AC-37)', () => {
  it('holds for a configuration read the CLI refused for a bare `${name}` and for nothing else', () => {
    function sentence(name: string): string {
      return `Error: '\${${name}}' in devcontainer.json can not be resolved because no environment variable name is given.`;
    }
    deepStrictEqual(
      [
        noNameFailure({
          kind: 'configurationFailed',
          message: sentence('containerEnv'),
        }),
        noNameFailure({
          kind: 'configurationFailed',
          message: sentence('localEnv'),
        }),
        noNameFailure({
          kind: 'configurationFailed',
          message:
            "'${containerEnv:A}' in devcontainer.json can not be resolved",
        }),
        noNameFailure({kind: 'configurationFailed', message: ''}),
        noNameFailure({kind: 'buildFailed', message: sentence('containerEnv')}),
      ],
      [true, true, false, false, false],
    );
  });
});

describe('the obsolete Debian 8 build output (card #5768, F-0412 7.E5)', () => {
  const JESSIE_ADDRESS =
    'http://deb.debian.org/debian/dists/jessie-updates/InRelease';

  /** Whether the output that arrives as `events`, one after the other, names the archived repository. */
  function named(...events: string[]): boolean {
    return namesObsoleteDebian(
      events.reduce(
        (seen, text) => withDebianTexts(seen, text),
        NO_DEBIAN_TEXTS,
      ),
    );
  }

  it('F-0412 AC-12, AC-24: the two texts name it on one line, on different lines or in different events in either order, and in any letter case', () => {
    deepStrictEqual(
      [
        named(`W: Failed to fetch ${JESSIE_ADDRESS}`),
        named(`Failed to fetch\n${JESSIE_ADDRESS}`),
        named(`${JESSIE_ADDRESS}\nsomething\nFailed to fetch`),
        named(`FAILED TO FETCH ${JESSIE_ADDRESS.toUpperCase()}`),
        named(`${JESSIE_ADDRESS.toUpperCase()}\nfailed to fetch`),
        named('W: Failed to fetch', JESSIE_ADDRESS),
        named(JESSIE_ADDRESS, 'other output', 'Failed to fetch'),
      ],
      [true, true, true, true, true, true, true],
    );
  });

  it('F-0412 AC-25: the JESSIE_ADDRESS without the phrase, another host, no /debian, another suite and apt’s 404 do not name it', () => {
    deepStrictEqual(
      [
        JESSIE_ADDRESS,
        'W: Failed to fetch http://mirror.example.invalid/x/dists/jessie-updates/InRelease',
        'W: Failed to fetch http://security.debian.org/debian/dists/jessie-updates/InRelease',
        'W: Failed to fetch http://deb.debian.org/dists/jessie-updates/InRelease',
        'W: Failed to fetch http://deb.debian.org/debian/dists/jessie/InRelease',
        'W: Failed to fetch http://deb.debian.org/debian/dists/stretch-updates/InRelease',
        "E: The repository 'http://deb.debian.org/debian jessie-updates Release' does not have a Release file.",
        'Unable to find expected entry main/binary-amd64/Packages in Release file',
        '',
      ].map(text => named(text)),
      [false, false, false, false, false, false, false, false, false],
    );
  });
});
