/**
 * @fileoverview The conformance replay's own files, as the rows that tie them to its tools read them: the replay
 * workflow and a package's identity file.
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';
import {REPOSITORY_ROOT} from './repository.ts';

/** The text of the conformance replay's workflow. */
export function replayWorkflow(): string {
  return readFileSync(
    path.join(REPOSITORY_ROOT, '.github', 'workflows', 'conformance.yml'),
    'utf8',
  );
}

/** The identity file the replay gives the runner for `packageName`, parsed. */
export function packageIdentity(packageName: string): unknown {
  return parse(
    readFileSync(
      path.join(
        REPOSITORY_ROOT,
        'tests',
        'conformance',
        'packages',
        packageName,
        'identity.yaml',
      ),
      'utf8',
    ),
  );
}
