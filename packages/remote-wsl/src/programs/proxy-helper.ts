/**
 * @fileoverview The WSL proxy helper as a program of its own: the extension starts it detached through lib-helper, so it
 * outlives the window that started it and loads nothing of the editor.
 */

import {appendFileSync} from 'node:fs';
import {
  helperParameters,
  nodeEndpointPort,
  nodeFilePort,
  nodeTimer,
} from 'lib-helper';
import {
  createPathMapper,
  createWslHostChannel,
  createWslRunner,
  localFiles,
  localSession,
  localSpawner,
} from 'lib-wsl';
import {nodeProxyListenPort} from '../proxy/node-listener.ts';
import {runProxyHelper} from '../proxy/proxy-helper.ts';

/** How long a connection to the helper may take to say hello, in milliseconds. */
const HELLO_LIMIT_MILLISECONDS = 2000;

/** The file the acceptance run reads the helper's lines from, when it names one. */
const LOG_FILE_VARIABLE = 'REMOTE_OSS_WSL_PROXY_LOG';

const logFile = process.env[LOG_FILE_VARIABLE];

/** Writes a line to the error stream and, when the run names a file, to it. */
function logLine(line: string): void {
  process.stderr.write(`${line}\n`);
  if (logFile !== undefined) {
    appendFileSync(logFile, `${line}\n`);
  }
}

const parameters = helperParameters(process.env);
const runner = createWslRunner({
  spawner: localSpawner,
  files: localFiles,
  session: localSession(process.env),
});

runProxyHelper({
  parameters,
  endpoints: nodeEndpointPort(process.platform),
  files: nodeFilePort,
  clock: Date.now,
  scheduler: {setTimer: nodeTimer},
  helloLimitMilliseconds: HELLO_LIMIT_MILLISECONDS,
  listener: nodeProxyListenPort,
  runner,
  channel: createWslHostChannel({
    runner,
    mapper: createPathMapper(runner),
    distro: String(parameters.options.distro),
    logLine,
  }),
  logLine,
}).catch((caught: unknown) => {
  logLine(
    `the proxy helper stopped: ${caught instanceof Error ? caught.message : String(caught)}`,
  );
  process.exitCode = 1;
});
