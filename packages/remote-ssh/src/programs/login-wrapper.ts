/**
 * @fileoverview The login terminal's wrapper on Windows (see `login-wrapper.ts`): it runs `ssh` on the terminal's own
 * console and leaves the exit status in a file. It loads nothing of the editor.
 */

import {spawn} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {runLoginWrapper} from '../login-wrapper.ts';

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
    child.on('error', failed);
    child.on('close', ended);
  },
  writeStatus: (file, status) => {
    writeFileSync(file, String(status));
  },
  exit: code => {
    process.exit(code);
  },
});
