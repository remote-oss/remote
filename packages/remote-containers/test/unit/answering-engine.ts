import type {
  EngineHost,
  EngineRunOutcome,
} from '../../src/engine/engine-host.ts';

/** An engine whose every run ends as `answer`, recording the arguments of the runs; it spawns nothing. */
export function engineAnswering(answer: EngineRunOutcome): {
  engine: EngineHost;
  seen: string[][];
} {
  const seen: string[][] = [];
  const engine: EngineHost = {
    // eslint-disable-next-line id-length -- the port's method is named run
    run: argv => {
      seen.push([...argv]);
      return Promise.resolve(answer);
    },
    spawn: () => Promise.reject(new Error('never spawned')),
  };
  return {engine, seen};
}
