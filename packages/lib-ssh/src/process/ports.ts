/**
 * @fileoverview The process port of the `ssh` client: what a session needs from a started process, so that the
 * decisions around it run without one.
 */

/** A started client process. */
export interface ProcessHandle {
  /** The process id the system gave the process at its start; absent from a spawner that reports none. */
  processId?: number;
  /** Calls `listener` with each piece of standard output, in order. */
  onOutput(listener: (chunk: string) => void): void;
  /** Calls `listener` with each piece of standard error, in order. */
  onError(listener: (chunk: string) => void): void;
  /** Calls `listener` once, with the exit status, or undefined when a signal ended the process. */
  onExit(listener: (status: number | undefined) => void): void;
  /** Writes to standard input, bytes unchanged; resolves when the data has been handed on, so a caller can pace itself. */
  write(data: string | Uint8Array): Promise<void>;
  /** Closes standard input. */
  endInput(): void;
  /** Ends the process. */
  kill(): void;
}

/** What to start: the program, its arguments, the complete environment and, when given, the folder it starts in. */
export interface ProcessSpecification {
  program: string;
  programArguments: readonly string[];
  environment: Readonly<Record<string, string>>;
  /** The working directory of the process; the starting process's own when absent. */
  cwd?: string;
  /**
   * Whether the process is to outlive the extension host that starts it: it is started detached on every platform
   * then, so that the host's end on Windows, which ends what its job holds, does not end it.
   */
  outlivesHost?: boolean;
}

/** Why a process could not be started: the system's error code, when it gave one, and its message. */
export interface StartError {
  code?: string;
  message: string;
}

/** Starts a process; rejects with an error that has a StartError's code and message when it cannot start. */
export type ProcessSpawner = (
  specification: ProcessSpecification,
) => Promise<ProcessHandle>;
