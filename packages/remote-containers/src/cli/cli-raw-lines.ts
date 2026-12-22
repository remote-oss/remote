/**
 * @fileoverview Holds what the CLI prints as `raw` events, chunk by chunk, so that a value printed across two events
 * is scrubbed whole. On the lifecycle commands' channel everything goes out at once except a tail that could begin a
 * secret; on the others each complete line goes out at once. A held tail waits for the text that completes it, a
 * non-raw event on its channel, the end of the process, or 50 ms with no further raw chunk (released by the bridge),
 * per channel.
 */

import {LIFECYCLE_CHANNEL, type CliEvent} from './cli-lines.ts';
import {scrubbed, secretPrefixLength, type Secret} from './cli-secrets.ts';

/** One `raw` event of the CLI. */
export type RawEvent = Extract<CliEvent, {kind: 'log'}>;

/** What holds the unfinished tails. */
export interface RawHold {
  /** Takes a chunk; gives the event of its complete lines, if it completes any. */
  push(chunk: RawEvent): RawEvent[];
  /** Gives the held tail of `channel`, if there is one: the channel has said something else. */
  release(channel: string | undefined): RawEvent[];
  /** Gives every held tail: the process has ended, or its output has been idle (the bridge's 50 ms release). */
  releaseAll(): RawEvent[];
}

/** The channel as a key; the events with no channel share one. */
function keyOf(channel: string | undefined): string {
  return channel ?? '';
}

/** A hold with nothing held. */
export function rawHoldOf(secrets: readonly Secret[] = []): RawHold {
  const tails = new Map<string, RawEvent>();
  function release(channel: string | undefined): RawEvent[] {
    const tail = tails.get(keyOf(channel));
    tails.delete(keyOf(channel));
    return tail === undefined ? [] : [tail];
  }
  return {
    push: chunk => {
      const key = keyOf(chunk.channel);
      const held = tails.get(key);
      const text = (held?.text ?? '') + chunk.text;
      const first = held ?? chunk;
      if (chunk.channel === LIFECYCLE_CHANNEL) {
        const clean = scrubbed(text, secrets);
        const shownLength = clean.length - secretPrefixLength(clean, secrets);
        if (shownLength === clean.length) {
          tails.delete(key);
        } else {
          tails.set(key, {
            ...(shownLength === 0 ? first : chunk),
            text: clean.slice(shownLength),
          });
        }
        return shownLength === 0
          ? []
          : [{...first, text: clean.slice(0, shownLength)}];
      }
      const lineEnd = text.lastIndexOf('\n');
      const rest = text.slice(lineEnd + 1);
      if (rest === '') {
        tails.delete(key);
      } else {
        tails.set(key, {...(lineEnd < 0 ? first : chunk), text: rest});
      }
      return lineEnd < 0 ? [] : [{...first, text: text.slice(0, lineEnd + 1)}];
    },
    release,
    releaseAll: () =>
      [...tails.values()].flatMap(tail => release(tail.channel)),
  };
}
