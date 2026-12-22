/**
 * @fileoverview The extension's named defaults: each bound a wait of the extension has, with what it rests on.
 */

/**
 * How long a command waits for the machine's WSL presence (`wsl.exe --status`, then `--list --verbose`) before it
 * runs without an answer: twice the slowest of ten cold runs of the two on the hosted Windows runner (933 ms,
 * the first after the WSL service stopped), rounded up to the second.
 */
export const presenceBoundMilliseconds = 2_000;
