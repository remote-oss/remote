import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {WslChecksPorts} from '../../../src/wsl-install/after-install.ts';
import {installDockerInWSL} from '../../../src/wsl-install/command.ts';

/** The command over a Windows build; an old build stops the checks before anything runs. */
async function commandRun(windowsBuild: number | undefined, aborted = false) {
  const sink = new MemorySink();
  const shown: string[] = [];
  const controller = new AbortController();
  if (aborted) {
    controller.abort();
  }
  const ports = {
    windowsBuild,
    translate: (template: string) => template,
    progress: () => undefined,
    rebootRequested: () => false,
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    showError: (message: string) => shown.push(message),
    runner: {
      locate: () => Promise.resolve({kind: 'failed'}),
    },
    inventory: {},
  } as unknown as WslChecksPorts & Parameters<typeof installDockerInWSL>[0];
  await installDockerInWSL(ports, controller.signal);
  return {shown, lines: sink.lines.map(line => line.message)};
}

describe('Install Docker in WSL', () => {
  it('F-0204 AC-19: a Windows build too old for WSL 2 stops the command with an error notification, and the log says what the checks found', async () => {
    deepStrictEqual(await commandRun(18_363), {
      shown: [
        'WSL version 2 is required to run Docker and that is only available since Windows build 19041.',
      ],
      lines: ['install Docker in WSL: the checks found stopped'],
    });
  });

  it('F-0204 AC-8: a wsl.exe that cannot be found stops the command with the manual-install text', async () => {
    deepStrictEqual(await commandRun(22_631), {
      shown: ['WSL is not installed. Please install WSL manually and retry.'],
      lines: ['install Docker in WSL: the checks found stopped'],
    });
  });
});
