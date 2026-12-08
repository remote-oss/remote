/**
 * @fileoverview The error hint of a server that failed to start: that it did, with the form of a classified error as its message,
 * STR:S135 as its details and no mitigation.
 */

import type {FailureHint} from 'lib-ssh';
import {textOfId} from '../surfaces/failure-strings.ts';
import type {Translate} from '../surfaces/strings.ts';

/** The hint for a server start that failed with STR:S135, written in the display language. */
export function serverStartHint(translate: Translate): FailureHint {
  const text = textOfId('S135', translate, []);
  return {
    status: 'ServerFailedToStart',
    message: 'Error: ServerFailedToStart',
    details: {text},
    mitigations: [],
    resources: [],
  };
}
