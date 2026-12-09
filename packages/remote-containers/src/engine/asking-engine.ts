/**
 * @fileoverview The engine of one operation against an SSH Docker endpoint: each `docker` process it starts gets a
 * relay of its own, so that the questions `ssh` asks go to the window's router as this operation's questions, in the
 * operation's mode and for the endpoint the process talks to. The relay ends with the process. An endpoint that is not
 * an `ssh://` one gets the engine as it is.
 */

import type {AskpassRelay} from '../volumes/askpass-relay.ts';
import type {
  EngineHost,
  EngineInput,
  EngineOptions,
  EngineRunOutcome,
  EngineSpawn,
} from './engine-host.ts';
import {sshHostOf} from './ssh-endpoint.ts';
import {
  operationOf,
  type QuestionMode,
  type QuestionOperation,
  type QuestionOutcome,
  type QuestionRouter,
} from './ssh-questions.ts';

/** What the asking engine needs of its surroundings. */
export interface AskingPorts {
  /** The router of the window: its memory and its boxes are shared by every operation. */
  router: QuestionRouter;
  /** The address the Docker CLI talks to now; none when it can't be read. */
  endpoint(cancellation: AbortSignal): Promise<string | undefined>;
  /** Opens a relay whose questions are put to `ask`, which gives the answer or nothing when the question is refused. */
  openRelay(
    ask: (question: string) => Promise<string | undefined>,
  ): Promise<AskpassRelay>;
}

/** The relay of one process, and what it adds to the process's environment. */
interface Asking {
  relay: AskpassRelay;
}

/** A new outcome, with nothing yet come of the questions. */
export function freshOutcome(): QuestionOutcome {
  return operationOf('automatic', '').outcome;
}

/**
 * The engine over `engine` whose `docker` processes against an SSH endpoint ask through `ports` in `mode`. What the
 * questions of all its processes come to is added to `outcome`, which the caller reads when its operation is over.
 */
export function askingEngine(
  engine: EngineHost,
  ports: AskingPorts,
  mode: QuestionMode,
  outcome: QuestionOutcome = freshOutcome(),
): EngineHost {
  /** Opens the relay of a process that talks to an SSH endpoint; none when the endpoint is another kind. */
  async function askingFor(
    cancellation: AbortSignal,
  ): Promise<Asking | undefined> {
    const endpoint = await ports.endpoint(cancellation);
    if (endpoint === undefined || sshHostOf(endpoint) === undefined) {
      return undefined;
    }
    const operation: QuestionOperation = {
      ...operationOf(mode, endpoint),
      outcome,
    };
    return {
      relay: await ports.openRelay(async question => {
        const result = await ports.router.askQuestion(operation, question);
        return result.kind === 'answer' ? result.text : undefined;
      }),
    };
  }

  /** `options` with the relay's variables, which the caller's own cannot replace. */
  function optionsWith(asking: Asking, options: EngineOptions): EngineOptions {
    return {
      ...options,
      environment: {...options.environment, ...asking.relay.environment},
    };
  }

  return {
    run: async (
      argv: readonly string[],
      input: EngineInput,
      options: EngineOptions,
    ): Promise<EngineRunOutcome> => {
      const asking = await askingFor(options.cancellation);
      if (asking === undefined) {
        return engine.run(argv, input, options);
      }
      try {
        return await engine.run(argv, input, optionsWith(asking, options));
      } finally {
        await asking.relay.close();
      }
    },
    spawn: async (
      argv: readonly string[],
      options: EngineOptions,
    ): Promise<EngineSpawn> => {
      const asking = await askingFor(options.cancellation);
      if (asking === undefined) {
        return engine.spawn(argv, options);
      }
      let spawned: EngineSpawn;
      try {
        spawned = await engine.spawn(argv, optionsWith(asking, options));
      } catch (thrown) {
        await asking.relay.close();
        throw thrown;
      }
      if (spawned.kind === 'failed') {
        await asking.relay.close();
      } else {
        void spawned.process.exited.then(() => asking.relay.close());
      }
      return spawned;
    },
  };
}
