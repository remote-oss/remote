import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {
  type CredentialOperation,
  type CredentialRelayDependencies,
  type CredentialRun,
  credentialRelayKind,
  type DockerRequestOperation,
  IPC_VARIABLE,
  MAX_REQUEST_BYTES,
} from '../../src/relays/credential-relay.ts';
import type {HostEnd} from '../../src/relays/relay-session.ts';

const NEVER = new AbortController().signal;

/** A fake host: the requests it seen, and its logged lines; `answer` is what `git credential` gave. */
function hostOf(answer: CredentialRun = {status: 0, stdout: '', stderr: ''}) {
  const seen: Array<[CredentialOperation, string]> = [];
  const dockerSeen: Array<[DockerRequestOperation, string]> = [];
  const lines: string[] = [];
  const dependencies: CredentialRelayDependencies = {
    logger: createLogger(
      {write: line => lines.push(line.message)},
      {minimumLevel: () => 'debug'},
    ),
    runCredential: (operation, input) => {
      seen.push([operation, input]);
      return Promise.resolve(answer);
    },
    runDockerCredential: (operation, input) => {
      dockerSeen.push([operation, input]);
      return Promise.resolve(answer);
    },
  };
  return {seen, dockerSeen, lines, kind: credentialRelayKind(dependencies)};
}

/** A stream's host end with what it sent back, and whether it closed. */
async function opened(kind: ReturnType<typeof credentialRelayKind>) {
  const end: HostEnd = await kind.connect(NEVER);
  const received: Buffer[] = [];
  const state = {closed: 0};
  end.onData(bytes => received.push(Buffer.from(bytes)));
  end.onClose(() => {
    state.closed += 1;
  });
  return {
    end,
    state,
    answer: () => Buffer.concat(received).toString('utf8'),
  };
}

