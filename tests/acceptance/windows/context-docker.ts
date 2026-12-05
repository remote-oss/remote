/**
 * @fileoverview A `docker` for `dev.containers.dockerPath` with a Docker configuration of its own, which holds a context
 * that points at the run's engine, for the rows that connect through a context.
 */

import {chmodSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {
  callsIn,
  dockerExeStandIn,
  realDockerExe,
} from './docker-exe-stand-in.ts';
import {variable} from './harness.ts';

/** The Docker context the rows connect through. */
export const CONTEXT = 'f0504ctx';

/** The engine the rows' contexts point at: the one the run uses. */
function endpoint(): string {
  return process.env.DOCKER_HOST ?? 'unix:///var/run/docker.sock';
}

/** What a `docker` with a Docker configuration of its own offers the rows. */
interface ContextDocker {
  program: string;
  makeCurrent(context: string | undefined): void;
  breakDefault(broken: boolean): void;
  /** The endpoint of {@link CONTEXT}, and the calls a Windows stand-in recorded; none for the shell script's. */
  endpoint: string;
  calls(): string[];
  remove(): void;
}

/**
 * The same for a Windows client, where node cannot spawn a shell script: the compiled stand-in, steered by the files
 * `config` (its Docker configuration) and `broken`, over the real docker.exe. The context points at the run's own engine,
 * the `DOCKER_HOST` the run started with.
 */
function windowsContextDocker(): ContextDocker {
  const base = path.join(variable('HARNESS_RUN_FOLDER'), 'docker-context');
  const config = path.join(base, 'docker-config');
  const broken = path.join(base, 'broken');
  const real = realDockerExe();
  const standIn = dockerExeStandIn(base, real);
  mkdirSync(config, {recursive: true});
  writeFileSync(path.join(base, 'config'), config);
  const host = process.env.HARNESS_ENGINE_HOST ?? endpoint();
  execFileSync(
    real,
    ['context', 'create', CONTEXT, '--docker', `host=${host}`],
    {env: {...process.env, DOCKER_CONFIG: config}},
  );
  return {
    program: standIn.program,
    endpoint: host,
    calls: () => callsIn(base).map(call => call.text),
    makeCurrent: context => {
      writeFileSync(
        path.join(config, 'config.json'),
        JSON.stringify(context === undefined ? {} : {currentContext: context}),
      );
    },
    breakDefault: isBroken => {
      if (isBroken) {
        writeFileSync(broken, '');
      } else {
        rmSync(broken, {force: true});
      }
    },
    remove: () => {
      standIn.remove();
    },
  };
}

/** A `docker` for `dev.containers.dockerPath` with a config folder of its own that holds {@link CONTEXT}. */
export function contextDocker(): ContextDocker {
  if (process.platform === 'win32') {
    return windowsContextDocker();
  }
  const base = path.join(variable('HARNESS_RUN_FOLDER'), 'docker-context');
  const config = path.join(base, 'config');
  const broken = path.join(base, 'default-broken');
  const program = path.join(base, 'docker');
  const real = execFileSync('sh', ['-c', 'command -v docker'])
    .toString()
    .trim();
  mkdirSync(config, {recursive: true});
  execFileSync(
    real,
    ['context', 'create', CONTEXT, '--docker', `host=${endpoint()}`],
    {env: {...process.env, DOCKER_CONFIG: config}},
  );
  // While the default context is broken, a call that names no context cannot reach an engine.
  writeFileSync(
    program,
    `#!/bin/sh\nexport DOCKER_CONFIG=${config}\nif [ -f ${broken} ] && [ -z "$DOCKER_CONTEXT" ]; then export DOCKER_HOST=unix:///tmp/remote-oss-no-daemon.sock; fi\nexec ${real} "$@"\n`,
  );
  chmodSync(program, 0o755);
  return {
    program,
    endpoint: endpoint(),
    calls: () => [],
    makeCurrent: context => {
      writeFileSync(
        path.join(config, 'config.json'),
        JSON.stringify(context === undefined ? {} : {currentContext: context}),
      );
    },
    breakDefault: isBroken => {
      if (isBroken) {
        writeFileSync(broken, '');
      } else {
        rmSync(broken, {force: true});
      }
    },
    remove: () => {
      rmSync(base, {recursive: true, force: true});
    },
  };
}
