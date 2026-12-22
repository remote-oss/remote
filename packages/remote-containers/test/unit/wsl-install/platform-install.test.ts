import {deepStrictEqual} from 'node:assert';
import {createLogger} from 'lib-log';
import {MemorySink} from 'lib-log/testing/memory-sink';
import type {InstallWslOutcome} from 'lib-wsl';
import {
  installPlatform,
  type PlatformInstallPorts,
  type TerminalOutcome,
} from '../../../src/wsl-install/platform-install.ts';

/** The install over a WSL that is `found` once the elevated process ended, and records what it showed and ran. */
function sceneOf(options: {
  found: boolean;
  installed?: InstallWslOutcome;
  terminal?: () => Promise<TerminalOutcome>;
}) {
  const events: string[] = [];
  const sink = new MemorySink();
  const ports: PlatformInstallPorts = {
    logger: createLogger(sink, {minimumLevel: () => 'debug'}),
    translate: (template: string) => template,
    progress: (text: string) => events.push(`progress: ${text}`),
    inventory: {
      presence: () => {
        events.push('presence');
        return Promise.resolve(
          options.found
            ? {kind: 'present' as const, windowsBuild: 22_631}
            : {kind: 'absent' as const},
        );
      },
    } as unknown as PlatformInstallPorts['inventory'],
    environment: {SystemRoot: 'D:\\W'},
    installElevated: () => {
      events.push('elevated install');
      return Promise.resolve(
        options.installed ?? {kind: 'exited' as const, status: 0},
      );
    },
    terminal: (argv: readonly string[]) => {
      events.push(`terminal: ${argv.join(' ')}`);
      return (
        options.terminal?.() ?? new Promise<TerminalOutcome>(() => undefined)
      );
    },
    rebootDialog: (message: string) => {
      events.push(`dialog: ${message}`);
      return Promise.resolve();
    },
    rememberRebootAsked: () => events.push('reboot remembered'),
  };
  return {ports, events, lines: () => sink.lines.map(line => line.message)};
}

describe('the install of the WSL platform', () => {
  it('F-0204 AC-3, AC-4, AC-6: it asks nothing, shows "Installing WSL.", runs the elevated install, and ends with the reboot dialog and its one message', async () => {
    const scene = sceneOf({found: true});
    deepStrictEqual(
      [
        await installPlatform(scene.ports, new AbortController().signal),
        scene.events,
      ],
      [
        {kind: 'rebootAsked'},
        [
          'progress: Installing WSL.',
          'terminal: D:\\W\\System32\\wsl.exe --status',
          'elevated install',
          'presence',
          'reboot remembered',
          'dialog: Please reboot your machine to finalize the WSL setup.',
        ],
      ],
    );
  });

  it('F-0204 AC-7, AC-14: a terminal that fails to open changes nothing of the install, and the log says so', async () => {
    const scene = sceneOf({
      found: true,
      terminal: () =>
        Promise.reject(
          new Error(
            'Cannot launch a terminal process in an untrusted workspace.',
          ),
        ),
    });
    deepStrictEqual(
      [
        await installPlatform(scene.ports, new AbortController().signal),
        scene.events.includes(
          'dialog: Please reboot your machine to finalize the WSL setup.',
        ),
        scene.lines().toSorted(),
      ],
      [
        {kind: 'rebootAsked'},
        true,
        [
          'install Docker in WSL: the elevated install ended with status 0',
          'install Docker in WSL: the terminal did not open: Cannot launch a terminal process in an untrusted workspace.',
        ],
      ],
    );
  });

  it('F-0204 7.E3: WSL that cannot be found once the elevated process ended stops the command with its text, with no reboot dialog', async () => {
    const scene = sceneOf({
      found: false,
      installed: {kind: 'exited', status: 1},
    });
    deepStrictEqual(
      [
        await installPlatform(scene.ports, new AbortController().signal),
        scene.events.filter(event => event.startsWith('dialog')),
      ],
      [{kind: 'stopped', message: 'WSL not found after install.'}, []],
    );
  });

  it('F-0204 AC-3: an elevated install that did not start is logged, and the recheck decides', async () => {
    const scene = sceneOf({
      found: false,
      installed: {kind: 'failed', detail: 'SystemRoot is not set'},
    });
    await installPlatform(scene.ports, new AbortController().signal);
    deepStrictEqual(
      scene.lines().at(-1),
      'install Docker in WSL: the elevated install did not start: SystemRoot is not set',
    );
  });

  it('F-0204 AC-6: a cancellation during the install ends the command with no dialog', async () => {
    const scene = sceneOf({found: true});
    const controller = new AbortController();
    controller.abort();
    deepStrictEqual(
      [
        await installPlatform(scene.ports, controller.signal),
        scene.events.filter(event => event.startsWith('dialog')),
      ],
      [{kind: 'cancelled'}, []],
    );
  });
});
