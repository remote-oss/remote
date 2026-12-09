import {deepStrictEqual} from 'node:assert';
import {
  ENDPOINT_LIFE_MILLISECONDS,
  memoizedEndpoint,
} from '../../src/engine/endpoint-memo.ts';

const CANCELLATION = new AbortController().signal;

/** A memo over a reader that gives `addresses` one after the other, with a clock and settings the test moves. */
function sceneOf(addresses: Array<string | undefined>) {
  const scene = {now: 0, settings: '{}', reads: 0};
  const endpoint = memoizedEndpoint({
    read: () => {
      scene.reads += 1;
      return Promise.resolve(addresses.shift());
    },
    settings: () => scene.settings,
    clock: () => scene.now,
  });
  return {scene, endpoint};
}

describe('the address the Docker CLI talks to, kept for a short while (card #3605, F-0205)', () => {
  it('F-0205 AC-34: an address is read once while it is young and its settings are the same, and again when it is old', async () => {
    const {scene, endpoint} = sceneOf(['ssh://first', 'ssh://second']);
    const seen = [await endpoint(CANCELLATION)];
    scene.now = ENDPOINT_LIFE_MILLISECONDS - 1;
    seen.push(await endpoint(CANCELLATION));
    scene.now = ENDPOINT_LIFE_MILLISECONDS;
    seen.push(await endpoint(CANCELLATION));
    deepStrictEqual(
      [seen, scene.reads],
      [['ssh://first', 'ssh://first', 'ssh://second'], 2],
    );
  });

  it('F-0205 AC-34: a change of the engine settings reads the address again at once', async () => {
    const {scene, endpoint} = sceneOf(['tcp://a:1', 'ssh://b']);
    const seen = [await endpoint(CANCELLATION)];
    scene.settings = '{"DOCKER_HOST":"ssh://b"}';
    seen.push(await endpoint(CANCELLATION));
    deepStrictEqual([seen, scene.reads], [['tcp://a:1', 'ssh://b'], 2]);
  });

  it('F-0205 AC-34: an address that could not be read is not kept', async () => {
    const {endpoint, scene} = sceneOf([undefined, 'ssh://later']);
    const seen = [await endpoint(CANCELLATION), await endpoint(CANCELLATION)];
    deepStrictEqual([seen, scene.reads], [[undefined, 'ssh://later'], 2]);
  });
});
