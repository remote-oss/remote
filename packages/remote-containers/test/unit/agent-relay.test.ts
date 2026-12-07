import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {
  type AgentConnection,
  type AgentRelayDependencies,
  agentRelayKind,
  agentVariablesOf,
  hostAgentPath,
  SOCKETS_VARIABLE,
  WINDOWS_AGENT_PIPE,
} from '../../src/relays/agent-relay.ts';

const NEVER = new AbortController().signal;

/** A fake agent connection that records what it was given and what ended it. */
function connectionOf() {
  const written: number[][] = [];
  const state = {destroyed: 0};
  const listeners = {
    data: [] as Array<(bytes: Uint8Array) => void>,
    drain: [] as Array<() => void>,
    close: [] as Array<() => void>,
  };
  const connection: AgentConnection = {
    write: bytes => {
      written.push([...bytes]);
      return false;
    },
    onData: listener => listeners.data.push(listener),
    onDrain: listener => listeners.drain.push(listener),
    onClose: listener => listeners.close.push(listener),
    destroy: () => {
      state.destroyed += 1;
    },
  };
  return {connection, written, state, listeners};
}

/** A host with `environment` on `platform`, the paths it was asked to connect to, and its logged lines. */
function hostOf(
  environment: Record<string, string | undefined>,
  platform = 'linux',
  refuse = false,
) {
  const asked: string[] = [];
  const lines: string[] = [];
  const fake = connectionOf();
  const dependencies: AgentRelayDependencies = {
    logger: createLogger(
      {write: line => lines.push(line.message)},
      {minimumLevel: () => 'debug'},
    ),
    platform,
    environment,
    connect: path => {
      asked.push(path);
      return refuse
        ? Promise.reject(new Error('refused'))
        : Promise.resolve(fake.connection);
    },
  };
  return {asked, lines, fake, kind: agentRelayKind(dependencies)};
}

describe('the ssh-agent relay kind (F-1003)', () => {
  it('names the kind on the wire and the variable the socket goes in', () => {
    const {kind} = hostOf({});
    deepStrictEqual([kind.kind, kind.variable], ['ssh-agent', 'SSH_AUTH_SOCK']);
  });

  it('connects to the process’s SSH_AUTH_SOCK only when a stream opens (BR-5)', async () => {
    const host = hostOf({SSH_AUTH_SOCK: '/run/user/1000/agent.sock'});
    const before = [...host.asked];
    await host.kind.connect(NEVER);
    deepStrictEqual([before, host.asked], [[], ['/run/user/1000/agent.sock']]);
  });

  it('pipes both ways: the stream’s bytes to the agent, the agent’s to the stream, and the end ends the connection', async () => {
    const host = hostOf({SSH_AUTH_SOCK: '/agent'});
    const end = await host.kind.connect(NEVER);
    const received: number[][] = [];
    const state = {drained: 0, closed: 0};
    end.onData(bytes => received.push([...bytes]));
    end.onDrain(() => {
      state.drained += 1;
    });
    end.onClose(() => {
      state.closed += 1;
    });
    const accepted = end.write(Uint8Array.of(1, 2));
    host.fake.listeners.data[0]?.(Uint8Array.of(9));
    host.fake.listeners.drain[0]?.();
    host.fake.listeners.close[0]?.();
    end.end();
    deepStrictEqual(
      [accepted, host.fake.written, received, state, host.fake.state.destroyed],
      [false, [[1, 2]], [[9]], {drained: 1, closed: 1}, 1],
    );
  });

  it('fails the connect, naming no bytes, when the agent does not accept', async () => {
    const host = hostOf({SSH_AUTH_SOCK: '/dead'}, 'linux', true);
    const failure = await host.kind.connect(NEVER).then(
      () => 'connected',
      (error: unknown) => String(error),
    );
    deepStrictEqual(
      [failure, host.lines],
      [
        'Error: refused',
        ['the SSH agent at /dead did not accept a connection'],
      ],
    );
  });

  it('fails the connect when the process has no agent, and connects nowhere (7.E3)', async () => {
    const host = hostOf({});
    const failure = await host.kind.connect(NEVER).then(
      () => 'connected',
      (error: unknown) => String(error),
    );
    deepStrictEqual(
      [failure, host.asked],
      ['Error: there is no SSH agent on this machine', []],
    );
  });
});

describe('where the host’s agent is (F-1003 5.0 step 3, 6.1 step 2, 6.4)', () => {
  it('is the value of SSH_AUTH_SOCK, even where nothing listens on it (AC-19)', () => {
    deepStrictEqual(
      hostAgentPath({SSH_AUTH_SOCK: '/nothing'}, 'linux'),
      '/nothing',
    );
  });

  it('is none for a variable that is set and empty, on every platform', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform =>
        hostAgentPath({SSH_AUTH_SOCK: ''}, platform),
      ),
      [undefined, undefined, undefined],
    );
  });

  it('is none for an absent variable off Windows, and the service’s pipe on Windows (AC-21)', () => {
    deepStrictEqual(
      ['linux', 'darwin', 'win32'].map(platform => hostAgentPath({}, platform)),
      [undefined, undefined, WINDOWS_AGENT_PIPE],
    );
  });
});

describe('the variables of a connection for the container (F-1003 5.0 steps 3 and 5, 6.1 step 3, BR-6)', () => {
  const variables = {
    SSH_AUTH_SOCK: '/tmp/remote-oss-abc123/ssh-agent.sock',
    OTHER: '1',
  };

  it('names the relay in both variables when the host has an agent, and leaves the others', () => {
    deepStrictEqual(agentVariablesOf(variables, true), {
      SSH_AUTH_SOCK: '/tmp/remote-oss-abc123/ssh-agent.sock',
      OTHER: '1',
      [SOCKETS_VARIABLE]: '["/tmp/remote-oss-abc123/ssh-agent.sock"]',
    });
  });

  it('leaves SSH_AUTH_SOCK out when the host has none, and still lists the socket', () => {
    deepStrictEqual(agentVariablesOf(variables, false), {
      OTHER: '1',
      [SOCKETS_VARIABLE]: '["/tmp/remote-oss-abc123/ssh-agent.sock"]',
    });
  });

  it('changes nothing for a relay host that set up no agent relay', () => {
    deepStrictEqual(agentVariablesOf({OTHER: '1'}, true), {OTHER: '1'});
  });
});
