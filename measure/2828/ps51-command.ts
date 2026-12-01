/**
 * @fileoverview Measure (#2828, PR #3463, never merges): prints, as JSON, the command line the real Show Container Log
 * builds on Windows for the engine path given as the first argument, so that Windows PowerShell 5.1 can run it.
 */

import {containerLogOf} from '../../packages/remote-containers/src/explorer/container-log.ts';

const engineFile = process.argv[2] ?? '';
const showLog = containerLogOf({
  engine: () => undefined,
  engineFile: () => engineFile,
  createTerminal: options => {
    process.stdout.write(
      `${JSON.stringify({shellPath: options.shellPath, shellArgs: options.shellArgs})}\n`,
    );
    return {show: () => undefined};
  },
  platform: 'win32',
  cancellation: new AbortController().signal,
});
await showLog({
  id: 'c3463abc',
  label: 'measure',
  description: '',
  tooltip: '',
  icon: 'vm',
  viewItem: 'container dev running',
  children: [],
});
