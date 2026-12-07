/**
 * @fileoverview The editor's `node-pty` sometimes reports a host command that ended and succeeded as exit code 0 with
 * SIGHUP, about once in 4000 runs of a command that ends fast; the dev container CLI rejects on `exitCode || signal`
 * and the connect fails with no text. This wrapper reads that result as the success it was (ADR-0009: the CLI is
 * untouched, ADR-0011: its terminals are the editor's `node-pty`), unless our own code ended the terminal.
 */

/** What the wrapper reports when it reads a hangup as success: the command as the CLI started it. */
export type HangupReport = (command: string) => void;

/** The exit a terminal reports. */
interface ExitEvent {
  exitCode: number;
  signal?: number;
}

/** The members of a terminal the wrapper uses. */
interface Terminal {
  onExit: (listener: (event: ExitEvent) => void) => unknown;
  kill?: (...killArguments: unknown[]) => unknown;
  destroy?: (...destroyArguments: unknown[]) => unknown;
}

/** SIGHUP's number, as `node-pty` reports a signal. */
const SIGHUP = 1;

/** The command as the CLI started it: the program, then its arguments. */
function commandOf(spawnArguments: readonly unknown[]): string {
  const [file, programArguments] = spawnArguments;
  const argumentList: unknown[] = Array.isArray(programArguments)
    ? (programArguments as unknown[])
    : [];
  return [file, ...argumentList].map(String).join(' ');
}

/** Makes `terminal` report a hangup after exit code 0 as a plain exit 0, unless `kill` or `destroy` was called on it. */
function wrapTerminal(
  terminal: Terminal,
  command: string,
  report: HangupReport,
): void {
  let ended = false;
  for (const name of ['kill', 'destroy'] as const) {
    const original = terminal[name];
    if (original !== undefined) {
      Object.defineProperty(terminal, name, {
        configurable: true,
        value: (...callArguments: unknown[]): unknown => {
          ended = true;
          return original.apply(terminal, callArguments);
        },
      });
    }
  }
  const originalOnExit = terminal.onExit;
  Object.defineProperty(terminal, 'onExit', {
    configurable: true,
    value: (listener: (event: ExitEvent) => void): unknown =>
      originalOnExit.call(terminal, event => {
        if (!ended && event.exitCode === 0 && event.signal === SIGHUP) {
          report(command);
          listener({...event, signal: 0});
          return;
        }
        listener(event);
      }),
  });
}

/**
 * Wraps `ptyModule.spawn` so that a terminal whose program ended with exit code 0 and SIGHUP reports a plain exit 0,
 * unless `kill` (or `destroy`, where the terminal has it) was called on that terminal first. Each such read is reported
 * once through `report`. Every other exit is passed on as it is.
 */
export function readHangupAsSuccess(
  ptyModule: {spawn: (...spawnArguments: never[]) => unknown},
  report: HangupReport,
): void {
  const original = ptyModule.spawn.bind(ptyModule) as (
    ...spawnArguments: unknown[]
  ) => unknown;
  ptyModule.spawn = (...spawnArguments: unknown[]): unknown => {
    const terminal = original(...spawnArguments);
    if (typeof terminal === 'object' && terminal !== null) {
      wrapTerminal(terminal as Terminal, commandOf(spawnArguments), report);
    }
    return terminal;
  };
}
