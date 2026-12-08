/**
 * @fileoverview The command rows of the package; the activation registers every row when it serves.
 */

/** One row of the package's commands. */
export interface CommandRow {
  id: string;
  run: (...inputs: unknown[]) => unknown;
}

/** The rows of the package's commands. */
export const COMMAND_ROWS: CommandRow[] = [];
