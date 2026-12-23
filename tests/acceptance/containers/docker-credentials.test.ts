/**
 * @fileoverview The Docker credentials of the host in the container (F-1005, cards #5922 to #5927): the launch
 * `containers-creds` and what its support module gives the rows.
 */

import {deepStrictEqual} from 'node:assert';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {variable} from '../windows/harness.ts';
import {
  HELPER_CREDENTIAL,
  HELPER_NOT_FOUND,
  HELPER_SERVER,
  HOST_HELPER,
  hostConfigBytes,
  prepareCredentialsLaunch,
  writeDockerConfigFolder,
  writeHostConfig,
} from '../windows/docker-credentials-support.ts';

describe('the launch of the Docker credentials rows (card #5922)', function () {
  this.timeout(60_000);

  before(() => {
    prepareCredentialsLaunch();
  });

  afterEach(() => {
    writeHostConfig(undefined);
  });

  /** What the host helper does for `subcommand` with `input`, run as the product runs a helper: by name, from the PATH of the launch. */
  function helperOutcome(
    subcommand: string,
    input: string,
  ): {status: number; stdout: string; stderr: string} {
    try {
      return {
        status: 0,
        stdout: execFileSync(`docker-credential-${HOST_HELPER}`, [subcommand], {
          input,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            PATH: `${variable('HARNESS_PATH_EXTRA')}${path.delimiter}${process.env.PATH ?? ''}`,
          },
        }),
        stderr: '',
      };
    } catch (caught) {
      const failure = caught as {
        status: number;
        stdout: string;
        stderr: string;
      };
      return {
        status: failure.status,
        stdout: failure.stdout,
        stderr: failure.stderr,
      };
    }
  }

  it('tooling-5922 (c5922-launch): the editor’s home and Docker configuration folder are the run’s, the host configuration a row writes is read back byte for byte and removed again, and the host helper answers its one server and no other', () => {
    const home = variable('HOME');
    const dockerFolder = variable('DOCKER_CONFIG');
    writeDockerConfigFolder('{"credsStore": "none"}');
    writeHostConfig('{"credsStore": "acc-creds"}');
    const written = hostConfigBytes()?.toString('utf8');
    writeHostConfig(undefined);
    deepStrictEqual(
      {
        runsHome: home.startsWith(variable('HARNESS_RUN_FOLDER')),
        runsDockerFolder: dockerFolder.startsWith(
          variable('HARNESS_RUN_FOLDER'),
        ),
        written,
        removed: hostConfigBytes(),
        known: helperOutcome('get', `${HELPER_SERVER}\n`),
        unknown: helperOutcome('get', 'other.invalid\n'),
      },
      {
        runsHome: true,
        runsDockerFolder: true,
        written: '{"credsStore": "acc-creds"}',
        removed: undefined,
        known: {
          status: 0,
          stdout: JSON.stringify(HELPER_CREDENTIAL),
          stderr: '',
        },
        unknown: {status: 1, stdout: '', stderr: `${HELPER_NOT_FOUND}\n`},
      },
    );
  });
});
