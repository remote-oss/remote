import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {runLabelArguments, variable} from '../windows/harness.ts';

const execFileAsync = promisify(execFile);

/** Runs a plain container of the run named `containerName`: a Docker event the view follows. */
export async function runContainer(containerName: string): Promise<void> {
  await execFileAsync('docker', [
    'run',
    '-d',
    '--name',
    containerName,
    ...runLabelArguments(),
    variable('HARNESS_DEVCONTAINER_IMAGE'),
    'sleep',
    '600',
  ]);
}

/** Removes the container `containerName`: a Docker event the view follows. */
export async function removeContainer(containerName: string): Promise<void> {
  await execFileAsync('docker', ['rm', '-f', containerName]);
}
