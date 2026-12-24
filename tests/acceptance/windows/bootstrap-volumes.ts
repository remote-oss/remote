/**
 * @fileoverview The volumes the bootstrap containers of an engine mount while a window works, sampled from outside, for
 * the clone rows of every launch: this machine's engine, or a host's.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

/** The arguments that make `docker ps` list the bootstrap containers, in any state, by the image they run. */
export const BOOTSTRAP_LISTING = [
  'ps',
  '-a',
  '-q',
  '--filter',
  'ancestor=vsc-volume-bootstrap:latest',
];

/** What the `docker` of an engine prints on its standard output for `argv`: this machine's own, or a host's. */
export type DockerOutput = (...argv: string[]) => Promise<string>;

/** The `docker` of this machine. */
export async function localDocker(...argv: string[]): Promise<string> {
  return (await execFileAsync('docker', argv)).stdout;
}

/**
 * Samples, every 200 ms until the returned function is called, the volume each bootstrap container of the engine
 * `docker` reads but `skipped` mounts at `/workspaces`: the volumes an attempt the window starts in the meantime works
 * in, each named once, in order.
 */
export function sampledBootstrapVolumes(
  docker: DockerOutput,
  skipped: readonly string[],
): () => Promise<string[]> {
  const seen: string[] = [];
  const state = {sampling: true};
  const sampler = (async () => {
    while (state.sampling) {
      const containers = (await docker(...BOOTSTRAP_LISTING).catch(() => ''))
        .split('\n')
        .filter(each => each !== '' && !skipped.includes(each));
      for (const container of containers) {
        const name = (
          await docker(
            'inspect',
            '--format',
            '{{range .Mounts}}{{if eq .Destination "/workspaces"}}{{.Name}}{{end}}{{end}}',
            container,
          ).catch(() => '')
        ).trim();
        if (name !== '' && !seen.includes(name)) {
          seen.push(name);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  })();
  return async () => {
    state.sampling = false;
    await sampler;
    return seen;
  };
}
