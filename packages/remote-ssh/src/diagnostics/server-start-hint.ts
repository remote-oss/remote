/**
 * @fileoverview The error hint of a server that failed to start: that it did, with STR:S135 as its message and its
 * details and no mitigation, which the reference's record gives it for a failed start.
 */

import type {FailureHint} from 'lib-ssh';
import {textOfId} from '../surfaces/failure-strings.ts';
import type {Translate} from '../surfaces/strings.ts';

/** The hint for a server start that failed with STR:S135, written in the display language. */
export function serverStartHint(translate: Translate): FailureHint {
  const text = textOfId('S135', translate, []);
  return {
    status: 'ServerFailedToStart',
    message: text,
    details: {text},
    mitigations: [],
    resources: [],
  };
}
