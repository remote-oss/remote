import type {EngineRunOutcome} from '../../src/engine/engine-host.ts';

/** `docker inspect`'s JSON for the container `containerId` named `name` in `state`. */
export function inspectedJson(
  name: string,
  containerId: string,
  state = 'running',
): string {
  return JSON.stringify([
    {
      // eslint-disable-next-line id-length -- the engine's own member is named Id
      Id: containerId,
      Name: `/${name}`,
      Created: '2026-11-03T10:00:00Z',
      Config: {Image: 'alpine:latest'},
      State: {Status: state},
    },
  ]);
}

/** A run that ended with `status` and printed `stdout`. */
export function exits(status: number, stdout = ''): EngineRunOutcome {
  return {kind: 'ran', status, stdout, stderr: ''};
}

/** What the engine answers for the container `web` of id `containerId` in `state` (none: no such container) and the Alpine step by `alpine`. */
export function attachedAnswerOf(
  state: string | undefined,
  containerId: string,
  alpine = 1,
): (argv: readonly string[]) => EngineRunOutcome | undefined {
  return argv => {
    if (argv[0] === 'inspect') {
      return state === undefined || argv[3] !== 'web'
        ? {kind: 'ran', status: 1, stdout: '', stderr: 'No such container'}
        : exits(0, inspectedJson('web', containerId, state));
    }
    if (argv[0] === 'exec' && argv.includes('sh')) {
      return exits(0, 'node\n');
    }
    if (argv[0] === 'exec' && argv.includes('id')) {
      return exits(0, '1000\n');
    }
    if (argv[0] === 'exec') {
      return exits(alpine);
    }
    return argv[0] === 'start' || argv[0] === 'unpause' ? exits(0) : undefined;
  };
}
