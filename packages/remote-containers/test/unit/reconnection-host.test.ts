import {deepStrictEqual} from 'node:assert';
import {encodeAuthority, registerResolver} from 'lib-authority';
import {recordingResolverEditor} from 'lib-authority/testing/recording-resolver-editor';
import {PAYLOAD, sceneOf} from './connector.fixture.ts';

const AUTHORITY = encodeAuthority({
  family: 'dev-container',
  target: {payload: PAYLOAD},
  rawHostString: PAYLOAD,
});

describe('a reconnection that finds the container stopped (card #6018)', () => {
  it('F-0410 AC-32 (c6018-gone-unhandled): a reconnection that finds the recovery container exited ends notAvailable, handled false, and the user is asked nothing', async () => {
    const scene = sceneOf();
    const events: string[] = [];
    const recording = recordingResolverEditor(events);
    const asked: string[] = [];
    await registerResolver(
      recording.editor,
      {
        family: 'dev-container',
        connector: scene.connector,
        presenter: {
          present: failed => {
            asked.push(failed.kind);
            return Promise.resolve('closeRemote');
          },
        },
        cancellable: false,
        allowsTrust: false,
        titleOf: phase => phase.name,
        startTitle: () => 'Opening',
      },
      {
        guard: () => Promise.resolve('serving'),
        resolversGranted: () => Promise.resolve(true),
      },
    );
    const resolver = recording.registered();
    await resolver?.resolve(AUTHORITY, {resolveAttempt: 1});
    scene.inspect.answer = {
      status: 'exited',
      startedAt: '2026-10-14T10:00:00Z',
    };
    const rejected = await resolver
      ?.resolve(AUTHORITY, {resolveAttempt: 2})
      .then(
        () => false,
        () => true,
      );
    deepStrictEqual(
      {
        rejected,
        notAvailable: events.filter(event => event.startsWith('notAvailable')),
        asked,
      },
      {
        rejected: true,
        notAvailable: ['notAvailable undefined false'],
        asked: [],
      },
    );
  });
});
