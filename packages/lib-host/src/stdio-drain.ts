/**
 * @fileoverview The bound the process spawners of the product and the host channel share for a process's standard
 * streams.
 */

/** How long a process's standard streams may stay open after its exit before another process is taken to hold them. */
export const STDIO_DRAIN_MILLISECONDS = 500;
