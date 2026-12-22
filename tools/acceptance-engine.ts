/**
 * @fileoverview acceptance-engine: the engine a `docker` the harness runs for a row reaches (#4476). A launch that drops
 * `DOCKER_HOST` from its environment (containers-ports-ctx) drops it from the test process too, and with no
 * `DOCKER_HOST` a Windows client's `docker` asks the default named pipe, which no engine of the run answers; the run's
 * own engine stays in `HARNESS_ENGINE_HOST`, the `DOCKER_HOST` the run started with.
 */

/**
 * The environment of a `docker` the harness runs in `environment`: `environment` with `DOCKER_HOST` set to the run's
 * engine, `HARNESS_ENGINE_HOST`, when the launch dropped `DOCKER_HOST`; `environment` itself when it has one, or when the
 * run started with none.
 */
export function engineEnvironment(
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const engine = environment.HARNESS_ENGINE_HOST;
  return environment.DOCKER_HOST === undefined &&
    engine !== undefined &&
    engine !== ''
    ? {...environment, DOCKER_HOST: engine}
    : {...environment};
}
