/**
 * @fileoverview What the tests of the night's tools share: the rows of an outcome, a folder of a test's own, and the
 * answers of a GitHub stand-in.
 */

import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {LaunchOutcome} from './known-reds.ts';

/** An outcome that ended, with the given failed and passed rows. */
export function ended(
  failures: LaunchOutcome['failures'],
  passes: LaunchOutcome['passes'] = [],
): LaunchOutcome {
  return {ended: true, failures, passes};
}

/** A failed test row of `file`. */
export function failedRow(
  title: string,
  file = 'suite/a.test.ts',
): LaunchOutcome['failures'][number] {
  return {kind: 'test', file, title, message: `${title} failed`};
}

/** A folder of a test's own, named from `prefix`, removed by the caller. */
export function freshFolder(prefix: string): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

/**
 * The answer of a GitHub stand-in to `resource`: that of the first of `routes` whose pattern matches it, or a rejection
 * when none does. Each request is recorded in `requests`.
 */
export async function routedAnswer(
  routes: ReadonlyMap<string, unknown>,
  requests: string[],
  resource: string,
): Promise<unknown> {
  requests.push(resource);
  for (const [pattern, answer] of routes) {
    if (new RegExp(pattern).test(resource)) {
      return Promise.resolve(answer);
    }
  }
  return Promise.reject(new Error(`no route for ${resource}`));
}
