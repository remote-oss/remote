import {deepStrictEqual} from 'node:assert';
import {engineEnvironment} from './acceptance-engine.ts';

/** The run's engine as the platform workflow's Windows job reaches it, through the engine stand-in. */
const ENGINE = 'tcp://127.0.0.1:2375';

describe('acceptance-engine (#4476)', () => {
  it("#4476: a harness docker in a launch that dropped DOCKER_HOST reaches the run's engine, HARNESS_ENGINE_HOST", () => {
    deepStrictEqual(
      engineEnvironment({HARNESS_ENGINE_HOST: ENGINE, PATH: '/bin'}),
      {HARNESS_ENGINE_HOST: ENGINE, PATH: '/bin', DOCKER_HOST: ENGINE},
    );
  });

  it('#4476: a launch that keeps DOCKER_HOST, or a run that started with none, gives the docker its environment as it is', () => {
    deepStrictEqual(
      [
        engineEnvironment({
          HARNESS_ENGINE_HOST: ENGINE,
          DOCKER_HOST: 'tcp://127.0.0.1:2376',
        }),
        engineEnvironment({PATH: '/bin'}),
        engineEnvironment({HARNESS_ENGINE_HOST: '', PATH: '/bin'}),
      ],
      [
        {HARNESS_ENGINE_HOST: ENGINE, DOCKER_HOST: 'tcp://127.0.0.1:2376'},
        {PATH: '/bin'},
        {HARNESS_ENGINE_HOST: '', PATH: '/bin'},
      ],
    );
  });
});