/** Lets the pending promises settle. */
function settled(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

/** The bytes of a request line; `tool` is left out of it when it is not given. */
function REQUEST(operation: string, input: string, tool?: string): Buffer {
  return Buffer.from(`${JSON.stringify({tool, operation, input})}
`);
}

/** What each of `lines` got on its own stream, and how many runs the host made of them in all. */
async function closedWithNoRun(
  host: ReturnType<typeof hostOf>,
  lines: readonly Buffer[],
) {
  const closed: Array<[string, number]> = [];
  for (const line of lines) {
    const stream = await opened(host.kind);
    stream.end.write(line);
    await settled();
    closed.push([stream.answer(), stream.state.closed]);
  }
  return {closed, runs: host.seen.length + host.dockerSeen.length};
}

describe('the host end of the credential relay (card containers-181)', () => {
  it('F-1002 BR-11 (c181-host-end-part): the kind is ipc, with the variable REMOTE_CONTAINERS_IPC', () => {
    const {kind} = hostOf();
    deepStrictEqual(
      [kind.kind, kind.variables('/p'), IPC_VARIABLE],
      ['ipc', {REMOTE_CONTAINERS_IPC: '/p'}, 'REMOTE_CONTAINERS_IPC'],
    );
  });

  it('F-1002 AC-22 (c181-host-end-part): a request runs the host’s git credential for its operation, and the answer is one line of its standard output and error output, after which the stream closes', async () => {
    const host = hostOf({
      status: 0,
      stdout: 'username=u\npassword=p\n',
      stderr: 'note\n',
    });
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('fill', 'protocol=https\nhost=example.invalid\n'));
    await settled();
    deepStrictEqual(
      [host.seen, JSON.parse(stream.answer()), stream.state.closed],
      [
        [['fill', 'protocol=https\nhost=example.invalid\n']],
        {stdout: 'username=u\npassword=p\n', stderr: 'note\n'},
        1,
      ],
    );
  });

  it('F-1002 AC-22 (c181-host-end-part): approve and reject are run as such', async () => {
    const host = hostOf();
    for (const operation of ['approve', 'reject']) {
      const stream = await opened(host.kind);
      stream.end.write(REQUEST(operation, 'host=h\n'));
      await settled();
    }
    deepStrictEqual(
      host.seen.map(([operation]) => operation),
      ['approve', 'reject'],
    );
  });

  it('brief-personalization §2: a request that arrives in pieces is run once, when its line is complete', async () => {
    const host = hostOf();
    const stream = await opened(host.kind);
    const request = REQUEST('fill', 'host=h\n');
    stream.end.write(request.subarray(0, 5));
    await settled();
    const before = host.seen.length;
    stream.end.write(request.subarray(5));
    await settled();
    deepStrictEqual([before, host.seen.length], [0, 1]);
  });

  it('brief-personalization §2: a request that is not a line of the protocol is closed with no answer and no run', async () => {
    const host = hostOf();
    const cases = [
      'not json\n',
      '[]\n',
      '{"op": "fill"}\n',
      '{"op": "delete", "input": ""}\n',
      '{"op": "fill", "input": 5}\n',
      'null\n',
    ];
    const results: Array<[string, number]> = [];
    for (const line of cases) {
      const stream = await opened(host.kind);
      stream.end.write(Buffer.from(line));
      await settled();
      results.push([stream.answer(), stream.state.closed]);
    }
    deepStrictEqual([results, host.seen.length], [cases.map(() => ['', 1]), 0]);
  });

  it('F-1002 BR-19 (c181-host-end-part): a request whose operation is not fill, approve or reject, spelled as Git’s other subcommands, options or other cases, is closed with no answer and no run', async () => {
    const host = hostOf();
    const results: Array<[string, number]> = [];
    for (const operation of [
      'get',
      'erase',
      'store',
      '--help',
      'FILL',
      'fill ',
      '',
      'constructor',
    ]) {
      const stream = await opened(host.kind);
      stream.end.write(REQUEST(operation, 'host=example.com\n'));
      await settled();
      results.push([stream.answer(), stream.state.closed]);
    }
    deepStrictEqual(
      [results, host.seen.length],
      [Array.from({length: 8}, () => ['', 1]), 0],
    );
  });

  it('brief-personalization §2: a request over the size cap with no line end is closed, and runs nothing', async () => {
    const host = hostOf();
    const stream = await opened(host.kind);
    stream.end.write(Buffer.alloc(MAX_REQUEST_BYTES + 1, 0x61));
    await settled();
    deepStrictEqual(
      [
        stream.state.closed,
        host.seen.length,
        host.lines.some(line => line.includes('size cap')),
      ],
      [1, 0, true],
    );
  });

  it('brief-personalization §2: a stream the relay ends before the answer gets none, and later bytes run nothing', async () => {
    const host = hostOf();
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('fill', 'host=h\n'));
    stream.end.end();
    await settled();
    stream.end.write(REQUEST('fill', 'host=again\n'));
    await settled();
    deepStrictEqual([stream.answer(), host.seen.length], ['', 1]);
  });

  it('F-1002 BR-19 (c181-host-end-part): the log names the operation and its status, and none of the request or the answer', async () => {
    const host = hostOf({
      status: 128,
      stdout: 'password=secret-value\n',
      stderr: 'fatal: could not read Username\n',
    });
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('fill', 'host=h\npassword=secret-value\n'));
    await settled();
    deepStrictEqual(host.lines, [
      'a credential request (fill) ended with status 128',
    ]);
  });

  it('coverage-4387: the ipc end never drains, so a drain listener stays silent while its request is still answered and the stream still closes', async () => {
    const host = hostOf({status: 0, stdout: 'username=u\n', stderr: ''});
    const stream = await opened(host.kind);
    let drained = 0;
    stream.end.onDrain(() => {
      drained += 1;
    });
    stream.end.write(REQUEST('fill', 'host=h\n'));
    await settled();
    deepStrictEqual(
      [drained, host.seen, JSON.parse(stream.answer()), stream.state.closed],
      [0, [['fill', 'host=h\n']], {stdout: 'username=u\n', stderr: ''}, 1],
    );
  });

  it('F-1002 7.E4 (c181-host-end-part): a run that ended with no status is told as such, and still answers with what it printed', async () => {
    const host = hostOf({status: null, stdout: '', stderr: 'spawn git ENOENT'});
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('fill', 'host=h\n'));
    await settled();
    deepStrictEqual(
      [host.lines, JSON.parse(stream.answer())],
      [
        ['a credential request (fill) ended with no status'],
        {stdout: '', stderr: 'spawn git ENOENT'},
      ],
    );
  });

  it('F-1005 AC-18 (the tool of the ipc request): a request that names the tool docker-credential is answered by the Docker end with its subcommand and input, and not by Git', async () => {
    const host = hostOf({status: 0, stdout: 'answer', stderr: ''});
    const operations = ['get', 'store', 'erase', 'list'];
    for (const operation of operations) {
      const stream = await opened(host.kind);
      stream.end.write(
        REQUEST(operation, `in-${operation}`, 'docker-credential'),
      );
      await settled();
    }
    deepStrictEqual(
      [host.dockerSeen, host.seen],
      [operations.map(operation => [operation, `in-${operation}`]), []],
    );
  });

  it('F-1005 AC-15 (the tool of the ipc request): a Docker answer carries the helper’s exit status next to its output, and a Git answer carries none', async () => {
    const host = hostOf({
      status: 1,
      stdout: 'credentials not found',
      stderr: '',
    });
    const dockerStream = await opened(host.kind);
    dockerStream.end.write(
      REQUEST('get', 'registry.example', 'docker-credential'),
    );
    const gitStream = await opened(host.kind);
    gitStream.end.write(REQUEST('fill', 'host=h\n', 'git-credential'));
    await settled();
    deepStrictEqual(
      [JSON.parse(dockerStream.answer()), JSON.parse(gitStream.answer())],
      [
        {stdout: 'credentials not found', stderr: '', status: 1},
        {stdout: 'credentials not found', stderr: ''},
      ],
    );
  });

  it('F-1005 AC-15 (the tool of the ipc request): a Docker run that ended with no status is answered with status 1', async () => {
    const host = hostOf({status: null, stdout: '', stderr: ''});
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('get', 'registry.example', 'docker-credential'));
    await settled();
    deepStrictEqual(JSON.parse(stream.answer()), {
      stdout: '',
      stderr: '',
      status: 1,
    });
  });

  it('F-1005 AC-44 (the tool of the ipc request): a Docker request with a subcommand outside get, store, erase and list, or with a Git operation, is closed with no answer and no run', async () => {
    const host = hostOf();
    const lines = ['fill', 'version', 'GET', '', 'get ', '--help'].map(
      operation => REQUEST(operation, 'x', 'docker-credential'),
    );
    deepStrictEqual(await closedWithNoRun(host, lines), {
      closed: lines.map(() => ['', 1]),
      runs: 0,
    });
  });

  it('F-1005 AC-44 (c5952-other-request): the operation other is answered by the Docker end for the tool docker-credential with its input, and is closed with no run for the tool git-credential and for a request with no tool', async () => {
    const accepted = hostOf({status: 1, stdout: 'text', stderr: ''});
    const stream = await opened(accepted.kind);
    stream.end.write(REQUEST('other', 'in', 'docker-credential'));
    await settled();
    const refused = hostOf();
    deepStrictEqual(
      [
        accepted.dockerSeen,
        accepted.seen,
        JSON.parse(stream.answer()),
        await closedWithNoRun(refused, [
          REQUEST('other', 'x', 'git-credential'),
          REQUEST('other', 'x'),
        ]),
      ],
      [
        [['other', 'in']],
        [],
        {stdout: 'text', stderr: '', status: 1},
        {
          closed: [
            ['', 1],
            ['', 1],
          ],
          runs: 0,
        },
      ],
    );
  });

  it('F-1005 AC-44 (the tool of the ipc request): a Git operation named by a request of the tool docker-credential, a tool that is unknown or not a string, and a Git subcommand under the tool git-credential, are closed with no run', async () => {
    const host = hostOf();
    const lines = [
      REQUEST('get', 'x', 'git-credential'),
      REQUEST('fill', 'x', 'ssh-agent'),
      REQUEST('fill', 'x', 'constructor'),
      REQUEST('fill', 'x', ''),
      Buffer.from('{"tool":5,"operation":"fill","input":"x"}\n'),
      Buffer.from('{"tool":null,"operation":"fill","input":"x"}\n'),
    ];
    deepStrictEqual(await closedWithNoRun(host, lines), {
      closed: lines.map(() => ['', 1]),
      runs: 0,
    });
  });

  it('F-1005 AC-18 (the tool of the ipc request): a request with the tool git-credential is Git’s, as one with no tool is', async () => {
    const host = hostOf();
    const stream = await opened(host.kind);
    stream.end.write(REQUEST('fill', 'host=h\n', 'git-credential'));
    await settled();
    deepStrictEqual([host.seen, host.dockerSeen], [[['fill', 'host=h\n']], []]);
  });

  it('F-1005 BR-10 (R-26): the log names a Docker request’s subcommand and status, and none of its input or answer', async () => {
    const host = hostOf({
      status: 0,
      stdout: '{"Secret":"secret-value"}',
      stderr: '',
    });
    const stream = await opened(host.kind);
    stream.end.write(
      REQUEST('get', 'secret-registry.example', 'docker-credential'),
    );
    await settled();
    deepStrictEqual(host.lines, [
      'a Docker credential request (get) ended with status 0',
    ]);
  });
});
