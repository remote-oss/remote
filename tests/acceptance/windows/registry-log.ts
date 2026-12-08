/**
 * @fileoverview The run's registry as its request log shows it.
 */

import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {variable} from './harness.ts';

const execFileAsync = promisify(execFile);

/** The labels of the rows of the registry's request log lines that name `needle`, counted. */
export async function registryRequests(needle: string): Promise<number> {
  const runId = variable('HARNESS_RUN_ID');
  const {stdout} = await execFileAsync('docker', [
    'ps',
    '--all',
    '--format',
    '{{.ID}} {{.Image}}',
    '--filter',
    `label=remote-oss.acceptance.run=${runId}`,
  ]);
  const [registry = ''] = stdout
    .split('\n')
    .filter(line => (line.split(' ')[1] ?? '').includes('registry'))
    .map(line => line.split(' ')[0] ?? '');
  const {stdout: output, stderr} = await execFileAsync('docker', [
    'logs',
    registry,
  ]);
  return `${output}\n${stderr}`
    .split('\n')
    .filter(line => line.includes(needle)).length;
}
