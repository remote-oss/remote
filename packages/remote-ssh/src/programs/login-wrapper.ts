/**
 * @fileoverview The login terminal's wrapper on Windows (see `login-wrapper.ts`): it runs `ssh` on the terminal's own
 * console and leaves the exit status in a file. It loads nothing of the editor.
 */

import {spawn} from 'node:child_process';
import {appendFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runLoginWrapper} from '../login-wrapper.ts';

/** Diagnostic, to be removed: what the wrapper saw, appended where the harness reads it. */
function trace(text: string): void {
  appendFileSync(
    path.join(tmpdir(), 'remote-oss-login-trace.log'),
    `${new Date().toISOString()} ${text}\n`,
  );
}

trace(
  `start argv=${JSON.stringify(process.argv)} runAsNode=${String(process.env.ELECTRON_RUN_AS_NODE)} electron=${String(process.versions.electron)} type=${String((process as unknown as {type?: string}).type)} stdin.isTTY=${String(process.stdin.isTTY)} stdout.isTTY=${String(process.stdout.isTTY)}`,
);

runLoginWrapper(process.argv.slice(2), {
  ignoreInterrupt: () => {
    process.on('SIGINT', () => undefined);
  },
  start: (program, programArguments, ended, failed) => {
    // The runtime variable that made this program run as Node.js is not for ssh and what it starts.
    const environment = {...process.env};
    delete environment.ELECTRON_RUN_AS_NODE;
    const child = spawn(program, [...programArguments], {
      stdio: 'inherit',
      env: environment,
    });
    child.on('spawn', () => {
      trace(`spawned pid=${String(child.pid)}`);
    });
    child.on('error', error => {
      trace(`error ${String(error)}`);
      failed();
    });
    child.on('close', (code, signal) => {
      trace(`close code=${String(code)} signal=${String(signal)}`);
      ended(code, signal);
    });
  },
  writeStatus: (file, status) => {
    writeFileSync(file, String(status));
  },
  exit: code => {
    process.exit(code);
  },
});
