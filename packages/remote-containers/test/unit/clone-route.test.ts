import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {HostRouteOutcome} from '../../src/open/reopen-ports.ts';
import type {CloneCommandPorts} from '../../src/volumes/clone-command.ts';
import {portsOf, setup} from './reopen.fixture.ts';
import {
  type CloneRoutePorts,
  cloneCommandOf,
} from '../../src/volumes/clone-route.ts';

/** What a row steers: the window's remote, the route's outcome, and what the command did, in order. */
interface Scene {
  remoteName: string | undefined;
  route: 'refused' | 'routed';
  calls: string[];
}

/** The routed outcome of the rows: the one the reopen's fixture makes for the host `devbox`. */
function routedOutcome(): Promise<HostRouteOutcome> {
  return portsOf(setup()).ports.hostRoute();
}

/** The command run over a scene: the ports record every call, and the clone itself stops at the first dialog. */
async function cloneOver(scene: Scene, argument?: unknown): Promise<string[]> {
  const {calls} = scene;
  const ports: CloneRoutePorts = {
    remoteName: () => scene.remoteName,
    hostRoute: () => {
      calls.push('hostRoute');
      return scene.route === 'refused'
        ? Promise.resolve({kind: 'refused', reason: 'no exec server'})
        : routedOutcome();
    },
    refused: reason => {
      calls.push(`refused ${reason}`);
      return Promise.resolve();
    },
    pinnedEngine: () => {
      calls.push('pinnedEngine');
      return Promise.resolve({context: 'ctx1'});
    },
    portsOf: (engine, route) => {
      calls.push(
        `portsOf ${JSON.stringify(engine())} ${route === undefined ? 'local' : 'routed'}`,
      );
      const cloning: CloneCommandPorts = {
        trust: {
          accepted: () => false,
          confirm: () => {
            calls.push('confirm');
            return Promise.resolve('cancel');
          },
          remember: () => Promise.resolve(),
          learnMore: () => undefined,
          takeSample: () => Promise.resolve(false),
        },
        engineReady: () => Promise.resolve(false),
        pickSource: () => Promise.resolve(undefined),
        pickGithub: () => Promise.resolve(undefined),
        precheck: () => Promise.resolve('cancelled'),
        cannotAccess: () => Promise.resolve(),
        currentRepository: () => undefined,
        engine,
        externalConfiguration: () => Promise.resolve(undefined),
        clearRecoveryNotice: () => Promise.resolve(),
        outerHop: () => undefined,
        recordTyped: () => Promise.resolve(),
        recordSample: () => Promise.resolve(),
        reload: () => Promise.resolve(),
        logger: createLogger(new MemorySink(), {minimumLevel: () => 'info'}),
      };
      return cloning;
    },
  };
  await cloneCommandOf(ports, argument);
  return calls;
}

describe('Clone Repository in Container Volume in a window on an SSH host (F-1302 AC-12, AC-13, AC-21)', () => {
  it('the route comes first, then the warning of the clone, and the ports are the host’s with the engine left to its own settings', async () => {
    deepStrictEqual(
      await cloneOver({remoteName: 'ssh-remote', route: 'routed', calls: []}),
      ['hostRoute', 'portsOf {} routed', 'confirm'],
    );
  });

  it('a refused route is one dialog with its reason, and nothing else happens: no ports, no warning', async () => {
    deepStrictEqual(
      await cloneOver({remoteName: 'ssh-remote', route: 'refused', calls: []}),
      ['hostRoute', 'refused no exec server'],
    );
  });

  it('a window that is not an SSH window never asks for the host route, and runs on this machine with its pinned engine', async () => {
    for (const remoteName of [undefined, 'wsl', 'tunnel']) {
      deepStrictEqual(
        await cloneOver({remoteName, route: 'routed', calls: []}),
        ['pinnedEngine', 'portsOf {"context":"ctx1"} local', 'confirm'],
        String(remoteName),
      );
    }
  });
});
