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

/** The command on a Windows with no WSL, whose elevated install leaves WSL `found` or not. */
async function platformRun(found: boolean) {
  const shown: string[] = [];
  const events: string[] = [];
  const ports = {
    windowsBuild: 22_631,
    translate: (template: string) => template,
    progress: (text: string) => events.push(`progress: ${text}`),
    rebootRequested: () => false,
    logger: createLogger(new MemorySink(), {minimumLevel: () => 'debug'}),
    showError: (message: string) => shown.push(message),
    runner: {locate: () => Promise.resolve({kind: 'located', path: 'wsl.exe'})},
    inventory: {
      presence: () => {
        const installed = events.includes('elevated install');
        return Promise.resolve(
          installed && found
            ? {kind: 'present', windowsBuild: 22_631}
            : {kind: 'absent'},
        );
      },
    },
    installElevated: () => {
      events.push('elevated install');
      return Promise.resolve({kind: 'exited', status: 0});
    },
    environment: {},
    terminal: () => new Promise(() => undefined),
    rebootDialog: (message: string) => {
      events.push(`dialog: ${message}`);
      return Promise.resolve();
    },
    rememberRebootAsked: () => events.push('reboot remembered'),
  } as unknown as Parameters<typeof installDockerInWSL>[0];
  await installDockerInWSL(ports, new AbortController().signal);
  return {shown, events};
}

describe('Install Docker in WSL', () => {
  it('F-0204 AC-3, AC-6: with WSL absent the command installs it with no question and ends with the reboot dialog and no error', async () => {
    deepStrictEqual(await platformRun(true), {
      shown: [],
      events: [
        'progress: Checking if WSL is installed.',
        'progress: Installing WSL.',
        'elevated install',
        'reboot remembered',
        'dialog: Please reboot your machine to finalize the WSL setup.',
      ],
    });
  });

  it('F-0204 7.E3: with WSL still absent after the install the command shows the error and no reboot dialog', async () => {
    const run = await platformRun(false);
    deepStrictEqual(
      [run.shown, run.events.some(event => event.startsWith('dialog'))],
      [['WSL not found after install.'], false],
    );
  });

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
