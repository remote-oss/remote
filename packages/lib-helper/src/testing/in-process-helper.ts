/**
 * @fileoverview A helper for rows that serves in the row's own process: it reads the parameters a spawn would hand a
 * real helper, from the spawn's environment, and serves `handler` on the fake endpoints with the fake clock. No
 * bundle imports this module.
 */

import {type MessageHandler, serve} from '../runtime/serve.ts';
import {
  type HelperParameters,
  PARAMETERS_VARIABLE,
  type SpawnSpecification,
} from '../client/spawn.ts';
import type {FakeClock} from './fake-clock.ts';
import type {FakeEndpointPort} from './fake-endpoint.ts';
import type {MemoryFilePort} from './memory-file-port.ts';

/** Where an in-process helper serves. */
export interface InProcessPlace {
  files: MemoryFilePort;
  endpoints: FakeEndpointPort;
  handler: MessageHandler;
  clock: FakeClock;
  /** Where the helper's log lines go. */
  logLine: (line: string) => void;
}

/** Serves the helper `specification` starts, as a real helper reads its parameters, and gives those parameters. */
export function serveInProcess(
  specification: SpawnSpecification,
  place: InProcessPlace,
): HelperParameters {
  const parameters = JSON.parse(
    String(specification.environment[PARAMETERS_VARIABLE]),
  ) as HelperParameters;
  void serve({
    ...parameters,
    files: place.files,
    handler: place.handler,
    port: place.endpoints,
    clock: place.clock.now.bind(place.clock),
    scheduler: place.clock.scheduler(),
    helloLimitMilliseconds: 500,
    logLine: place.logLine,
  });
  return parameters;
}
