/**
 * @fileoverview The payload of an `apple-container` authority: the lowercase hex of a JSON text that names the
 * container and the image reference its label shows, its reading back, and the check that the name is one the
 * `container` program may be given. A link can name the authority, so no member reaches the program unchecked.
 */

import {memberPayloadOf, payloadRecordOf} from '../authority/payload.ts';
import type {AppleContainer} from './apple-containers.ts';

/** A payload that is not a target, and the step that refused it; a member that fails the rules is named. */
export type AppleMalformed =
  | {malformed: 'hex' | 'json' | 'shape'}
  | {malformed: 'invalid'; member: keyof AppleContainer};

const MEMBERS: ReadonlyArray<keyof AppleContainer> = ['name', 'image'];

/** A container's name: letters, digits, `.`, `_` and `-`, not starting with `-` or `.`. */
const NAME_RULE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;
// eslint-disable-next-line no-control-regex -- the rule is about the control characters themselves
const CONTROL = /[\u0000-\u001f\u007f]/;

/** The first member of `target` that fails its rule, or none. */
export function invalidAppleMemberOf(
  target: AppleContainer,
): keyof AppleContainer | undefined {
  if (!NAME_RULE.test(target.name)) {
    return 'name';
  }
  return CONTROL.test(target.image) ? 'image' : undefined;
}

/** The payload of a target: its JSON text, members in a fixed order, as lowercase hex. */
export function applePayloadOf(target: AppleContainer): string {
  return memberPayloadOf(target, MEMBERS);
}

/** Reads a payload: the target it names, or why it is none. */
export function appleTargetOf(
  payload: string,
): AppleContainer | AppleMalformed {
  const read = payloadRecordOf(payload);
  if ('malformed' in read) {
    return read;
  }
  const {name, image} = read.record ?? {};
  if (typeof name !== 'string' || typeof image !== 'string') {
    return {malformed: 'shape'};
  }
  const target: AppleContainer = {name, image};
  const invalid = invalidAppleMemberOf(target);
  return invalid === undefined
    ? target
    : {malformed: 'invalid', member: invalid};
}

/** The name of a picked Apple container in the profile's set of picks. */
export function applePickKeyOf(target: AppleContainer): string {
  return JSON.stringify(['apple', target.name]);
}
