import {deepStrictEqual} from 'node:assert';
import {
  type AttributeSteps,
  forwarderOf,
  type TunnelHost,
} from '../../src/ports/forwarder.ts';

interface Scene {
  /** What happened, in order: the clearing, each wait of the window, each tunnel opened, the restoring. */
  order: string[];
  attributes: AttributeSteps;
  opened: unknown[];
  errors: string[];
  warned: string[];
  forwarder: ReturnType<typeof forwarderOf>;
}

/** The forwarder over fakes; the ports in `refused` reject, and with `held` no tunnel resolves. */
function sceneOf(
  refused: readonly number[] = [],
  {held = false, holdsFor = 0}: {held?: boolean; holdsFor?: number} = {},
): Scene {
  let polls = 0;
  let now = 0;
  const scene: Scene = {
    order: [],
    attributes: {
      clear: () => {
        scene.order.push('clear');
        return Promise.resolve();
      },
      restore: () => {
        scene.order.push('restore');
        return Promise.resolve();
      },
    },
    opened: [],
    errors: [],
    warned: [],
    forwarder: undefined as never,
  };
  const tunnels: TunnelHost = {
    openTunnel: options => {
      scene.opened.push(options);
      scene.order.push(`open ${String(options.remoteAddress.port)}`);
      if (held) {
        return new Promise(() => undefined);
      }
      return refused.includes(options.remoteAddress.port)
        ? Promise.reject(new Error('refused'))
        : Promise.resolve({});
    },
  };
  scene.forwarder = forwarderOf({
    tunnels,
    showError: text => {
      scene.errors.push(text);
    },
    logger: {
      warn: message => {
        scene.warned.push(message);
      },
    },
    translate: template => template,
    windowHoldsRequireLocalPort: () => {
      polls += 1;
      return holdsFor < 0 || polls <= holdsFor;
    },
    clock: () => now,
    pause: milliseconds => {
      now += milliseconds;
      scene.order.push('wait');
      return Promise.resolve();
    },
  });
  return scene;
}

/** Lets the promises that are ready settle. */
async function settled(): Promise<void> {
  await new Promise(resolve => {
    setImmediate(resolve);
  });
}

describe('the forwarder (card containers-72)', () => {
  it('F-1101 AC-1, BR-27: one tunnel is opened per forward, in order, with no label and no local port', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: [3000, 'side:4000'],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(scene.opened, [
      {remoteAddress: {host: 'localhost', port: 3000}},
      {remoteAddress: {host: 'side', port: 4000}},
    ]);
  });

  it('F-1101 AC-18, BR-11: 443 and 8443 open with https, and a third port with no protocol', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: [443, 8443, 9000],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(scene.opened, [
      {remoteAddress: {host: 'localhost', port: 443}, protocol: 'https'},
      {remoteAddress: {host: 'localhost', port: 8443}, protocol: 'https'},
      {remoteAddress: {host: 'localhost', port: 9000}},
    ]);
  });

  it('F-1101 AC-18: a port whose attributes set a protocol is opened without https', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: [443],
        portsAttributes: {'443': {protocol: 'http'}},
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(scene.opened, [
      {remoteAddress: {host: 'localhost', port: 443}},
    ]);
  });

  it('F-1101 AC-16, S278: each dashed entry shows one error notice with its text, and the forwards go on', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: [3000, '-3000', -5],
        portsAttributes: {'-7': {}},
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(
      [scene.errors, scene.opened],
      [
        [
          'Port number must not start with a dash: -3000',
          'Port number must not start with a dash: -5',
          'Port number must not start with a dash: -7',
        ],
        [{remoteAddress: {host: 'localhost', port: 3000}}],
      ],
    );
  });

  it('F-1101 AC-13: a configuration with nothing dashed shows nothing', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: [3000],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(scene.errors, []);
  });

  it('F-1101 BR-16: a refused tunnel is logged once and dropped, shows nothing, and the next forward is still opened', async () => {
    const scene = sceneOf([3000]);
    await scene.forwarder.forward(
      {
        forwardPorts: [3000, 4000],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    deepStrictEqual(
      [scene.warned, scene.errors, scene.opened.length],
      [['the forward of localhost:3000 was refused: refused'], [], 2],
    );
  });

  it('F-1101 BR-16: a refusal that is not an error is logged as its text', async () => {
    const warned: string[] = [];
    const forwarder = forwarderOf({
      tunnels: {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- a refusal that is not an Error
        openTunnel: () => Promise.reject('plain'),
      },
      showError: () => undefined,
      logger: {
        warn: message => {
          warned.push(message);
        },
      },
      translate: template => template,
      windowHoldsRequireLocalPort: () => false,
      clock: () => 0,
      pause: () => Promise.resolve(),
    });
    await forwarder.forward(
      {
        forwardPorts: [3000],
        portsAttributes: undefined,
        otherPortsAttributes: undefined,
      },
      {clear: () => Promise.resolve(), restore: () => Promise.resolve()},
    );
    deepStrictEqual(warned, [
      'the forward of localhost:3000 was refused: plain',
    ]);
  });

  it('F-1101 BR-28: every forward is requested at once, after the notices, without waiting for any of them to open', async () => {
    const scene = sceneOf([], {held: true});
    void scene.forwarder.forward(
      {
        forwardPorts: [3000, 4000, '-5'],
        portsAttributes: {'3000': {label: 'Web'}},
        otherPortsAttributes: undefined,
      },
      scene.attributes,
    );
    await settled();
    deepStrictEqual(
      [scene.errors.length, scene.opened],
      [
        1,
        [
          {remoteAddress: {host: 'localhost', port: 3000}},
          {remoteAddress: {host: 'localhost', port: 4000}},
        ],
      ],
    );
  });

  it('F-1101 AC-1: a connection that declares nothing opens nothing', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(undefined, scene.attributes);
    deepStrictEqual([scene.opened, scene.errors], [[], []]);
  });

  const DECLARED = {
    forwardPorts: [3000],
    portsAttributes: undefined,
    otherPortsAttributes: undefined,
  };

  it('F-1101 AC-7: the attributes are cleared, then the window is read until it holds no requireLocalPort, then the tunnels open, then the attributes are restored', async () => {
    const scene = sceneOf([], {holdsFor: 2});
    await scene.forwarder.forward(DECLARED, scene.attributes);
    deepStrictEqual(scene.order, [
      'clear',
      'wait',
      'wait',
      'open 3000',
      'restore',
    ]);
  });

  it('F-1101 AC-7: a window that holds requireLocalPort for the whole bound is waited on for 5 s, a line says so, and the tunnels open anyway', async () => {
    const scene = sceneOf([], {holdsFor: -1});
    await scene.forwarder.forward(DECLARED, scene.attributes);
    deepStrictEqual(
      [
        scene.order.filter(step => step === 'wait').length,
        scene.order.slice(-2),
        scene.warned,
      ],
      [
        50,
        ['open 3000', 'restore'],
        [
          'requireLocalPort still set after 5 s; forwarding the declared ports anyway',
        ],
      ],
    );
  });

  it('F-1101 AC-7: a connection with no forward still clears and restores the attributes', async () => {
    const scene = sceneOf();
    await scene.forwarder.forward(
      {
        forwardPorts: undefined,
        portsAttributes: undefined,
        otherPortsAttributes: {requireLocalPort: true},
      },
      scene.attributes,
    );
    deepStrictEqual(scene.order, ['clear', 'restore']);
  });
});
