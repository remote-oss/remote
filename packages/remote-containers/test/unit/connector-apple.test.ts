import {deepStrictEqual} from 'node:assert';
import type {AppleContainer} from '../../src/attach/apple-containers.ts';
import {
  applePayloadOf,
  applePickKeyOf,
} from '../../src/attach/apple-payload.ts';
import type {ContainerConnector} from '../../src/connect/connector.ts';
import {inputOf, sceneOf} from './connector.fixture.ts';
import {fakeEngine, type ProcessScript} from './fake-engine.ts';

const TARGET: AppleContainer = {name: 'web', image: 'nginx:1'};
const PAYLOAD = applePayloadOf(TARGET);

/** Prints `text`, then ends with `status`, once the script it was given has been read. */
function tells(text: string, status = 0): ProcessScript {
  return async process => {
    await process.stdinEnded;
    process.print(text);
    process.exit(status);
  };
}

/** A `container` that tells `user` first, runs later scripts silently, and lists the container `web` as running. */
function containerProgram(user: string, status = 0) {
  const program = fakeEngine(
    tells(`${user}\n`, status),
    ...Array<ProcessScript>(8).fill(tells('')),
  );
  program.answer = {
    kind: 'ran',
    status: 0,
    stdout: JSON.stringify([
      {configuration: {id: 'web', image: {reference: 'nginx:1'}}},
    ]),
    stderr: '',
  };
  return program;
}

/** What the connect ended as: `connected`, or the kind of the failure. */
function endedAs(
  result: Awaited<ReturnType<ContainerConnector['connect']>>,
): string {
  return 'connectionToken' in result ? 'connected' : result.kind;
}

describe('the connect of an Apple container window (card 3033, second part)', () => {
  it('F-0605 AC-14, AC-18, BR-11: the server runs as the container’s own user, with nothing merged, through container exec --interactive and no --user', async () => {
    const program = containerProgram('root');
    const scene = sceneOf({}, {apple: program});
    const result = await scene.connector.connect(inputOf(PAYLOAD));
    const [request] = scene.serverRequests;
    deepStrictEqual(
      {
        trusted: 'connectionToken' in result && result.trusted,
        user: request?.remoteUser,
        mounted: request?.volumeMounted,
        rootIsChannel: request?.rootChannel === request?.channel,
        firstArguments: program.processes[0]?.argv.slice(0, 4),
        namesUser: program.processes[0]?.argv.includes('--user'),
        prepared: scene.prepared.length,
      },
      {
        trusted: true,
        user: 'root',
        mounted: false,
        rootIsChannel: true,
        firstArguments: ['exec', '--interactive', 'web', 'sh'],
        namesUser: false,
        prepared: 0,
      },
    );
  });

  it('card #4979: a held Apple container connection holds container as its program and no engine of another host', async () => {
    const scene = sceneOf({}, {apple: containerProgram('root')});
    await scene.connector.connect(inputOf(PAYLOAD));
    const held = scene.connector.heldConnection();
    deepStrictEqual(
      [held?.dockerPath, held?.engineHost],
      ['container', 'local'],
    );
  });

  it('F-0605 AC-14: the relay is identified by the container’s name and no Docker call is made; the held connection is no Docker window and reads its state from the listing', async () => {
    const program = containerProgram('root');
    const scene = sceneOf({}, {apple: program});
    await scene.connector.connect(inputOf(PAYLOAD));
    const held = scene.connector.heldConnection();
    deepStrictEqual(
      {
        relay: scene.relayRequests[0]?.containerId,
        dockerCalls: scene.engineCalls,
        notDocker: held?.podWindow,
        id: held?.containerId,
        state: program.runs[0],
      },
      {
        relay: 'web',
        dockerCalls: [],
        notDocker: true,
        id: 'web',
        state: ['ls', '--format', 'json'],
      },
    );
  });

  it('F-0605 AC-14: a user the container cannot tell ends the connect as a setup failure before any server step, and a cancel while it is told ends it as cancelled', async () => {
    const silent = sceneOf({}, {apple: containerProgram('', 1)});
    const failed = await silent.connector.connect(inputOf(PAYLOAD));
    const hanging = sceneOf(
      {},
      {apple: fakeEngine(() => new Promise<void>(() => undefined))},
    );
    const connecting = hanging.connector.connect(inputOf(PAYLOAD));
    await new Promise(resolve => setImmediate(resolve));
    hanging.connector.cancel();
    deepStrictEqual(
      {
        failed: endedAs(failed),
        failedSteps: silent.serverRequests.length,
        cancelled: endedAs(await connecting),
        cancelledSteps: hanging.serverRequests.length,
      },
      {
        failed: 'containerSetupFailed',
        failedSteps: 0,
        cancelled: 'cancelled',
        cancelledSteps: 0,
      },
    );
  });

  it('F-0605 AC-14: a name that could look like an option, or a payload with no apple dependency to read it, ends as a malformed authority with no container call', async () => {
    const program = containerProgram('root');
    const [option, unread] = [sceneOf({}, {apple: program}), sceneOf()];
    const refused = await option.connector.connect(
      inputOf(applePayloadOf({...TARGET, name: '--user=root'})),
    );
    const ignored = await unread.connector.connect(inputOf(PAYLOAD));
    deepStrictEqual(
      [
        endedAs(refused),
        endedAs(ignored),
        program.processes.length + program.runs.length,
      ],
      ['malformedAuthority', 'malformedAuthority', 0],
    );
  });

  it('F-0605 AC-14: a container never picked asks for the attach warning, and declined nothing runs and nothing is recorded; confirmed it is recorded by name; one the command recorded connects with no question', async () => {
    const declining = containerProgram('root');
    const [declined, confirmed, recorded] = [
      sceneOf({}, {apple: declining}),
      sceneOf({}, {apple: containerProgram('root')}),
      sceneOf({}, {apple: containerProgram('root')}),
    ];
    declined.confirmAnswer = false;
    recorded.attachPicks.push(applePickKeyOf(TARGET));
    const ended = [];
    for (const scene of [declined, confirmed, recorded]) {
      ended.push(endedAs(await scene.connector.connect(inputOf(PAYLOAD))));
    }
    deepStrictEqual(
      {
        ended,
        questions: [declined, confirmed, recorded].map(
          scene => scene.confirmations,
        ),
        records: [declined, confirmed, recorded].map(
          scene => scene.attachPicks,
        ),
        declinedRuns: declining.processes.length + declining.runs.length,
      },
      {
        ended: ['attachWarningRefused', 'connected', 'connected'],
        questions: [1, 1, 0],
        records: [[], [applePickKeyOf(TARGET)], [applePickKeyOf(TARGET)]],
        declinedRuns: 0,
      },
    );
  });
});
