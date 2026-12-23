/**
 * @fileoverview What core's renderer log says an extension host's resolve ended with, which the rows of the WSL resolver
 * read on every platform.
 */

/** What an extension host's resolve ended with, as core's renderer log prints it: the code, the message when there is one, and the handled flag. */
export interface ResolveError {
  code?: unknown;
  message?: unknown;
  detail?: unknown;
}

const ERROR_MARKER = 'returned an error ';

/**
 * The results of the WSL resolver's resolves that ended in an error, in the order of the log: each line of core's
 * renderer log that names a WSL resolve and says it returned an error, with the object after it. A line whose object
 * is not JSON gives a `code` of `unparsed`.
 */
export function resolveErrorsOf(lines: readonly string[]): ResolveError[] {
  return lines
    .filter(
      line =>
        line.includes('resolveAuthority(wsl,') && line.includes(ERROR_MARKER),
    )
    .map(line => {
      try {
        return JSON.parse(
          line.slice(line.indexOf(ERROR_MARKER) + ERROR_MARKER.length),
        ) as ResolveError;
      } catch {
        return {code: 'unparsed'};
      }
    });
}

/** Whether the log has resolve errors after the first `skip` ones, and every one of them is a handled `NotAvailable`. */
export function handledResolves(lines: readonly string[], skip = 0): boolean {
  const errors = resolveErrorsOf(lines).slice(skip);
  return (
    errors.length > 0 &&
    errors.every(each => each.code === 'NotAvailable' && each.detail === true)
  );
}
